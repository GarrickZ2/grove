//! macOS-first menubar tray for Grove.
//!
//! Pure click-driven popover: tray icon click → toggle the list popover.
//! No auto-popup, no toast, no transparency tricks. The popover is a
//! standard rectangular webview window that React paints inside. All
//! "Open" actions just bring the main Grove window to the foreground —
//! no deep-linking, no cross-window navigation events.

pub mod app_install;
pub mod app_window;
pub mod buddy_mini;
pub mod dictation;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{
    image::Image,
    menu::{Menu, MenuEvent, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder,
};

/// Wire schema for `tray:navigate` events and the pending-navigate stash.
/// Typed (rather than raw JSON Value) so schema drift between Rust and
/// React side surfaces at compile time on the Rust side.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NavigatePayload {
    route: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    chat_id: Option<String>,
    /// The paired machine the ids are of; None for this one, whichever the
    /// window shows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    machine_id: Option<String>,
}

struct PendingEntry {
    payload: NavigatePayload,
    stashed_at_ms: i64,
}

/// Last `tray:navigate` payload, kept in case the main window's listener
/// wasn't registered yet when the event fired (the listen() call resolves
/// asynchronously). The frontend calls `tray_take_pending_navigate` on
/// mount to replay any missed navigation. TTL prevents a future re-mount
/// (e.g. theme switch causing AppContent churn) from silently replaying
/// a stale Open click hours later.
static PENDING_NAVIGATE: Mutex<Option<PendingEntry>> = Mutex::new(None);

/// 5 minutes — generous enough to cover cold-start delays (auth gate,
/// React mount under heavy CPU load) while still preventing replay of
/// hours-old clicks after a long suspend / late re-mount.
const PENDING_NAVIGATE_TTL_MS: i64 = 300_000;

fn record_navigate(payload: NavigatePayload) {
    if let Ok(mut slot) = PENDING_NAVIGATE.lock() {
        *slot = Some(PendingEntry {
            payload,
            stashed_at_ms: chrono::Utc::now().timestamp_millis(),
        });
    }
}

const TRAY_ICON_BYTES: &[u8] = include_bytes!("../../src-tauri/icons/32x32.png");
const POPOVER_LABEL: &str = "tray-popover";
const POPOVER_WIDTH: f64 = 400.0;
const POPOVER_HEIGHT: f64 = 580.0;
const POPOVER_MIN_WIDTH: f64 = 320.0;
const POPOVER_MIN_HEIGHT: f64 = 400.0;
const POPOVER_MAX_WIDTH: f64 = 560.0;
const POPOVER_MAX_HEIGHT: f64 = 900.0;

/// Whether the tray popover is currently pinned as an always-on-top widget.
/// Not persisted across launches — every Grove start defaults to unpinned so
/// the user doesn't end up with a surprise floating window after reboot.
static POPOVER_PINNED: AtomicBool = AtomicBool::new(false);

pub fn is_popover_pinned() -> bool {
    POPOVER_PINNED.load(Ordering::Relaxed)
}

// ─── Tauri commands ─────────────────────────────────────────────────────────

#[tauri::command]
pub fn tray_resolve_permission(
    project_id: String,
    task_id: String,
    chat_id: String,
    option_id: String,
) -> Result<(), String> {
    let session_key = format!("{}:{}:{}", project_id, task_id, chat_id);
    let handle = crate::acp::get_session_handle(&session_key)
        .ok_or_else(|| "session not found or already exited".to_string())?;
    if !handle.respond_permission(option_id) {
        return Err("no pending permission to respond to".to_string());
    }
    Ok(())
}

/// Bring the main Grove window forward. Used by header ↗ button — lands
/// on the Tasks page.
#[tauri::command]
pub fn tray_open_main(app: AppHandle) -> Result<(), String> {
    surface_main(&app)?;
    let payload = NavigatePayload {
        route: "tasks".into(),
        project_id: None,
        task_id: None,
        chat_id: None,
        machine_id: None,
    };
    let _ = app.emit_to("main", "tray:navigate", &payload);
    record_navigate(payload);
    Ok(())
}

