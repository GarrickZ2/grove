//! GUI desktop application using Tauri
//!
//! This module provides the `grove gui` command which launches a native
//! desktop window using Tauri, sharing the same frontend as `grove web`.

use crate::api;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const DAEMON_ENV: &str = "GROVE_GUI_DAEMON";
/// Set for a background process whose `grove gui` command was typed in a
/// terminal: it already has that shell's PATH.
const FROM_TERMINAL_ENV: &str = "GROVE_GUI_FROM_TERMINAL";

/// Whether this start came from a terminal, whose environment the process inherits.
fn started_from_terminal() -> bool {
    use std::io::IsTerminal;
    std::env::var(FROM_TERMINAL_ENV).as_deref() == Ok("1") || std::io::stdin().is_terminal()
}

/// Tauri sets the small window icon, but its Windows runtime leaves the large
/// taskbar icon unset. Use the icon resource embedded by tauri-build for it.
#[cfg(target_os = "windows")]
fn set_windows_taskbar_icon(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        LoadImageW, SendMessageW, ICON_BIG, IMAGE_ICON, LR_DEFAULTSIZE, LR_SHARED, WM_SETICON,
    };

    let hwnd = window.hwnd()?.0;
    // SAFETY: called during Tauri setup with a live main-window handle. The
    // executable module and LR_SHARED's icon live for the process lifetime;
    // the shared icon must not be destroyed. Resource 32512 is set by tauri-build.
    unsafe {
        let module = GetModuleHandleW(std::ptr::null());
        if module.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        let icon = LoadImageW(
            module,
            32512 as *const u16,
            IMAGE_ICON,
            0,
            0,
            LR_DEFAULTSIZE | LR_SHARED,
        );
        if icon.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, icon as isize);
    }
    Ok(())
}

pub static TAURI_APP: once_cell::sync::OnceCell<tauri::AppHandle> =
    once_cell::sync::OnceCell::new();
static GUI_PORT: once_cell::sync::OnceCell<u16> = once_cell::sync::OnceCell::new();

/// The local server port secondary windows load their pages from.
pub(crate) fn gui_port() -> Option<u16> {
    GUI_PORT.get().copied()
}

/// Whether this GUI window attached to a REMOTE backend (`--remote-url`).
/// Surfaces the "who renders notifications" decision to the frontend engine:
/// a remote backend's OS notifications pop on the server machine where the
/// user isn't, so this window renders them locally instead.
static REMOTE_MODE: AtomicBool = AtomicBool::new(false);

pub fn is_remote_mode() -> bool {
    REMOTE_MODE.load(Ordering::Relaxed)
}

/// Tauri command: does this window talk to a remote backend?
#[tauri::command]
pub fn is_remote_mode_command() -> bool {
    is_remote_mode()
}

/// Tauri command: render a desktop banner through the same machinery the
/// in-process renderer uses. Pure capability primitive — the frontend
/// notification engine owns filtering, composition, and policy. Banner
/// click-through resolves against `get_active_base_url()`, which points at
/// the local proxy in remote mode, so Approve/Deny reach the remote backend.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn notify_banner(
    title: String,
    body: String,
    project_id: String,
    task_id: String,
    chat_id: Option<String>,
    is_permission: bool,
    approve_opt: Option<String>,
    deny_opt: Option<String>,
    machine_id: Option<String>,
) {
    crate::hooks::send_banner(
        &title,
        &body,
        &project_id,
        &task_id,
        chat_id.as_deref(),
        is_permission,
        approve_opt.as_deref(),
        deny_opt.as_deref(),
        machine_id.as_deref(),
    );
}

/// Tauri command: play a system sound by name (macOS sound library).
#[tauri::command]
pub fn play_sound(sound: String) {
    crate::hooks::play_sound(&sound);
}

/// Native actions and the tray use the main window's revocable authorization.
#[tauri::command]
pub fn set_remote_auth(app: tauri::AppHandle, authorization: Option<api::RemoteAuthorization>) {
    use tauri::Emitter;
    api::set_proxy_remote_auth(authorization);
    // Notify without broadcasting the credential in the event payload.
    let _ = app.emit("grove-remote-auth-changed", ());
}

/// Browser sessionStorage is isolated per webview.
#[tauri::command]
pub fn get_remote_auth() -> Option<api::RemoteAuthorization> {
    if !is_remote_mode() {
        return None;
    }
    api::proxy_remote_auth()
}

/// Apply the effective backend config to the native menubar tray. Remote GUI
/// creates the native surface during setup, then calls this after config load
/// so a remotely-disabled tray can be hidden again.
#[tauri::command]
pub fn configure_desktop_tray(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let port = GUI_PORT
        .get()
        .copied()
        .ok_or_else(|| "GUI port is not initialized".to_string())?;
    crate::tray::set_enabled(&app, port, enabled).map_err(|e| e.to_string())?;
    eprintln!(
        "[Grove] menubar tray configured from {} config (enabled={})",
        if is_remote_mode() { "remote" } else { "local" },
        enabled
    );
    Ok(())
}

