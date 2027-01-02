//! The macOS side: keys from an event tap, the paste, and the sound output.

use std::ffi::{c_void, CString};
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use objc2::msg_send;
use objc2::rc::autoreleasepool;
use objc2::runtime::{AnyClass, AnyObject, Bool};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl};

use super::{read_press, Card, Delivered, Keys, Press, Shortcuts};

const LABEL: &str = "dictation";
/// Gap above the Dock; the page's own margin for the shadow comes on top.
const BOTTOM: f64 = 12.0;

static SHORTCUTS: Mutex<Option<Shortcuts>> = Mutex::new(None);
static APP: Mutex<Option<AppHandle>> = Mutex::new(None);
static TAP_THREAD: AtomicBool = AtomicBool::new(false);
static KEYS: Mutex<Option<Keys>> = Mutex::new(None);
static CARD: Mutex<Card> = Mutex::new(Card {
    busy: false,
    finishable: false,
});
/// The app Grove asked to describe its text fields while the card is up.
static DESCRIBED: AtomicI32 = AtomicI32::new(0);
/// The app in front when the card appeared.
static TARGET: AtomicI32 = AtomicI32::new(0);
/// Left, top, width and height of the screen the card is on.
static SCREEN: Mutex<Option<[f64; 4]>> = Mutex::new(None);

type Ref = *const c_void;

#[repr(C)]
struct Address {
    selector: u32,
    scope: u32,
    element: u32,
}

const fn four(code: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*code)
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFRunLoopDefaultMode: Ref;
    static kCFRunLoopCommonModes: Ref;
    static kCFBooleanTrue: Ref;
    static kCFBooleanFalse: Ref;
    fn CFRelease(value: Ref);
    fn CFMachPortCreateRunLoopSource(allocator: Ref, port: Ref, order: isize) -> Ref;
    fn CFMachPortInvalidate(port: Ref);
    fn CFRunLoopGetCurrent() -> Ref;
    fn CFRunLoopAddSource(run_loop: Ref, source: Ref, mode: Ref);
    fn CFRunLoopRunInMode(mode: Ref, seconds: f64, after_source: u8) -> i32;
    fn CFStringCreateWithCString(allocator: Ref, text: *const i8, encoding: u32) -> Ref;
    fn CFStringGetCString(text: Ref, buffer: *mut i8, size: isize, encoding: u32) -> u8;
    fn CFGetTypeID(value: Ref) -> usize;
    fn CFStringGetTypeID() -> usize;
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXUIElementCreateApplication(pid: i32) -> Ref;
    fn AXUIElementSetAttributeValue(element: Ref, attribute: Ref, value: Ref) -> i32;
    fn AXUIElementIsAttributeSettable(element: Ref, attribute: Ref, settable: *mut u8) -> i32;
    fn AXUIElementCopyAttributeValue(element: Ref, attribute: Ref, value: *mut Ref) -> i32;
    fn AXUIElementSetMessagingTimeout(element: Ref, seconds: f32) -> i32;
}

type TapCallback = extern "C" fn(Ref, u32, Ref, *mut c_void) -> Ref;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventTapCreate(
        tap: u32,
        place: u32,
        options: u32,
        events: u64,
        callback: TapCallback,
        info: *mut c_void,
    ) -> Ref;
    fn CGEventTapEnable(tap: Ref, enable: bool);
    fn CGEventTapIsEnabled(tap: Ref) -> bool;
    fn CGEventGetIntegerValueField(event: Ref, field: u32) -> i64;
    fn CGEventGetFlags(event: Ref) -> u64;
    fn CGEventSetFlags(event: Ref, flags: u64);
    fn CGEventCreateKeyboardEvent(source: Ref, code: u16, down: bool) -> Ref;
    fn CGEventPost(tap: u32, event: Ref);
}

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectHasProperty(object: u32, address: *const Address) -> u8;
    fn AudioObjectIsPropertySettable(
        object: u32,
        address: *const Address,
        settable: *mut u8,
    ) -> i32;
    fn AudioObjectGetPropertyData(
        object: u32,
        address: *const Address,
        qualifier_size: u32,
        qualifier: Ref,
        size: *mut u32,
        data: *mut c_void,
    ) -> i32;
    fn AudioObjectSetPropertyData(
        object: u32,
        address: *const Address,
        qualifier_size: u32,
        qualifier: Ref,
        size: u32,
        data: *const c_void,
    ) -> i32;
}