/// Bring the main Grove window forward AND switch to Settings. Used by
/// the header ⚙ button.
#[tauri::command]
pub fn tray_open_settings(app: AppHandle) -> Result<(), String> {
    surface_main(&app)?;
    let payload = NavigatePayload {
        route: "settings".into(),
        project_id: None,
        task_id: None,
        chat_id: None,
        machine_id: None,
    };
    let _ = app.emit_to("main", "tray:navigate", &payload);
    record_navigate(payload);
    Ok(())
}

/// Bring the main window forward AND navigate to a specific project / task
/// (and optionally chat). Used by per-card Open buttons.
#[tauri::command]
pub fn tray_open_task(
    app: AppHandle,
    project_id: String,
    task_id: String,
    chat_id: Option<String>,
    machine_id: Option<String>,
) -> Result<(), String> {
    surface_main(&app)?;
    let payload = NavigatePayload {
        route: "tasks".into(),
        project_id: Some(project_id),
        task_id: Some(task_id),
        chat_id,
        machine_id,
    };
    let _ = app.emit_to("main", "tray:navigate", &payload);
    record_navigate(payload);
    Ok(())
}

/// Drain and return the pending tray:navigate payload (if any). Drops
/// stash entries older than `PENDING_NAVIGATE_TTL_MS` so a delayed mount
/// (e.g. theme switch causing AppContent re-mount hours after the click)
/// doesn't silently replay stale Open clicks.
#[tauri::command]
pub fn tray_take_pending_navigate() -> Option<NavigatePayload> {
    let now = chrono::Utc::now().timestamp_millis();
    PENDING_NAVIGATE.lock().ok().and_then(|mut slot| {
        let entry = slot.take()?;
        let age = now - entry.stashed_at_ms;
        if age < PENDING_NAVIGATE_TTL_MS {
            Some(entry.payload)
        } else {
            // Expired entry dropped silently — log a breadcrumb so users
            // who report "I clicked Open and nothing happened" have a
            // hint in the GUI log.
            eprintln!(
                "[tray] dropping expired pending navigate ({}ms old, TTL {}ms)",
                age, PENDING_NAVIGATE_TTL_MS
            );
            None
        }
    })
}

