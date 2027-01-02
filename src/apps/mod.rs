//! Apps: small web apps an Agent builds and the user runs in Grove.
//!
//! An App is global. Its Agent edits `source/`; every version that loads is
//! copied to `current/`, which open windows and calls use, so a half-finished
//! edit never breaks a running App. Code runs in a sandbox (`runner`), and
//! everything it asks for is checked and done here (`host`).

pub mod access;
mod commands;
pub mod data;
pub mod host;
pub mod manifest;
pub mod runner;
mod schedule;
pub mod share;
pub(crate) mod sign_in;
pub mod skill;
pub mod store;
pub mod tools;
pub mod visitors;
mod watch;

use manifest::{Grant, Manifest, Reach};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Instant;

#[cfg_attr(not(feature = "gui"), allow(unused_imports))]
pub use watch::{asked_dir, on_open};

pub const README: &str = include_str!("assets/readme.md");
pub const CLIENT_JS: &str = include_str!("assets/client.js");

const SOURCE_FILES_MAX: usize = 2000;
const SOURCE_BYTES_MAX: u64 = 50 << 20;
const LOGS_MAX: usize = 200;
/// Left out of the version that runs.
const SKIPPED: &[&str] = &[".git", "node_modules", ".DS_Store"];

/// Reload Apps as they are edited, and call what they schedule.
pub fn start() {
    watch::start();
    schedule::start();
}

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

/// The version other people use.
pub fn release_dir(id: &str) -> PathBuf {
    dir(id).join("release")
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    /// A new version runs; open windows load it.
    Code,
    /// The App's data or files changed.
    Data,
    /// What it may use, or whether it works, changed.
    Status,
    /// What other people use, or who they are, changed.
    Release,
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
    /// `page`, `agent`, `schedule` or `visitor`.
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
    /// A `data:` address.
    icon: Option<String>,
}

