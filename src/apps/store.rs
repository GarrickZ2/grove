//! Which Apps there are, who last changed them and what the user turned off.

use super::manifest::{Host, Level, Manifest, Role};
use super::{access, announce, Change};
use crate::storage::database::try_connection;
use rusqlite::{params, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

/// Who is acting: a chat Session, or an app connected through Grove MCP.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct By {
    /// Stable id: the Session's chat id, or `mcp:<connection>`.
    pub id: String,
    /// The Session's Project and Task.
    pub session: Option<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct App {
    pub id: String,
    pub name: String,
    pub description: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip)]
    pub created_by: String,
    /// The Session that last changed it.
    #[serde(skip)]
    pub last: By,
}

const COLUMNS: &str =
    "id, name, description, created_at, updated_at, created_by, last_by, last_project, last_task";

fn read(row: &Row) -> rusqlite::Result<App> {
    let project: Option<String> = row.get(7)?;
    let task: Option<String> = row.get(8)?;
    Ok(App {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        created_at: row.get(3)?,
        updated_at: row.get(4)?,
        created_by: row.get(5)?,
        last: By {
            id: row.get(6)?,
            session: project.zip(task),
        },
    })
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

pub fn insert(id: &str, manifest: &Manifest, by: &By) -> Result<App, String> {
    let (project, task) = by.session.clone().unzip();
    let conn = try_connection().map_err(text)?;
    conn.execute(
        "INSERT INTO apps (id, name, description, created_at, updated_at, created_by, last_by, last_project, last_task)
         VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?5, ?6, ?7)",
        params![id, manifest.name, manifest.description, now(), by.id, project, task],
    )
    .map_err(text)?;
    drop(conn);
    get(id)?.ok_or_else(|| "The app was not saved".into())
}

pub fn get(id: &str) -> Result<Option<App>, String> {
    try_connection()
        .map_err(text)?
        .query_row(
            &format!("SELECT {COLUMNS} FROM apps WHERE id = ?1"),
            [id],
            read,
        )
        .optional()
        .map_err(text)
}

/// Most recently changed first.
pub fn list() -> Result<Vec<App>, String> {
    let conn = try_connection().map_err(text)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {COLUMNS} FROM apps ORDER BY updated_at DESC"
        ))
        .map_err(text)?;
    let apps = stmt
        .query_map([], read)
        .and_then(Iterator::collect)
        .map_err(text);
    apps
}

pub fn delete(id: &str) -> Result<(), String> {
    let conn = try_connection().map_err(text)?;
    conn.execute("DELETE FROM app_access WHERE app_id = ?1", [id])
        .map_err(text)?;
    conn.execute("DELETE FROM app_schedules WHERE app_id = ?1", [id])
        .map_err(text)?;
    conn.execute("DELETE FROM apps WHERE id = ?1", [id])
        .map_err(text)?;
    Ok(())
}

/// A new version runs: its name and description are the App's.
pub fn renamed(id: &str, manifest: &Manifest) -> Result<(), String> {
    try_connection()
        .map_err(text)?
        .execute(
            "UPDATE apps SET name = ?2, description = ?3 WHERE id = ?1",
            params![id, manifest.name, manifest.description],
        )
        .map(|_| ())
        .map_err(text)
}

/// Its code changed just now, whoever did it.
pub fn changed(id: &str) -> Result<(), String> {
    try_connection()
        .map_err(text)?
        .execute(
            "UPDATE apps SET updated_at = ?2 WHERE id = ?1",
            params![id, chrono::Utc::now().to_rfc3339()],
        )
        .map(|_| ())
        .map_err(text)
}

