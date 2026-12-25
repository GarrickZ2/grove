//! Install locally: an App's own icon in ~/Applications, for Spotlight,
//! Launchpad and the Dock. It is only a way in: the code and the data stay in
//! Grove, and opening it starts Grove when Grove isn't running.

use base64::Engine;
use serde::Deserialize;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

fn bundle_id(id: &str) -> String {
    format!("dev.grove.app.{id}")
}

/// Where the user may keep it; they are free to move it.
fn places() -> Vec<PathBuf> {
    dirs::home_dir()
        .map(|home| home.join("Applications"))
        .into_iter()
        .chain([PathBuf::from("/Applications")])
        .collect()
}

fn is_ours(bundle: &Path, id: &str) -> bool {
    std::fs::read_to_string(bundle.join("Contents/Info.plist"))
        .is_ok_and(|plist| plist.contains(&format!("<string>{}</string>", bundle_id(id))))
}

fn find(places: &[PathBuf], id: &str) -> Option<PathBuf> {
    places
        .iter()
        .filter_map(|place| std::fs::read_dir(place).ok())
        .flat_map(|entries| entries.flatten())
        .map(|entry| entry.path())
        .find(|path| path.extension().is_some_and(|ext| ext == "app") && is_ours(path, id))
}

/// Whether this computer has the App's icon; none when it can't have one.
#[tauri::command]
pub async fn app_installed(id: String) -> Option<bool> {
    if !cfg!(target_os = "macos") || crate::cli::gui::is_remote_mode() || !crate::apps::is_id(&id) {
        return None;
    }
    Some(find(&places(), &id).is_some())
}

#[derive(Deserialize)]
pub struct Picture {
    size: u32,
    /// PNG, base64.
    png: String,
}

#[tauri::command]
pub async fn app_install(
    id: String,
    name: String,
    icon: Vec<Picture>,
    machine_base: Option<String>,
) -> Result<(), String> {
    if app_installed(id.clone()).await.is_none() {
        return Err("Apps can be installed only on a Mac, in Grove's own window".into());
    }
    let places = places();
    // Installed before: the new one takes its place, wherever that is.
    let old = find(&places, &id);
    let folder = match old.as_deref().and_then(Path::parent) {
        Some(folder) => folder.to_path_buf(),
        None => places.first().ok_or("No home folder")?.clone(),
    };
    let grove = std::env::current_exe().map_err(|error| error.to_string())?;
    let bundle = Bundle {
        id: &id,
        name: &name,
        icon: icns(&icon)?,
        asked: serde_json::json!({ "name": name, "machineBase": machine_base }).to_string(),
        grove: &stable(&grove),
        inbox: &crate::apps::asked_dir(),
    };
    bundle.write(&folder, old.as_deref())
}

#[tauri::command]
pub async fn app_uninstall(id: String) -> Result<(), String> {
    if !crate::apps::is_id(&id) {
        return Err("Not an app".into());
    }
    while let Some(bundle) = find(&places(), &id) {
        std::fs::remove_dir_all(bundle).map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// Homebrew keeps each version in a folder of its own and links the latest.
fn stable(grove: &Path) -> PathBuf {
    let text = grove.to_string_lossy();
    match text.split_once("/Cellar/") {
        Some((prefix, _)) => Path::new(prefix).join("bin/grove"),
        None => grove.to_path_buf(),
    }
}

/// An `.icns` file is its pictures one after the other.
fn icns(pictures: &[Picture]) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    for picture in pictures {
        let kind: &[u8; 4] = match picture.size {
            128 => b"ic07",
            256 => b"ic08",
            512 => b"ic09",
            1024 => b"ic10",
            _ => return Err("Unknown icon size".into()),
        };
        let png = base64::engine::general_purpose::STANDARD
            .decode(&picture.png)
            .map_err(|error| error.to_string())?;
        if !png.starts_with(b"\x89PNG") {
            return Err("The icon must be a PNG".into());
        }
        body.extend_from_slice(kind);
        body.extend_from_slice(&(png.len() as u32 + 8).to_be_bytes());
        body.extend_from_slice(&png);
    }
    let mut file = b"icns".to_vec();
    file.extend_from_slice(&(body.len() as u32 + 8).to_be_bytes());
    file.extend_from_slice(&body);
    Ok(file)
}

struct Bundle<'a> {
    id: &'a str,
    name: &'a str,
    icon: Vec<u8>,
    /// What the Grove that opens it is told.
    asked: String,
    grove: &'a Path,
    inbox: &'a Path,
}