/// Open an http(s) URL in the OS default browser.
///
/// Tauri 2's `plugin:shell|open` requires a scope validator that is
/// awkward to wire through capability files, so we ship a tiny custom
/// command that shells out to the platform opener directly. Only
/// http/https URLs are accepted.
/// Toggle the WebView devtools window for the main window.
///
/// Available because Tauri is built with the `devtools` feature, so this
/// works in both debug and release builds. The frontend binds a global
/// shortcut (Cmd/Ctrl+Shift+I, F12) that calls this command.
#[tauri::command]
fn toggle_devtools(window: tauri::WebviewWindow) {
    if window.is_devtools_open() {
        window.close_devtools();
    } else {
        window.open_devtools();
    }
}

#[tauri::command]
fn toggle_main_window_visibility(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;

    #[cfg(target_os = "macos")]
    if macos_app_is_hidden() {
        macos_unhide_app();
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        macos_activate_app();
        return Ok(());
    }

    if window.is_visible().map_err(|e| e.to_string())? {
        #[cfg(target_os = "macos")]
        {
            if !macos_app_is_active() {
                window.show().map_err(|e| e.to_string())?;
                window.set_focus().map_err(|e| e.to_string())?;
                macos_activate_app();
                return Ok(());
            }

            if window.is_fullscreen().map_err(|e| e.to_string())? {
                macos_hide_app();
                return Ok(());
            }
        }
        window.hide().map_err(|e| e.to_string())?;
    } else {
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        macos_activate_app();
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn macos_shared_app() -> Option<*mut objc2::runtime::AnyObject> {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject};
    unsafe {
        let cls = AnyClass::get("NSApplication")?;
        let app: *mut AnyObject = msg_send![cls, sharedApplication];
        (!app.is_null()).then_some(app)
    }
}

#[cfg(target_os = "macos")]
fn macos_app_is_hidden() -> bool {
    use objc2::msg_send;
    use objc2::rc::autoreleasepool;
    use objc2::runtime::Bool;
    autoreleasepool(|_| {
        let Some(app) = macos_shared_app() else {
            return false;
        };
        unsafe {
            let hidden: Bool = msg_send![app, isHidden];
            hidden.as_bool()
        }
    })
}

#[cfg(target_os = "macos")]
fn macos_app_is_active() -> bool {
    use objc2::msg_send;
    use objc2::rc::autoreleasepool;
    use objc2::runtime::Bool;
    autoreleasepool(|_| {
        let Some(app) = macos_shared_app() else {
            return false;
        };
        unsafe {
            let active: Bool = msg_send![app, isActive];
            active.as_bool()
        }
    })
}

#[cfg(target_os = "macos")]
fn macos_activate_app() {
    use objc2::msg_send;
    use objc2::rc::autoreleasepool;
    use objc2::runtime::Bool;
    autoreleasepool(|_| {
        if let Some(app) = macos_shared_app() {
            unsafe {
                let _: () = msg_send![app, activateIgnoringOtherApps: Bool::YES];
            }
        }
    });
}

#[cfg(target_os = "macos")]
fn macos_hide_app() {
    use objc2::msg_send;
    use objc2::rc::autoreleasepool;
    use objc2::runtime::AnyObject;
    autoreleasepool(|_| {
        if let Some(app) = macos_shared_app() {
            unsafe {
                let nil: *mut AnyObject = std::ptr::null_mut();
                let _: () = msg_send![app, hide: nil];
            }
        }
    });
}

#[cfg(target_os = "macos")]
fn macos_unhide_app() {
    use objc2::msg_send;
    use objc2::rc::autoreleasepool;
    use objc2::runtime::AnyObject;
    autoreleasepool(|_| {
        if let Some(app) = macos_shared_app() {
            unsafe {
                let nil: *mut AnyObject = std::ptr::null_mut();
                let _: () = msg_send![app, unhide: nil];
            }
        }
    });
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(format!("refused non-http(s) url: {url}"));
    }
    // Windows must not go through `cmd /C start`: `&` in a URL ends the command
    // there, so a link could run anything. ShellExecute takes it as one value.
    #[cfg(target_os = "windows")]
    return open::that_detached(&url).map_err(|e| e.to_string());

    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "macos")]
        let program = "open";
        #[cfg(not(target_os = "macos"))]
        let program = "xdg-open";

        std::process::Command::new(program)
            .arg(&url)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

/// Resolve a task-owned file for a native OS drag operation.
///
/// This command is only registered by the Desktop app. The returned path has
/// passed the same project/task containment checks as `/files/raw`; the web
/// frontend never gets a way to supply an arbitrary local path.
#[tauri::command]
fn resolve_external_drag_path(
    project_id: String,
    task_id: String,
    path: String,
) -> Result<String, String> {
    crate::api::handlers::files::resolve_local_file(
        &project_id,
        crate::api::handlers::files::FileRoot::Task(task_id),
        &path,
    )
    .map(|path| path.to_string_lossy().into_owned())
    .map_err(|(_, body)| body.0.error)
}