/// Pin (or unpin) the tray popover as an always-on-top widget.
///
/// Pinned: stays on top across other apps, becomes resizable within
/// [320×400, 560×900], joins all Spaces (but **not** fullscreen apps —
/// `fullScreenAuxiliary` is intentionally omitted).
///
/// Unpinned: drop always-on-top, restore fixed default size, hide the
/// window so the gesture mirrors "click pin to dismiss".
#[tauri::command]
pub fn tray_set_pinned(app: AppHandle, pinned: bool) -> Result<(), String> {
    let win = app
        .get_webview_window(POPOVER_LABEL)
        .ok_or_else(|| "popover window not available".to_string())?;
    POPOVER_PINNED.store(pinned, Ordering::Relaxed);

    if pinned {
        let _ = win.set_always_on_top(true);
        let _ = win.set_resizable(true);
        let _ = win.set_min_size(Some(LogicalSize::new(
            POPOVER_MIN_WIDTH,
            POPOVER_MIN_HEIGHT,
        )));
        let _ = win.set_max_size(Some(LogicalSize::new(
            POPOVER_MAX_WIDTH,
            POPOVER_MAX_HEIGHT,
        )));
        #[cfg(target_os = "macos")]
        apply_macos_pinned_behavior(&win, true);
    } else {
        #[cfg(target_os = "macos")]
        apply_macos_pinned_behavior(&win, false);
        let _ = win.set_always_on_top(false);
        let _ = win.set_min_size(None::<LogicalSize<f64>>);
        let _ = win.set_max_size(None::<LogicalSize<f64>>);
        let _ = win.set_size(LogicalSize::new(POPOVER_WIDTH, POPOVER_HEIGHT));
        let _ = win.set_resizable(false);
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
pub fn tray_is_pinned() -> bool {
    is_popover_pinned()
}

/// macOS: toggle NSWindow.collectionBehavior so a pinned popover follows
/// the user across regular Spaces but stays out of fullscreen-app Spaces
/// (we deliberately do **not** set `fullScreenAuxiliary`).
#[cfg(target_os = "macos")]
fn apply_macos_pinned_behavior(win: &tauri::WebviewWindow, pinned: bool) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;

    // NSWindowCollectionBehavior bits:
    //   Default                 = 0
    //   CanJoinAllSpaces        = 1 << 0
    //   Stationary              = 1 << 4
    const NS_DEFAULT: usize = 0;
    const NS_CAN_JOIN_ALL_SPACES: usize = 1 << 0;
    const NS_STATIONARY: usize = 1 << 4;

    let Ok(ns_window_ptr) = win.ns_window() else {
        return;
    };
    if ns_window_ptr.is_null() {
        return;
    }
    let ns_window = ns_window_ptr as *mut AnyObject;
    let behavior: usize = if pinned {
        NS_CAN_JOIN_ALL_SPACES | NS_STATIONARY
    } else {
        NS_DEFAULT
    };
    unsafe {
        let _: () = msg_send![ns_window, setCollectionBehavior: behavior];
    }
}

/// Toggle the menubar popover via global shortcut. No anchor — the
/// existing `compute_popover_position` fallback puts it at the primary
/// monitor's menubar area, which matches users' mental model of where
/// the popover lives.
#[tauri::command]
pub fn toggle_tray_popover_visibility(app: AppHandle) -> Result<(), String> {
    toggle_popover(&app, None);
    Ok(())
}

fn surface_main(app: &AppHandle) -> Result<(), String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "Grove main window is unavailable".to_string())?;
    if !is_popover_pinned() {
        if let Some(popover) = app.get_webview_window(POPOVER_LABEL) {
            let _ = popover.hide();
        }
    }
    win.unminimize()
        .map_err(|error| format!("Failed to restore Grove window: {error}"))?;
    win.show()
        .map_err(|error| format!("Failed to show Grove window: {error}"))?;
    win.set_focus()
        .map_err(|error| format!("Failed to focus Grove window: {error}"))?;
    #[cfg(target_os = "macos")]
    activate_app_macos();
    Ok(())
}

#[cfg(target_os = "macos")]
fn activate_app_macos() {
    // `[NSApp activateIgnoringOtherApps:YES]` — bring the whole Grove app
    // forward across other apps. Tauri's set_focus alone only focuses
    // within the current app.
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    unsafe {
        if let Some(cls) = AnyClass::get("NSApplication") {
            let app: *mut AnyObject = msg_send![cls, sharedApplication];
            if !app.is_null() {
                let _: () = msg_send![app, activateIgnoringOtherApps: Bool::YES];
            }
        }
    }
}

// ─── Popover window ─────────────────────────────────────────────────────────

fn ensure_popover(app: &AppHandle, port: u16) -> tauri::Result<()> {
    if app.get_webview_window(POPOVER_LABEL).is_some() {
        return Ok(());
    }
    // Match the protocol the API server is binding (set by start_server in
    // gui.rs). Currently always http for local-loopback GUI mode but read
    // the env var so HTTPS support won't silently break.
    let protocol = std::env::var("GROVE_PROTOCOL").unwrap_or_else(|_| "http".to_string());
    let url = format!("{}://localhost:{}/tray.html", protocol, port);
    WebviewWindowBuilder::new(
        app,
        POPOVER_LABEL,
        WebviewUrl::External(url.parse().expect("valid popover URL")),
    )
    .title("Grove Notifications")
    .inner_size(POPOVER_WIDTH, POPOVER_HEIGHT)
    .resizable(false)
    .decorations(false)
    .skip_taskbar(true)
    // No `.always_on_top(true)` — when the user clicks Open we want the
    // main window to actually become foreground; an always-on-top popover
    // can shadow that activation on macOS.
    .visible(false)
    .build()?;
    Ok(())
}

fn hide_popover(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(POPOVER_LABEL) {
        let _ = win.hide();
    }
}