/// An App this process has loaded.
#[derive(Default)]
struct Live {
    version: Mutex<Option<Arc<Version>>>,
    /// The released version, once someone used it.
    release: Mutex<Option<Arc<Version>>>,
    /// Why the latest source does not run, and which source that was.
    broken: Mutex<Option<(String, String)>>,
    db: Mutex<Option<Arc<Mutex<Connection>>>>,
    /// SQLite's count of changes other processes made to the data.
    outside: Mutex<Option<i64>>,
    logs: Mutex<VecDeque<LogEntry>>,
    jobs: Mutex<commands::Jobs>,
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
        let conn = data::open(&dir(id).join("data.sqlite"))?;
        *self.outside.lock().unwrap() = conn
            .query_row("PRAGMA data_version", [], |row| row.get(0))
            .ok();
        let opened = Arc::new(Mutex::new(conn));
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
    let mut manifest = manifest::parse(&read(manifest::FILE).map_err(|_| "app.json is missing")?)?;
    if !version_dir.join("web/index.html").is_file() {
        return Err("web/index.html is missing".into());
    }
    let icon = manifest::icon(&manifest, version_dir)?;
    let server = read("server/index.js").unwrap_or_default();
    let db = live.db(id)?;
    let mut functions = Vec::new();
    if !server.trim().is_empty() {
        let outcome = host::check(&host::Scope {
            manifest: &manifest,
            source: &server,
            db: &db,
            files: &dir(id).join("files"),
            reach: &store::Reachable::default(),
            caller: &host::Caller::owner(),
            elevated: false,
        });
        if let Some(error) = outcome.error {
            return Err(error);
        }
        functions = outcome
            .result
            .and_then(|names| serde_json::from_value(names).ok())
            .unwrap_or_default();
    }
    manifest::check_functions(&manifest, &functions)?;
    manifest.fill_roles(&functions);
    let conn = db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    data::migrate(&conn, &manifest)?;
    drop(conn);
    Ok(Version {
        digest,
        manifest,
        server,
        functions,
        icon,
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
            let mut jobs = live.jobs.lock().unwrap();
            jobs.retain_commands(&version.manifest.access.commands);
            *live.version.lock().unwrap() = Some(Arc::new(version));
            drop(jobs);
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
    let next = copy_version(id, &source)?;
    // What was copied may already differ from what was hashed before it.
    let copied = digest(&next)?;
    let loaded = load(id, live, &next, copied);
    if loaded.is_err() {
        let _ = std::fs::remove_dir_all(&next);
        return loaded;
    }
    replace_version(id, &next, &current)?;
    let _ = store::changed(id);
    loaded
}

/// A copy of the version in `from`, not in use yet.
fn copy_version(id: &str, from: &Path) -> Result<PathBuf, String> {
    let text = |error: std::io::Error| error.to_string();
    let next = dir(id).join("next");
    if next.exists() {
        std::fs::remove_dir_all(&next).map_err(text)?;
    }
    std::fs::create_dir_all(&next).map_err(text)?;
    for file in version_files(from)? {
        let target = next.join(&file);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(text)?;
        }
        std::fs::copy(from.join(&file), target).map_err(text)?;
    }
    Ok(next)
}

/// Put `next` where `place` is.
fn replace_version(id: &str, next: &Path, place: &Path) -> Result<(), String> {
    let text = |error: std::io::Error| error.to_string();
    let old = dir(id).join("old");
    if old.exists() {
        std::fs::remove_dir_all(&old).map_err(text)?;
    }
    if place.exists() {
        std::fs::rename(place, &old).map_err(text)?;
    }
    std::fs::rename(next, place).map_err(text)?;
    let _ = std::fs::remove_dir_all(&old);
    Ok(())
}

/// Let people with these roles use what the App is now: the version the user
/// looked at, or nothing. Blocking.
///
/// `reveal` names what the user had in the App before and shows them: tables,
/// and `files`. The rest of it stays theirs.
pub fn release(id: &str, shown: &str, roles: &[String], reveal: &Reveal) -> Result<(), String> {
    share::supported()?;
    let version = version(id)?;
    let live = live(id);
    let _one = live
        .syncing
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let lock = std::fs::File::create(dir(id).join(".lock")).map_err(|error| error.to_string())?;
    let _ = lock.lock();
    if short(&version.digest) != shown {
        return Err("The app changed while you were looking. Check it again.".into());
    }
    if roles.is_empty() {
        return Err("Choose at least one role".into());
    }
    if let Some(unknown) = roles
        .iter()
        .find(|role| !version.manifest.roles.contains_key(*role))
    {
        return Err(format!("This app has no role `{unknown}`"));
    }
    let offered = store::offered(id, &version.manifest);
    if !reveal.access.iter().all(|shared| {
        (offered.iter()).any(|offer| {
            (offer.kind, &offer.name, &offer.value) == (shared.kind, &shared.name, &shared.value)
                && shared.level <= offer.level
        })
    }) {
        return Err("What the app can use changed while you were looking. Check it again.".into());
    }
    // While the version before this one is still in place.
    let mut hidden = hidden_now(id, &version.manifest)?;
    hidden
        .tables
        .retain(|table, _| !reveal.tables.contains(table));
    if reveal.files {
        hidden.files.clear();
    }
    let next = copy_version(id, &current_dir(id))?;
    if digest(&next)? != version.digest {
        return Err("The app changed while you were looking. Check it again.".into());
    }
    replace_version(id, &next, &release_dir(id))?;
    share::set_release(id, &version.digest, roles, &hidden, &reveal.access)?;
    *live.release.lock().unwrap() = Some(version);
    announce(id, Change::Release);
    Ok(())
}

/// What of the user's own people get from now on: what was in the App before,
/// and folders and hosts outside it.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Reveal {
    #[serde(default)]
    access: Vec<store::Shared>,
    #[serde(default)]
    tables: Vec<String>,
    #[serde(default)]
    files: bool,
}

/// What a release now keeps from people unless the user shows it: what was
/// kept until now, or everything of the user's when the App was not shared.
fn hidden_now(id: &str, manifest: &Manifest) -> Result<host::Hidden, String> {
    let before = share::release(id)?;
    let mut hidden = host::Hidden::default();
    // By the version that offers it: what no role could see was never shown.
    // Loading it uses the database, so this comes before holding that.
    let shared_tables = &match &before {
        Some(_) => released(id).ok().map(|(version, _)| version),
        None => None,
    };
    let db = live(id).db(id)?;
    let conn = db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    for table in manifest.tables.keys() {
        let kept = before
            .as_ref()
            .and_then(|release| release.hidden.tables.get(table).copied());
        let was_there = shared_tables
            .as_ref()
            .is_some_and(|version| version.manifest.tables.contains_key(table));
        let up_to = match kept {
            Some(kept) => kept,
            None if was_there => 0,
            None => i64::MAX,
        };
        let (rows, last) = data::owner_rows(&conn, table, up_to)?;
        if rows > 0 {
            hidden.tables.insert(table.clone(), last);
        }
    }
    drop(conn);
    hidden.files = match before {
        Some(release) => release.hidden.files,
        None => {
            let files = dir(id).join("files");
            access::walkdir_files(&files)
                .into_iter()
                .filter_map(|(file, _)| Some(file.strip_prefix(&files).ok()?.to_path_buf()))
                .filter(|file| !file.starts_with("visitors"))
                .collect()
        }
    };
    Ok(hidden)
}