pub fn trusted() -> bool {
    // SAFETY: takes nothing and only answers.
    unsafe { AXIsProcessTrusted() }
}

// ─── The card ───────────────────────────────────────────────────────────────

pub fn configure(app: &AppHandle, shortcuts: Option<Shortcuts>) -> Result<(), String> {
    let on = shortcuts.is_some();
    *SHORTCUTS.lock().unwrap_or_else(|e| e.into_inner()) = shortcuts;
    *APP.lock().unwrap_or_else(|e| e.into_inner()) = Some(app.clone());
    if !on {
        *KEYS.lock().unwrap_or_else(|e| e.into_inner()) = None;
        set_card(Card::default());
        if let Some(window) = app.get_webview_window(LABEL) {
            let _ = window.destroy();
        }
        return Ok(());
    }
    open(app)?;
    let _ = app.emit_to(LABEL, "dictation:settings", ());
    if !TAP_THREAD.swap(true, Ordering::SeqCst) {
        std::thread::Builder::new()
            .name("dictation-keys".to_string())
            .spawn(watch_keys)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The card's window, hidden until something is recorded.
fn open(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window(LABEL).is_some() {
        return Ok(());
    }
    let port = crate::cli::gui::gui_port().ok_or("GUI port is not initialized")?;
    let protocol = std::env::var("GROVE_PROTOCOL").unwrap_or_else(|_| "http".to_string());
    let url = url::Url::parse(&format!("{protocol}://localhost:{port}/dictation.html"))
        .map_err(|e| e.to_string())?;
    let window = tauri::WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url))
        .title("Dictation")
        .inner_size(200.0, 80.0)
        .visible(false)
        .focused(false)
        // Taking the keyboard would take the caret out of the user's text field.
        .focusable(false)
        .accept_first_mouse(true)
        .resizable(false)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .transparent(true)
        // It has to answer a key at once, however long it was hidden.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .disable_drag_drop_handler()
        .build()
        .map_err(|e| e.to_string())?;
    crate::tray::buddy_mini::float_over_fullscreen(&window);
    prevent_activation(&window);
    crate::cli::gui::allow_microphone(&window);
    Ok(())
}

/// The work area of the screen the cursor is on, in points.
fn screen_in_use(app: &AppHandle) -> Option<[f64; 4]> {
    let primary = app.primary_monitor().ok()??;
    // macOS scales the cursor by the primary screen, whichever it is on.
    let cursor = app
        .cursor_position()
        .ok()?
        .to_logical::<f64>(primary.scale_factor());
    let area = |monitor: &tauri::Monitor| {
        let scale = monitor.scale_factor();
        let area = monitor.work_area();
        let at = area.position.to_logical::<f64>(scale);
        let size = area.size.to_logical::<f64>(scale);
        [at.x, at.y, size.width, size.height]
    };
    let on = app.available_monitors().ok()?.into_iter().find(|monitor| {
        let at = monitor.position().to_logical::<f64>(monitor.scale_factor());
        let size = monitor.size().to_logical::<f64>(monitor.scale_factor());
        (at.x..at.x + size.width).contains(&cursor.x)
            && (at.y..at.y + size.height).contains(&cursor.y)
    });
    Some(area(on.as_ref().unwrap_or(&primary)))
}

fn set_card(card: Card) {
    *CARD.lock().unwrap_or_else(|e| e.into_inner()) = card;
}

