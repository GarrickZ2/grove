//! Voice input for any app (macOS desktop): a small floating card that records,
//! the keys that start it from anywhere, and the paste into the app in front.
//!
//! The card is a page (`dictation.html`) in a window that never takes the
//! keyboard, so the text field the user is in keeps its caret. The page runs
//! the recording; this module tells it which keys were pressed and hands the
//! text over. Elsewhere than macOS every command says it is unsupported.

// Reading keys is plain code, tested everywhere but called only on macOS.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Shortcuts {
    /// `KeyboardEvent.code` of a modifier, or `KeyboardEvent.key`.
    pub push_to_talk: String,
    /// "Cmd+Shift+H", or "Double+AltRight" for that key tapped twice.
    pub toggle: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// This is a Mac's desktop app.
    supported: bool,
    /// macOS lets Grove read keys and paste in other apps.
    trusted: bool,
    /// The current sound output can be muted.
    can_mute: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Delivered {
    /// False when nothing in front takes text: the clipboard has it.
    pasted: bool,
    app: String,
}

/// One key press, as far as the shortcuts care.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Press {
    code: u16,
    down: bool,
    repeat: bool,
    cmd: bool,
    ctrl: bool,
    alt: bool,
    shift: bool,
    /// Milliseconds on any steady clock.
    at: u64,
}

/// What is remembered from one press to the next.
#[derive(Debug, Default)]
struct Keys {
    /// Push to talk is down.
    held: bool,
    /// A modifier being tapped twice: its code, how far it got, and when.
    tap: (u16, u8, u64),
}

/// The longest a tap is held, and the longest wait for the second.
const TAP_MS: u64 = 300;

impl Keys {
    /// The modifier that was just tapped for the second time, alone.
    fn tapped_twice(&mut self, press: Press) -> Option<u16> {
        if press.repeat {
            return None;
        }
        let (code, step, at) = self.tap;
        let soon = press.code == code && press.at.saturating_sub(at) <= TAP_MS;
        let step = match (is_modifier(press.code), press.down) {
            (false, _) => 0,
            (true, true) if step == 2 && soon => 3,
            (true, true) => 1,
            (true, false) if step == 1 && soon => 2,
            (true, false) if step == 3 && soon => {
                self.tap = (0, 0, 0);
                return Some(code);
            }
            (true, false) => 0,
        };
        self.tap = (press.code, step, press.at);
        None
    }
}

/// What the card on screen takes keys for.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Card {
    /// Escape cancels.
    busy: bool,
    /// Enter finishes: recording, started with the toggle.
    finishable: bool,
}

/// What a press means to the page, and whether the app in front should not see it.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Meaning {
    event: Option<&'static str>,
    swallow: bool,
}

const ESCAPE: u16 = 53;
const ENTER: u16 = 36;

/// Names as the settings page records them (US positions).
fn key_name(code: u16) -> &'static str {
    match code {
        0 => "A",
        1 => "S",
        2 => "D",
        3 => "F",
        4 => "H",
        5 => "G",
        6 => "Z",
        7 => "X",
        8 => "C",
        9 => "V",
        11 => "B",
        12 => "Q",
        13 => "W",
        14 => "E",
        15 => "R",
        16 => "Y",
        17 => "T",
        18 => "1",
        19 => "2",
        20 => "3",
        21 => "4",
        22 => "6",
        23 => "5",
        24 => "=",
        25 => "9",
        26 => "7",
        27 => "-",
        28 => "8",
        29 => "0",
        30 => "]",
        31 => "O",
        32 => "U",
        33 => "[",
        34 => "I",
        35 => "P",
        36 => "Enter",
        37 => "L",
        38 => "J",
        39 => "'",
        40 => "K",
        41 => ";",
        42 => "\\",
        43 => ",",
        44 => "/",
        45 => "N",
        46 => "M",
        47 => ".",
        48 => "Tab",
        49 => "Space",
        50 => "`",
        51 => "Backspace",
        53 => "Escape",
        54 => "MetaRight",
        55 => "MetaLeft",
        56 => "ShiftLeft",
        58 => "AltLeft",
        59 => "ControlLeft",
        60 => "ShiftRight",
        61 => "AltRight",
        62 => "ControlRight",
        96 => "F5",
        97 => "F6",
        98 => "F7",
        99 => "F3",
        100 => "F8",
        101 => "F9",
        103 => "F11",
        105 => "F13",
        106 => "F16",
        107 => "F14",
        109 => "F10",
        111 => "F12",
        113 => "F15",
        115 => "Home",
        116 => "PageUp",
        117 => "Delete",
        118 => "F4",
        119 => "End",
        120 => "F2",
        121 => "PageDown",
        122 => "F1",
        123 => "ArrowLeft",
        124 => "ArrowRight",
        125 => "ArrowDown",
        126 => "ArrowUp",
        _ => "",
    }
}

fn is_modifier(code: u16) -> bool {
    matches!(code, 54..=62)
}