/// A word the shell takes as it is.
fn quoted(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

fn xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

impl Bundle<'_> {
    fn write(&self, folder: &Path, old: Option<&Path>) -> Result<(), String> {
        let text = |error: std::io::Error| error.to_string();
        std::fs::create_dir_all(folder).map_err(text)?;
        let name: String = self
            .name
            .chars()
            .map(|c| {
                if c == '/' || c == ':' || c.is_control() {
                    '-'
                } else {
                    c
                }
            })
            .collect();
        let name = name.trim().trim_start_matches('.').trim();
        let name = if name.is_empty() { "App" } else { name };
        let free = |path: &PathBuf| !path.exists() || Some(path.as_path()) == old;
        let target = [
            format!("{name}.app"),
            format!("{name} (Grove).app"),
            format!("{name} ({}).app", self.id),
        ]
        .iter()
        .map(|file| folder.join(file))
        .find(free)
        .ok_or("Another app has this name")?;

        // Whole or not at all: Finder must not see half of it.
        let draft = folder.join(format!(".{}.partial", self.id));
        let _ = std::fs::remove_dir_all(&draft);
        let contents = draft.join("Contents");
        std::fs::create_dir_all(contents.join("MacOS")).map_err(text)?;
        std::fs::create_dir_all(contents.join("Resources")).map_err(text)?;
        std::fs::write(contents.join("Info.plist"), self.plist()).map_err(text)?;
        std::fs::write(contents.join("Resources/icon.icns"), &self.icon).map_err(text)?;
        let start = contents.join("MacOS/open");
        std::fs::write(&start, self.script()).map_err(text)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let runs = std::fs::Permissions::from_mode(0o755);
            std::fs::set_permissions(&start, runs).map_err(text)?;
        }
        if let Some(old) = old {
            std::fs::remove_dir_all(old).map_err(text)?;
        }
        std::fs::rename(&draft, &target).map_err(text)
    }

    fn plist(&self) -> String {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>{}</string>
<key>CFBundleName</key><string>{name}</string>
<key>CFBundleDisplayName</key><string>{name}</string>
<key>CFBundleExecutable</key><string>open</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>{}</string>
<key>LSUIElement</key><true/>
</dict></plist>
"#,
            bundle_id(self.id),
            chrono::Utc::now().timestamp(),
            name = xml(self.name),
        )
    }

    /// Leave a note for a Grove that is running, or start one to find it.
    fn script(&self) -> String {
        format!(
            r#"#!/bin/sh
inbox={inbox}
note="$inbox/{id}"
mkdir -p "$inbox"
printf '%s' {asked} > "$inbox/.{id}" && mv "$inbox/.{id}" "$note"
tries=0
while [ -e "$note" ] && [ $tries -lt 20 ]; do sleep 0.1; tries=$((tries + 1)); done
[ -e "$note" ] || exit 0
for grove in {grove} /opt/homebrew/bin/grove /usr/local/bin/grove "$HOME/.cargo/bin/grove"; do
  if [ -x "$grove" ]; then
    cd "$HOME"
    nohup "$grove" gui > /dev/null 2>&1 &
    exit 0
  fi
done
rm -f "$note"
osascript -e 'display alert "Grove was not found" message "This app runs in Grove. Install Grove, then open it again."'
"#,
            inbox = quoted(&self.inbox.to_string_lossy()),
            id = self.id,
            asked = quoted(&self.asked),
            grove = quoted(&self.grove.to_string_lossy()),
        )
    }
}