/// A click on the card leaves the app in front where it is. AppKit has this
/// for panels only, and Tauri makes windows.
fn prevent_activation(window: &tauri::WebviewWindow) {
    let Ok(pointer) = window.ns_window() else {
        return;
    };
    let window = pointer as *mut AnyObject;
    if window.is_null() {
        return;
    }
    // SAFETY: a live NSWindow on the main thread, asked first whether it knows
    // the call.
    unsafe {
        let selector = objc2::sel!(_setPreventsActivation:);
        let known: Bool = msg_send![window, respondsToSelector: selector];
        if known.as_bool() {
            let _: () = msg_send![window, _setPreventsActivation: Bool::YES];
        }
    }
}

/// The page's margin around the card, for its shadow.
const MARGIN: f64 = 20.0;

pub fn pointer_over(app: &AppHandle) -> bool {
    let (Some(window), Ok(Some(primary)), Ok(cursor)) = (
        app.get_webview_window(LABEL),
        app.primary_monitor(),
        app.cursor_position(),
    ) else {
        return false;
    };
    let (Ok(at), Ok(size), Ok(scale)) = (
        window.outer_position(),
        window.outer_size(),
        window.scale_factor(),
    ) else {
        return false;
    };
    let cursor = cursor.to_logical::<f64>(primary.scale_factor());
    let at = at.to_logical::<f64>(scale);
    let size = size.to_logical::<f64>(scale);
    (at.x + MARGIN..at.x + size.width - MARGIN).contains(&cursor.x)
        && (at.y + MARGIN..at.y + size.height - MARGIN).contains(&cursor.y)
}

pub fn show(app: &AppHandle, width: f64, height: f64, card: Card) {
    set_card(card);
    let Some(window) = app.get_webview_window(LABEL) else {
        return;
    };
    let mut screen = SCREEN.lock().unwrap_or_else(|e| e.into_inner());
    let appearing = screen.is_none();
    if appearing {
        // It stays on one screen until it is gone.
        *screen = screen_in_use(app);
    }
    if let Some([left, top, screen_width, screen_height]) = *screen {
        let _ = window.set_size(LogicalSize::new(width, height));
        let _ = window.set_position(LogicalPosition::new(
            left + (screen_width - width) / 2.0,
            top + screen_height - height - BOTTOM,
        ));
    }
    if appearing {
        let target = front_app().0;
        TARGET.store(target, Ordering::SeqCst);
        describe_text_fields(target, true);
        if let Ok(pointer) = window.ns_window() {
            if !pointer.is_null() {
                // SAFETY: a live NSWindow, on the main thread. Unlike `show`,
                // this neither activates Grove nor takes the keyboard.
                let _: () = unsafe { msg_send![pointer as *mut AnyObject, orderFrontRegardless] };
            }
        }
    }
}

pub fn prepare(app: &AppHandle) {
    let up = SCREEN.lock().unwrap_or_else(|e| e.into_inner()).is_some();
    if !up {
        show(app, 200.0, 80.0, Card::default());
    }
}

pub fn hide(app: &AppHandle) {
    set_card(Card::default());
    describe_text_fields(DESCRIBED.load(Ordering::SeqCst), false);
    *SCREEN.lock().unwrap_or_else(|e| e.into_inner()) = None;
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.hide();
    }
}

// ─── Keys ───────────────────────────────────────────────────────────────────

