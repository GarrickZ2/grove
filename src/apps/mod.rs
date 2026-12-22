//! Apps: small web apps an Agent builds and the user runs in Grove.
//!
//! An App is global. Its Agent edits `source/`; every version that loads is
//! copied to `current/`, which open windows and calls use, so a half-finished
//! edit never breaks a running App. Code runs in a sandbox (`runner`), and
//! everything it asks for is checked and done here (`host`).

pub mod access;
pub mod data;
pub mod host;
pub mod manifest;
pub mod runner;
pub mod skill;
pub mod store;
pub mod tools;
mod watch;

use manifest::Manifest;
use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Instant;

pub use watch::start;

pub const README: &str = include_str!("assets/readme.md");
pub const CLIENT_JS: &str = include_str!("assets/client.js");

const SOURCE_FILES_MAX: usize = 2000;
const SOURCE_BYTES_MAX: u64 = 50 << 20;
const LOGS_MAX: usize = 200;
/// Left out of the version that runs.
const SKIPPED: &[&str] = &[".git", "node_modules", ".DS_Store"];

pub fn root() -> PathBuf {
    crate::storage::grove_dir().join("apps")
}

/// Ids are made by Grove; anything else must not become a path.
pub fn is_id(id: &str) -> bool {
    id.len() == 12
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn dir(id: &str) -> PathBuf {
    root().join(id)
}

pub fn source_dir(id: &str) -> PathBuf {
    dir(id).join("source")
}

pub fn current_dir(id: &str) -> PathBuf {
    dir(id).join("current")
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    /// A new version runs; open windows load it.
    Code,
    /// The App's data or files changed.
    Data,
    /// What it may use, or whether its latest code works, changed.
    Status,
    Deleted,
}

#[derive(Debug, Clone, Serialize)]
pub struct Event {
    pub app: String,
    pub change: Change,
}

static EVENTS: LazyLock<tokio::sync::broadcast::Sender<Event>> =
    LazyLock::new(|| tokio::sync::broadcast::channel(256).0);

pub fn subscribe() -> tokio::sync::broadcast::Receiver<Event> {
    EVENTS.subscribe()
}

pub fn announce(id: &str, change: Change) {
    let _ = EVENTS.send(Event {
        app: id.to_string(),
        change,
    });
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub at: String,
    pub function: String,
    /// `page` or `agent`.
    pub by: &'static str,
    pub ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub lines: Vec<String>,
}

/// A version that loaded.
struct Version {
    digest: String,
    manifest: Manifest,
    server: String,
    functions: Vec<String>,
}

/// An App this process has loaded.
#[derive(Default)]
struct Live {
    version: Mutex<Option<Arc<Version>>>,
    /// Why the latest source does not run, and which source that was.
    broken: Mutex<Option<(String, String)>>,
    db: Mutex<Option<Arc<Mutex<Connection>>>>,
    logs: Mutex<VecDeque<LogEntry>>,
    syncing: Mutex<()>,
}

/// By folder, so tests with their own Grove folder stay apart.
static LIVE: LazyLock<Mutex<HashMap<PathBuf, Arc<Live>>>> = LazyLock::new(Default::default);

fn live(id: &str) -> Arc<Live> {
    LIVE.lock().unwrap().entry(dir(id)).or_default().clone()
}

impl Live {
    fn db(&self, id: &str) -> Result<Arc<Mutex<Connection>>, String> {
        let mut db = self.db.lock().unwrap();
        if let Some(db) = db.as_ref() {
            return Ok(db.clone());
        }
        let opened = Arc::new(Mutex::new(data::open(&dir(id).join("data.sqlite"))?));
        *db = Some(opened.clone());
        Ok(opened)
    }
}

/// The files that make up a version, relative and sorted.
fn version_files(dir: &Path) -> Result<Vec<PathBuf>, String> {
    let mut files = Vec::new();
    let mut bytes = 0;
    let mut pending = vec![PathBuf::new()];
    while let Some(folder) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(dir.join(&folder)) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            if SKIPPED.iter().any(|skipped| name == *skipped) {
                continue;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            // Symlinks are left out: they could bring in files from anywhere.
            if kind.is_dir() {
                pending.push(folder.join(name));
            } else if kind.is_file() {
                bytes += entry.metadata().map(|meta| meta.len()).unwrap_or(0);
                files.push(folder.join(name));
            }
            if files.len() > SOURCE_FILES_MAX || bytes > SOURCE_BYTES_MAX {
                return Err("The app's source is larger than 2000 files or 50 MB. Keep build tools and data outside source/".into());
            }
        }
    }
    files.sort();
    Ok(files)
}