/// Show a native "Save As" dialog, download the given http(s) URL, and
/// write its bytes to the chosen path.
///
/// Returns `Ok(Some(path))` on success, `Ok(None)` if the user cancelled
/// the dialog, or `Err(msg)` on failure. Only http/https is accepted.
#[tauri::command]
async fn download_file_dialog(
    url: String,
    suggested_name: String,
) -> Result<Option<String>, String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(format!("refused non-http(s) url: {url}"));
    }

    let handle = rfd::AsyncFileDialog::new()
        .set_file_name(&suggested_name)
        .save_file()
        .await;
    let Some(file) = handle else {
        return Ok(None);
    };
    let path = file.path().to_path_buf();

    let url_for_blocking = url;
    let path_for_blocking = path.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let resp = ureq::get(&url_for_blocking)
            .call()
            .map_err(|e| e.to_string())?;
        let mut reader = resp.into_reader();
        let mut out = std::fs::File::create(&path_for_blocking).map_err(|e| e.to_string())?;
        std::io::copy(&mut reader, &mut out).map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(Some(path.display().to_string()))
}

/// Show a native "Save As" dialog and write the given bytes to the chosen
/// path. Used for blob-backed downloads (e.g. Sketch PNG export) where the
/// data lives in the webview and cannot be re-fetched by the main process.
///
/// Returns `Ok(Some(path))` on success, `Ok(None)` if the user cancelled.
#[tauri::command]
async fn save_bytes_dialog(
    bytes: Vec<u8>,
    suggested_name: String,
) -> Result<Option<String>, String> {
    let handle = rfd::AsyncFileDialog::new()
        .set_file_name(&suggested_name)
        .save_file()
        .await;
    let Some(file) = handle else {
        return Ok(None);
    };
    let path = file.path().to_path_buf();
    let path_for_blocking = path.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        std::fs::write(&path_for_blocking, &bytes).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Some(path.display().to_string()))
}

/// Try to daemonize the GUI process so the terminal is released immediately.
///
/// Returns `true` if the current process is the **parent** that spawned a
/// background child — the caller should exit.  Returns `false` if we are
/// already the daemon child (or daemonize is not applicable) — proceed with
/// the normal GUI startup.
pub fn try_daemonize(port: u16, remote_url: Option<&str>) -> bool {
    // Already the daemon child — run the GUI
    if std::env::var(DAEMON_ENV).as_deref() == Ok("1") {
        return false;
    }

    // Opened as an app (`open Grove.app --args gui …`): a re-exec would be a
    // second process the system does not know as the app.
    if crate::update::app::current_bundle().is_some() && !started_from_terminal() {
        return false;
    }

    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(_) => return false, // cannot determine exe path, run in foreground
    };

    // Remote clients must not touch the local backend's directory or log.
    let log_path = remote_url.is_none().then(|| {
        dirs::home_dir()
            .map(|h| h.join(".grove").join("gui.log"))
            .unwrap_or_else(|| std::path::PathBuf::from("/tmp/grove-gui.log"))
    });

    let (stdout, stderr) = if let Some(log_path) = &log_path {
        let log_file = match std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(log_path)
        {
            Ok(f) => f,
            Err(_) => return false, // can't open log, run in foreground
        };
        let stderr_file = match log_file.try_clone() {
            Ok(f) => f,
            Err(_) => match std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(log_path)
            {
                Ok(f) => f,
                Err(_) => return false, // can't open stderr log, run in foreground
            },
        };
        (
            std::process::Stdio::from(log_file),
            std::process::Stdio::from(stderr_file),
        )
    } else {
        (std::process::Stdio::null(), std::process::Stdio::null())
    };

    let mut cmd = std::process::Command::new(&exe);
    let mut args = vec!["gui".to_string(), "--port".to_string(), port.to_string()];
    if let Some(url) = remote_url {
        args.push("--remote-url".to_string());
        args.push(url.to_string());
    }
    cmd.args(&args)
        .env(DAEMON_ENV, "1")
        .env(
            FROM_TERMINAL_ENV,
            if started_from_terminal() { "1" } else { "0" },
        )
        .stdin(std::process::Stdio::null())
        .stdout(stdout)
        .stderr(stderr);

    // The child must survive the terminal closing.
    crate::platform::detach_from_terminal(&mut cmd);

    let child = cmd.spawn();

    match child {
        Ok(mut c) => {
            match &log_path {
                // Stay until the window is open, showing what it is doing: a
                // command that returns at once reads as "nothing happened".
                Some(log_path) => follow_startup(&mut c, log_path),
                None => println!("Grove is opening in the background (pid: {})", c.id()),
            }
            true // parent should exit
        }
        Err(e) => {
            eprintln!("Failed to daemonize: {e}. Running in foreground.");
            false
        }
    }
}