/// Keys are watched while dictation is on and macOS allows it; the permission
/// may come (or go) at any time.
fn watch_keys() {
    const SESSION: u32 = 1;
    const KEY_EVENTS: u64 = 1 << 10 | 1 << 11 | 1 << 12;
    let mut tap: Ref = std::ptr::null();
    loop {
        let on = SHORTCUTS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some();
        let wanted = on && trusted();
        // SAFETY: the port and its source belong to this thread and its run
        // loop; both are released exactly once.
        unsafe {
            if wanted && tap.is_null() {
                tap = CGEventTapCreate(SESSION, 0, 0, KEY_EVENTS, on_key, std::ptr::null_mut());
                if !tap.is_null() {
                    let source = CFMachPortCreateRunLoopSource(std::ptr::null(), tap, 0);
                    CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopCommonModes);
                    CFRelease(source);
                    CGEventTapEnable(tap, true);
                }
            } else if !wanted && !tap.is_null() {
                CGEventTapEnable(tap, false);
                CFMachPortInvalidate(tap);
                CFRelease(tap);
                tap = std::ptr::null();
            } else if !tap.is_null() && !CGEventTapIsEnabled(tap) {
                // macOS switches a tap off when it once answered late.
                CGEventTapEnable(tap, true);
            }
            if tap.is_null() {
                std::thread::sleep(Duration::from_secs(1));
            } else {
                CFRunLoopRunInMode(kCFRunLoopDefaultMode, 1.0, 0);
            }
        }
    }
}

fn now_ms() -> u64 {
    static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64
}

extern "C" fn on_key(_proxy: Ref, kind: u32, event: Ref, _info: *mut c_void) -> Ref {
    const KEY_DOWN: u32 = 10;
    const KEY_UP: u32 = 11;
    const FLAGS_CHANGED: u32 = 12;
    if !matches!(kind, KEY_DOWN | KEY_UP | FLAGS_CHANGED) || event.is_null() {
        return event;
    }
    // SAFETY: `event` is alive for the length of this call.
    let (code, repeat, flags) = unsafe {
        (
            CGEventGetIntegerValueField(event, 9) as u16,
            CGEventGetIntegerValueField(event, 8) != 0,
            CGEventGetFlags(event),
        )
    };
    let down = match kind {
        KEY_DOWN => true,
        KEY_UP => false,
        // One bit per physical modifier key says whether it went down or up.
        _ => {
            let bit = match code {
                59 => 0x1,
                56 => 0x2,
                60 => 0x4,
                55 => 0x8,
                54 => 0x10,
                58 => 0x20,
                61 => 0x40,
                62 => 0x2000,
                _ => return event,
            };
            flags & bit != 0
        }
    };
    let press = Press {
        code,
        down,
        repeat,
        shift: flags & (1 << 17) != 0,
        ctrl: flags & (1 << 18) != 0,
        alt: flags & (1 << 19) != 0,
        cmd: flags & (1 << 20) != 0,
        at: now_ms(),
    };
    let meaning = {
        let shortcuts = SHORTCUTS.lock().unwrap_or_else(|e| e.into_inner());
        let Some(shortcuts) = shortcuts.as_ref() else {
            return event;
        };
        let card = *CARD.lock().unwrap_or_else(|e| e.into_inner());
        let mut keys = KEYS.lock().unwrap_or_else(|e| e.into_inner());
        read_press(press, shortcuts, keys.get_or_insert_default(), card)
    };
    if let Some(name) = meaning.event {
        let app = APP.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some(app) = app {
            // The tap has to answer at once: the page is told from elsewhere.
            tauri::async_runtime::spawn(async move {
                let _ = app.emit_to(LABEL, "dictation:key", name);
            });
        }
    }
    if meaning.swallow {
        std::ptr::null()
    } else {
        event
    }
}

// ─── The paste ──────────────────────────────────────────────────────────────

/// A main-thread closure's result.
async fn on_main<T: Send + 'static>(
    app: &AppHandle,
    run: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(run());
    })
    .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}

fn ns_string(text: &str) -> *mut AnyObject {
    let class = AnyClass::get("NSString").expect("Foundation is loaded");
    let bytes = text.as_ptr().cast::<c_void>();
    // SAFETY: the bytes are UTF-8 (encoding 4) and copied by the call.
    unsafe {
        let object: *mut AnyObject = msg_send![class, alloc];
        let object: *mut AnyObject =
            msg_send![object, initWithBytes: bytes, length: text.len(), encoding: 4usize];
        msg_send![object, autorelease]
    }
}

