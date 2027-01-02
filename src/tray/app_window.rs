//! An App in a window of its own: the web app's `/apps/{id}` page.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

const LABEL_PREFIX: &str = "app-";

/// Open the App's window, or bring it forward.
///
/// `machine_base` is the paired machine the asking window shows. A webview has
/// its own sessionStorage, so the new one is told where its Grove is.
#[tauri::command]
pub async fn app_open(
    app: AppHandle,
    id: String,
    name: String,
    machine_base: Option<String>,
) -> Result<(), String> {
    if !crate::apps::is_id(&id) {
        return Err("Not an app".into());
    }
    let label = format!("{LABEL_PREFIX}{id}");
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.set_title(&name);
        let _ = window.unminimize();
        window.show().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    let port = crate::cli::gui::gui_port().ok_or("GUI port is not initialized")?;
    let protocol = std::env::var("GROVE_PROTOCOL").unwrap_or_else(|_| "http".to_string());
    let url = url::Url::parse(&format!("{protocol}://localhost:{port}/apps/{id}"))
        .map_err(|e| e.to_string())?;
    let mut builder = WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url))
        .title(&name)
        .inner_size(960.0, 720.0)
        .min_inner_size(320.0, 320.0)
        .center()
        .disable_drag_drop_handler();
    if let Some(base) = machine_base {
        let base = serde_json::to_string(&base).map_err(|e| e.to_string())?;
        builder = builder.initialization_script(format!(
            "try {{ sessionStorage.setItem('grove:machine-api-base', {base}); }} catch {{}}"
        ));
    }
    let window = builder.build().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    crate::cli::gui::allow_microphone(&window);
    drop(window);
    Ok(())
}

/// `grove://apps/{id}` from outside Grove.
pub fn open_link(app: &AppHandle, id: &str) {
    let name = (!crate::cli::gui::is_remote_mode())
        .then(|| crate::apps::store::get(id).ok().flatten())
        .flatten()
        .map_or_else(|| "App".to_string(), |found| found.name);
    let (app, id) = (app.clone(), id.to_string());
    tauri::async_runtime::spawn(async move {
        if let Err(error) = app_open(app, id, name, None).await {
            eprintln!("[DeepLink] Open app failed: {error}");
        }
    });
}