fn read_press(press: Press, shortcuts: &Shortcuts, keys: &mut Keys, card: Card) -> Meaning {
    let nothing = Meaning {
        event: None,
        swallow: false,
    };
    let name = key_name(press.code);
    if name.is_empty() {
        return nothing;
    }
    if let Some(code) = keys.tapped_twice(press) {
        if shortcuts.toggle.strip_prefix("Double+") == Some(key_name(code)) {
            keys.held = false;
            return Meaning {
                event: Some("toggle"),
                swallow: false,
            };
        }
    }
    // A bare space is recorded as the character it types.
    let is_ptt =
        name == shortcuts.push_to_talk || (name == "Space" && shortcuts.push_to_talk == " ");
    if is_ptt {
        // A key that types nothing is Grove's alone; a letter still types.
        let swallow = name.starts_with('F') && name.len() > 1;
        let event = match (press.down, press.repeat, keys.held) {
            (true, false, false) => {
                keys.held = true;
                Some("ptt-down")
            }
            (false, _, true) => {
                keys.held = false;
                Some("ptt-up")
            }
            _ => None,
        };
        return Meaning {
            event,
            swallow: swallow || (press.down && press.repeat),
        };
    }
    if !press.down {
        return nothing;
    }
    let plain = !(press.cmd || press.ctrl || press.alt || press.shift);
    let ends = match press.code {
        ESCAPE if card.busy => Some("escape"),
        ENTER if card.finishable && plain => Some("enter"),
        _ => None,
    };
    if let Some(name) = ends {
        return Meaning {
            event: (!press.repeat).then_some(name),
            swallow: true,
        };
    }
    if !is_modifier(press.code) && !shortcuts.toggle.is_empty() {
        let parts: Vec<&str> = shortcuts.toggle.split('+').collect();
        let wants = |name: &str| parts.contains(&name);
        if parts.last() == Some(&name)
            && wants("Cmd") == press.cmd
            && wants("Ctrl") == press.ctrl
            && wants("Alt") == press.alt
            && wants("Shift") == press.shift
        {
            return Meaning {
                event: (!press.repeat).then_some("toggle"),
                swallow: true,
            };
        }
    }
    // Right Command held for ⌘C is not push to talk.
    if keys.held {
        return Meaning {
            event: Some("other"),
            swallow: false,
        };
    }
    nothing
}

#[cfg(target_os = "macos")]
mod mac;

#[cfg(target_os = "macos")]
pub use mac::restore_sound;

/// Turn dictation in other apps on with these shortcuts, or off with none.
#[tauri::command]
pub fn dictation_configure(app: AppHandle, shortcuts: Option<Shortcuts>) -> Result<Status, String> {
    #[cfg(target_os = "macos")]
    mac::configure(&app, shortcuts)?;
    #[cfg(not(target_os = "macos"))]
    let _ = (app, shortcuts);
    Ok(dictation_status())
}

#[tauri::command]
pub fn dictation_status() -> Status {
    #[cfg(target_os = "macos")]
    return Status {
        supported: true,
        trusted: mac::trusted(),
        can_mute: mac::can_mute(),
    };
    #[cfg(not(target_os = "macos"))]
    Status {
        supported: false,
        trusted: false,
        can_mute: false,
    }
}

#[tauri::command]
pub async fn dictation_request_permission() -> Result<(), String> {
    crate::computer::request_permission(crate::computer::Permission::Accessibility).await
}

