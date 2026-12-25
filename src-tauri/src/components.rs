use std::process::{Command, Stdio};
use tauri::{Manager, WebviewWindow};

// The engine of the agents comes with the application and prepares its own Python. This bridge only
// tells what is there and what is missing: it changes nothing and starts nothing.
pub fn is_component_action_allowed(action: &str) -> bool {
    matches!(action, "status" | "diagnose")
}

// Async (thread-pool) on purpose: opening/focusing settings from inside
// the Studio WebView IPC callback must not run re-entrantly on the WebView2 thread.
// Single window: recovery flag maps to the same main shell, never a second window.
// Opening settings never touches the server, so agents keep running.
#[tauri::command]
pub async fn desktop_components_open(
    window: WebviewWindow,
    app: tauri::AppHandle,
    _recovery: Option<bool>,
) -> Result<(), String> {
    super::update_window_only(&window, &app)?;
    super::show_settings(&app)?;
    Ok(())
}

#[tauri::command]
pub async fn desktop_components(
    window: WebviewWindow,
    app: tauri::AppHandle,
    action: String,
) -> Result<serde_json::Value, String> {
    // Only the bundled launcher or the main WebView at its exact owned loopback
    // origin may use this bridge. LAN, browsers and other ports are denied.
    super::update_window_only(&window, &app)?;
    if !is_component_action_allowed(&action) {
        return Err("action_invalid".into());
    }
    let (resources, options) = {
        let desktop = app.state::<super::Desktop>();
        let options = serde_json::json!({
            "action": action,
            "dataRoot": desktop.root,
            "resourceDir": desktop.resources,
            "port": desktop.port,
        });
        (desktop.resources.clone(), options)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut command = Command::new(resources.join("node.exe"));
        command
            .arg(resources.join("studio/scripts/desktop-components.mjs"))
            .arg(options.to_string())
            .current_dir(&resources)
            .stdin(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let output = command.output().map_err(|_| "preparation_failed".to_owned())?;
        serde_json::from_slice(&output.stdout).map_err(|_| "preparation_failed".to_owned())
    })
    .await
    .map_err(|_| "preparation_failed".to_owned())
    .and_then(|result| result)
}