/// An installed App was started: show its window.
pub fn open_installed(app: &AppHandle, id: String, asked: &str) {
    let asked: serde_json::Value = serde_json::from_str(asked).unwrap_or_default();
    let base = asked["machineBase"].as_str().map(str::to_string);
    let named = asked["name"].as_str().unwrap_or("App").to_string();
    let name = match &base {
        // On another machine; this one does not know its name.
        Some(_) => named,
        None => crate::apps::store::get(&id)
            .ok()
            .flatten()
            .map_or(named, |found| found.name),
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        #[cfg(target_os = "macos")]
        let _ = app.show();
        if let Err(error) = super::app_window::app_open(app, id, name, base).await {
            eprintln!("[apps] could not open an installed app: {error}");
        }
    });
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use std::process::Command;

    const ID: &str = "0123456789ab";

    fn install(folder: &Path, inbox: &Path, grove: &Path, name: &str) {
        let old = find(&[folder.to_path_buf()], ID);
        let bundle = Bundle {
            id: ID,
            name,
            icon: b"icns".to_vec(),
            asked: serde_json::json!({ "name": name }).to_string(),
            grove,
            inbox,
        };
        bundle.write(folder, old.as_deref()).unwrap();
    }

    #[test]
    fn an_installed_app_is_found_renamed_and_never_replaces_another() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("Applications");
        let place = [folder.clone()];
        let other = folder.join("It's <Mine>.app");
        std::fs::create_dir_all(&other).unwrap();
        install(&folder, temp.path(), Path::new("/x"), "It's <Mine>");
        assert_eq!(
            find(&place, ID),
            Some(folder.join("It's <Mine> (Grove).app"))
        );
        install(&folder, temp.path(), Path::new("/x"), "../a/b");
        assert_eq!(find(&place, ID), Some(folder.join("-a-b.app")));
        assert!(other.exists());
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 2);
        let plist = folder.join("-a-b.app/Contents/Info.plist");
        let valid = Command::new("plutil").arg("-lint").arg(plist).output();
        assert!(valid.unwrap().status.success());
        assert_eq!(find(&place, "ffffffffffff"), None);
    }

    #[test]
    fn starting_it_asks_a_running_grove_or_starts_one() {
        let temp = tempfile::tempdir().unwrap();
        let (folder, inbox) = (temp.path().join("Apps"), temp.path().join("it's in"));
        let started = temp.path().join("started");
        let grove = temp.path().join("grove");
        let script = format!("#!/bin/sh\necho \"$1\" > '{}'\n", started.display());
        std::fs::write(&grove, script).unwrap();
        Command::new("chmod")
            .arg("+x")
            .arg(&grove)
            .status()
            .unwrap();
        install(&folder, &inbox, &grove, "It's");
        let run = || {
            let start = folder.join("It's.app/Contents/MacOS/open");
            Command::new(start).status().unwrap()
        };
        let note = inbox.join(ID);
        // One is running and takes the note.
        let taken = std::thread::spawn({
            let note = note.clone();
            move || loop {
                if let Ok(text) = std::fs::read_to_string(&note) {
                    std::fs::remove_file(&note).unwrap();
                    return text;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        });
        assert!(run().success());
        assert_eq!(taken.join().unwrap(), r#"{"name":"It's"}"#);
        assert!(!started.exists());
        // None is: it starts one, which finds the note.
        assert!(run().success());
        for _ in 0..50 {
            if std::fs::read_to_string(&started).is_ok_and(|text| text.trim() == "gui") {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        assert_eq!(std::fs::read_to_string(&started).unwrap().trim(), "gui");
        assert!(note.exists());
    }

    #[test]
    fn a_homebrew_grove_outlives_its_version() {
        let stable = |path: &str| stable(Path::new(path)).display().to_string();
        assert_eq!(
            stable("/opt/homebrew/Cellar/grove/0.17.0/bin/grove"),
            "/opt/homebrew/bin/grove"
        );
        assert_eq!(stable("/x/target/debug/grove"), "/x/target/debug/grove");
    }
}