/// How long the command follows a start before leaving it to the window.
const FOLLOW_LIMIT: std::time::Duration = std::time::Duration::from_secs(180);

/// Print the background process's startup steps (read from its log) until it
/// is ready, has failed, or has exited.
fn follow_startup(child: &mut std::process::Child, log_path: &std::path::Path) {
    use crate::startup::Event;
    use std::io::{BufRead, BufReader};

    let started = std::time::Instant::now();
    let mut reader = std::fs::File::open(log_path).ok().map(BufReader::new);
    let mut pending = String::new();
    loop {
        let exited = !matches!(child.try_wait(), Ok(None));
        while let Some(reader) = reader.as_mut() {
            // A line still being written comes back without its newline; keep
            // it and read the rest on the next pass.
            match reader.read_line(&mut pending) {
                Ok(read) if read > 0 && pending.ends_with('\n') => {}
                _ => break,
            }
            match crate::startup::parse_line(&pending) {
                Some(Event::Step(label)) => crate::startup::print_step(&label),
                Some(Event::Ready) => {
                    println!("Grove is open. Logs: {}", log_path.display());
                    return;
                }
                Some(Event::Failed(message)) => {
                    eprintln!("Grove could not start: {message}");
                    eprintln!("Logs: {}", log_path.display());
                    return;
                }
                None => {}
            }
            pending.clear();
        }
        if exited {
            eprintln!("Grove stopped before its window opened.");
            eprintln!("Logs: {}", log_path.display());
            return;
        }
        if started.elapsed() > FOLLOW_LIMIT {
            println!("Grove is still starting; its window shows the progress.");
            println!("Logs: {}", log_path.display());
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// When launched as a macOS .app bundle, the process inherits a minimal PATH
/// (/usr/bin:/bin:/usr/sbin:/sbin). This function expands it by querying the
/// user's login shell and appending common installation directories so that
/// tools like tmux, claude, fzf, etc. can be found.
#[cfg(target_os = "macos")]
fn expand_path_for_app_bundle() {
    let home = std::env::var("HOME").unwrap_or_default();

    // Common paths that are frequently missing in app-bundle launches
    let extra_paths = [
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
        "/usr/local/sbin",
        &format!("{home}/.cargo/bin"),
        &format!("{home}/.local/bin"),
        "/opt/local/bin", // MacPorts
    ];

    // Seed with existing PATH so we don't lose anything
    let current = std::env::var("PATH").unwrap_or_default();
    let mut parts: Vec<&str> = current.split(':').filter(|s| !s.is_empty()).collect();

    // Prepend extra paths that are not already present
    for p in extra_paths.iter().rev() {
        if !p.is_empty() && !parts.contains(p) {
            parts.insert(0, p);
        }
    }

    // Also try to read the full PATH from the user's login shell
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let shell_path_str = std::process::Command::new(&shell)
        .args(["-l", "-c", "echo $PATH"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .unwrap_or_default();
    for p in shell_path_str.trim().split(':') {
        if !p.is_empty() && !parts.contains(&p) {
            parts.push(p);
        }
    }

    let new_path = parts.join(":");
    // SAFETY: called once at startup before any threads are spawned
    #[allow(unused_unsafe)]
    unsafe {
        std::env::set_var("PATH", &new_path);
    }

    // A login shell skips .zshrc, which is where nvm and friends add Node.
    // Starting an interactive one takes seconds, so only fall back to it then.
    if crate::check::command_exists("npx") {
        return;
    }
    let Some(interactive_path) = read_interactive_path(&shell, INTERACTIVE_SHELL_TIMEOUT) else {
        return;
    };
    for p in interactive_path.split(':') {
        if !p.is_empty() && !parts.contains(&p) {
            parts.push(p);
        }
    }
    let new_path = parts.join(":");
    // SAFETY: see above
    #[allow(unused_unsafe)]
    unsafe {
        std::env::set_var("PATH", &new_path);
    }
}

/// Fence around the PATH: interactive shells can print anything on startup.
#[cfg(target_os = "macos")]
const PATH_MARKER: &str = "__GROVE_PATH__";
#[cfg(target_os = "macos")]
const INTERACTIVE_SHELL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

#[cfg(target_os = "macos")]
fn marked_path(output: &str) -> Option<&str> {
    let (_, rest) = output.split_once(PATH_MARKER)?;
    let (path, _) = rest.split_once(PATH_MARKER)?;
    Some(path)
}

/// The PATH an interactive login shell ends up with. Reads only as far as the
/// closing marker, because something started from .zshrc can hold stdout open.
#[cfg(target_os = "macos")]
fn read_interactive_path(shell: &str, timeout: std::time::Duration) -> Option<String> {
    use std::io::Read;
    use std::process::{Command, Stdio};

    let script = format!("printf '%s%s%s' {PATH_MARKER} \"$PATH\" {PATH_MARKER}");
    let mut child = Command::new(shell)
        .args(["-i", "-l", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let (mut output, mut chunk) = (Vec::new(), [0; 4096]);
        while let Ok(read @ 1..) = stdout.read(&mut chunk) {
            output.extend_from_slice(&chunk[..read]);
            if let Some(path) = marked_path(&String::from_utf8_lossy(&output)) {
                let _ = sender.send(path.to_string());
                return;
            }
        }
    });
    let path = receiver.recv_timeout(timeout).ok();
    let _ = child.kill();
    let _ = child.wait();
    path
}

/// Execute the GUI desktop application
pub async fn execute(port: u16, remote_url: Option<String>) {
    let is_remote = remote_url.is_some();
    // Only local agents need the user's shell environment, and a start from
    // a terminal already has it: asking the shell is for the Dock and Finder.
    #[cfg(target_os = "macos")]
    if !is_remote && !started_from_terminal() {
        crate::startup::step("Reading your shell environment");
        expand_path_for_app_bundle();
    }

    let remote_url_clone = remote_url.clone();
    REMOTE_MODE.store(is_remote, Ordering::Relaxed);

    // Check for embedded assets
    if !api::has_embedded_assets() {
        eprintln!("Error: No embedded frontend assets found.");
        eprintln!("Please build the frontend first:");
        eprintln!("  cd grove-web && npm install && npm run build");
        eprintln!("Then rebuild with GUI support:");
        eprintln!("  cargo build --release --features gui");
        std::process::exit(1);
    }

    // Bind to a port (with auto-fallback if in use)
    let (listener, bound_port) = match api::bind_with_fallback("127.0.0.1", port, 10).await {
        Ok(result) => result,
        Err(e) => {
            eprintln!("Failed to bind to port: {}", e);
            eprintln!("Try a different port with: grove gui --port <port>");
            std::process::exit(1);
        }
    };
    let actual_port = bound_port;
    crate::update::bound_port(port, actual_port);
    let _ = GUI_PORT.set(actual_port);

    // The server answers at once, but only the launch window's files and the
    // startup status until the backend is ready (see `startup_gate`). The
    // window can then open straight away and say what Grove is doing, instead
    // of nothing showing for as long as first-run setup takes.
    let gate = api::startup_gate::StartupGate::default();
    let no_auth = || Arc::new(api::auth::ServerAuth::no_auth());
    if is_remote {
        gate.open(api::create_router(None, no_auth(), remote_url_clone));
        crate::startup::ready();
    } else {
        // Local backend initialization is shared with `grove web` so new
        // startup responsibilities cannot be added to one surface and omitted
        // from the other.
        let gate = gate.clone();
        tokio::spawn(async move {
            match api::initialize_local_server_runtime(actual_port).await {
                Ok(()) => {
                    gate.open(api::create_router(None, no_auth(), None));
                    crate::startup::ready();
                }
                Err(e) => crate::startup::fail(&format!("Failed to initialize Grove backend: {e}")),
            }
        });
    }

    let app = gate.router();
    let handle = tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, app).await {
            eprintln!("API server error: {}", e);
        }

        if !is_remote {
            api::shutdown_file_watchers();
        }
    });
    let server_handle = Some(handle);

    // Build and run Tauri application

    let target_url = format!("http://localhost:{}", actual_port);
    let callback_url = format!("http://127.0.0.1:{}", actual_port);
    if is_remote {
        crate::hooks::set_active_base_url(callback_url);
    } else {
        crate::hooks::record_server_base_url(callback_url);
        crate::acp::owner::mark_desktop();
    }

    let tauri_app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_drag::init())
        .invoke_handler(tauri::generate_handler![
            open_external_url,
            download_file_dialog,
            save_bytes_dialog,
            super::gui_save::save_stream_begin,
            super::gui_save::save_stream_chunk,
            super::gui_save::save_stream_end,
            super::gui_save::open_saved_file,
            super::gui_save::reveal_saved_file,
            resolve_external_drag_path,
            toggle_devtools,
            toggle_main_window_visibility,
            is_remote_mode_command,
            notify_banner,
            play_sound,
            set_remote_auth,
            super::gui_machine_login::machine_login,
            get_remote_auth,
            configure_desktop_tray,
            crate::tray::tray_resolve_permission,
            crate::tray::tray_open_main,
            crate::tray::tray_open_settings,
            crate::tray::tray_open_task,
            crate::tray::tray_take_pending_navigate,
            crate::tray::toggle_tray_popover_visibility,
            crate::tray::tray_set_pinned,
            crate::tray::tray_is_pinned,
            crate::tray::tray_update_theme_icons,
            crate::tray::buddy_mini::buddy_mini_open,
            crate::tray::buddy_mini::buddy_mini_set_expanded,
            crate::tray::buddy_mini::buddy_mini_set_collapsed_size,
            crate::tray::buddy_mini::buddy_mini_track_cursor,
            crate::tray::buddy_mini::buddy_mini_close,
            crate::tray::buddy_mini::buddy_mini_open_in_main,
            crate::tray::dictation::dictation_configure,
            crate::tray::dictation::dictation_status,
            crate::tray::dictation::dictation_request_permission,
            crate::tray::dictation::dictation_prepare,
            crate::tray::dictation::dictation_show,
            crate::tray::dictation::dictation_hide,
            crate::tray::dictation::dictation_pointer_over,
            crate::tray::dictation::dictation_deliver,
            crate::tray::dictation::dictation_copy,
            crate::tray::dictation::dictation_mute,
            crate::tray::app_window::app_open,
            crate::tray::app_install::app_installed,
            crate::tray::app_install::app_install,
            crate::tray::app_install::app_uninstall,
            super::gui_launch::launch_reveal,
            super::gui_launch::launch_quit,
            super::gui_setup::setup_window_end,
        ])
        .setup(move |app| {
            let _ = TAURI_APP.set(app.handle().clone());
            if !is_remote_mode() {
                let handle = app.handle().clone();
                crate::apps::on_open(move |id, asked| {
                    crate::tray::app_install::open_installed(&handle, id, &asked);
                });
            }

            let handle = app.handle().clone();
            use tauri::Listener;
            app.listen("tauri://deep-link", move |event| {
                let payload = event.payload();
                if let Ok(urls) = serde_json::from_str::<Vec<String>>(payload) {
                    for url in urls {
                        handle_grove_deep_link(&handle, &url);
                    }
                } else if let Ok(url) = serde_json::from_str::<String>(payload) {
                    handle_grove_deep_link(&handle, &url);
                }
            });
            let builder = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::External(target_url.parse().unwrap()),
            )
            .title("Grove")
            .inner_size(1440.0, 900.0)
            .min_inner_size(600.0, 600.0)
            .center()
            // Hidden while the launch window plays; `launch_reveal` fades it in.
            .visible(false)
            .disable_drag_drop_handler();

            // macOS: overlay title bar so traffic lights float over content
            // (Raycast / Tahoe System Settings look). Sidebar's logo area has
            // a pt-8 + data-tauri-drag-region to reserve clearance and let
            // users drag the window from the top strip.
            //
            // Traffic light position. Tuned by user feedback — earlier values
            // (12,12) clipped against the sidebar's rounded corner, (20,20)
            // still felt too close to the window's top-left. (32,32) pulls
            // the buttons well inside the sidebar's content area so they sit
            // comfortably in the "title-bar zone" above the GROVE logo
            // (logo lives at y ≈ 44 because of pt-8 padding inside top-3
            // sidebar).
            #[cfg(target_os = "macos")]
            let builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(21.0, 29.0));

            let main_window = builder.build()?;

            if !super::gui_launch::open(app.handle(), &target_url, is_remote) {
                main_window.show()?;
            }

            #[cfg(target_os = "windows")]
            if let Err(error) = set_windows_taskbar_icon(&main_window) {
                eprintln!("[Grove] failed to set Windows taskbar icon: {error}");
            }

            #[cfg(target_os = "macos")]
            {
                allow_microphone(&main_window);
                // A crash while recording left the Mac silent.
                crate::tray::dictation::restore_sound();
            }

            // Native menu — survives frontend / React crashes when the
            // in-page Cmd+Opt+I and Cmd+R bindings die with the JS runtime.
            // Menu lives in the OS menubar (Tauri main process), so even a
            // fully-frozen webview can be reloaded or have devtools opened.
            {
                use tauri::menu::{Menu, MenuItemBuilder, SubmenuBuilder};
                let toggle_devtools_item =
                    MenuItemBuilder::with_id("toggle_devtools", "Toggle DevTools")
                        .accelerator("CmdOrCtrl+Alt+I")
                        .build(app)?;
                let reload_item = MenuItemBuilder::with_id("reload", "Reload")
                    .accelerator("CmdOrCtrl+R")
                    .build(app)?;
                let view = SubmenuBuilder::new(app, "View")
                    .item(&toggle_devtools_item)
                    .item(&reload_item)
                    .build()?;
                // Default macOS menu (App / Edit / Window / Help) so Copy/Paste
                // and Quit Grove keep working — then append our View submenu.
                let menu = Menu::default(app.handle())?;
                menu.append(&view)?;
                // In the app menu, right below About, as on any Mac app.
                #[cfg(target_os = "macos")]
                if let Some(tauri::menu::MenuItemKind::Submenu(app_menu)) =
                    menu.items()?.into_iter().next()
                {
                    let preferences = MenuItemBuilder::with_id("preferences", "Preferences…")
                        .accelerator("Cmd+,")
                        .build(app)?;
                    let separator = tauri::menu::PredefinedMenuItem::separator(app)?;
                    app_menu.insert_items(&[&preferences, &separator], 2)?;
                }
                app.set_menu(menu)?;
                app.on_menu_event(move |app, event| {
                    use tauri::Manager;
                    if event.id().as_ref() == "preferences" {
                        if let Err(e) = crate::tray::tray_open_settings(app.clone()) {
                            eprintln!("[Grove] failed to open Settings: {}", e);
                        }
                        return;
                    }
                    let Some(window) = app.get_webview_window("main") else {
                        return;
                    };
                    match event.id().as_ref() {
                        "toggle_devtools" => {
                            if window.is_devtools_open() {
                                window.close_devtools();
                            } else {
                                window.open_devtools();
                            }
                        }
                        "reload" => {
                            let _ = window.eval("window.location.reload()");
                        }
                        _ => {}
                    }
                });
            }

            // Register menubar tray + popover. Gated by config so users who
            // dislike the menubar surface can opt out cleanly. Failure here
            // should not block the main window from launching — log only.
            if is_remote {
                // The remote config is only readable after the frontend has
                // authenticated. Create the local native surface now; once
                // ConfigProvider loads, configure_desktop_tray applies the
                // remote tray_enabled value (including hiding it when false).
                if let Err(e) = crate::tray::init(&app.handle().clone(), actual_port) {
                    eprintln!("[Grove] failed to initialize remote menubar tray: {}", e);
                }
            } else {
                let cfg = crate::storage::config::load_config();
                if cfg.notifications.tray_enabled {
                    if let Err(e) = crate::tray::init(&app.handle().clone(), actual_port) {
                        eprintln!("[Grove] failed to initialize menubar tray: {}", e);
                    }
                }
            }
            // Hide the Windows window menu after all startup windows exist.
            // Keep the menu installed so native Reload/DevTools accelerators
            // still work. This does not affect the tray's context menu.
            #[cfg(target_os = "windows")]
            app.hide_menu()?;
            Ok(())
        })
        .build(tauri::generate_context!());

    let tauri_app = match tauri_app {
        Ok(app) => app,
        Err(e) => {
            eprintln!("Tauri error: {}", e);
            std::process::exit(1);
        }
    };

    // On macOS we want Cmd+W (and the red traffic light) to hide the
    // window instead of terminating the process, so clicking the Dock
    // icon can bring it back. Quit still works via Cmd+Q / Dock → Quit,
    // which Tauri delivers as RunEvent::ExitRequested.
    // On Windows, closing the main window minimizes it so its taskbar entry
    // and webview survive. Explicit Quit still exits the application.
    tauri_app.run(|app_handle, event| {
        use tauri::Manager;

        #[cfg(target_os = "macos")]
        if matches!(event, tauri::RunEvent::Exit) {
            crate::tray::dictation::restore_sound();
        }

        // Hide tray popover when it loses focus — applies on every platform
        // so the popover behaves like a transient menu bar attachment.
        if let tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Focused(false),
            ..
        } = &event
        {
            if label == "tray-popover" && !crate::tray::is_popover_pinned() {
                if let Some(win) = app_handle.get_webview_window("tray-popover") {
                    let _ = win.hide();
                }
            }
        }

        // Cross-platform: tray-popover close → hide, never quit the app.
        // (On Windows/Linux without this guard an Alt+F4 on the popover
        // would terminate the whole Grove process.)
        if let tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::CloseRequested { api, .. },
            ..
        } = &event
        {
            if label == "tray-popover" {
                if let Some(win) = app_handle.get_webview_window("tray-popover") {
                    api.prevent_close();
                    let _ = win.hide();
                }
            }
            #[cfg(target_os = "windows")]
            if label == "main" {
                api.prevent_close();
                if let Some(window) = app_handle.get_webview_window("main") {
                    if let Err(error) = window.minimize() {
                        eprintln!("[Grove] failed to minimize main window on close: {error}");
                    }
                }
            }
        }

        #[cfg(target_os = "macos")]
        {
            match event {
                // macOS: red traffic light hides instead of quits, so
                // re-clicking the Dock icon brings the window back.
                // Skip tray-popover here — the cross-platform handler
                // above already took care of it.
                tauri::RunEvent::WindowEvent {
                    label,
                    event: tauri::WindowEvent::CloseRequested { api, .. },
                    ..
                } if label != "tray-popover" => {
                    if let Some(window) = app_handle.get_webview_window(&label) {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
                tauri::RunEvent::Reopen {
                    has_visible_windows: false,
                    ..
                } => {
                    if let Some(window) = app_handle.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
                _ => {}
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (app_handle, event);
        }
    });

    // Abort the server task when Tauri exits and check for panic
    if let Some(handle) = server_handle {
        handle.abort();
        match handle.await {
            Ok(()) => {}
            Err(ref e) if e.is_cancelled() => {}
            Err(e) if e.is_panic() => {
                let panic = e.into_panic();
                let msg = if let Some(s) = panic.downcast_ref::<&str>() {
                    s.to_string()
                } else if let Some(s) = panic.downcast_ref::<String>() {
                    s.clone()
                } else {
                    "unknown panic".to_string()
                };
                eprintln!("[Grove] API server panicked: {}", msg);
            }
            Err(e) => eprintln!("[Grove] API server error: {}", e),
        }
    }
}

/// WKWebView on macOS does NOT expose `navigator.mediaDevices` by
/// default — getUserMedia returns "undefined is not an object" and
/// voice transcription silently fails. Flip the private WKPreferences
/// SPI keys to enable it. These keys are not in the public WebKit
/// API but are widely used; Apple-distributed apps may want to
/// gate this off, but Grove ships outside the App Store.
#[cfg(target_os = "macos")]
pub(crate) fn allow_microphone(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| {
        use objc2::msg_send;
        use objc2::rc::autoreleasepool;
        use objc2::runtime::AnyObject;
        autoreleasepool(|_| unsafe {
            let wk: *mut AnyObject = webview.inner().cast();
            if wk.is_null() {
                return;
            }
            let cfg: *mut AnyObject = msg_send![wk, configuration];
            if cfg.is_null() {
                return;
            }
            let prefs: *mut AnyObject = msg_send![cfg, preferences];
            if prefs.is_null() {
                return;
            }
            // NSNumber(true) for setValue:forKey:
            let ns_number_cls = match objc2::runtime::AnyClass::get("NSNumber") {
                Some(c) => c,
                None => return,
            };
            let true_num: *mut AnyObject = msg_send![ns_number_cls, numberWithBool: true];

            let set_key = |key: &str| {
                let nsstr_cls = match objc2::runtime::AnyClass::get("NSString") {
                    Some(c) => c,
                    None => return,
                };
                let key_c = std::ffi::CString::new(key).unwrap();
                let key_obj: *mut AnyObject =
                    msg_send![nsstr_cls, stringWithUTF8String: key_c.as_ptr()];
                if key_obj.is_null() {
                    return;
                }
                let _: () = msg_send![prefs, setValue: true_num forKey: key_obj];
            };
            set_key("mediaDevicesEnabled");
            set_key("mediaStreamEnabled");
            set_key("peerConnectionEnabled");
        });
    });
}