fn digest(dir: &Path) -> Result<String, String> {
    let mut hash = Sha256::new();
    for file in version_files(dir)? {
        let bytes = std::fs::read(dir.join(&file)).unwrap_or_default();
        hash.update(file.to_string_lossy().as_bytes());
        hash.update([0]);
        hash.update((bytes.len() as u64).to_le_bytes());
        hash.update(&bytes);
    }
    Ok(hex::encode(hash.finalize()))
}

/// Read a version and load its code once in the sandbox.
fn load(id: &str, live: &Live, version_dir: &Path, digest: String) -> Result<Version, String> {
    let read = |file: &str| std::fs::read_to_string(version_dir.join(file));
    let manifest = manifest::parse(&read(manifest::FILE).map_err(|_| "app.json is missing")?)?;
    if !version_dir.join("web/index.html").is_file() {
        return Err("web/index.html is missing".into());
    }
    let server = read("server/index.js").unwrap_or_default();
    let db = live.db(id)?;
    let mut functions = Vec::new();
    if !server.trim().is_empty() {
        let outcome = host::check(&host::Scope {
            manifest: &manifest,
            source: &server,
            db: &db,
            files: &dir(id).join("files"),
            folders: &[],
            hosts: &[],
        });
        if let Some(error) = outcome.error {
            return Err(error);
        }
        functions = outcome
            .result
            .and_then(|names| serde_json::from_value(names).ok())
            .unwrap_or_default();
    }
    let conn = db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    data::migrate(&conn, &manifest)?;
    drop(conn);
    Ok(Version {
        digest,
        manifest,
        server,
        functions,
    })
}

/// Make the latest source the current version when it loads. The error says
/// why it does not; the version before it keeps running. Blocking.
pub fn sync(id: &str) -> Result<(), String> {
    let live = live(id);
    let _one = live
        .syncing
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if !source_dir(id).is_dir() {
        return Err("This app's source folder is missing".into());
    }
    // More than one Grove may run on this folder.
    let lock = std::fs::File::create(dir(id).join(".lock")).map_err(|error| error.to_string())?;
    let _ = lock.lock();

    let running = live
        .version
        .lock()
        .unwrap()
        .as_ref()
        .map(|version| version.digest.clone());
    let wanted = digest(&source_dir(id)).map_err(|error| fail(id, &live, "", error))?;
    if running.as_deref() == Some(&wanted) {
        if live.broken.lock().unwrap().take().is_some() {
            announce(id, Change::Status);
        }
        return Ok(());
    }
    if let Some((broken, error)) = live.broken.lock().unwrap().as_ref() {
        if *broken == wanted {
            return Err(error.clone());
        }
    }
    let result = promote(id, &live, &wanted);
    if result.is_err() && running.is_none() {
        // Nothing runs yet in this process: fall back to the last good version.
        let current = current_dir(id);
        if let Ok(version) = digest(&current).and_then(|digest| load(id, &live, &current, digest)) {
            *live.version.lock().unwrap() = Some(Arc::new(version));
        }
    }
    match result {
        Ok(version) => {
            let _ = store::renamed(id, &version.manifest);
            *live.version.lock().unwrap() = Some(Arc::new(version));
            *live.broken.lock().unwrap() = None;
            announce(id, Change::Code);
            Ok(())
        }
        Err(error) => Err(fail(id, &live, &wanted, error)),
    }
}