/// Whoever first shows up after the source changed is taken to have changed it.
pub fn seen(id: &str, by: &By, digest: &str) {
    let (project, task) = by.session.clone().unzip();
    let Ok(conn) = try_connection() else { return };
    let _ = conn.execute(
        "UPDATE apps SET last_by = ?2, last_project = ?3, last_task = ?4, source_digest = ?5, updated_at = ?6
         WHERE id = ?1 AND source_digest IS NOT ?5",
        params![id, by.id, project, task, digest, now()],
    );
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Folder,
    Network,
    /// A function Grove calls by itself.
    Schedule,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Folder => "folder",
            Kind::Network => "network",
            Kind::Schedule => "schedule",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// Unless the user turned it off.
    Allowed,
    Declined,
    /// It can't be used; `problem` says why.
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessItem {
    pub kind: Kind,
    /// The name code uses, the host, or the function.
    pub name: String,
    /// The folder's real path, the host, or how often the function runs.
    pub value: String,
    pub state: State,
    /// A folder the App may also change files in.
    pub write: bool,
    /// The most people it is shared with may do with it, by `app.json`.
    pub share: Option<Level>,
    /// Why it can't be used, or what went wrong the last time.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

/// Everything the App uses, and what the user turned off.
pub fn access(id: &str, manifest: &Manifest) -> Vec<AccessItem> {
    let off = turned_off(id).unwrap_or_default();
    let errors = schedule_errors(id).unwrap_or_default();
    let folders = manifest.access.folders.iter().map(|(name, folder)| {
        let resolved = access::resolve_folder(&folder.path).and_then(|real| {
            if folder.write || folder.share.is_some() {
                access::may_open_up(&real)?;
            }
            Ok(real)
        });
        (
            Kind::Folder,
            name.clone(),
            resolved
                .map(|path| path.to_string_lossy().into_owned())
                .map_err(|error| (folder.path.clone(), error)),
            (folder.write, folder.share),
        )
    });
    let hosts = manifest.access.network.iter().map(|Host { host, share }| {
        let share = share.then_some(Level::Read);
        (
            Kind::Network,
            host.clone(),
            Ok(host.clone()),
            (false, share),
        )
    });
    let schedules = manifest.schedules.iter().map(|(function, every)| {
        let nobody = (false, None);
        (Kind::Schedule, function.clone(), Ok(every.clone()), nobody)
    });
    folders
        .chain(hosts)
        .chain(schedules)
        .map(|(kind, name, value, (write, share))| match value {
            Err((value, problem)) => AccessItem {
                kind,
                name,
                value,
                state: State::Unavailable,
                write,
                share,
                problem: Some(problem),
            },
            Ok(value) => {
                // By name: a new value doesn't turn it on again.
                let off = off.iter().any(|(k, n)| k == kind.as_str() && *n == name);
                let problem = match kind {
                    Kind::Schedule => errors.get(&name).cloned(),
                    _ => None,
                };
                let state = if off { State::Declined } else { State::Allowed };
                AccessItem {
                    kind,
                    name,
                    value,
                    state,
                    write,
                    share,
                    problem,
                }
            }
        })
        .collect()
}

fn turned_off(id: &str) -> Result<Vec<(String, String)>, String> {
    let conn = try_connection().map_err(text)?;
    let mut stmt = conn
        .prepare("SELECT kind, name FROM app_access WHERE app_id = ?1 AND allowed = 0")
        .map_err(text)?;
    let rows = stmt
        .query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))
        .and_then(Iterator::collect)
        .map_err(text);
    rows
}

fn schedule_errors(id: &str) -> Result<HashMap<String, String>, String> {
    let conn = try_connection().map_err(text)?;
    let mut stmt = conn
        .prepare(
            "SELECT function, error FROM app_schedules WHERE app_id = ?1 AND error IS NOT NULL",
        )
        .map_err(text)?;
    let rows = stmt
        .query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))
        .and_then(Iterator::collect)
        .map_err(text);
    rows
}

/// Whether to call this function now. Only one Grove on this folder gets it.
/// Times are in milliseconds.
pub fn claim(id: &str, function: &str, every: i64, now: i64) -> Result<bool, String> {
    let conn = try_connection().map_err(text)?;
    let last: Option<i64> = conn
        .query_row(
            "SELECT started_at FROM app_schedules WHERE app_id = ?1 AND function = ?2",
            [id, function],
            |row| row.get(0),
        )
        .optional()
        .map_err(text)?;
    // A time ahead of now is from before the clock was set back.
    if last.is_some_and(|last| last > now - every && last <= now) {
        return Ok(false);
    }
    conn.execute(
        "INSERT INTO app_schedules (app_id, function, started_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (app_id, function) DO UPDATE SET started_at = ?3 WHERE started_at IS ?4",
        params![id, function, now, last],
    )
    .map(|rows| rows == 1)
    .map_err(text)
}

