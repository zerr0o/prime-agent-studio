//! All COM objects and binding state live on the existing main window's STA.
use super::{
    is_studio_url,
    native_browser::{self, Tab},
    native_channel::{self, Peer},
    native_site,
    Desktop,
};
use serde_json::{json, Value};
use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet},
    path::{Component, PathBuf, Prefix},
    rc::Rc,
    sync::Arc,
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::oneshot;
use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2, ICoreWebView2Environment};
use windows::core::Interface;
type R<T> = Result<T, &'static str>;
#[derive(Default)]
struct Host {
    peer: Option<Arc<Peer>>,
    // A mount gives a pane layout/input rights, not ownership of a controller.
    panes: HashMap<String, (String, String)>, // pane -> (sid, ticket)
    active: HashMap<String, String>, // sid -> selected binding (also while hidden)
    humans: HashSet<String>, // owner intent per live conversation
    entries: HashMap<String, Rc<Entry>>,
    seen: HashSet<String>,
    /// Questions of the backend to the interface, still to be answered.
    asked: HashSet<u64>,
    environments: HashMap<String, (u16, bool, ICoreWebView2Environment)>,
}
struct Entry {
    peer: Arc<Peer>,
    tab: String,
    sid: String,
    protected: Vec<u16>,
    strict: bool,
    epoch: u64,
    view: RefCell<Option<Rc<Tab>>>,
    grants: RefCell<HashSet<(String, u8)>>,
    /// The file Studio is about to open here, for the user or the agent.
    file: RefCell<Option<PathBuf>>,
    subs: RefCell<HashSet<String>>,
    proxy: u16,
    project: String,
    shown: Cell<bool>,
    seq: Cell<u64>,
    pick_generation: Cell<Option<u64>>,
    capture: RefCell<Option<Preview>>,
    /// Of a profile whose old refusals are still remembered: the file that says they no longer are.
    refusals: RefCell<Option<PathBuf>>,
}
thread_local! {static HOST:RefCell<Host>=RefCell::default();}
fn hex(s: &str, n: usize) -> bool {
    s.len() == n
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn sid(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
fn origin(s: &str) -> Option<String> {
    http_origin(&tauri::Url::parse(s).ok()?)
}
fn http_origin(u: &tauri::Url) -> Option<String> {
    (matches!(u.scheme(), "http" | "https") && u.username().is_empty() && u.password().is_none())
        .then(|| u.origin().ascii_serialization())
}
// Every file of this PC has the same origin for Studio.
const FILES: &str = "file://";
const HELD: &str = "Fetch.requestPaused";
/// On a drive, never on a network share or a device; nor a shortcut, which Edge follows to one,
/// even from what a file hides after a ":".
fn local_file(url: &str) -> Option<PathBuf> {
    let u = tauri::Url::parse(url).ok()?;
    let raw = u.path().to_ascii_lowercase();
    if u.scheme() != "file" || u.host().is_some() || raw.contains("%2f") || raw.contains("%5c") { return None; }
    let path = u.to_file_path().ok()?;
    let drive = matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)));
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
    let name = name.trim_end_matches(|c| c <= ' ' || c == '.');
    (drive && !name.contains(':') && !name.ends_with(".lnk")).then_some(path)
}
/// Written by the page itself, from no address. A frame has the origin of the page around it, or
/// none in a sandbox: WebView2 does not report here what that one asks for, the proxy refuses it.
/// None either for data, nor for what a page of this PC or a sandbox makes: it can reach no file.
fn written(url: &str, frame: bool) -> bool {
    url == "about:blank" || frame && (url == "about:srcdoc" || url.starts_with("data:") || url.starts_with("blob:null/"))
}
/// Where a frame may go, `to` telling the origin of an address a page could open. The backend holds
/// the request and asks if needed: refused here, before that, it stayed empty whatever the answer.
/// Nothing is asked for a blob: the origin which made it is already allowed here, or not.
fn frame_allows(url: &str, strict: bool, grants: &HashSet<(String, u8)>, to: impl Fn(&str) -> Option<String>) -> bool {
    match url.strip_prefix("blob:") {
        Some(made) => to(made).is_some_and(|o| policy_allows(strict, grants, &o, 2)),
        None => to(url).is_some(),
    }
}
fn policy_allows(strict: bool, grants: &HashSet<(String, u8)>, origin: &str, scope: u8) -> bool {
    !strict || grants.iter().any(|(o, g)| o == origin && (scope == 2 || *g == scope))
}
fn safe_int(i: u64) -> bool {
    (1..=9_007_199_254_740_991).contains(&i)
}
fn peer() -> R<Arc<Peer>> {
    HOST.with(|h| h.borrow().peer.clone())
        .filter(|p| p.alive())
        .ok_or("stale")
}
fn current(e: &Entry) -> bool {
    e.peer.alive()
        && HOST.with(|h| {
            h.borrow()
                .entries
                .get(&e.tab)
                .is_some_and(|x| std::ptr::eq(x.as_ref(), e))
        })
}
fn active(e: &Entry) -> bool {
    current(e) && HOST.with(|h| h.borrow().active.get(&e.sid) == Some(&e.tab))
}
impl Entry {
    fn human(&self) -> bool {
        HOST.with(|h| h.borrow().humans.contains(&self.sid))
    }
    fn destination(&self, url: &str) -> Option<String> {
        let u = tauri::Url::parse(url).ok()?;
        if u.scheme() == "file" {
            // Only Studio, or a page of this PC, leads to a file of this PC.
            let file = local_file(url)?;
            let known = self.file.borrow().as_ref() == Some(&file) || self.view().is_ok_and(|v| local_file(&v.source()).is_some());
            return known.then(|| FILES.into());
        }
        let port = u.port_or_known_default()?;
        if self.protected.contains(&port) || HOST.with(|h| h.borrow().environments.values().any(|(p, _, _)| *p == port)) { return None; }
        http_origin(&u)
    }
    fn allows(&self, url: &str, scope: u8) -> bool {
        self.destination(url).is_some_and(|o| policy_allows(self.strict, &self.grants.borrow(), &o, scope))
    }
    /// WebView2 no longer reports the files a page asks for once this page has asked for a window.
    /// Chromium holds them all, and nothing else: a page of the web never waits here.
    fn hold_files(self: &Rc<Self>, v: &Tab, held: native_browser::Ready<String>) -> windows::core::Result<()> {
        if !self.subs.borrow().contains(HELD) {
            let w = Rc::downgrade(self);
            v.subscribe(HELD, Box::new(move |_, s| {
                let Some((e, v)) = w.upgrade().filter(|e| current(e)).and_then(|e| e.view().ok().map(|v| (e, v))) else { return };
                let m: Value = serde_json::from_str(&s).unwrap_or_default();
                let (id, allowed) = (&m["requestId"], m["request"]["url"].as_str().is_some_and(|url| e.allows(url, 2)));
                let (method, args) = if allowed { ("Fetch.continueRequest", json!({"requestId":id})) }
                    else { ("Fetch.failRequest", json!({"requestId":id,"errorReason":"BlockedByClient"})) };
                let _ = v.cdp(None, method, &args.to_string(), Box::new(|_| ()));
            }))?;
            self.subs.borrow_mut().insert(HELD.into());
        }
        v.cdp(None, "Fetch.enable", r#"{"patterns":[{"urlPattern":"file://*"}]}"#, held)
    }
    fn view(&self) -> R<Rc<Tab>> {
        self.view.borrow().clone().ok_or("stale")
    }
    fn hide(&self) {
        self.shown.set(false);
        self.pick_generation.set(None);
        if let Ok(v) = self.view() {
            v.human_input(false);
            if v.layout([0.; 4], false, None).is_err() {
                self.peer.kill("hide-failed")
            }
        }
    }
    fn event(&self, name: &str, params: Value, session: Option<&str>) {
        let mut m = json!({"event":name,"tab":self.tab,"epoch":self.epoch,"params":params});
        if let Some(s) = session.filter(|s| !s.is_empty()) {
            m["sessionId"] = json!(s)
        }
        self.peer.event(m)
    }
    fn retire(&self) {
        self.peer.retire(&self.tab);
        if current(self) {
            HOST.with(|h| {
                let mut h = h.borrow_mut();
                h.entries.remove(&self.tab);
                if !h.entries.values().any(|e| e.sid == self.sid) { h.humans.remove(&self.sid); }
                if h.active.get(&self.sid) == Some(&self.tab) {
                    h.active.remove(&self.sid);
                }
            });
        }
        self.hide();
        if let Some(v) = self.view.take() { v.close(); }
    }
    fn terminal(&self, name: &str, params: Value) {
        if current(self) {
            self.event(name, params, None);
            self.retire()
        }
    }
}
fn replace_host(peer: Option<Arc<Peer>>) -> Option<Arc<Peer>> {
    let old = HOST.with(|h| h.replace(Host { peer, ..Default::default() }));
    for e in old.entries.into_values() {
        e.retire()
    }
    old.peer
}
pub fn reset_document() {
    let entries = HOST.with(|h| {
        let mut h = h.borrow_mut();
        h.panes.clear();
        h.entries.values().cloned().collect::<Vec<_>>()
    });
    for e in entries { e.hide(); }
    if let Ok(p) = peer() {
        directory_event(&p, "");
        mount_event(&p, "", "", None)
    }
}
pub fn attach(p: Arc<Peer>) {
    if !p.alive() {
        return;
    }
    if let Some(p) = replace_host(Some(p)) {
        p.kill("superseded")
    }
}
pub fn detach(p: &Arc<Peer>) {
    if HOST.with(|h| h.borrow().peer.as_ref().is_some_and(|q| Arc::ptr_eq(q, p))) {
        replace_host(None);
    }
}
fn directory_event(p: &Peer, ticket: &str) {
    p.event(json!({"event":"directoryTicket","epoch":0,"tab":"","params":{"ticket":ticket}}))
}
fn mount_event(p: &Peer, sid: &str, ticket: &str, pane: Option<&str>) {
    let mut params = json!({"sid":sid,"ticket":ticket});
    if let Some(id) = pane { params["paneId"] = json!(id); }
    p.event(json!({"event":"mount","epoch":0,"tab":"","params":params}))
}
fn trusted(w: &WebviewWindow) -> R<()> {
    if w.label() == "main"
        && w.url()
            .is_ok_and(|u| is_studio_url(&u, w.state::<Desktop>().port))
    {
        Ok(())
    } else {
        Err("denied")
    }
}
fn lookup(tab: &str, epoch: u64) -> R<Rc<Entry>> {
    HOST.with(|h| h.borrow().entries.get(tab).cloned())
        .filter(|e| e.epoch == epoch && e.peer.alive())
        .ok_or("stale")
}
impl Host {
    fn mounted(&self, sid: &str, pane: Option<&str>, ticket: Option<&str>) -> bool {
        self.panes.iter().any(|(id, (s, t))| s == sid &&
            pane.is_none_or(|p| p == id) &&
            (ticket == Some(t.as_str()) || (id.is_empty() && ticket.is_none())))
    }
}
fn visible(w: &WebviewWindow, tab: &str, epoch: u64, pane: Option<&str>, ticket: Option<&str>) -> R<Rc<Entry>> {
    trusted(w)?;
    let e = lookup(tab, epoch)?;
    (active(&e) && HOST.with(|h| h.borrow().mounted(&e.sid, pane, ticket))).then_some(e).ok_or("stale")
}
// Synchronous Tauri commands execute on the STA; the async capture returns after a COM callback.
#[tauri::command]
pub fn native_browser_directory_ticket(window: WebviewWindow) -> Result<String, String> {
    trusted(&window)?;
    let p = peer()?;
    let ticket = native_channel::random().map_err(|_| "host")?;
    directory_event(&p, &ticket);
    if !p.alive() { return Err("stale".into()); }
    Ok(ticket)
}
#[tauri::command]
pub fn native_pane_mount(window: WebviewWindow, session_id: String, pane_id: Option<String>, ticket: Option<String>) -> Result<String, String> {
    trusted(&window)?;
    let p = peer()?;
    if !session_id.is_empty() && !sid(&session_id) {
        return Err("invalid".into());
    }
    if pane_id.as_deref().is_some_and(|id| !sid(id)) { return Err("invalid".into()); }
    let pane = pane_id.as_deref().unwrap_or("");
    let new_ticket = if session_id.is_empty() {
        String::new()
    } else {
        native_channel::random().map_err(|_| "host")?
    };
    let old = HOST.with(|h| -> R<_> {
        let mut h = h.borrow_mut();
        if session_id.is_empty() && pane_id.is_some() && h.panes.get(pane).is_some_and(|(_, t)| ticket.as_ref() != Some(t)) {
            return Err("stale");
        }
        let old = h.panes.remove(pane).and_then(|(s, _)| h.active.get(&s).and_then(|tab| h.entries.get(tab)).cloned());
        let moved = if !session_id.is_empty() {
            // Docking can recreate the pane before the old pane's release arrives.
            h.panes.retain(|_, (s, _)| s != &session_id);
            h.panes.insert(pane.into(), (session_id.clone(), new_ticket.clone()));
            h.active.get(&session_id).and_then(|tab| h.entries.get(tab)).cloned()
        } else { None };
        Ok((old, moved))
    })?;
    for e in [old.0, old.1].into_iter().flatten() { e.hide(); }
    mount_event(&p, &session_id, &new_ticket, Some(pane));
    if !p.alive() {
        return Err("stale".into());
    }
    Ok(new_ticket)
}
#[tauri::command]
pub fn native_pane_layout(
    window: WebviewWindow,
    binding: String,
    epoch: u64,
    seq: u64,
    rect: [f64; 4],
    visible: bool,
    canvas: Option<native_browser::Canvas>,
    pick_generation: Option<u64>,
    pane_id: Option<String>,
    ticket: Option<String>,
) -> Result<u64, String> {
    let e = self::visible(&window, &binding, epoch, pane_id.as_deref(), ticket.as_deref())?;
    if !safe_int(seq) || seq <= e.seq.get() || pick_generation.is_some_and(|g| !safe_int(g)) {
        return Err("stale".into());
    }
    e.seq.set(seq);
    let v = e.view()?;
    if !visible {
        v.human_input(false);
    }
    if v.layout(rect, visible, canvas).is_err() {
        e.hide();
        return Err("invalid".into());
    }
    e.shown.set(visible);
    e.pick_generation.set(pick_generation.filter(|_| visible));
    let input = visible && e.human() && e.pick_generation.get().is_none();
    v.human_input(input);
    if v.keeps_focus() { let _ = window.as_ref().set_focus(); }
    Ok(seq)
}
// Only the compressed PNG bytes leave the WebView STA. The display path does not
// traverse the model pipe, but still needs a bound before allocating a buffer.
const RAW_PNG_LIMIT: usize = 64 << 20;
fn png_bytes(stream: windows::Win32::System::Com::IStream) -> R<Vec<u8>> {
    use windows::Win32::UI::Shell::{IStream_Read, IStream_Reset, IStream_Size};
    unsafe {
        let size = IStream_Size(&stream).map_err(|_| "host")?;
        if size == 0 { return Err("host"); }
        if size > RAW_PNG_LIMIT as u64 { return Err("capture_size"); }
        IStream_Reset(&stream).map_err(|_| "host")?;
        let mut bytes = vec![0u8; size as usize];
        IStream_Read(&stream, bytes.as_mut_ptr().cast(), size as u32).map_err(|_| "host")?;
        Ok(bytes)
    }
}
fn capture_crop(payload: &Value) -> R<Option<super::native_png::Crop>> {
    let obj = payload.as_object().ok_or("invalid")?;
    if obj.is_empty() { return Ok(None); } // ordinary agent screenshot
    if obj.len() != 1 { return Err("invalid"); }
    let crop = obj.get("crop").filter(|c| c.is_object()).ok_or("invalid")?;
    serde::Deserialize::deserialize(crop).map(Some).map_err(|_| "invalid")
}
fn png_data(bytes: &[u8]) -> R<Value> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    if bytes.is_empty() || bytes.len() > RAW_PNG_LIMIT { return Err("capture_size"); }
    Ok(json!({"data":STANDARD.encode(bytes)}))
}
const CAPTURE_BUDGET: Duration = Duration::from_secs(9);
type Frame = R<Arc<Vec<u8>>>;
type Frames = tokio::sync::broadcast::Sender<Frame>;
struct Preview {
    start: std::time::Instant,
    frames: Frames,
    // None once a pane (independent of a pipe request) has joined.
    owner: Option<u64>,
}
fn capture(e: &Rc<Entry>, id: Option<u64>, fresh: bool) -> R<tokio::sync::broadcast::Receiver<Frame>> {
    let v = e.view()?;
    if !active(e) || !v.surface_visible() { return Err("hidden"); }
    // Freeze and screenshot share only a currently pending compositor frame, never a cached still.
    if let Some(f) = e.capture.borrow_mut().as_mut() {
        if f.start.elapsed() < CAPTURE_BUDGET && f.frames.receiver_count() > 0 && f.owner.is_none_or(|n| e.peer.pending(n)) {
            // A card must not attach pixels requested before its privacy inspection.
            if fresh { return Err("capture_busy"); }
            if id.is_none() { f.owner = None; }
            return Ok(f.frames.subscribe());
        }
        let _ = f.frames.send(Err("timeout"));
    }
    let (frames, rx) = tokio::sync::broadcast::channel(1);
    e.capture.replace(Some(Preview { start: std::time::Instant::now(), frames: frames.clone(), owner: id }));
    let w = Rc::downgrade(e);
    v.preview(Box::new(move |r| {
        let Some(e) = w.upgrade() else { return; };
        if !e.capture.borrow().as_ref().is_some_and(|f| f.frames.same_channel(&frames)) { return; }
        e.capture.take();
        let frame = (|| {
            if !active(&e) { return Err("stale"); }
            if !e.view()?.surface_visible() { return Err("hidden"); }
            png_bytes(r.map_err(|_| "host")?).map(Arc::new)
        })();
        let _ = frames.send(frame);
    })).map_err(|_| { e.capture.take(); "host" })?;
    Ok(rx)
}
async fn next_frame(mut rx: tokio::sync::broadcast::Receiver<Frame>) -> Frame {
    tokio::time::timeout(CAPTURE_BUDGET, rx.recv()).await.map_err(|_| "timeout")?.map_err(|_| "stale")?
}
pub(super) async fn on_sta<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> R<T> + Send + 'static) -> R<T> {
    let (tx, rx) = oneshot::channel();
    app.run_on_main_thread(move || { let _ = tx.send(f()); }).map_err(|_| "host")?;
    rx.await.map_err(|_| "host")?
}
#[tauri::command]
pub async fn native_pane_freeze(
    window: WebviewWindow,
    binding: String,
    epoch: u64,
    pane_id: Option<String>,
    ticket: Option<String>,
) -> Result<Value, String> {
    let app = window.app_handle().clone();
    let mounted = move || visible(&window, &binding, epoch, pane_id.as_deref(), ticket.as_deref());
    let check = mounted.clone();
    Ok(tokio::time::timeout(CAPTURE_BUDGET, async {
        let rx = on_sta(&app, move || capture(&check()?, None, false)).await?;
        let bytes = next_frame(rx).await?;
        let data = tauri::async_runtime::spawn_blocking(move || png_data(&bytes)).await.map_err(|_| "host")??;
        on_sta(&app, move || mounted().map(|_| ())).await?;
        Ok::<_, &'static str>(data)
    }).await.map_err(|_| "timeout")??)
}
/// The mouse made on the image of a page, in the document of the interface.
#[derive(serde::Deserialize)]
pub struct Mouse { kind: u32, keys: usize, data: i32, at: [f64; 2], corner: [f64; 2], zoom: f64 }
#[tauri::command]
pub fn native_pane_input(
    window: WebviewWindow,
    binding: String,
    epoch: u64,
    events: Vec<Mouse>,
    pane_id: Option<String>,
    ticket: Option<String>,
) -> Result<u32, String> {
    let e = visible(&window, &binding, epoch, pane_id.as_deref(), ticket.as_deref())?;
    let v = e.view()?;
    let mut effect = 0;
    for m in events.iter().take(64).filter(|m| m.at.iter().chain(&m.corner).chain([&m.zoom]).all(|n| n.abs() <= 32768.)) {
        if native_browser::DRAGS.contains(&m.kind) { effect = v.drag(m.kind, m.keys as u32, m.at); } else { v.mouse(m.kind, m.keys, m.data, m.at, m.corner, m.zoom); }
    }
    Ok(effect)
}
/// What is done on another device to the page it shows. Its pane is one of this interface, with a
/// ticket of its own: the same checks as for the mouse of this PC.
#[tauri::command]
pub fn native_pane_touch(
    window: WebviewWindow,
    binding: String,
    epoch: u64,
    fingers: Vec<native_browser::Finger>,
    pane_id: Option<String>,
    ticket: Option<String>,
) -> Result<(), String> {
    let v = visible(&window, &binding, epoch, pane_id.as_deref(), ticket.as_deref())?.view()?;
    for finger in fingers.into_iter().take(64) { let _ = v.finger(finger); }
    Ok(())
}
#[tauri::command]
pub fn native_pane_type(
    window: WebviewWindow,
    binding: String,
    epoch: u64,
    text: Option<String>,
    key: Option<String>,
    times: Option<u32>,
    pane_id: Option<String>,
    ticket: Option<String>,
) -> Result<(), String> {
    let v = visible(&window, &binding, epoch, pane_id.as_deref(), ticket.as_deref())?.view()?;
    if let Some(text) = text.filter(|t| t.len() <= 16384) { let _ = v.typed(&text); }
    if let Some(key) = key { let _ = v.pressed(&key, times.unwrap_or(1)); }
    Ok(())
}
#[tauri::command]
pub fn native_pane_sound(
    window: WebviewWindow,
    binding: String,
    epoch: u64,
    heard: bool,
    pane_id: Option<String>,
    ticket: Option<String>,
) -> Result<(), String> {
    let v = visible(&window, &binding, epoch, pane_id.as_deref(), ticket.as_deref())?.view()?;
    v.hear(heard).map_err(|_| "host".into())
}
#[tauri::command]
pub async fn native_pane_field(
    window: WebviewWindow,
    binding: String,
    epoch: u64,
    at: Option<[f64; 2]>,
    choice: Option<String>,
    pane_id: Option<String>,
    ticket: Option<String>,
) -> Result<Value, String> {
    let app = window.app_handle().clone();
    let (done, answer) = oneshot::channel();
    on_sta(&app, move || {
        let e = visible(&window, &binding, epoch, pane_id.as_deref(), ticket.as_deref())?;
        // Reading where the keyboard is changes nothing; choosing belongs to whoever has the page.
        if choice.is_some() && !(e.human() && e.shown.get()) { return Err("denied"); }
        e.view()?.field(at, choice.as_deref().filter(|c| c.len() <= 256), Box::new(move |r| { let _ = done.send(r.ok()); })).map_err(|_| "host")
    }).await?;
    let text = tokio::time::timeout(Duration::from_secs(2), answer).await.map_err(|_| "timeout")?.ok().flatten().ok_or("host")?;
    if text.len() > 1 << 20 { return Err("limit".into()); }
    let result: Value = serde_json::from_str(&text).map_err(|_| "host")?;
    Ok(result["result"]["value"].clone())
}
/// The answer of the interface to a question of the backend.
#[tauri::command]
pub fn native_browser_answer(window: WebviewWindow, id: u64, result: Option<Value>) -> Result<(), String> {
    trusted(&window)?;
    let p = peer()?;
    if !HOST.with(|h| h.borrow_mut().asked.remove(&id)) { return Err("stale".into()); }
    p.reply(id, result.ok_or("host"));
    Ok(())
}
fn create(env: &ICoreWebView2Environment, window: WebviewWindow, e: Rc<Entry>, id: u64) -> R<()> {
    if !current(&e) {
        return Err("stale");
    }
    let gate = Rc::downgrade(&e);
    let failed = gate.clone();
    let popup = gate.clone();
    let resource = gate.clone();
    let shortcut = gate.clone();
    let screen = window.clone();
    let visibility = gate.clone();
    let hint = gate.clone();
    let zoom = gate.clone();
    let native = gate.clone();
    let (asks, downloads) = (gate.clone(), e.peer.clone());
    let main = window.clone();
    let told = window.clone();
    // The document of the interface, where the canvas draws the page. Answered at once on this
    // thread, but Tauri wants what it is given to be able to change thread: an address is.
    let (found, view) = std::sync::mpsc::channel();
    window.with_webview(move |webview| { let _ = found.send(unsafe { webview.controller().CoreWebView2() }.map(|v| v.into_raw() as usize).ok()); }).map_err(|_| "host")?;
    let view = unsafe { ICoreWebView2::from_raw(view.try_recv().ok().flatten().ok_or("host")? as *mut _) };
    let (app, tab, epoch) = (window.app_handle().clone(), e.tab.clone(), e.epoch);
    let lost = move || -> Box<dyn FnOnce() + Send> {
        let (app, tab) = (app.clone(), tab.clone());
        Box::new(move || { let _ = app.run_on_main_thread(move || { if let Ok(v) = lookup(&tab, epoch).and_then(|e| e.view()) { v.feed_again(); } }); })
    };
    native_browser::Tab::create(
        env,
        window.hwnd().map_err(|_| "host")?,
        view,
        e.tab.clone(),
        Rc::new(lost),
        Rc::new(move |url, frame| {
            if written(url, frame) {
                return true;
            }
            let Some(e) = gate.upgrade().filter(|e| current(e)) else {
                return false;
            };
            let allowed = if frame { frame_allows(url, e.strict, &e.grants.borrow(), |url| e.destination(url)) } else { e.allows(url, 0) };
            // Going elsewhere, the page does not come back to that file by itself.
            if !frame && *e.file.borrow() != local_file(url) { e.file.take(); }
            if !allowed {
                e.event("deniedNavigation", json!({"url":url,"frame":frame}), None)
            }
            allowed
        }),
        Rc::new(move |url| {
            resource.upgrade().filter(|e| current(e)).is_some_and(|e| {
                e.allows(url, 2)
            })
        }),
        Box::new(move |url, from| {
            let allowed = |e: &Entry| e.destination(url).is_some_and(|o| o != FILES || local_file(from).is_some());
            if let Some(e) = popup.upgrade().filter(|e| active(e) && url.len() <= 8192 && allowed(e)) {
                e.event("popupRequested", json!({"url":url}), None);
            }
        }),
        Box::new(move |fatal, kind| {
            if let Some(e) = failed.upgrade().filter(|e| current(e)) {
                if fatal { e.terminal("failed", json!({"kind":kind})); }
                else { e.event("processWarning", json!({"kind":kind}), None); }
            }
        }),
        Box::new(move |action| {
            if action == "fullscreen" {
                return super::window_state::toggle_fullscreen(screen.clone());
            }
            if let Some(e) = shortcut.upgrade().filter(|e| active(e) && e.human() && e.shown.get()) {
                e.event("shortcut", json!({"action":action}), None);
            }
        }),
        Box::new(move |visible| {
            if let Some(e) = visibility.upgrade().filter(|e| current(e)) { e.event("paneVisibility", json!({"visible":visible}), None); }
        }),
        Box::new(move |x, y| {
            if let Some(e) = hint.upgrade().filter(|e| active(e) && e.shown.get() && trusted(&window).is_ok()) {
                let (event, detail) = if let Some(generation) = e.pick_generation.get() {
                    ("browser-pick", json!({"binding":e.tab,"epoch":e.epoch,"generation":generation,"x":x,"y":y}))
                } else if !e.human() {
                    ("browser-control-hint", json!({"binding":e.tab,"epoch":e.epoch,"x":x,"y":y}))
                } else { return };
                let _ = window.eval(format!("window.dispatchEvent(new CustomEvent('studio:{event}',{{detail:{detail}}}))"));
            }
        }),
        Box::new(move |kind, x, y, delta| {
            if let Some(e) = zoom.upgrade().filter(|e| active(e) && e.shown.get() && trusted(&main).is_ok()) {
                let detail = json!({"binding":e.tab,"epoch":e.epoch,"kind":kind,"x":x,"y":y,"delta":delta});
                let _ = main.eval(format!("window.dispatchEvent(new CustomEvent('studio:browser-canvas',{{detail:{detail}}}))"));
            }
        }),
        Rc::new(move || {
            if let Some(e) = native.upgrade().filter(|e| current(e) && trusted(&told).is_ok()) {
                let detail = json!({"binding":e.tab,"epoch":e.epoch,"kind":"native"});
                let _ = told.eval(format!("window.dispatchEvent(new CustomEvent('studio:browser-canvas',{{detail:{detail}}}))"));
            }
        }),
        Rc::new(move |name, params| if let Some(e) = asks.upgrade().filter(|e| current(e)) { e.event(name, params, None); }),
        Rc::new(move |params| downloads.event(json!({"event":"download","epoch":0,"tab":"","params":params}))),
        Box::new(move |r| {
            let result = r.map_err(|_| "host").and_then(|v| {
                if !current(&e) || !e.peer.pending(id) {
                    return Err("stale");
                }
                let relay = |name| {
                    let weak = Rc::downgrade(&e);
                    move |params| if let Some(e) = weak.upgrade().filter(|e| current(e)) { e.event(name, params, None); }
                };
                let (audio, title, history) = (relay("audioChanged"), relay("titleChanged"), relay("historyChanged"));
                v.observe_tab_state(move |playing| audio(json!({"playing":playing})),
                    move |text| title(json!({"title":text})),
                    move |back, forward| history(json!({"canGoBack":back,"canGoForward":forward})),
                ).map_err(|_| "host")?;
                *e.view.borrow_mut() = Some(v.clone());
                e.event("paneVisibility", json!({"visible":false}), None);
                Ok(v)
            });
            let opened = json!({"binding":e.tab,"proxyPort":e.proxy,"projectKey":e.project,"askBeforeNewDomain":e.strict});
            match result {
                Err(error) => { e.retire(); e.peer.reply(id, Err(error)); }
                Ok(v) => {
                    // Before its first page. An older WebView2 cannot tell: it goes on as it was.
                    let (peer, answer) = (e.peer.clone(), opened.clone());
                    let mark = e.refusals.take();
                    let known = mark.is_none() || v.site.forget_refusals(Box::new(move |r| {
                        if let Some(mark) = mark.filter(|_| r.is_ok()) { let _ = std::fs::write(mark, b""); }
                        peer.reply(id, Ok(answer));
                    })).is_err();
                    if known { e.peer.reply(id, Ok(opened)); }
                }
            }
        }),
    )
    .map_err(|_| "host")
}
fn open(app: &AppHandle, p: Arc<Peer>, tab: &str, epoch: u64, data: &Value, id: u64) -> R<()> {
    let project = data["projectKey"]
        .as_str()
        .filter(|k| hex(k, 64))
        .ok_or("invalid")?;
    let name = data["sid"].as_str().filter(|s| sid(s)).ok_or("invalid")?;
    let win = app.get_webview_window("main").ok_or("host")?;
    trusted(&win)?;
    let proxy = data["proxyPort"].as_u64().and_then(|p| u16::try_from(p).ok()).filter(|p| *p > 0 && *p != app.state::<Desktop>().port).ok_or("invalid")?;
    let strict = match data.get("askBeforeNewDomain") { None => true, Some(v) => v.as_bool().ok_or("invalid")? };
    let mut protected = vec![app.state::<Desktop>().port, 9222, 9223, proxy];
    if let Some(ports) = data.get("protectedPorts") {
        for v in ports.as_array().filter(|p| p.len() <= 128).ok_or("invalid")? {
            protected.push(v.as_u64().and_then(|p| u16::try_from(p).ok()).ok_or("invalid")?);
        }
    }
    let e = Rc::new(Entry {
        proxy,
        protected,
        strict,
        sid: name.into(),
        project: project.to_string(),
        peer: p,
        tab: tab.into(),
        epoch,
        view: RefCell::default(),
        grants: RefCell::default(),
        file: RefCell::default(),
        subs: RefCell::default(),
        shown: Cell::default(),
        seq: Cell::default(),
        pick_generation: Cell::default(),
        capture: Default::default(),
        refusals: Default::default(),
    });
    let cached = HOST.with(|h| {
        let mut h = h.borrow_mut();
        if h.seen.contains(tab) { return Err("stale"); }
        if h.entries.len() >= 16 || h.seen.len() >= 4096 { return Err("limit"); }
        let env = match h.environments.get(project) {
            Some((port, mode, env)) if *port == proxy && *mode == strict => Some(env.clone()),
            Some(_) => return Err("denied"),
            None if h.entries.values().any(|other| other.project == project) => return Err("stale"),
            None => None,
        };
        h.seen.insert(tab.into());
        h.entries.insert(tab.into(), e.clone());
        Ok(env)
    })?;
    let x = e.clone();
    let result = if let Some(env) = cached {
        create(&env, win, x, id)
    } else {
        let path = app.state::<Desktop>().root.join("native-browser").join(project);
        let mark = path.join("studio-asks-permissions");
        if !mark.exists() { e.refusals.replace(Some(mark)); }
        native_browser::environment(&path, proxy, strict, Box::new(move |r| {
            let result = r.map_err(|_| "host").and_then(|env| {
                use webview2_com::{BrowserProcessExitedEventHandler, Microsoft::Web::WebView2::Win32::ICoreWebView2Environment5};
                use windows::core::Interface;
                if !current(&x) || !x.peer.pending(id) { return Err("stale"); }
                let root = x.clone();
                unsafe { env.cast::<ICoreWebView2Environment5>().map_err(|_| "host")?.add_BrowserProcessExited(
                    &BrowserProcessExitedEventHandler::create(Box::new(move |_, _| {
                        if root.peer.alive() {
                            let entries = HOST.with(|h| {
                                let mut h = h.borrow_mut();
                                h.environments.remove(&root.project);
                                h.entries.values().filter(|e| e.project == root.project).cloned().collect::<Vec<_>>()
                            });
                            for e in entries { e.terminal("failed", json!({})); }
                            root.event("environmentExited", json!({"projectKey":root.project,"proxyPort":root.proxy}), None);
                        }
                        Ok(())
                    })), &mut 0).map_err(|_| "host")?; }
                HOST.with(|h| h.borrow_mut().environments.insert(x.project.clone(), (proxy, strict, env.clone())));
                create(&env, win, x.clone(), id)
            });
            if let Err(err) = result { x.retire(); x.peer.reply(id, Err(err)); }
        })).map_err(|_| "host")
    };
    if result.is_err() { e.retire(); }
    result
}
/// Of a question of a page, or of a download.
fn number(d: &Value) -> R<u32> {
    d["id"].as_u64().and_then(|n| u32::try_from(n).ok()).ok_or("invalid")
}
fn mute_payload(d: &Value) -> R<bool> {
    d["muted"].as_bool().ok_or("invalid")
}
fn method(p: &Value) -> R<&str> {
    p["method"]
        .as_str()
        .filter(|s| {
            s.len() <= 96
                && s.split_once('.').is_some_and(|(a, b)| {
                    !a.is_empty()
                        && !b.is_empty()
                        && a.bytes()
                            .chain(b.bytes())
                            .all(|b| b.is_ascii_alphanumeric())
                })
        })
        .ok_or("invalid")
}
/// `strict`: every child of the page is held until the backend guards it. Otherwise, none is.
fn allowed_method(method: &str, args: &Value, strict: bool) -> bool {
    match method {
        "Target.getTargetInfo" => args.as_object().is_some_and(|a| a.is_empty()),
        "Target.setAutoAttach" => {
            args["flatten"] == true
                && args["waitForDebuggerOnStart"] == strict
                && (args["autoAttach"] == true || !strict)
        }
        "Accessibility.getFullAXTree"
        | "DOM.describeNode"
        | "DOM.focus"
        | "DOM.getBoxModel"
        | "DOM.resolveNode"
        | "DOM.scrollIntoViewIfNeeded"
        | "DOM.setFileInputFiles"
        | "Fetch.continueRequest"
        | "Fetch.enable"
        | "Fetch.failRequest"
        | "Input.dispatchKeyEvent"
        | "Input.dispatchMouseEvent"
        | "Input.insertText"
        | "Inspector.enable"
        | "Network.enable"
        | "Network.setBypassServiceWorker"
        | "Network.setCacheDisabled"
        | "Page.createIsolatedWorld"
        | "Page.enable"
        | "Page.getFrameTree"
        | "Page.getLayoutMetrics"
        | "Page.getNavigationHistory"
        | "Page.handleJavaScriptDialog"
        | "Page.navigate"
        | "Page.navigateToHistoryEntry"
        | "Page.reload"
        | "Page.setInterceptFileChooserDialog"
        | "Runtime.callFunctionOn"
        | "Runtime.releaseObjectGroup"
        | "Runtime.runIfWaitingForDebugger"
        | "DOMSnapshot.captureSnapshot"
        | "Runtime.evaluate" => true,
        _ => false,
    }
}
pub fn dispatch(app: AppHandle, p: Arc<Peer>, id: u64, m: Value) {
    let result = (|| {
        if !p.pending(id) || !Arc::ptr_eq(&peer()?, &p) {
            return Err("stale");
        }
        let tab = m["tab"].as_str().filter(|s| hex(s, 32)).ok_or("invalid")?;
        let epoch = m["epoch"]
            .as_u64()
            .filter(|i| safe_int(*i))
            .ok_or("invalid")?;
        let d = &m["payload"];
        if !d.is_object() {
            return Err("invalid");
        }
        let op = m["op"].as_str().ok_or("invalid")?;
        if op == "open" {
            open(&app, p.clone(), tab, epoch, d, id)?;
            return Ok(false);
        }
        // Only the interface can lend a pane, show it afar and send its images.
        if op == "interface" {
            let window = app.get_webview_window("main").ok_or("host")?;
            trusted(&window)?;
            HOST.with(|h| { let mut h = h.borrow_mut(); h.asked.retain(|id| p.pending(*id)); h.asked.insert(id); });
            let detail = json!({"id":id,"ask":d});
            window.eval(format!("window.dispatchEvent(new CustomEvent('studio:browser-afar',{{detail:{detail}}}))")).map_err(|_| "host")?;
            return Ok(false);
        }
        // Its tab may be closed since.
        if op == "download/cancel" {
            native_site::cancel_download(number(d)?).map_err(|_| "host")?;
            return Ok(true);
        }
        let e = lookup(tab, epoch)?;
        if op == "close" {
            e.retire();
            return Ok(true);
        }
        let v = e.view()?;
        match op {
            "activate" => {
                let old = HOST.with(|h| {
                    let mut h = h.borrow_mut();
                    h.active.insert(e.sid.clone(), tab.into()).and_then(|old| h.entries.get(&old).cloned())
                });
                if let Some(x) = old.filter(|x| x.tab != tab) {
                    x.hide()
                }
            }
            "mute" => v.mute(mute_payload(d)?).map_err(|_| "host")?,
            "site/answer" => {
                let (allow, keep) = (d["allow"].as_bool().ok_or("invalid")?, d["keep"].as_bool().ok_or("invalid")?);
                v.site.answer(number(d)?, allow, keep).map_err(|_| "host")?;
            }
            "site/choices" => {
                let p = p.clone();
                v.site.choices(Box::new(move |r| p.reply(id, r.map_err(|_| "host")))).map_err(|_| "host")?;
                return Ok(false);
            }
            "site/forget" => {
                let (kind, site) = (d["kind"].as_str().ok_or("invalid")?, d["origin"].as_str().filter(|s| s.len() <= 2048).ok_or("invalid")?);
                let p = p.clone();
                v.site.forget(kind, site, Box::new(move |r| p.reply(id, r.map(|_| Value::Null).map_err(|_| "host")))).map_err(|_| "host")?;
                return Ok(false);
            }
            "inputOwner" => {
                let human = match d["owner"].as_str() {
                    Some("human") if active(&e) && HOST.with(|h| h.borrow().panes.values().any(|(s, _)| s == &e.sid)) => true,
                    Some("agent") => false,
                    _ => return Err("denied"),
                };
                if !human && e.human() && active(&e) && e.shown.get() && v.has_focus() {
                    app.get_webview_window("main")
                        .ok_or("host")?
                        .as_ref()
                        .set_focus()
                        .map_err(|_| "host")?;
                }
                HOST.with(|h| {
                    let mut h = h.borrow_mut();
                    if human { h.humans.insert(e.sid.clone()); } else { h.humans.remove(&e.sid); }
                });
                v.human_input(human && e.shown.get() && e.pick_generation.get().is_none());
            }
            "policy/grant" | "policy/revoke" => {
                let o = d["origin"]
                    .as_str()
                    .filter(|s| s.len() <= 2048 && (*s == FILES || origin(s).as_deref() == Some(*s)))
                    .ok_or("invalid")?;
                if o != FILES && e.destination(o).is_none() {
                    return Err("denied");
                }
                let frame = match d["scope"].as_str() {
                    Some("frame") => 1,
                    Some("top") => 0,
                    Some("resource") => 2,
                    _ => return Err("invalid"),
                };
                let mut g = e.grants.borrow_mut();
                let key = (o.to_string(), frame);
                if op == "policy/grant" {
                    if g.len() >= 256 {
                        return Err("limit");
                    }
                    g.insert(key);
                } else {
                    g.remove(&key);
                }
            }
            "policy/file" => {
                let file = d["url"].as_str().filter(|s| s.len() <= 8192).and_then(local_file).ok_or("invalid")?;
                if e.strict { // The backend already holds every request.
                    e.file.replace(Some(file));
                    return Ok(true);
                }
                let (p, tab) = (p.clone(), e.clone());
                e.hold_files(&v, Box::new(move |r| {
                    let held = r.map_err(|_| "host").map(|_| { tab.file.replace(Some(file)); Value::Null });
                    p.reply(id, held);
                })).map_err(|_| "host")?;
                return Ok(false);
            }
            "capture" => {
                let crop = capture_crop(d)?;
                let rx = capture(&e, Some(id), crop.is_some())?;
                let p = p.clone();
                tauri::async_runtime::spawn(async move {
                    let result = async {
                        let raw = next_frame(rx).await?;
                        if !p.pending(id) { return Err("stale"); }
                        tauri::async_runtime::spawn_blocking(move || {
                            let image = super::native_png::model_png(Arc::unwrap_or_clone(raw), crop)?;
                            if image.len() > (native_channel::IMAGE - 128) / 4 * 3 { return Err("capture_size"); }
                            let mut result = png_data(&image)?;
                            if crop.is_some() { result["cropped"] = Value::Bool(true); }
                            Ok(result)
                        }).await.map_err(|_| "host")?
                    }.await;
                    p.reply(id, result); // Cancellation or controller retirement wins over a late encode.
                });
                return Ok(false);
            }
            "sub" => {
                let name = method(d)?.to_owned();
                if !e.subs.borrow().contains(&name) {
                    if e.subs.borrow().len() >= 64 {
                        return Err("limit");
                    }
                    let w = Rc::downgrade(&e);
                    let n = name.clone();
                    v.subscribe(
                        &name,
                        Box::new(move |session, s| {
                            if let Some(e) = w.upgrade().filter(|x| current(x)) {
                                if s.len() > 1 << 20 {
                                    e.peer.kill("overload");
                                    return;
                                }
                                match serde_json::from_str(&s) {
                                    Ok(params) => e.event(&n, params, Some(&session)),
                                    Err(_) => e.peer.kill("protocol"),
                                }
                            }
                        }),
                    )
                    .map_err(|_| "host")?;
                    e.subs.borrow_mut().insert(name);
                }
            }
            "cdp" => {
                let name = method(d)?;
                let mut args = d["params"].clone();
                if !args.is_object() || !allowed_method(name, &args, e.strict) {
                    return Err("denied");
                }
                if name == "Input.dispatchMouseEvent" {
                    for at in ["x", "y"] {
                        args[at] = json!(args[at].as_f64().ok_or("invalid")? * v.shown());
                    }
                }
                if matches!(name, "Input.dispatchKeyEvent" | "Input.dispatchMouseEvent") && (!active(&e) || !v.surface_visible()) {
                    return Err("hidden");
                }
                let session = match d.get("sessionId") {
                    None => None,
                    Some(s) => Some(
                        s.as_str()
                            .filter(|s| !s.is_empty() && s.len() <= 128)
                            .ok_or("invalid")?,
                    ),
                };
                let q = p.clone();
                v.cdp(
                    session,
                    name,
                    &args.to_string(),
                    Box::new(move |r| {
                        if !q.pending(id) { return; }
                        q.reply(
                            id,
                            if current(&e) {
                                r.map_err(|_| "host").and_then(|s| {
                                    if s.len() > 1 << 20 {
                                        Err("limit")
                                    } else {
                                        serde_json::from_str(&s).map_err(|_| "host")
                                    }
                                })
                            } else {
                                Err("stale")
                            },
                        )
                    }),
                )
                .map_err(|_| "host")?;
                return Ok(false);
            }
            _ => return Err("invalid"),
        };
        Ok(true)
    })();
    match result {
        Ok(true) => p.reply(id, Ok(Value::Null)),
        Ok(false) => {}
        Err(err) => p.reply(id, Err(err)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mute_requires_an_explicit_boolean() {
        for b in [true, false] { assert_eq!(mute_payload(&json!({"muted": b})), Ok(b)); }
        for d in [json!({}), json!({"muted": null}), json!({"muted": 1}), json!({"muted": "false"})] {
            assert_eq!(mute_payload(&d), Err("invalid"));
        }
    }
    #[test]
    fn pane_tickets_are_independent_and_expire_on_remount() {
        let mut h = Host::default();
        h.panes.insert("left".into(), ("chat-a".into(), "a1".into()));
        h.panes.insert("right".into(), ("chat-b".into(), "b1".into()));
        assert!(h.mounted("chat-a", Some("left"), Some("a1")));
        assert!(h.mounted("chat-b", None, Some("b1")));
        assert!(!h.mounted("chat-b", Some("left"), Some("b1")));
        assert!(!h.mounted("chat-b", None, Some("a1")));
        assert!(!h.mounted("chat-a", None, None));
        h.panes.remove("left");
        assert!(!h.mounted("chat-a", None, Some("a1")));
        h.panes.insert("left".into(), ("chat-a".into(), "a2".into()));
        assert!(!h.mounted("chat-a", None, Some("a1")));
        assert!(h.mounted("chat-b", Some("right"), Some("b1")));
    }
    #[test]
    fn strict_and_open_modes_separate_navigation_and_resources() {
        let g = HashSet::from([("https://page.test".into(), 0), ("https://child.test".into(), 1)]);
        assert!(policy_allows(true, &g, "https://child.test", 2));
        assert!(policy_allows(true, &g, "https://child.test", 1));
        assert!(!policy_allows(true, &g, "https://child.test", 0));
        for scope in [0, 1, 2] {
            assert!(!policy_allows(true, &g, "http://127.0.0.1", scope));
            assert!(policy_allows(false, &g, "http://127.0.0.1", scope));
        }
    }
    #[test]
    fn malformed_crop_payload_never_requests_a_full_frame() {
        assert!(matches!(capture_crop(&json!({})), Ok(None)));
        let fields = json!({"x":0, "y":1, "width":5, "height":6, "viewportWidth":8, "viewportHeight":9});
        assert!(matches!(capture_crop(&json!({"crop":fields})), Ok(Some(_))));
        for malformed in [json!({"clip":fields}), json!({"crop":null}), json!({"crop":[0,1,5,6,8,9]}), json!({"crop":{}}),
            json!({"crop":fields, "extra":true}), json!({"crop":{ "x":0.5, "y":0, "width":5, "height":5, "viewportWidth":5, "viewportHeight":5 }})] {
            assert!(matches!(capture_crop(&malformed), Err("invalid")));
        }
    }

    #[test]
    fn capture_stream_is_rewound_base64_without_a_trailing_nul() {
        unsafe {
            use windows::Win32::UI::Shell::SHCreateMemStream;
            let stream = SHCreateMemStream(Some(b"\x89PNG")).unwrap();
            assert_eq!(png_data(&png_bytes(stream).unwrap()), Ok(json!({"data":"iVBORw=="})));
            assert_eq!(png_bytes(SHCreateMemStream(None).unwrap()), Err("host"));
        }
    }
    #[test]
    fn binding_keys_never_form_paths() {
        assert!(hex(&"f".repeat(64), 64));
        assert!(!hex(&"/".repeat(64), 64));
        assert!(!hex(&"A".repeat(64), 64));
        assert!(sid("abc-123_z"));
        assert!(!sid("../test"));
        assert!(!safe_int(1 << 53));
    }
    #[test]
    fn grants_only_compare_canonical_http_origins() {
        assert_eq!(
            origin("https://example.test/a").as_deref(),
            Some("https://example.test")
        );
        assert!(origin("file:///item").is_none());
        assert!(origin("https://user@example.test").is_none());
        assert_ne!(
            origin("http://example.test:123/a"),
            origin("http://example.test/a")
        );
    }
    #[test]
    fn only_a_frame_is_written_in_its_page() {
        assert!(written("about:blank", false) && written("about:blank", true) && written("about:srcdoc", true));
        for url in ["about:srcdoc", "data:text/html,x", "blob:null/x"] { assert!(written(url, true) && !written(url, false), "{url}"); }
        for url in ["about:srcdoc?x", "about:srcdoc/", "about:config", "ABOUT:SRCDOC", "blob:http://a.test/x", "blob:nullx/x", "blob:file:///x", "blob:data:text/html,x", "file:///C:/a.html", "javascript:1", ""] {
            assert!(!written(url, true), "{url}");
        }
    }
    #[test]
    fn a_blob_is_framed_only_where_its_maker_is_allowed() {
        let grants = HashSet::from([("https://a.test".into(), 1)]);
        for (url, strict, expected) in [
            ("blob:https://a.test/x", true, true), ("blob:https://b.test/x", true, false), ("blob:http://a.test/x", true, false), ("blob:https://a.test:8443/x", true, false),
            ("blob:https://b.test/x", false, true), ("https://b.test/x", true, true), // Held by the backend, which asks.
            ("blob:file:///C:/a.html", false, false), ("blob:file://server/x", false, false), ("blob:blob:https://a.test/x", false, false), ("blob:data:text/html,x", false, false),
            ("blob:https://u:p@a.test/x", false, false), ("blob:", false, false), ("filesystem:https://a.test/x", false, false),
        ] { assert_eq!(frame_allows(url, strict, &grants, origin), expected, "{url} {strict}"); }
    }
    #[test]
    fn a_file_is_on_a_drive_and_never_leads_to_a_share() {
        for (url, path) in [
            ("file:///C:/dossier/ma%20page%20%C3%A9%20%231%20100%25.html?a=1#b", r"C:\dossier\ma page é #1 100%.html"),
            ("file://localhost/C:/a.html", r"C:\a.html"), ("file:///C:/../..//serveur/x", r"C:\serveur\x"),
            ("file:///Z:/", r"Z:\"), ("file:///C:/a.lnk.html", r"C:\a.lnk.html"), ("file:///C:/a%zz.html", r"C:\a%zz.html"),
        ] { assert_eq!(local_file(url), Some(path.into()), "{url}"); }
        for url in [
            "file://serveur/partage/x", "file:////serveur/partage/x", "file://///serveur/x", r"file:\\\\serveur\x", "file://localhost//serveur/x", "file://127.0.0.1/c$/x",
            "file:///%5C%5Cserveur/x", "file:///C:/%5C%5Cserveur/x", "file:///C:/a%2Fb", "file://./pipe/x", "file:///%3F/C:/x", "file://%3F/C:/x", "file:///pipe/x", "file:///",
            "file:///C:/a.lnk", "file:///C:/a.LnK?x#y", "file:///C:/a.%6Cnk", "file:///C:/a%2Elnk", "file:///C:/a.lnk.", "file:///C:/a.lnk%20", "file:///C:/a.lnk::$DATA",
            "file:///C:/a.html:b.lnk", "file:///C:/a.html%3Ab.lnk", "file:///C:/a.html:b.lnk:$DATA", "file:///C:/a.html:b", "file:///C:/a.lnk%00", "file:///C:/a.lnk/", "http://127.0.0.1/C:/x", "about:blank", "",
        ] { assert_eq!(local_file(url), None, "{url}"); }
    }
    #[test]
    fn static_cdp_surface_excludes_cross_target_calls() {
        for name in [
            "Target.attachToTarget",
            "Target.getTargets",
            "Browser.close",
            "Browser.setDownloadBehavior",
            "Emulation.setDeviceMetricsOverride",
            "Page.startScreencast",
            "Page.captureScreenshot",
        ] {
            assert!(!allowed_method(name, &json!({}), false), "{name}")
        }
        assert!(!allowed_method(
            "Target.getTargetInfo",
            &json!({"targetId":"x"}),
            false
        ));
        for (on, held, strict, expected) in [(true, true, true, true), (true, false, true, false), (false, true, true, false), (true, false, false, true), (false, false, false, true), (true, true, false, false)] {
            let args = json!({"autoAttach":on,"flatten":true,"waitForDebuggerOnStart":held});
            assert_eq!(allowed_method("Target.setAutoAttach", &args, strict), expected, "{args} {strict}");
        }
        assert!(allowed_method("DOMSnapshot.captureSnapshot", &json!({}), true));
    }
}
