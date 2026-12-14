//! Cache maintenance is a local, foreground Studio action. The WebView never
//! supplies a directory, executable, command line or environment variable.
use super::{
    storage_scan::{cache_dir, scan, Report},
    updates, Desktop,
};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::Ordering,
};
use tauri::{Manager, WebviewWindow};
use windows::Win32::{
    Foundation::{HANDLE, WAIT_OBJECT_0},
    Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_DELETE_ON_CLOSE,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
    },
    System::Threading::WaitForSingleObject,
};

const BUSY: &str = "storage_busy";
const FAILED: &str = "storage_failed";
const UNSAFE: &str = "storage_unsafe";
const MISSING: &str = "storage_unavailable";
// uv.exe from the SHA256-verified 0.8.22 uv-x86_64-pc-windows-msvc.zip.
const UV_SHA256: &str = "d8d1494355d68435959cd297cecb0fa02a44c7ad60acad02eb82135dbbd4fa64";

fn owner(window: &WebviewWindow, state: &Desktop) -> Result<(), String> {
    if window.label() != "main"
        || !window
            .url()
            .is_ok_and(|url| super::is_studio_url(&url, state.port))
    {
        return Err(MISSING.into());
    }
    Ok(())
}

#[tauri::command]
pub async fn desktop_storage_scan(
    window: WebviewWindow,
    app: tauri::AppHandle,
) -> Result<Report, String> {
    let state = app.state::<Desktop>();
    owner(&window, &state)?;
    let root = state.root.clone();
    tauri::async_runtime::spawn_blocking(move || scan(&root))
        .await
        .map_err(|_| FAILED)?
}

// Pin each ancestor against replacement. Never follow a junction, including
// one substituted for the engine, executable directory, or cache itself.
fn pin(path: &Path, dir: bool) -> Result<File, String> {
    let file = OpenOptions::new()
        .read(true)
        // uv opens its lock for writing before taking its OS lock. Only the
        // executable needs deny-write; still deny replacement on all pins.
        .share_mode(
            FILE_SHARE_READ.0
                | if dir || path.ends_with(".lock") {
                    FILE_SHARE_WRITE.0
                } else {
                    0
                },
        )
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0 | FILE_FLAG_BACKUP_SEMANTICS.0)
        .open(path)
        .map_err(|_| UNSAFE)?;
    let meta = file.metadata().map_err(|_| UNSAFE)?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 || meta.is_dir() != dir {
        return Err(UNSAFE.into());
    }
    Ok(file)
}

fn uv(engine: &Path) -> Result<(PathBuf, File, File, File), String> {
    let base = engine.join("uv");
    let parent = pin(&base, true).map_err(|_| MISSING)?;
    for entry in fs::read_dir(&base).map_err(|_| MISSING)? {
        let entry = entry.map_err(|_| MISSING)?;
        if !entry.file_name().to_string_lossy().starts_with("0.8.22-") {
            continue;
        }
        let dir = pin(&entry.path(), true)?;
        let exe = entry.path().join("uv.exe");
        let mut file = pin(&exe, false)?;
        let mut digest = Sha256::new();
        std::io::copy(&mut file, &mut digest).map_err(|_| MISSING)?;
        if format!("{:x}", digest.finalize()) == UV_SHA256 {
            return Ok((exe, parent, dir, file));
        }
    }
    Err(MISSING.into())
}

fn validate(report: &Report, revision: &str, packages: &[String], all: bool) -> Result<(), String> {
    if report.revision != revision {
        return Err("storage_changed".into());
    }
    // uv treats an empty list as 'clear everything'. Do not filter or silently
    // drop stale/unknown names: reject the entire request instead.
    if all != packages.is_empty()
        || (all && (!report.can_clean_all || report.logical == 0))
        || packages.len() > report.packages.len()
    {
        return Err(UNSAFE.into());
    }
    for (i, name) in packages.iter().enumerate() {
        if name.is_empty()
            || name.starts_with('-')
            || !name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            || packages[..i].contains(name)
            || !report.packages.iter().any(|p| p.name == *name)
        {
            return Err(UNSAFE.into());
        }
    }
    Ok(())
}

// Only a single successful status document admits cleanup. Drain stdout even
// while waiting, and discard diagnostics instead of blocking on a full pipe.
pub(super) fn probe(mut command: Command, timeout_ms: u32) -> Result<serde_json::Value, String> {
    use std::{io::Read, sync::mpsc, time::Duration};
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| BUSY)?;
    let stdout = child.stdout.take().ok_or(BUSY)?;
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if stdout.take(65537).read_to_end(&mut bytes).is_ok() && bytes.len() <= 65536 {
            let _ = send.send(bytes);
        }
    });
    wait(&mut child, timeout_ms, BUSY)?;
    let bytes = receive
        .recv_timeout(Duration::from_secs(1))
        .map_err(|_| BUSY)?;
    serde_json::from_slice(&bytes).map_err(|_| BUSY.into())
}