fn fail(id: &str, live: &Live, digest: &str, error: String) -> String {
    let told = live
        .broken
        .lock()
        .unwrap()
        .replace((digest.to_string(), error.clone()))
        .is_some_and(|(_, before)| before == error);
    if !told {
        announce(id, Change::Status);
    }
    error
}

fn promote(id: &str, live: &Live, wanted: &str) -> Result<Version, String> {
    let (source, current) = (source_dir(id), current_dir(id));
    if digest(&current).is_ok_and(|digest| digest == wanted) {
        return load(id, live, &current, wanted.to_string());
    }
    let text = |error: std::io::Error| error.to_string();
    let (next, old) = (dir(id).join("next"), dir(id).join("old"));
    for leftover in [&next, &old] {
        if leftover.exists() {
            std::fs::remove_dir_all(leftover).map_err(text)?;
        }
    }
    std::fs::create_dir_all(&next).map_err(text)?;
    for file in version_files(&source)? {
        let target = next.join(&file);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(text)?;
        }
        std::fs::copy(source.join(&file), target).map_err(text)?;
    }
    // What was copied may already differ from what was hashed before it.
    let copied = digest(&next)?;
    let loaded = load(id, live, &next, copied);
    if loaded.is_err() {
        let _ = std::fs::remove_dir_all(&next);
        return loaded;
    }
    if current.exists() {
        std::fs::rename(&current, &old).map_err(text)?;
    }
    std::fs::rename(&next, &current).map_err(text)?;
    let _ = std::fs::remove_dir_all(&old);
    let _ = store::changed(id);
    loaded
}

fn version(id: &str) -> Result<Arc<Version>, String> {
    let live = live(id);
    if live.version.lock().unwrap().is_none() {
        let synced = sync(id);
        if live.version.lock().unwrap().is_none() {
            synced?;
        }
    }
    let version = live.version.lock().unwrap().clone();
    version.ok_or_else(|| "This app has no version that runs yet".into())
}

/// What the App runs now and what is wrong with its latest source.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Changes with every version that runs.
    pub version: Option<String>,
    pub error: Option<String>,
    pub functions: Vec<String>,
    pub tables: Vec<String>,
    pub access: Vec<store::AccessItem>,
}

/// Blocking.
pub fn status(id: &str) -> Status {
    let version = version(id).ok();
    let live = live(id);
    let error = live
        .broken
        .lock()
        .unwrap()
        .as_ref()
        .map(|(_, error)| error.clone());
    match version {
        Some(version) => Status {
            version: Some(version.digest.chars().take(16).collect()),
            error,
            functions: version.functions.clone(),
            tables: version.manifest.tables.keys().cloned().collect(),
            access: store::access(id, &version.manifest),
        },
        None => Status {
            error,
            ..Status::default()
        },
    }
}

/// What an App asks to use, without loading one that isn't.
pub fn loaded_access(id: &str) -> Vec<store::AccessItem> {
    let version = live(id).version.lock().unwrap().clone();
    version.map_or_else(Vec::new, |version| store::access(id, &version.manifest))
}

/// Run one function of the current version. Blocking, inside a tokio runtime.
pub fn call(id: &str, function: &str, args: &Value, by: &'static str) -> Result<Value, String> {
    let version = version(id)?;
    let live = live(id);
    let db = live.db(id)?;
    let (folders, hosts) = store::allowed(id, &version.manifest);
    let started = Instant::now();
    let outcome = host::call(
        &host::Scope {
            manifest: &version.manifest,
            source: &version.server,
            db: &db,
            files: &dir(id).join("files"),
            folders: &folders,
            hosts: &hosts,
        },
        function,
        args,
    );
    let mut logs = live.logs.lock().unwrap();
    if logs.len() >= LOGS_MAX {
        logs.pop_front();
    }
    logs.push_back(LogEntry {
        at: chrono::Utc::now().to_rfc3339(),
        function: function.chars().take(80).collect(),
        by,
        ms: started.elapsed().as_millis() as u64,
        error: outcome.error.clone(),
        lines: outcome.logs,
    });
    drop(logs);
    if outcome.changed {
        announce(id, Change::Data);
    }
    match outcome.error {
        Some(error) => Err(error),
        None => Ok(outcome.result.unwrap_or(Value::Null)),
    }
}