pub fn copy(text: &str) {
    autoreleasepool(|_| {
        let Some(class) = AnyClass::get("NSPasteboard") else {
            return;
        };
        // SAFETY: plain AppKit calls with live objects.
        unsafe {
            let board: *mut AnyObject = msg_send![class, generalPasteboard];
            let _: isize = msg_send![board, clearContents];
            let _: Bool = msg_send![board, setString: ns_string(text), forType: ns_string("public.utf8-plain-text")];
        }
    });
}

/// Process id and name of the app in front.
fn front_app() -> (i32, String) {
    autoreleasepool(|_| {
        let Some(class) = AnyClass::get("NSWorkspace") else {
            return (0, String::new());
        };
        // SAFETY: plain AppKit calls; every object is checked before use.
        unsafe {
            let workspace: *mut AnyObject = msg_send![class, sharedWorkspace];
            let app: *mut AnyObject = msg_send![workspace, frontmostApplication];
            if app.is_null() {
                return (0, String::new());
            }
            let pid: i32 = msg_send![app, processIdentifier];
            let name: *mut AnyObject = msg_send![app, localizedName];
            if name.is_null() {
                return (pid, String::new());
            }
            let text: *const std::ffi::c_char = msg_send![name, UTF8String];
            if text.is_null() {
                return (pid, String::new());
            }
            let name = std::ffi::CStr::from_ptr(text).to_string_lossy();
            (pid, name.into_owned())
        }
    })
}

fn activate(pid: i32) {
    autoreleasepool(|_| {
        let Some(class) = AnyClass::get("NSRunningApplication") else {
            return;
        };
        // SAFETY: plain AppKit calls; the app may be gone and is checked.
        unsafe {
            let app: *mut AnyObject =
                msg_send![class, runningApplicationWithProcessIdentifier: pid];
            if !app.is_null() {
                let _: Bool = msg_send![app, activateWithOptions: 2usize];
            }
        }
    });
}

/// Roles that take text, whatever else the app says about them.
const TEXT: [&str; 3] = ["AXTextArea", "AXTextField", "AXComboBox"];
/// Roles a paste would do something else to, or nothing.
const NO_TEXT: [&str; 14] = [
    "AXButton",
    "AXCheckBox",
    "AXRadioButton",
    "AXPopUpButton",
    "AXMenuButton",
    "AXMenuItem",
    "AXImage",
    "AXList",
    "AXOutline",
    "AXTable",
    "AXBrowser",
    "AXRow",
    "AXSlider",
    "AXToolbar",
];

/// Where the caret is in the app in front.
#[derive(Debug, PartialEq)]
enum Focus {
    Text,
    /// Nothing there takes text.
    Elsewhere,
    /// A page or a window: a paste does no harm, and most likely nothing.
    Page,
    /// The app doesn't say. Many that take text don't.
    Unknown,
}

fn with_name<T>(name: &str, run: impl FnOnce(Ref) -> T) -> Option<T> {
    const UTF8: u32 = 0x0800_0100;
    let name = CString::new(name).ok()?;
    // SAFETY: the string is made, lent out and released here.
    unsafe {
        let text = CFStringCreateWithCString(std::ptr::null(), name.as_ptr(), UTF8);
        if text.is_null() {
            return None;
        }
        let value = run(text);
        CFRelease(text);
        Some(value)
    }
}

/// An attribute's value, to be released, or the error.
fn attribute(element: Ref, name: &str) -> Result<Ref, i32> {
    const NO_VALUE: i32 = -25212;
    with_name(name, |name| {
        let mut value: Ref = std::ptr::null();
        // SAFETY: `element` is alive, and the value is the caller's.
        match unsafe { AXUIElementCopyAttributeValue(element, name, &mut value) } {
            0 if value.is_null() => Err(NO_VALUE),
            0 => Ok(value),
            error => Err(error),
        }
    })
    .unwrap_or(Err(NO_VALUE))
}