fn wait(child: &mut std::process::Child, timeout_ms: u32, failure: &str) -> Result<(), String> {
    if unsafe { WaitForSingleObject(HANDLE(child.as_raw_handle()), timeout_ms) } != WAIT_OBJECT_0 {
        if child.kill().is_ok() {
            let _ = child.wait();
        }
        return Err(failure.into());
    }
    if !child.wait().is_ok_and(|s| s.success()) {
        return Err(failure.into());
    }
    Ok(())
}

fn clean(
    root: &Path,
    revision: &str,
    packages: &[String],
    all: bool,
    check_idle: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let engine = root.join("engine");
    let _root = pin(root, true)?;
    let _engine = pin(&engine, true)?;
    // Delete-on-close also releases admission after a panic or shell crash.
    let _gate = OpenOptions::new()
        .write(true)
        .create_new(true)
        .custom_flags(FILE_FLAG_DELETE_ON_CLOSE.0)
        .open(engine.join("storage.lock"))
        .map_err(|_| BUSY)?;
    check_idle()?;
    for lock in [engine.join("install.lock"), root.join("desktop-setup.lock")] {
        if lock.try_exists().map_err(|_| BUSY)? {
            return Err(BUSY.into());
        }
    }
    let (exe, _parent, _dir, _file) = uv(&engine)?;
    let cache = cache_dir(root);
    let _cache = pin(&engine.join("cache"), true)?;
    let bucket = pin(&cache, true)?;
    let lock = pin(&cache.join(".lock"), false).map_err(|_| BUSY)?;
    lock.try_lock().map_err(|_| BUSY)?;
    let report = scan(root)?;
    validate(&report, revision, packages, all)?;
    // Only the pinned tool knows how to update every index and archive.
    // Relinquish our preflight lock to its own exclusive lock, never --force.
    let mut command = Command::new(exe);
    command
        .current_dir(&engine)
        .env_clear()
        .args(["--no-config", "--offline", "--cache-dir"])
        .arg(&cache)
        .args(["cache", "clean"])
        .args(packages)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x08000000);
    drop(lock);
    drop(bucket);
    let mut child = command.spawn().map_err(|_| FAILED)?;
    // uv can otherwise wait indefinitely on a concurrent external process.
    wait(&mut child, 180_000, FAILED)
}