/// The version other people use, and what the user decided about it.
fn released(id: &str) -> Result<(Arc<Version>, share::Release), String> {
    let row = share::release(id)?.ok_or("This app is not shared")?;
    let live = live(id);
    let mut held = live.release.lock().unwrap();
    // Another Grove on this folder may have released since.
    if let Some(version) = held.as_ref().filter(|version| version.digest == row.digest) {
        return Ok((version.clone(), row));
    }
    let folder = release_dir(id);
    if digest(&folder)? != row.digest {
        return Err("The released version was changed on disk. Release it again.".into());
    }
    let version = Arc::new(load(id, &live, &folder, row.digest.clone())?);
    *held = Some(version.clone());
    Ok((version, row))
}

fn short(digest: &str) -> &str {
    digest.get(..16).unwrap_or(digest)
}

/// Another process wrote to the App's data since the last look. Blocking.
fn changed_outside(id: &str) -> bool {
    let live = live(id);
    let Some(db) = live.db.lock().unwrap().clone() else {
        return false;
    };
    let conn = db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    // Counts commits by other connections only, never this one's.
    let count = conn.query_row("PRAGMA data_version", [], |row| row.get::<_, i64>(0));
    drop(conn);
    let Ok(count) = count else { return false };
    let before = live.outside.lock().unwrap().replace(count);
    before.is_some_and(|before| before != count)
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
    pub access_groups: HashMap<String, bool>,
    pub sharing: Sharing,
}

/// Who else can use the App, and what the user would be letting them do.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sharing {
    /// Why this Grove can't share, when it can't.
    pub unsupported: Option<String>,
    pub released_at: Option<String>,
    /// The App is different from what other people use.
    pub unreleased: bool,
    /// The roles let in.
    pub allowed: Vec<String>,
    /// What the version running now would offer.
    pub roles: Vec<RoleView>,
    /// Those are Grove's own: the App names none.
    pub standard_roles: bool,
    pub elevated: Vec<ElevatedView>,
    /// What the user has in the App that people don't see unless they say so.
    pub kept: Kept,
    /// Folders and hosts of the user's that people may use since the release.
    pub access: Vec<store::Shared>,
    /// An Agent asked for a release, with what it says about it.
    pub requested: Option<String>,
}

/// How much there is, only where some role could see it.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Kept {
    tables: Vec<(String, i64)>,
    files: usize,
}

fn kept(id: &str, manifest: &Manifest) -> Result<Kept, String> {
    let hidden = hidden_now(id, manifest)?;
    let mut kept = Kept::default();
    let seen_by_any = |reach: &dyn Fn(&manifest::Role) -> Reach| {
        manifest
            .roles
            .values()
            .any(|role| reach(role) == Reach::All)
    };
    let db = live(id).db(id)?;
    let conn = db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    for (table, last) in hidden.tables {
        if seen_by_any(&|role| role.table(&table).read) {
            let (rows, _) = data::owner_rows(&conn, &table, last)?;
            kept.tables.push((table, rows));
        }
    }
    if seen_by_any(&|role| role.files().read) {
        kept.files = hidden.files.len();
    }
    Ok(kept)
}