/// Bring the window up, still empty: WebKit gives a hidden page no microphone.
#[tauri::command]
pub fn dictation_prepare(app: AppHandle) {
    #[cfg(target_os = "macos")]
    mac::prepare(&app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Show the card at this size, at the bottom of the screen in use.
#[tauri::command]
pub fn dictation_show(app: AppHandle, width: f64, height: f64, recording: bool, finishable: bool) {
    #[cfg(target_os = "macos")]
    mac::show(
        &app,
        width,
        height,
        Card {
            busy: recording,
            finishable,
        },
    );
    #[cfg(not(target_os = "macos"))]
    let _ = (app, width, height, recording, finishable);
}

#[tauri::command]
pub fn dictation_hide(app: AppHandle) {
    #[cfg(target_os = "macos")]
    mac::hide(&app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Whether the pointer is on the card. Its page hears little of the pointer
/// while another app is in front.
#[tauri::command]
pub fn dictation_pointer_over(app: AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    return mac::pointer_over(&app);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        false
    }
}

/// Put the text on the clipboard and paste it into the app in front.
#[tauri::command]
pub async fn dictation_deliver(app: AppHandle, text: String) -> Result<Delivered, String> {
    #[cfg(target_os = "macos")]
    return mac::deliver(app, text).await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, text);
        Err("Only the Mac app writes into other apps.".to_string())
    }
}

#[tauri::command]
pub fn dictation_copy(text: String) {
    #[cfg(target_os = "macos")]
    mac::copy(&text);
    #[cfg(not(target_os = "macos"))]
    let _ = text;
}

/// Silence the sound output while recording, and give it back after.
#[tauri::command]
pub fn dictation_mute(on: bool) {
    #[cfg(target_os = "macos")]
    if on {
        mac::mute();
    } else {
        mac::restore_sound();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = on;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn press(code: u16, down: bool) -> Press {
        Press {
            code,
            down,
            repeat: false,
            cmd: false,
            ctrl: false,
            alt: false,
            shift: false,
            at: 0,
        }
    }

    fn keys(push_to_talk: &str, toggle: &str) -> Shortcuts {
        Shortcuts {
            push_to_talk: push_to_talk.to_string(),
            toggle: toggle.to_string(),
        }
    }

    #[test]
    fn a_held_modifier_talks_and_still_reaches_the_app() {
        let keys = keys("MetaRight", "");
        let mut held = Keys::default();
        let mut read = |p| read_press(p, &keys, &mut held, Card::default());
        assert_eq!(
            read(press(54, true)),
            Meaning {
                event: Some("ptt-down"),
                swallow: false
            }
        );
        // ⌘C with that Command key.
        assert_eq!(read(press(8, true)).event, Some("other"));
        assert_eq!(read(press(54, false)).event, Some("ptt-up"));
        assert_eq!(read(press(8, true)).event, None);
        // The left one is another key.
        assert_eq!(read(press(55, true)).event, None);
    }

    #[test]
    fn a_function_key_is_kept_from_the_app_and_a_letter_is_not() {
        let mut held = Keys::default();
        assert!(read_press(press(96, true), &keys("F5", ""), &mut held, Card::default()).swallow);
        let mut held = Keys::default();
        let first = read_press(press(3, true), &keys("F", ""), &mut held, Card::default());
        assert_eq!((first.event, first.swallow), (Some("ptt-down"), false));
        let repeat = Press {
            repeat: true,
            ..press(3, true)
        };
        let again = read_press(repeat, &keys("F", ""), &mut held, Card::default());
        assert_eq!((again.event, again.swallow), (None, true));
    }

    #[test]
    fn a_combination_needs_exactly_its_modifiers() {
        let keys = keys("", "Cmd+Shift+H");
        let mut held = Keys::default();
        let combo = Press {
            cmd: true,
            shift: true,
            ..press(4, true)
        };
        assert_eq!(
            read_press(combo, &keys, &mut held, Card::default()).event,
            Some("toggle")
        );
        let more = Press { alt: true, ..combo };
        assert_eq!(
            read_press(more, &keys, &mut held, Card::default()).event,
            None
        );
    }

    #[test]
    fn escape_belongs_to_grove_only_while_recording() {
        let keys = keys("", "");
        let mut held = Keys::default();
        let escape = press(ESCAPE, true);
        let recording = Card {
            busy: true,
            finishable: true,
        };
        assert!(!read_press(escape, &keys, &mut held, Card::default()).swallow);
        assert_eq!(
            read_press(escape, &keys, &mut held, recording).event,
            Some("escape")
        );
    }
    #[test]
    fn enter_finishes_only_what_the_toggle_started() {
        let keys = keys("AltRight", "Cmd+Shift+H");
        let mut state = Keys::default();
        let held = Card {
            busy: true,
            finishable: false,
        };
        assert!(!read_press(press(ENTER, true), &keys, &mut state, held).swallow);
        let toggled = Card {
            busy: true,
            finishable: true,
        };
        let enter = read_press(press(ENTER, true), &keys, &mut state, toggled);
        assert_eq!((enter.event, enter.swallow), (Some("enter"), true));
        // ⇧Enter stays the app's.
        let more = Press {
            shift: true,
            ..press(ENTER, true)
        };
        assert!(!read_press(more, &keys, &mut state, toggled).swallow);
    }

    #[test]
    fn a_modifier_tapped_twice_toggles() {
        // The same key may be push to talk.
        let keys = keys("AltRight", "Double+AltRight");
        let run = |presses: &[(u16, bool, u64)]| {
            let mut state = Keys::default();
            let mut last = None;
            for (code, down, at) in presses {
                let press = Press {
                    at: *at,
                    ..press(*code, *down)
                };
                last = read_press(press, &keys, &mut state, Card::default()).event;
            }
            last
        };
        let twice = [
            (61, true, 1000),
            (61, false, 1080),
            (61, true, 1200),
            (61, false, 1290),
        ];
        assert_eq!(run(&twice), Some("toggle"));
        // Too slow, held, another key in between, or the other Option key.
        for other in [
            [
                (61, true, 1000),
                (61, false, 1080),
                (61, true, 1500),
                (61, false, 1580),
            ],
            [
                (61, true, 1000),
                (61, false, 1080),
                (61, true, 1200),
                (61, false, 1900),
            ],
            [
                (61, true, 1000),
                (8, true, 1040),
                (61, false, 1080),
                (61, true, 1200),
            ],
            [
                (58, true, 1000),
                (58, false, 1080),
                (58, true, 1200),
                (58, false, 1290),
            ],
        ] {
            assert_ne!(run(&other), Some("toggle"));
        }
    }
}