fn show_popover_at(app: &AppHandle, anchor: Option<(f64, f64)>) {
    let Some(win) = app.get_webview_window(POPOVER_LABEL) else {
        return;
    };
    // Pinned widget keeps wherever the user dragged it — only reposition
    // for the transient popover case.
    if !is_popover_pinned() {
        if let Some((x, y)) = compute_popover_position(app, anchor) {
            let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
        }
    }
    let _ = win.show();
    let _ = win.set_focus();
}

fn toggle_popover(app: &AppHandle, anchor: Option<(f64, f64)>) {
    if let Some(win) = app.get_webview_window(POPOVER_LABEL) {
        // Pinned widget is already on screen — tray icon click just refocuses
        // it instead of toggling. Hiding a pinned widget by accident would
        // be a UX trap (user has to find the pin button to bring it back).
        if is_popover_pinned() {
            let _ = win.set_focus();
            return;
        }
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            show_popover_at(app, anchor);
        }
    }
}

fn compute_popover_position(app: &AppHandle, anchor: Option<(f64, f64)>) -> Option<(f64, f64)> {
    // Pick the monitor the tray icon is actually on (multi-display setups
    // can have menubar on a non-primary screen). Fall back to primary or
    // first available if anchor isn't usable.
    let monitor = anchor
        .and_then(|(x, y)| app.monitor_from_point(x, y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
        .or_else(|| {
            app.available_monitors()
                .ok()
                .and_then(|v| v.into_iter().next())
        })?;
    let scale = monitor.scale_factor();
    let mon_pos = monitor.position();
    let mon_size = monitor.size();
    let popover_w_phys = POPOVER_WIDTH * scale;
    #[cfg(not(target_os = "macos"))]
    let popover_h_phys = POPOVER_HEIGHT * scale;

    #[cfg(target_os = "macos")]
    {
        let (x, y) = if let Some((tx, ty)) = anchor {
            (
                (tx - popover_w_phys / 2.0).max(mon_pos.x as f64 + 8.0),
                ty + 4.0 * scale,
            )
        } else {
            (
                mon_pos.x as f64 + mon_size.width as f64 - popover_w_phys - 8.0 * scale,
                mon_pos.y as f64 + 28.0 * scale,
            )
        };
        Some((x, y))
    }

    #[cfg(target_os = "windows")]
    {
        let _ = anchor;
        let x = mon_pos.x as f64 + mon_size.width as f64 - popover_w_phys - 12.0 * scale;
        let y = mon_pos.y as f64 + mon_size.height as f64 - popover_h_phys - 56.0 * scale;
        Some((x, y))
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = anchor;
        let x = mon_pos.x as f64 + (mon_size.width as f64 - popover_w_phys) / 2.0;
        let y = mon_pos.y as f64 + (mon_size.height as f64 - popover_h_phys) / 2.0;
        Some((x, y))
    }
}

// ─── Theme-adaptive icons ──────────────────────────────────────────────────

/// Remote shells start with defaults until the frontend loads the server's
/// preferences. Keep the local loader lazy so remote mode never reads config.
fn shell_theme_config(
    remote: bool,
    load_local: impl FnOnce() -> crate::storage::config::ThemeConfig,
) -> crate::storage::config::ThemeConfig {
    if remote {
        crate::storage::config::ThemeConfig::default()
    } else {
        load_local()
    }
}

/// The icon chosen in Settings on this machine, and whether its light variant
/// is the one to show.
#[cfg(target_os = "macos")]
pub(crate) fn local_app_icon() -> (String, bool) {
    let theme = crate::storage::config::load_config().theme;
    let is_light = resolve_theme_is_light(&theme);
    (theme.app_icon, is_light)
}

fn initial_theme_config() -> crate::storage::config::ThemeConfig {
    shell_theme_config(crate::cli::gui::is_remote_mode(), || {
        crate::storage::config::load_config().theme
    })
}

/// Switch the tray icon. Safe to call at any point after `init()`.
pub fn update_tray_icon(app: &AppHandle, is_light: bool, style: &str) {
    if let Some(tray) = app.tray_by_id("grove-tray") {
        let Some(bytes) = crate::app_icons::tray_png(style, is_light) else {
            return;
        };
        if let Ok(icon) = Image::from_bytes(&bytes) {
            let _ = tray.set_icon(Some(icon));
        }
    }
}

/// Load the exact AppKit image used by the Dock update, also exercised by tests.
#[cfg(target_os = "macos")]
pub(crate) fn dock_image_from_png(
    bytes: &[u8],
) -> Option<objc2::rc::Retained<objc2::runtime::AnyObject>> {
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};

    unsafe {
        let data_cls = AnyClass::get("NSData")?;
        let image_cls = AnyClass::get("NSImage")?;
        // NSData expects `const void *` (^v). A raw u8 pointer encodes as
        // char* (*) in objc2 and panics during debug message verification.
        let data: *mut AnyObject = msg_send![data_cls,
            dataWithBytes: bytes.as_ptr().cast::<std::ffi::c_void>(),
            length: bytes.len()
        ];
        if data.is_null() {
            return None;
        }
        let image: *mut AnyObject = msg_send![image_cls, alloc];
        let image: *mut AnyObject = msg_send![image, initWithData: data];
        Retained::from_raw(image)
    }
}

/// Update the application-wide macOS icon from the SVG-derived PNG.
/// AppKit work is dispatched to the main thread by the command below.
#[cfg(target_os = "macos")]
fn set_dock_icon(bytes: &[u8]) {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject};

    let Some(image) = dock_image_from_png(bytes) else {
        eprintln!("[icon] Could not load the Dock icon through AppKit");
        return;
    };
    let Some(app_cls) = AnyClass::get("NSApplication") else {
        return;
    };
    unsafe {
        let ns_app: *mut AnyObject = msg_send![app_cls, sharedApplication];
        if !ns_app.is_null() {
            let _: () = msg_send![ns_app, setApplicationIconImage: &*image];
        }
    }
}