#[derive(Debug, Clone, Serialize)]
pub struct RoleView {
    pub name: String,
    pub label: String,
    pub call: Vec<String>,
    pub tables: Vec<TableView>,
    pub files: Grant,
    pub folders: std::collections::BTreeMap<String, manifest::Level>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TableView {
    pub name: String,
    #[serde(flatten)]
    pub grant: Grant,
}

#[derive(Debug, Clone, Serialize)]
pub struct ElevatedView {
    pub function: String,
    pub reason: String,
    /// Roles that may call it.
    pub roles: Vec<String>,
}

fn sharing(id: &str, version: Option<&Version>) -> Sharing {
    let release = share::release(id).ok().flatten();
    let mut sharing = Sharing {
        unsupported: share::supported().err(),
        requested: share::request(id).ok().flatten().map(|asked| asked.note),
        ..Sharing::default()
    };
    if let Some(version) = version {
        let manifest = &version.manifest;
        sharing.roles = manifest.roles.iter().map(role_view).collect();
        sharing.standard_roles = manifest.standard_roles;
        sharing.kept = kept(id, manifest).unwrap_or_default();
        sharing.elevated = manifest
            .functions
            .iter()
            .filter_map(|(function, def)| {
                Some(ElevatedView {
                    function: function.clone(),
                    reason: def.elevated.clone()?,
                    roles: manifest
                        .roles
                        .iter()
                        .filter(|(_, role)| role.call.contains(function))
                        .map(|(name, _)| name.clone())
                        .collect(),
                })
            })
            .collect();
        sharing.unreleased = release
            .as_ref()
            .is_some_and(|release| release.digest != version.digest);
    }
    if let Some(release) = release {
        sharing.released_at = Some(release.released_at);
        sharing.allowed = release.roles;
        sharing.access = release.shared;
    }
    sharing
}

fn role_view((name, role): (&String, &manifest::Role)) -> RoleView {
    RoleView {
        name: name.clone(),
        label: role.label.clone(),
        call: role.call.clone(),
        tables: role
            .tables
            .keys()
            .map(|table| TableView {
                name: table.clone(),
                grant: role.table(table),
            })
            .filter(|table| table.grant.read != Reach::None)
            .collect(),
        files: role.files(),
        folders: role.folders.clone(),
    }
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
            sharing: sharing(id, Some(&version)),
            version: Some(short(&version.digest).to_string()),
            error,
            functions: version.functions.clone(),
            tables: version.manifest.tables.keys().cloned().collect(),
            access: store::access(id, &version.manifest),
            access_groups: store::access_groups(id),
        },
        None => Status {
            error,
            sharing: sharing(id, None),
            ..Status::default()
        },
    }
}

/// The icon of the version the user runs. Blocking.
pub fn icon(id: &str) -> Option<String> {
    version(id).ok()?.icon.clone()
}

/// The icon of the version other people use. Blocking.
pub fn released_icon(id: &str) -> Option<String> {
    released(id).ok()?.0.icon.clone()
}

/// Run one function of the current version. Blocking, inside a tokio runtime.
pub fn call(id: &str, function: &str, args: &Value, by: &'static str) -> Result<Value, String> {
    let version = version(id)?;
    let allowed = store::allowed(id, &version.manifest);
    let outcome = run(
        id,
        &version,
        &host::Caller::owner(),
        &allowed,
        (function, args),
        by,
    )?;
    match outcome.error {
        Some(error) => Err(error),
        None => Ok(outcome.result.unwrap_or(Value::Null)),
    }
}

fn caller(manifest: &Manifest, role: &str, id: &str, name: &str) -> Option<host::Caller> {
    Some(host::Caller {
        id: id.to_string(),
        name: name.to_string(),
        role: role.to_string(),
        limits: Some(manifest.roles.get(role)?.clone()),
        hidden: host::Hidden::default(),
        metered: false,
    })
}

fn may_call(caller: &host::Caller, function: &str) -> bool {
    let limits = caller.limits.as_ref();
    limits.is_none_or(|role| role.call.iter().any(|allowed| allowed == function))
}

/// What the current version does for someone with this role: an Agent trying
/// it out before a release. Blocking.
pub fn call_as(id: &str, role: &str, function: &str, args: &Value) -> Result<Value, String> {
    let version = version(id)?;
    let caller = caller(&version.manifest, role, &format!("test-{role}"), "Test")
        .ok_or_else(|| format!("app.json has no role `{role}`"))?;
    if !may_call(&caller, function) {
        return Err(format!("role `{role}` may not call `{function}`"));
    }
    // As if the user agreed to share all that `app.json` offers.
    let offered = store::offered(id, &version.manifest);
    let role = caller.limits.as_ref().ok_or("no role")?;
    let reach = store::allowed_for(id, &version.manifest, role, &offered)?;
    let outcome = run(id, &version, &caller, &reach, (function, args), "agent")?;
    match outcome.error {
        Some(error) => Err(error),
        None => Ok(outcome.result.unwrap_or(Value::Null)),
    }
}