/// How a call Grove made by itself ended.
pub fn finished(id: &str, function: &str, error: Option<&str>) -> Result<(), String> {
    let changed = try_connection()
        .map_err(text)?
        .execute(
            "UPDATE app_schedules SET error = ?3 WHERE app_id = ?1 AND function = ?2 AND error IS NOT ?3",
            params![id, function, error],
        )
        .map_err(text)?;
    if changed > 0 {
        announce(id, Change::Status);
    }
    Ok(())
}

/// The folders and hosts code may use in one call.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Reachable {
    pub folders: Vec<OpenFolder>,
    pub hosts: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OpenFolder {
    /// The name code uses.
    pub name: String,
    pub path: PathBuf,
    pub level: Level,
}

impl Reachable {
    /// As the App hears it, to offer only what will work.
    pub fn view(&self) -> serde_json::Value {
        let folders: HashMap<&str, Level> = (self.folders.iter())
            .map(|folder| (folder.name.as_str(), folder.level))
            .collect();
        serde_json::json!({ "folders": folders, "network": self.hosts })
    }

    fn of(items: Vec<AccessItem>, level: impl Fn(&AccessItem) -> Option<Level>) -> Self {
        let mut reachable = Self::default();
        for item in items {
            if item.state != State::Allowed {
                continue;
            }
            let Some(level) = level(&item) else { continue };
            match item.kind {
                Kind::Folder => reachable.folders.push(OpenFolder {
                    name: item.name,
                    path: PathBuf::from(item.value),
                    level,
                }),
                Kind::Network => reachable.hosts.push(item.value),
                Kind::Schedule => {}
            }
        }
        reachable
    }
}

fn uses_nothing(manifest: &Manifest) -> bool {
    manifest.access.folders.is_empty() && manifest.access.network.is_empty()
}

/// What code may use for the user.
pub fn allowed(id: &str, manifest: &Manifest) -> Reachable {
    if uses_nothing(manifest) {
        return Reachable::default();
    }
    Reachable::of(access(id, manifest), |item| {
        Some(if item.write {
            Level::Write
        } else {
            Level::Read
        })
    })
}

/// Something of the user's that they let people use, exactly as they saw it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Shared {
    pub kind: Kind,
    pub name: String,
    pub value: String,
    pub level: Level,
}

/// Everything `app.json` offers people, as if the user agreed to it all.
pub fn offered(id: &str, manifest: &Manifest) -> Vec<Shared> {
    (access(id, manifest).into_iter())
        .filter(|item| item.state == State::Allowed)
        .filter_map(|item| {
            Some(Shared {
                kind: item.kind,
                name: item.name,
                value: item.value,
                level: item.share?,
            })
        })
        .collect()
}

/// What code may use for someone with this role: what `app.json` offers, the
/// user agreed to and has not turned off, and the role includes.
pub fn allowed_for(
    id: &str,
    manifest: &Manifest,
    role: &Role,
    shared: &[Shared],
) -> Result<Reachable, String> {
    if uses_nothing(manifest) || shared.is_empty() {
        return Ok(Reachable::default());
    }
    // Not knowing what the user turned off must not mean "nothing".
    turned_off(id)?;
    Ok(Reachable::of(access(id, manifest), |item| {
        let agreed = shared.iter().find(|shared| {
            shared.kind == item.kind && shared.name == item.name && shared.value == item.value
        })?;
        let most = item.share?.min(agreed.level);
        match item.kind {
            Kind::Folder => Some(role.folders.get(&item.name)?.min(&most).to_owned()),
            _ => Some(most),
        }
    }))
}

#[derive(Debug, Clone, Deserialize)]
pub struct Answer {
    pub kind: Kind,
    pub name: String,
    /// What the user saw.
    pub value: String,
}

/// The user turns these on or off.
pub fn decide(id: &str, answers: &[Answer], allow: bool) -> Result<(), String> {
    let conn = try_connection().map_err(text)?;
    for answer in answers {
        conn.execute(
            "INSERT OR REPLACE INTO app_access (app_id, kind, name, value, allowed, decided_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, answer.kind.as_str(), answer.name, answer.value, allow, now()],
        )
        .map_err(text)?;
    }
    drop(conn);
    announce(id, Change::Status);
    Ok(())
}
