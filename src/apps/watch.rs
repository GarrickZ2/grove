//! Hot reload: a change under any App's `source/` is synced shortly after.

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashSet;
use std::path::Path;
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
    let (tx, rx) = mpsc::channel::<String>();
    let base = root.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let Ok(event) = event else { return };
        if matches!(event.kind, notify::EventKind::Access(_)) {
            return;
        }
        for path in &event.paths {
            if let Some(id) = changed_app(&base, path) {
                let _ = tx.send(id);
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
                while let Ok(id) = rx.recv_timeout(SETTLE) {
                    changed.insert(id);
                }
                for id in changed {
                    // Apps no one has opened are synced when they are.
                    if super::store::get(&id).is_ok_and(|app| app.is_some()) {
                        let _ = super::sync(&id);
                    }
                }
            }
        })?;
    Ok(())
}

/// The App whose source a path belongs to.
fn changed_app(root: &Path, path: &Path) -> Option<String> {
    let mut parts = path.strip_prefix(root).ok()?.iter();
    let id = parts.next()?.to_str()?;
    if !super::is_id(id) || parts.next()? != "source" {
        return None;
    }
    if parts
        .next()
        .is_some_and(|part| super::SKIPPED.iter().any(|skipped| part == *skipped))
    {
        return None;
    }
    Some(id.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_source_changes_count() {
        let root = Path::new("/r");
        let app = |path: &str| changed_app(root, Path::new(path));
        assert_eq!(
            app("/r/0123456789ab/source/web/index.html").as_deref(),
            Some("0123456789ab")
        );
        assert_eq!(app("/r/0123456789ab/source/.git/index"), None);
        assert_eq!(app("/r/0123456789ab/current/app.json"), None);
        assert_eq!(app("/r/0123456789ab/data.sqlite-wal"), None);
        assert_eq!(app("/r/other/source/x"), None);
    }
}