fn focus(pid: i32) -> Focus {
    const UTF8: u32 = 0x0800_0100;
    const NO_VALUE: i32 = -25212;
    // SAFETY: every created or copied object is released once, and the role is
    // checked to be a string before it is read as one.
    unsafe {
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            return Focus::Unknown;
        }
        AXUIElementSetMessagingTimeout(app, 0.5);
        let element = attribute(app, "AXFocusedUIElement");
        CFRelease(app);
        let element = match element {
            Ok(element) => element,
            Err(NO_VALUE) => return Focus::Page,
            Err(_) => return Focus::Unknown,
        };
        let role = attribute(element, "AXRole").ok().and_then(|role| {
            let mut buffer = [0i8; 128];
            let read = CFGetTypeID(role) == CFStringGetTypeID()
                && CFStringGetCString(role, buffer.as_mut_ptr(), buffer.len() as isize, UTF8) != 0;
            CFRelease(role);
            read.then(|| {
                std::ffi::CStr::from_ptr(buffer.as_ptr())
                    .to_string_lossy()
                    .into_owned()
            })
        });
        // Rich text in web pages is often a plain group that can be edited.
        let inside_editable = || {
            ["AXEditableAncestor", "AXHighestEditableAncestor"]
                .iter()
                .any(|name| {
                    attribute(element, name)
                        .map(|found| CFRelease(found))
                        .is_ok()
                })
        };
        let can_insert = || {
            with_name("AXSelectedText", |name| {
                let mut settable = 0u8;
                AXUIElementIsAttributeSettable(element, name, &mut settable) == 0 && settable != 0
            })
            .unwrap_or(false)
        };
        let focus = match role.as_deref() {
            Some(role) if TEXT.contains(&role) => Focus::Text,
            Some(role) if NO_TEXT.contains(&role) => Focus::Elsewhere,
            _ if inside_editable() => Focus::Text,
            Some("AXWebArea" | "AXWindow" | "AXApplication") => Focus::Page,
            _ if can_insert() => Focus::Text,
            _ => Focus::Unknown,
        };
        CFRelease(element);
        focus
    }
}

/// Electron apps say where the caret is only once asked to; it takes them a
/// moment, so they are asked when the recording starts.
fn describe_text_fields(pid: i32, on: bool) {
    if pid == 0 || pid == std::process::id() as i32 || !trusted() {
        return;
    }
    DESCRIBED.store(if on { pid } else { 0 }, Ordering::SeqCst);
    // The other app answers in its own time.
    std::thread::spawn(move || {
        // SAFETY: the element is made and released here.
        unsafe {
            let app = AXUIElementCreateApplication(pid);
            if app.is_null() {
                return;
            }
            AXUIElementSetMessagingTimeout(app, 0.5);
            let value = if on { kCFBooleanTrue } else { kCFBooleanFalse };
            with_name("AXManualAccessibility", |name| {
                AXUIElementSetAttributeValue(app, name, value)
            });
            CFRelease(app);
        }
    });
}

fn press_paste() {
    const V: u16 = 9;
    const COMMAND: u64 = 1 << 20;
    for down in [true, false] {
        // SAFETY: the event is created, posted and released here.
        unsafe {
            let event = CGEventCreateKeyboardEvent(std::ptr::null(), V, down);
            if event.is_null() {
                return;
            }
            // Only Command, whatever else is still held.
            CGEventSetFlags(event, COMMAND);
            CGEventPost(0, event);
            CFRelease(event);
        }
    }
}