/// A call from someone the App is shared with: the released version, their
/// role, and the folders and hosts the user shares. They are told only what the App
/// says to its users; the rest is in the logs. Blocking.
pub fn call_visitor(
    id: &str,
    visitor: &share::Visitor,
    function: &str,
    args: &Value,
) -> Result<Value, String> {
    let (version, release) = released(id)?;
    let mut caller = release
        .roles
        .contains(&visitor.role)
        .then(|| caller(&version.manifest, &visitor.role, &visitor.id, &visitor.name))
        .flatten()
        .ok_or("Your access to this app has changed. Ask its owner.")?;
    caller.hidden = release.hidden;
    caller.metered = true;
    if !may_call(&caller, function) {
        return Err("You can't do this here".into());
    }
    let role = caller.limits.as_ref().ok_or("no role")?;
    let reach = store::allowed_for(id, &version.manifest, role, &release.shared)?;
    let outcome = run(id, &version, &caller, &reach, (function, args), "visitor")?;
    match outcome.error {
        Some(error) if error.contains(visitors::SLOW) => Err(visitors::SLOW.into()),
        Some(error) if outcome.user_error => Err(error),
        Some(_) => Err("Something went wrong in this app".into()),
        None => Ok(outcome.result.unwrap_or(Value::Null)),
    }
}

fn run(
    id: &str,
    version: &Version,
    caller: &host::Caller,
    reach: &store::Reachable,
    (function, args): (&str, &Value),
    by: &'static str,
) -> Result<host::Outcome, String> {
    let live = live(id);
    let db = live.db(id)?;
    let elevated = version
        .manifest
        .functions
        .get(function)
        .is_some_and(|def| def.elevated.is_some());
    let started = Instant::now();
    let outcome = host::call(
        &host::Scope {
            manifest: &version.manifest,
            source: &version.server,
            db: &db,
            files: &dir(id).join("files"),
            reach,
            caller,
            elevated,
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
        lines: outcome.logs.clone(),
    });
    drop(logs);
    if outcome.changed {
        announce(id, Change::Data);
    }
    Ok(outcome)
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
            &files,
            path,
            message["content"].as_str().ok_or("content is required")?,
            base64,
        ),
        "files.remove" => access::remove(&files, path),
        _ => {
            let db = live(id).db(id)?;
            let conn = db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let rows = data::run(&conn, &version.manifest, &data::Who::OWNER, message);
            match (op, rows) {
                ("all", Ok(rows)) => Ok(with_authors(id, &conn, message, rows)),
                (_, result) => result,
            }
        }
    }?;
    if data::is_write(op) || matches!(op, "files.write" | "files.remove") {
        announce(id, Change::Data);
    }
    Ok(result)
}

/// Name who added each row, once other people can: what they wrote is not the
/// user's word.
fn with_authors(id: &str, conn: &Connection, message: &Value, mut rows: Value) -> Value {
    let names = share::names(id);
    let (Some(list), Some(table)) = (rows.as_array_mut(), message["table"].as_str()) else {
        return rows;
    };
    if names.is_empty() {
        return rows;
    }
    let ids: Vec<i64> = list.iter().filter_map(|row| row["id"].as_i64()).collect();
    let owners = data::owners(conn, table, &ids).unwrap_or_default();
    for (row, owner) in list.iter_mut().zip(owners) {
        row["_added_by"] = match names.get(&owner) {
            Some(name) => serde_json::json!({ "visitor": name }),
            None => serde_json::json!(owner),
        };
    }
    rows
}

const STARTER_HTML: &str = include_str!("assets/starter.html");
const STARTER_JS: &str = "export default {\n};\n";

/// Whether an App can have this name.
pub fn check_name(name: &str) -> Result<(), String> {
    manifest::parse(&serde_json::json!({ "name": name }).to_string()).map(|_| ())
}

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
    if let Some(live) = LIVE.lock().unwrap().remove(&dir(id)) {
        live.jobs.lock().unwrap().retain_commands(&[]);
    }
    match std::fs::remove_dir_all(dir(id)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.to_string()),
        _ => {}
    }
    store::delete(id)?;
    share::forget(id)?;
    announce(id, Change::Deleted);
    Ok(())
}

#[cfg(test)]
mod tests;