/// Apply the same selected design and resolved theme to application and tray.
/// Optional arguments preserve compatibility with existing frontend callers.
#[tauri::command]
pub fn tray_update_theme_icons(
    app: AppHandle,
    is_light: bool,
    icon_style: Option<String>,
) -> Result<(), String> {
    let style = icon_style.unwrap_or_else(|| initial_theme_config().app_icon);
    let png = crate::app_icons::png(&style, is_light)
        .ok_or_else(|| format!("Unknown application icon: {style}"))?
        .into_owned();
    update_tray_icon(&app, is_light, &style);
    #[cfg(not(target_os = "macos"))]
    let windows = app.webview_windows();
    app.run_on_main_thread(move || {
        #[cfg(target_os = "macos")]
        {
            set_dock_icon(&png);
            // A remote window shows the other machine's choice, which is not
            // this app's own icon.
            if !crate::cli::gui::is_remote_mode() {
                crate::update::app::sync_current_icon(&style, is_light);
            }
        }
        #[cfg(not(target_os = "macos"))]
        if let Ok(icon) = Image::from_bytes(&png) {
            for window in windows.values() {
                if let Err(error) = window.set_icon(icon.clone()) {
                    eprintln!("[icon] Could not update window icon: {error}");
                }
            }
        }
    })
    .map_err(|error| error.to_string())
}

// ─── Init ──────────────────────────────────────────────────────────────────