pub async fn deliver(app: AppHandle, text: String) -> Result<Delivered, String> {
    let main = app.get_webview_window("main");
    let (mut front, was_in_grove) = on_main(&app, move || {
        copy(&text);
        let focused = main.is_some_and(|window| window.is_focused().unwrap_or(false));
        (front_app(), focused)
    })
    .await?;
    // A click on the card brought Grove forward: go back to where the user was.
    let own = std::process::id() as i32;
    let target = TARGET.load(Ordering::SeqCst);
    if front.0 == own && !was_in_grove && target != 0 && target != own {
        on_main(&app, move || activate(target)).await?;
        for _ in 0..10 {
            tokio::time::sleep(Duration::from_millis(50)).await;
            front = on_main(&app, front_app).await?;
            if front.0 == target {
                break;
            }
        }
    }
    let pid = front.0;
    let focus = if pid == 0 || !trusted() {
        Focus::Elsewhere
    } else {
        tokio::task::spawn_blocking(move || focus(pid))
            .await
            .map_err(|e| e.to_string())?
    };
    if focus != Focus::Elsewhere {
        on_main(&app, press_paste).await?;
    }
    Ok(Delivered {
        pasted: matches!(focus, Focus::Text | Focus::Unknown),
        app: front.1,
    })
}

// ─── The sound output ───────────────────────────────────────────────────────

/// The device Grove muted, until it is given back.
static MUTED: Mutex<Option<u32>> = Mutex::new(None);

const MUTE: Address = Address {
    selector: four(b"mute"),
    scope: four(b"outp"),
    element: 0,
};

/// Left behind while muted, for the next start should Grove not get to undo it.
fn marker() -> std::path::PathBuf {
    crate::storage::grove_dir().join("sound-muted")
}

fn read_u32(object: u32, address: &Address) -> Option<u32> {
    let mut value = 0u32;
    let mut size = size_of::<u32>() as u32;
    // SAFETY: `value` has room for the `size` bytes asked for.
    let error = unsafe {
        AudioObjectGetPropertyData(
            object,
            address,
            0,
            std::ptr::null(),
            &mut size,
            (&raw mut value).cast(),
        )
    };
    (error == 0).then_some(value)
}

fn set_mute(device: u32, on: bool) -> bool {
    let value = u32::from(on);
    // SAFETY: passes four bytes, as this property takes.
    unsafe {
        AudioObjectSetPropertyData(
            device,
            &MUTE,
            0,
            std::ptr::null(),
            size_of::<u32>() as u32,
            (&raw const value).cast(),
        ) == 0
    }
}

fn output_device() -> Option<u32> {
    const SYSTEM: u32 = 1;
    let default = Address {
        selector: four(b"dOut"),
        scope: four(b"glob"),
        element: 0,
    };
    read_u32(SYSTEM, &default).filter(|device| *device != 0)
}

fn mutable(device: u32) -> bool {
    let mut settable = 0u8;
    // SAFETY: only asks about a property.
    unsafe {
        AudioObjectHasProperty(device, &MUTE) != 0
            && AudioObjectIsPropertySettable(device, &MUTE, &mut settable) == 0
            && settable != 0
    }
}

pub fn can_mute() -> bool {
    output_device().is_some_and(mutable)
}

pub fn mute() {
    let mut muted = MUTED.lock().unwrap_or_else(|e| e.into_inner());
    if muted.is_some() {
        return;
    }
    let Some(device) = output_device().filter(|device| mutable(*device)) else {
        return;
    };
    // Already silent: nothing to do, and nothing to give back.
    if read_u32(device, &MUTE) != Some(0) {
        return;
    }
    let _ = std::fs::write(marker(), b"");
    if set_mute(device, true) {
        *muted = Some(device);
    } else {
        let _ = std::fs::remove_file(marker());
    }
}

/// Also run when Grove starts and quits.
pub fn restore_sound() {
    let device = MUTED.lock().unwrap_or_else(|e| e.into_inner()).take();
    let left_behind = marker().exists();
    if let Some(device) = device.or_else(|| left_behind.then(output_device).flatten()) {
        set_mute(device, false);
    }
    if left_behind {
        let _ = std::fs::remove_file(marker());
    }
}
