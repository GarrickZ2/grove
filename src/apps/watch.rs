//! Hot reload: a change under any App's `source/` is synced shortly after.

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

/// An Agent often writes several files in a row.
const SETTLE: Duration = Duration::from_millis(250);

static WATCHER: OnceLock<RecommendedWatcher> = OnceLock::new();

/// Watch every App, and catch up with what changed while Grove was closed.
pub fn start() {
    let root = super::root();
    if let Err(error) = watch(&root) {
        eprintln!("[apps] changes won't reload by themselves: {error}");
    }
}

fn watch(root: &Path) -> Result<(), Box<dyn std::error::Error>> {
    use crate::platform::CanonicalPath;
    if WATCHER.get().is_some() {
        return Ok(());
    }
    std::fs::create_dir_all(root)?;
    let root = root.canonical()?;
    let (tx, rx) = mpsc::channel::<(String, Part)>();
    let base = root.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let Ok(event) = event else { return };
        if matches!(event.kind, notify::EventKind::Access(_)) {
            return;
        }
        for path in &event.paths {
            if let Some(id) = asked_to_open(&base, path) {
                let _ = tx.send((id, Part::Asked));
            } else if let Some(changed) = changed_app(&base, path) {
                let _ = tx.send(changed);
            }
        }
    })?;
    watcher.watch(&root, RecursiveMode::Recursive)?;
    let _ = WATCHER.set(watcher);
    std::thread::Builder::new()
        .name("grove-apps".into())
        .spawn(move || {
            while let Ok(first) = rx.recv() {
                let mut changed = HashSet::from([first]);
                while let Ok(next) = rx.recv_timeout(SETTLE) {
                    changed.insert(next);
                }
                for (id, part) in changed {
                    if part == Part::Asked {
                        open_asked(&id);
                        continue;
                    }
                    if part == Part::Data {
                        if super::changed_outside(&id) {
                            super::announce(&id, super::Change::Data);
                        }
                        continue;
                    }
                    // Apps no one has opened are synced when they are.
                    if super::store::get(&id).is_ok_and(|app| app.is_some()) {
                        let _ = super::sync(&id);
                    }
                }
            }
        })?;
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Part {
    Source,
    /// Its database. Another Grove on this folder may be the one writing.
    Data,
    /// An installed App was started: see `on_open`.
    Asked,
}

/// Where the icon of an installed App leaves a file named after the App, for
/// a Grove with windows to find. It says what `app_open` needs.
pub fn asked_dir() -> PathBuf {
    super::root().join(".open")
}

type Opener = Box<dyn Fn(String, String) + Send + Sync>;
static OPENER: OnceLock<Opener> = OnceLock::new();
/// Older than this, whoever asked has given up.
const ASKED_MAX: Duration = Duration::from_secs(120);

/// `open(id, what the file says)` runs for each App asked for, those from
/// before Grove was up included.
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub fn on_open(open: impl Fn(String, String) + Send + Sync + 'static) {
    let _ = std::fs::create_dir_all(asked_dir());
    if OPENER.set(Box::new(open)).is_err() {
        return;
    }
    for entry in std::fs::read_dir(asked_dir())
        .into_iter()
        .flatten()
        .flatten()
    {
        open_asked(&entry.file_name().to_string_lossy());
    }
}

fn asked_to_open(root: &Path, path: &Path) -> Option<String> {
    let id = path.strip_prefix(root.join(".open")).ok()?.to_str()?;
    super::is_id(id).then(|| id.to_string())
}

fn open_asked(id: &str) {
    let (Some(open), true) = (OPENER.get(), super::is_id(id)) else {
        return;
    };
    let file = asked_dir().join(id);
    let age = std::fs::metadata(&file)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|at| at.elapsed().ok())
        .unwrap_or_default();
    let Ok(asked) = std::fs::read_to_string(&file) else {
        return;
    };
    // Whoever removes it opens it, when two Groves see it.
    if std::fs::remove_file(&file).is_ok() && age < ASKED_MAX {
        open(id.to_string(), asked);
    }
}

/// The App a path belongs to, and which part of it.
fn changed_app(root: &Path, path: &Path) -> Option<(String, Part)> {
    let mut parts = path.strip_prefix(root).ok()?.iter();
    let id = parts.next()?.to_str()?;
    if !super::is_id(id) {
        return None;
    }
    match parts.next()?.to_str()? {
        "source" => {}
        "data.sqlite" | "data.sqlite-wal" => return Some((id.to_string(), Part::Data)),
        _ => return None,
    }
    if parts
        .next()
        .is_some_and(|part| super::SKIPPED.iter().any(|skipped| part == *skipped))
    {
        return None;
    }
    Some((id.to_string(), Part::Source))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_source_changes_count() {
        let root = Path::new("/r");
        let app = |path: &str| changed_app(root, Path::new(path));
        assert_eq!(
            app("/r/0123456789ab/source/web/index.html"),
            Some(("0123456789ab".into(), Part::Source))
        );
        assert_eq!(app("/r/0123456789ab/source/.git/index"), None);
        assert_eq!(app("/r/0123456789ab/current/app.json"), None);
        assert_eq!(
            app("/r/0123456789ab/data.sqlite-wal"),
            Some(("0123456789ab".into(), Part::Data))
        );
        assert_eq!(app("/r/0123456789ab/data.sqlite-shm"), None);
        assert_eq!(app("/r/other/source/x"), None);
    }
}