pub fn logs(id: &str, limit: usize) -> Vec<LogEntry> {
    let live = live(id);
    let logs = live.logs.lock().unwrap();
    logs.iter().rev().take(limit).cloned().collect()
}

/// One table or file operation, in the form `ctx.db` and `ctx.files` send.
/// Blocking.
pub fn operate(id: &str, message: &Value) -> Result<Value, String> {
    let version = version(id)?;
    let op = message["op"].as_str().unwrap_or("");
    let files = dir(id).join("files");
    let path = message["path"].as_str().unwrap_or("");
    let base64 = message["base64"] == true;
    let result = match op {
        "files.list" if !files.exists() => Ok(serde_json::json!([])),
        "files.list" => access::list(&files, path),
        "files.read" => access::read(&files, path, base64),
        "files.write" => access::write(
            &files,
            path,
            message["content"].as_str().ok_or("content is required")?,
            base64,
        ),
        "files.remove" => access::remove(&files, path),
        _ => {
            let db = live(id).db(id)?;
            let conn = db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            data::run(&conn, &version.manifest, "owner", message)
        }
    }?;
    if data::is_write(op) || matches!(op, "files.write" | "files.remove") {
        announce(id, Change::Data);
    }
    Ok(result)
}

const STARTER_HTML: &str = include_str!("assets/starter.html");
const STARTER_JS: &str = "export default {\n};\n";

/// Make a new App that already opens, with its first commit.
pub fn create(name: &str, description: &str, by: &store::By) -> Result<store::App, String> {
    let manifest = serde_json::json!({ "name": name, "description": description, "tables": {} });
    let text = serde_json::to_string_pretty(&manifest).unwrap_or_default() + "\n";
    let parsed = manifest::parse(&text)?;
    let id: String = uuid::Uuid::new_v4()
        .simple()
        .to_string()
        .chars()
        .take(12)
        .collect();
    let source = source_dir(&id);
    let write = |file: &str, content: &str| {
        let path = source.join(file);
        std::fs::create_dir_all(path.parent().unwrap_or(&source))
            .and_then(|()| std::fs::write(path, content))
            .map_err(|error| error.to_string())
    };
    write(manifest::FILE, &text)?;
    write("web/index.html", STARTER_HTML)?;
    write("server/index.js", STARTER_JS)?;
    // Without git the App still works; there is just no history to go back to.
    if let Err(error) = crate::git::init_with_commit(&source, &format!("Create {}", parsed.name)) {
        eprintln!("[apps] no git history for {id}: {error}");
    }
    let app = store::insert(&id, &parsed, by)?;
    sync(&id)?;
    store::seen(&id, by, &digest(&source)?);
    announce(&id, Change::Status);
    Ok(app)
}

/// Record who changed the source, when it changed since anyone last did.
pub fn attribute(id: &str, by: &store::By) {
    if let Ok(digest) = digest(&source_dir(id)) {
        store::seen(id, by, &digest);
    }
}

/// Delete the App with its code, data and files.
pub fn delete(id: &str) -> Result<(), String> {
    if !is_id(id) {
        return Err("No such app".into());
    }
    LIVE.lock().unwrap().remove(&dir(id));
    match std::fs::remove_dir_all(dir(id)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.to_string()),
        _ => {}
    }
    store::delete(id)?;
    announce(id, Change::Deleted);
    Ok(())
}

#[cfg(test)]
mod tests;
