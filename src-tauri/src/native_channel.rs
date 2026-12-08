//! Private desktop/backend transport. Only the authenticated dispatcher posts work to the STA.
use super::native_host::{self, on_sta};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{self, Write},
    os::windows::io::{AsHandle, AsRawHandle, FromRawHandle, OwnedHandle},
    process::{Child, Command, Output, Stdio},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader},
    net::windows::named_pipe::{NamedPipeServer, ServerOptions},
    sync::{mpsc, Notify},
    time::timeout,
};
use windows::{
    core::{HSTRING, PWSTR},
    Win32::{
        Foundation::{LocalFree, HANDLE, HLOCAL, WAIT_TIMEOUT},
        Security::{Authorization::*, Cryptography::*, *},
        System::{
            Pipes::{DisconnectNamedPipe, GetNamedPipeClientProcessId},
            Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
        },
    },
};
const CONTROL: usize = 1 << 20;
pub const IMAGE: usize = 8 << 20;
const DEADLINE: Duration = Duration::from_secs(20);
pub fn random() -> io::Result<String> {
    let mut b = [0; 32];
    unsafe {
        BCryptGenRandom(None, &mut b, BCRYPT_USE_SYSTEM_PREFERRED_RNG).ok()?;
    }
    Ok(b.iter().map(|n| format!("{n:02x}")).collect())
}
fn pipe(name: &str, first: bool) -> io::Result<NamedPipeServer> {
    unsafe {
        // TOKEN_USER + largest possible SID. Word alignment is required by GetTokenInformation.
        let mut buf = [0usize; 32];
        let mut n = 0;
        GetTokenInformation(
            HANDLE(-4isize as _),
            TokenUser,
            Some(buf.as_mut_ptr().cast()),
            std::mem::size_of_val(&buf) as u32,
            &mut n,
        )?;
        let mut sid = PWSTR::null();
        ConvertSidToStringSidW((*(buf.as_ptr().cast::<TOKEN_USER>())).User.Sid, &mut sid)?;
        let text = sid.to_string();
        LocalFree(Some(HLOCAL(sid.0.cast())));
        let mut sd = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            &HSTRING::from(format!("D:P(A;;GA;;;{})", text.map_err(io::Error::other)?)),
            1,
            &mut sd,
            None,
        )?;
        let mut attrs = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as _,
            lpSecurityDescriptor: sd.0,
            bInheritHandle: false.into(),
        };
        let ret = ServerOptions::new()
            .first_pipe_instance(first)
            .max_instances(2)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(
                format!(r"\\.\pipe\prime-native-{name}"),
                (&mut attrs as *mut SECURITY_ATTRIBUTES).cast(),
            );
        LocalFree(Some(HLOCAL(sd.0)));
        ret
    }
}
pub struct Bootstrap {
    input: NamedPipeServer,
    output: NamedPipeServer,
    data: Value,
}
impl Bootstrap {
    fn new() -> io::Result<Self> {
        let req = random()?;
        let rep = random()?;
        Ok(Self {
            input: pipe(&req, true)?,
            output: pipe(&rep, true)?,
            data: json!({"v":1,"instance":random()?,"launchNonce":random()?,"shellNonce":random()?,"requests":req,"replies":rep}),
        })
    }
}
// Only internal constant phase names are written here; never serialize a bootstrap or pipe error.
fn diagnostic(app: &AppHandle, phase: &str) {
    if let Some(state) = app.try_state::<super::Desktop>() {
        if let Ok(mut log) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(state.root.join("desktop-error.log"))
        {
            let _ = writeln!(log, "[native-browser] {phase}");
        }
    }
}
impl Bootstrap {
    pub fn prepare(command: &mut Command, opts: &mut Value, app: &AppHandle) -> Option<Self> {
        let pair = Self::new().ok();
        opts["nativeStdin"] = json!(pair.is_some());
        if pair.is_some() {
            command.stdin(Stdio::piped());
        } else {
            diagnostic(app, "bootstrap unavailable");
        }
        pair
    }
    pub fn write(&self, child: &mut Child, app: &AppHandle) {
        if !child
            .stdin
            .take()
            .is_some_and(|mut f| writeln!(f, "{}", self.data).is_ok())
        {
            diagnostic(app, "bootstrap write failed");
        }
    }
    pub fn finish(self, value: &Value, app: AppHandle) {
        if value["reused"] != false {
            diagnostic(&app, "no cold backend");
            return;
        }
        let Some(pid) = value["pid"]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .filter(|n| *n != 0)
        else {
            diagnostic(&app, "no backend PID");
            return;
        };
        // A retained process handle pins the kernel object across reconnects; a recycled PID is not authority.
        let Ok(handle) = (unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, pid) }) else {
            diagnostic(&app, "backend process unavailable");
            return;
        };
        let process = unsafe { OwnedHandle::from_raw_handle(handle.0) };
        tauri::async_runtime::spawn(serve(self, pid, process, app));
    }
}
// Called from the blocking launch worker. Never put the bootstrap in argv, stdout or a file.
pub fn launch(command: &mut Command, mut options: Value, app: AppHandle) -> io::Result<Output> {
    let pair = Bootstrap::prepare(command, &mut options, &app);
    let mut child = command
        .arg(options.to_string())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    if let Some(p) = &pair {
        p.write(&mut child, &app);
    }
    let output = child.wait_with_output()?;
    if output.status.success() {
        if let (Some(p), Ok(v)) = (pair, serde_json::from_slice(&output.stdout)) {
            p.finish(&v, app);
        }
    }
    Ok(output)
}
fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}
async fn frame<R: AsyncRead + Unpin>(r: &mut BufReader<R>, limit: usize) -> io::Result<Value> {
    let mut bytes = Vec::new();
    r.take(limit as u64).read_until(b'\n', &mut bytes).await?;
    if bytes.last() != Some(&b'\n') {
        return Err(if bytes.is_empty() {
            io::ErrorKind::UnexpectedEof.into()
        } else {
            invalid()
        });
    }
    serde_json::from_slice(&bytes).map_err(|_| invalid())
}
pub struct Peer {
    tx: mpsc::Sender<Vec<u8>>,
    reason: OnceLock<&'static str>,
    stop: Notify,
    pending: Mutex<HashMap<u64, (Instant, bool, Option<String>)>>,
}
impl Peer {
    pub fn alive(&self) -> bool {
        self.reason.get().is_none()
    }
    pub fn kill(&self, reason: &'static str) {
        if self.reason.set(reason).is_ok() {
            self.stop.notify_one();
        }
    }
    fn send(&self, msg: Value, limit: usize) {
        if !self.alive() {
            return;
        }
        if let Ok(mut b) = serde_json::to_vec(&msg) {
            b.push(b'\n');
            if b.len() > limit {
                // A large CDP result is a command failure. Events cannot be truncated or dropped.
                if let Some(id) = msg["id"].as_u64() {
                    b = format!("{{\"id\":{id},\"error\":{{\"code\":\"limit\"}}}}\n").into_bytes();
                }
            }
            if b.len() <= limit && self.tx.try_send(b).is_ok() {
                return;
            }
        }
        self.kill("overload")
    }
    pub fn event(&self, msg: Value) {
        self.send(msg, CONTROL)
    }
    pub fn reply(&self, id: u64, r: Result<Value, &str>) {
        let guard = self.pending.lock().unwrap().remove(&id);
        if let Some((_, image, _)) = guard {
            self.send(
                match r {
                    Ok(v) => json!({"id":id,"result":v}),
                    Err(e) => json!({"id":id,"error":{"code":e}}),
                },
                if image { IMAGE } else { CONTROL },
            );
        }
    }
    pub fn pending(&self, id: u64) -> bool {
        self.alive() && self.pending.lock().unwrap().contains_key(&id)
    }
    pub fn retire(&self, tab: &str) {
        // WebView2 need not invoke pending CDP completions once its controller closes.
        let ids: Vec<_> = self
            .pending
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(id, (_, _, owner))| (owner.as_deref() == Some(tab)).then_some(*id))
            .collect();
        for id in ids {
            self.reply(id, Err("stale"));
        }
    }
    fn admit(&self, id: u64, image: bool, owner: Option<&str>) -> bool {
        let mut p = self.pending.lock().unwrap();
        if p.len() >= 32 || (image && p.values().any(|x| x.1)) {
            return false;
        }
        p.insert(id, (Instant::now(), image, owner.map(str::to_owned)));
        true
    }
}
async fn serve(pair: Bootstrap, pid: u32, process: OwnedHandle, app: AppHandle) {
    let Bootstrap {
        mut input,
        mut output,
        data,
    } = pair;
    let running =
        || unsafe { WaitForSingleObject(HANDLE(process.as_raw_handle()), 0) == WAIT_TIMEOUT };
    while running() {
        // Hold both kernel names until both successor instances exist. Never reuse Mio's buffered
        // reads or in-flight writes across clients, nor silently attach to an unowned pipe name.
        let (Ok(in_anchor), Ok(out_anchor)) = (
            input.as_handle().try_clone_to_owned(),
            output.as_handle().try_clone_to_owned(),
        ) else {
            diagnostic(&app, "disconnected: ownership");
            return;
        };
        let reason = session(input, output, &data, pid, &process, &app).await;
        // Force any blocked old I/O to complete (including an unfinished Mio write).
        for anchor in [&in_anchor, &out_anchor] {
            unsafe {
                let _ = DisconnectNamedPipe(HANDLE(anchor.as_raw_handle()));
            }
        }
        diagnostic(&app, &format!("disconnected: {reason}"));
        if !running() {
            return;
        }
        let next = |key: &str| pipe(data[key].as_str().unwrap(), false);
        let mut backoff = Duration::from_millis(50);
        loop {
            match (next("requests"), next("replies")) {
                (Ok(i), Ok(o)) => {
                    input = i;
                    output = o;
                    break;
                }
                _ => {
                    if backoff == Duration::from_millis(50) {
                        diagnostic(&app, "listener: rebind-wait");
                    }
                    tokio::time::sleep(backoff).await;
                    if !running() {
                        return;
                    }
                    backoff = (backoff * 2).min(Duration::from_secs(2));
                }
            }
        }
    }
}
async fn session(
    input: NamedPipeServer,
    mut out: NamedPipeServer,
    data: &Value,
    pid: u32,
    process: &OwnedHandle,
    app: &AppHandle,
) -> &'static str {
    // Idle is not a failed handshake. Start the deadline when either pipe has a client.
    let input_first = {
        use std::{
            future::{poll_fn, Future},
            pin::pin,
            task::Poll,
        };
        let mut i = pin!(input.connect());
        let mut o = pin!(out.connect());
        let first = poll_fn(|cx| {
            if let Poll::Ready(r) = i.as_mut().poll(cx) {
                return Poll::Ready(r.map(|_| true));
            }
            o.as_mut().poll(cx).map(|r| r.map(|_| false))
        });
        let mut first = pin!(first);
        loop {
            match timeout(Duration::from_secs(2), &mut first).await {
                Ok(Ok(first)) => break first,
                Ok(Err(_)) => return "eof",
                Err(_)
                    if unsafe {
                        WaitForSingleObject(HANDLE(process.as_raw_handle()), 0) != WAIT_TIMEOUT
                    } =>
                {
                    return "eof"
                }
                Err(_) => continue,
            }
        }
    };
    let mut input = BufReader::new(input);
    let auth = async {
        let ends = if input_first {
            [input.get_ref(), &out]
        } else {
            [&out, input.get_ref()]
        };
        for (index, end) in ends.into_iter().enumerate() {
            if index != 0 {
                end.connect().await.map_err(|_| "eof")?;
            }
            let mut observed = 0;
            unsafe { GetNamedPipeClientProcessId(HANDLE(end.as_raw_handle()), &mut observed) }
                .map_err(|_| "pid-mismatch")?;
            if observed != pid {
                return Err("pid-mismatch");
            }
        }
        let hello = json!({"v":1,"instance":data["instance"],"launchNonce":data["launchNonce"]});
        if frame(&mut input, 1024).await.map_err(|e| {
            if e.kind() == io::ErrorKind::InvalidData {
                "protocol"
            } else {
                "eof"
            }
        })? != hello
        {
            return Err("auth-failed");
        }
        Ok(())
    };
    match timeout(Duration::from_secs(30), auth).await {
        Ok(Ok(())) => {}
        Ok(Err(reason)) => return reason,
        Err(_) => return "auth-timeout",
    }
    let (tx, mut rx) = mpsc::channel::<Vec<u8>>(32);
    let peer = Arc::new(Peer {
        tx,
        reason: OnceLock::new(),
        stop: Notify::new(),
        pending: Mutex::default(),
    });
    let p = peer.clone();
    if on_sta(app, move || { native_host::attach(p); Ok(()) }).await.is_err() {
        return "dispatch";
    }
    let ack = json!({"v":1,"instance":data["instance"],"shellNonce":data["shellNonce"]});
    match timeout(DEADLINE, out.write_all(format!("{ack}\n").as_bytes())).await {
        Ok(Ok(())) => {}
        Ok(Err(_)) => peer.kill("eof"),
        Err(_) => peer.kill("auth-timeout"),
    }
    let (mut probe, mut writer) = tokio::io::split(out);
    let p = peer.clone();
    let eof = tokio::spawn(async move {
        p.kill(if probe.read_u8().await.is_ok() {
            "protocol"
        } else {
            "eof"
        })
    });
    let p = peer.clone();
    let output = tokio::spawn(async move {
        while let Some(b) = rx.recv().await {
            match timeout(DEADLINE, writer.write_all(&b)).await {
                Ok(Ok(())) => {}
                Ok(Err(_)) => break,
                Err(_) => {
                    p.kill("timeout");
                    break;
                }
            }
        }
        p.kill("eof")
    });
    let p = peer.clone();
    let a = app.clone();
    let reader = tokio::spawn(async move {
        let mut last = 0;
        while p.alive() {
            let m = match frame(&mut input, CONTROL).await {
                Ok(m) => m,
                Err(e) => {
                    p.kill(if e.kind() == io::ErrorKind::InvalidData {
                        "protocol"
                    } else {
                        "eof"
                    });
                    break;
                }
            };
            // Cancellation bypasses the STA queue. Either completion or cancellation
            // removes the ID; a COM callback cannot send a second reply or affect its successor.
            if let Some(cancel) = m.get("cancel") {
                let Some(id) = cancel.as_u64().filter(|id| *id > 0 && *id <= last) else { break; };
                if m != json!({"v":1,"cancel":id}) { break; }
                p.reply(id, Err("stale"));
                continue;
            }
            let Some(id) = m["id"]
                .as_u64()
                .filter(|n| *n > last && *n <= 9_007_199_254_740_991)
            else {
                break;
            };
            let owner = match m["op"].as_str() {
                Some("open" | "cdp" | "capture") => m["tab"].as_str().filter(|s| s.len() == 32),
                _ => None,
            };
            if m["v"] != 1 {
                break;
            }
            last = id;
            if !p.admit(id, m["op"] == "capture", owner) {
                diagnostic(&a, "command: overload");
                p.send(json!({"id":id,"error":{"code":"limit"}}), CONTROL);
                continue;
            }
            let q = p.clone();
            let b = a.clone();
            if a.run_on_main_thread(move || native_host::dispatch(b, q, id, m))
                .is_err()
            {
                break;
            }
        }
        p.kill("protocol")
    });
    let p = peer.clone();
    let a = app.clone();
    let watchdog = tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(250)).await;
            let expired: Vec<_> = p
                .pending
                .lock()
                .unwrap()
                .iter()
                .filter_map(|(id, t)| (t.0.elapsed() >= DEADLINE).then_some(*id))
                .collect();
            if !expired.is_empty() {
                diagnostic(&a, "command: command-timeout");
            }
            for id in expired {
                p.reply(id, Err("timeout"));
            }
        }
    });
    peer.stop.notified().await;
    eof.abort();
    output.abort();
    reader.abort();
    watchdog.abort();
    for task in [eof, output, reader, watchdog] {
        let _ = task.await;
    }
    let reason = *peer.reason.get().unwrap_or(&"eof");
    let _ = on_sta(app, move || { native_host::detach(&peer); Ok(()) }).await;
    reason
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn first_instance_rejects_rebinding() {
        tauri::async_runtime::block_on(async {
            let name = random().unwrap();
            let server = pipe(&name, true).unwrap();
            assert!(pipe(&name, true).is_err());
            let next = pipe(&name, false).unwrap();
            assert!(pipe(&name, false).is_err());
            drop(server);
            assert!(pipe(&name, true).is_err());
            drop(next);
            assert!(pipe(&name, true).is_ok())
        });
    }
    #[test]
    fn bounded_frames_reject_truncation_and_invalid_utf8() {
        tauri::async_runtime::block_on(async {
            for data in [b"12345\n".as_slice(), b"{\xff}\n", b"{}", b""] {
                assert!(frame(&mut BufReader::new(data), 5).await.is_err());
            }
            assert_eq!(
                frame(&mut BufReader::new(b"{}\n".as_slice()), 3)
                    .await
                    .unwrap(),
                json!({})
            );
        });
    }
    #[test]
    fn cancelled_capture_does_not_consume_a_later_capture_or_reply_twice() {
        let (tx, mut rx) = mpsc::channel(4);
        let p = Peer { tx, reason: OnceLock::new(), stop: Notify::new(), pending: Mutex::default() };
        assert!(p.admit(1, true, Some("tab")));
        p.reply(1, Err("stale")); // ordered cancel frame, no STA required
        assert!(!p.pending(1));
        assert!(p.admit(2, true, Some("tab")));
        p.reply(1, Ok(Value::Null)); // late completion must be inert
        p.reply(2, Ok(Value::Null));
        assert_eq!(serde_json::from_slice::<Value>(&rx.try_recv().unwrap()).unwrap(), json!({"id":1,"error":{"code":"stale"}}));
        assert_eq!(serde_json::from_slice::<Value>(&rx.try_recv().unwrap()).unwrap(), json!({"id":2,"result":null}));
        assert!(rx.try_recv().is_err());
        assert!(p.alive());
    }
    #[test]
    fn overload_terminates_peer_instead_of_losing_events() {
        let (tx, _rx) = mpsc::channel(1);
        let p = Peer {
            tx,
            reason: OnceLock::new(),
            stop: Notify::new(),
            pending: Mutex::default(),
        };
        assert!(p.admit(1, true, None));
        assert!(!p.admit(2, true, None));
        for i in 2..=32 {
            assert!(p.admit(i, false, None))
        }
        assert!(!p.admit(33, false, None));
        p.event(json!({}));
        assert!(p.alive());
        p.event(json!({}));
        assert!(!p.alive());
    }
}