pub fn init(app: &AppHandle, port: u16) -> tauri::Result<()> {
    // ConfigProvider also calls the initializer after loading the effective
    // config. Local GUI may already have initialized during Tauri setup, while
    // Remote GUI initializes here after authentication. Keep both paths safe.
    if app.tray_by_id("grove-tray").is_some() {
        return ensure_popover(app, port);
    }

    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "tray-show", "Show Notifications", true, None::<&str>)?,
            &MenuItem::with_id(app, "tray-open-main", "Open Grove", true, None::<&str>)?,
            &MenuItem::with_id(app, "tray-quit", "Quit Grove", true, None::<&str>)?,
        ],
    )?;

    let theme_config = initial_theme_config();
    let is_light = resolve_theme_is_light(&theme_config);
    let style = theme_config.app_icon;
    let bytes = crate::app_icons::tray_png(&style, is_light);
    let icon = Image::from_bytes(bytes.as_deref().unwrap_or(TRAY_ICON_BYTES))?;
    let app_for_menu = app.clone();
    let app_for_click = app.clone();
    let _tray = TrayIconBuilder::with_id("grove-tray")
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |_app, event: MenuEvent| match event.id().as_ref() {
            "tray-show" => show_popover_at(&app_for_menu, None),
            "tray-open-main" => {
                if let Err(error) = surface_main(&app_for_menu) {
                    eprintln!("[tray] failed to open main window: {error}");
                }
                hide_popover(&app_for_menu);
            }
            "tray-quit" => app_for_menu.exit(0),
            _ => {}
        })
        .on_tray_icon_event(move |tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = event
            {
                let scale = tray
                    .app_handle()
                    .primary_monitor()
                    .ok()
                    .flatten()
                    .map(|m| m.scale_factor())
                    .unwrap_or(1.0);
                let pos = rect.position.to_physical::<f64>(scale);
                let size = rect.size.to_physical::<f64>(scale);
                let anchor_x = pos.x + size.width / 2.0;
                let anchor_y = pos.y + size.height;
                toggle_popover(&app_for_click, Some((anchor_x, anchor_y)));
            }
        })
        .build(app)?;

    if let Err(e) = ensure_popover(app, port) {
        eprintln!("[tray] failed to create popover window: {}", e);
    }

    Ok(())
}

/// Apply the effective config to the native tray. Remote GUI creates the tray
/// before authentication so the shell owns the surface; this call hides or
/// reveals it once the remote config becomes available.
pub fn set_enabled(app: &AppHandle, port: u16, enabled: bool) -> tauri::Result<()> {
    if enabled {
        init(app, port)?;
    }
    if let Some(tray) = app.tray_by_id("grove-tray") {
        tray.set_visible(enabled)?;
    }
    if !enabled {
        hide_popover(app);
    }
    Ok(())
}

/// Resolve the supplied theme without consulting local backend config.
fn resolve_theme_is_light(config: &crate::storage::config::ThemeConfig) -> bool {
    let theme_id = match config.mode.as_str() {
        "light" => config.light_theme.clone(),
        "dark" => config.dark_theme.clone(),
        _ => {
            // auto — ask the system (approximate: default to dark if unknown)
            #[cfg(not(windows))]
            let dark = crate::theme::detect_system_theme();
            #[cfg(windows)]
            let dark = false;
            if dark {
                config.dark_theme.clone()
            } else {
                config.light_theme.clone()
            }
        }
    };
    // Built-in light themes
    matches!(
        theme_id.as_str(),
        "light" | "solarized-light" | "github-light"
    ) || config
        .custom_themes
        .iter()
        .any(|t| t.id == theme_id && t.is_light)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::{dock_image_from_png, shell_theme_config};
    use objc2::{msg_send, rc::autoreleasepool, runtime::Bool};

    #[test]
    fn remote_shell_uses_classic_without_reading_local_config() {
        let theme = shell_theme_config(true, || panic!("remote shell read local config"));
        assert_eq!(theme.app_icon, "classic");
    }

    #[test]
    fn local_shell_still_uses_saved_icon() {
        let theme = shell_theme_config(false, || crate::storage::config::ThemeConfig {
            app_icon: "moss".into(),
            ..Default::default()
        });
        assert_eq!(theme.app_icon, "moss");
    }

    #[test]
    fn every_icon_loads_through_native_appkit() {
        autoreleasepool(|_| {
            for design in crate::app_icons::DESIGNS.iter() {
                for is_light in [true, false] {
                    let png = crate::app_icons::png(&design.id, is_light).unwrap();
                    let image = dock_image_from_png(&png).expect("AppKit decodes the Dock icon");
                    let valid: Bool = unsafe { msg_send![&*image, isValid] };
                    assert!(valid.as_bool(), "invalid native image: {}", design.id);
                }
            }
        });
    }

    #[test]
    fn invalid_dock_image_is_rejected_without_panicking() {
        autoreleasepool(|_| assert!(dock_image_from_png(b"not an image").is_none()));
    }
}