#[tauri::command]
pub async fn desktop_storage_clean(
    window: WebviewWindow,
    app: tauri::AppHandle,
    revision: String,
    packages: Vec<String>,
    all: bool,
) -> Result<(), String> {
    let state = app.state::<Desktop>();
    owner(&window, &state)?;
    let updates = app.state::<updates::Updates>();
    let _operation = updates::begin(&updates)?;
    if state.starting.load(Ordering::SeqCst) {
        return Err("setup_busy".into());
    }
    let root = state.root.clone();
    let resources = state.resources.clone();
    let version = app.package_info().version.to_string();
    let options = serde_json::json!({"action":"status","dataRoot":root,"resourceDir":resources,"port":state.port,"storage":true});
    tauri::async_runtime::spawn_blocking(move || {
        clean(&root, &revision, &packages, all, || {
            let status = super::run_desktop_control(&resources, &options).map_err(|_| BUSY)?;
            if !super::is_verified_current_backend(&status, &version) || status["managed"] != true {
                return Err(BUSY.into());
            }
            if status["activeRuns"] != 0 {
                return Err("agents_running".into());
            }
            Ok(())
        })
    })
    .await
    .map_err(|_| FAILED)?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "studio-uv-{}-{:?}-{}",
            std::process::id(),
            std::thread::current().id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let cache = root.join("engine/cache/uv");
        for (name, id) in [
            ("samplea", "aaaaaaaaaaaaaaaaaaaaa"),
            ("sampleb", "bbbbbbbbbbbbbbbbbbbbb"),
        ] {
            let wheel = cache.join("wheels-v5/pypi").join(name);
            let archive = cache.join("archive-v0").join(id);
            fs::create_dir_all(&wheel).unwrap();
            fs::create_dir_all(archive.join(format!("{name}-1.0.dist-info"))).unwrap();
            fs::write(archive.join(format!("{name}.py")), [1u8; 8192]).unwrap();
            fs::write(
                wheel.join(format!("{name}-1.0-py3-none-any")),
                format!("archive-v0/{id}"),
            )
            .unwrap();
        }
        fs::write(
            cache.join("CACHEDIR.TAG"),
            "Signature: 8a477f597d28d172789f06886806bc55\n",
        )
        .unwrap();
        fs::write(cache.join(".gitignore"), "*").unwrap();
        fs::create_dir(cache.join("sdists-v9")).unwrap();
        for name in [".git", ".gitignore"] {
            fs::write(cache.join("sdists-v9").join(name), "").unwrap();
        }
        fs::write(cache.join(".lock"), "").unwrap();
        root
    }

    #[test]
    fn preflight_discards_noisy_stderr_and_bounds_hangs() {
        let script = |body: &str| {
            let mut command = Command::new("powershell.exe");
            command.args(["-NoProfile", "-NonInteractive", "-Command", body]);
            command.creation_flags(0x08000000);
            command
        };
        let status = probe(
            script(r#"[Console]::Error.Write('x' * 204800); [Console]::Write('{"activeRuns":0}')"#),
            10000,
        )
        .unwrap();
        assert_eq!(status["activeRuns"], 0);
        let start = std::time::Instant::now();
        assert_eq!(
            probe(script("Start-Sleep -Seconds 30"), 300).unwrap_err(),
            BUSY
        );
        assert!(start.elapsed().as_secs() < 5);
    }

    #[test]
    fn refuse_unknown_empty_duplicate_and_stale_requests() {
        let root = fixture();
        let report = scan(&root).unwrap();
        let rev = &report.revision;
        let one = vec!["samplea".to_owned()];
        validate(&report, rev, &one, false).unwrap();
        for names in [
            vec![],
            vec!["--force".into()],
            vec!["../data".into()],
            vec!["unknown".into()],
            vec!["sampleb".into(), "sampleb".into()],
        ] {
            assert_eq!(validate(&report, rev, &names, false).unwrap_err(), UNSAFE);
        }
        assert_eq!(validate(&report, rev, &one, true).unwrap_err(), UNSAFE);
        assert_eq!(
            validate(&report, "old", &one, false).unwrap_err(),
            "storage_changed"
        );
        let gate = root.join("engine/storage.lock");
        assert_eq!(
            clean(&root, rev, &one, false, || {
                assert!(gate.exists());
                assert_eq!(
                    clean(&root, rev, &one, false, || panic!()).unwrap_err(),
                    BUSY
                );
                Err("agents_running".into())
            })
            .unwrap_err(),
            "agents_running"
        );
        assert!(!gate.exists());
        let fake = root.join("engine/uv/0.8.22-test");
        fs::create_dir_all(&fake).unwrap();
        fs::write(fake.join("uv.exe"), "not uv").unwrap();
        assert_eq!(
            clean(&root, rev, &one, false, || Ok(())).unwrap_err(),
            MISSING
        );
        assert_eq!(scan(&root).unwrap().revision, *rev);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    #[ignore = "requires STUDIO_TEST_UV pointing to official Windows uv 0.8.22"]
    fn official_uv_cleans_only_confirmed_fixture_entries() {
        let root = fixture();
        let dir = root.join("engine/uv/0.8.22-test");
        fs::create_dir_all(&dir).unwrap();
        fs::copy(
            std::env::var_os("STUDIO_TEST_UV").unwrap(),
            dir.join("uv.exe"),
        )
        .unwrap();
        let cache = root.join("engine/cache/uv");
        let a = cache.join("archive-v0/aaaaaaaaaaaaaaaaaaaaa/samplea.py");
        let b = cache.join("archive-v0/bbbbbbbbbbbbbbbbbbbbb/sampleb.py");
        let alias = root.join("installed.py");
        fs::hard_link(&a, &alias).unwrap();
        let protected = [
            "data/sessions/mock.jsonl",
            "data/attachments/sample",
            "data/settings.json",
            "project/test.py",
            "engine/cache/npm/item",
            ".local/kernel-venv/env/python.exe",
        ];
        for path in protected {
            let p = root.join(path);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, "safe").unwrap();
        }
        let rev = scan(&root).unwrap().revision;
        let one = vec!["samplea".into()];
        let lock = File::open(cache.join(".lock")).unwrap();
        lock.try_lock_shared().unwrap();
        assert_eq!(
            clean(&root, &rev, &one, false, || Ok(())).unwrap_err(),
            BUSY
        );
        drop(lock);
        fs::write(&b, [1u8; 16384]).unwrap();
        assert_eq!(
            clean(&root, &rev, &one, false, || Ok(())).unwrap_err(),
            "storage_changed"
        );
        assert!(a.exists() && b.exists());
        clean(
            &root,
            &scan(&root).unwrap().revision,
            &one,
            false,
            || Ok(()),
        )
        .unwrap();
        assert!(!a.exists() && b.exists());
        let last = scan(&root).unwrap();
        assert_eq!(last.packages.len(), 1);
        clean(&root, &last.revision, &[], true, || Ok(())).unwrap();
        assert!(!b.exists());
        assert_eq!(scan(&root).unwrap().logical, 0);
        assert_eq!(fs::read(alias).unwrap(), [1u8; 8192]);
        for path in protected {
            assert_eq!(fs::read_to_string(root.join(path)).unwrap(), "safe");
        }
        fs::remove_dir_all(&root).unwrap();
    }
}