fn handle_grove_deep_link(app: &tauri::AppHandle, url_str: &str) {
    let Ok(parsed_url) = url::Url::parse(url_str) else {
        return;
    };

    let query: std::collections::HashMap<_, _> = parsed_url.query_pairs().into_owned().collect();

    let project_id = query.get("projectId").cloned().unwrap_or_default();
    let task_id = query.get("taskId").cloned().unwrap_or_default();
    let chat_id = query.get("chatId").cloned().filter(|s| !s.is_empty());

    if parsed_url.host_str() == Some("open-task") {
        if let Err(e) = crate::tray::tray_open_task(app.clone(), project_id, task_id, chat_id, None)
        {
            eprintln!("[DeepLink] Open task navigation failed: {}", e);
        }
    } else if parsed_url.host_str() == Some("resolve-permission") {
        let option_id = query.get("optionId").cloned().unwrap_or_default();
        if let Some(ref cid) = chat_id {
            if let Err(e) =
                crate::tray::tray_resolve_permission(project_id, task_id, cid.clone(), option_id)
            {
                eprintln!("[DeepLink] Resolve permission failed: {}", e);
            }
        }
    } else if parsed_url.host_str() == Some("apps") {
        crate::tray::app_window::open_link(app, parsed_url.path().trim_matches('/'));
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::time::{Duration, Instant};

    fn fake_shell(dir: &std::path::Path, body: &str) -> String {
        let path = dir.join("shell");
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn the_path_is_read_from_between_its_markers() {
        let output = format!("Welcome!\n{PATH_MARKER}/nvm/bin:/usr/bin{PATH_MARKER}bye\n");
        assert_eq!(marked_path(&output), Some("/nvm/bin:/usr/bin"));
        assert_eq!(marked_path("no markers"), None);
        assert_eq!(marked_path(&format!("{PATH_MARKER}/cut/off")), None);
    }

    #[test]
    fn the_shell_is_started_interactive_and_login() {
        let temp = tempfile::tempdir().unwrap();
        let shell = fake_shell(
            temp.path(),
            r#"echo noise; [ "$1 $2 $3" = "-i -l -c" ] && PATH=/nvm/bin /bin/sh -c "$4""#,
        );
        assert_eq!(
            read_interactive_path(&shell, Duration::from_secs(5)).as_deref(),
            Some("/nvm/bin")
        );
    }

    #[test]
    fn a_shell_that_prints_nothing_gives_up_at_once() {
        let temp = tempfile::tempdir().unwrap();
        let shell = fake_shell(temp.path(), "exit 0");
        assert_eq!(read_interactive_path(&shell, Duration::from_secs(5)), None);
    }

    #[test]
    fn a_hanging_shell_is_abandoned_at_the_timeout() {
        let temp = tempfile::tempdir().unwrap();
        let shell = fake_shell(temp.path(), "sleep 30");
        let started = Instant::now();
        assert_eq!(
            read_interactive_path(&shell, Duration::from_millis(200)),
            None
        );
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_missing_shell_is_not_an_error() {
        assert_eq!(
            read_interactive_path("/no/such/shell", Duration::from_secs(1)),
            None
        );
    }
}
