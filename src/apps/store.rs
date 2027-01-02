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
    conn.execute("DELETE FROM app_access_groups WHERE app_id = ?1", [id])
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
    Microphone,
    Command,
    /// A function Grove calls by itself.
    Schedule,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Folder => "folder",
            Kind::Network => "network",
            Kind::Microphone => "microphone",
            Kind::Command => "command",
            Kind::Schedule => "schedule",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// The user can use this item now.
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

/// Everything the App requests and its current permissions.
pub fn access(id: &str, manifest: &Manifest) -> Vec<AccessItem> {
    let policy = permissions(id).unwrap_or_default();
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
    let microphone = manifest.access.microphone.then(|| {
        let name = Kind::Microphone.as_str().to_string();
        (Kind::Microphone, name.clone(), Ok(name), (false, None))
    });
    let commands = manifest.access.commands.iter().map(|name| {
        let path = super::commands::resolve(name).map_err(|error| (name.clone(), error));
        (Kind::Command, name.clone(), path, (false, None))
    });
    let schedules = manifest.schedules.iter().map(|(function, every)| {
        let nobody = (false, None);
        (Kind::Schedule, function.clone(), Ok(every.clone()), nobody)
    });
    folders
        .chain(hosts)
        .chain(microphone)
        .chain(commands)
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
                let problem = match kind {
                    Kind::Schedule => errors.get(&name).cloned(),
                    _ => None,
                };
                let allowed = policy.allows(kind, &name, &value);
                let state = if allowed {
                    State::Allowed
                } else {
                    State::Declined
                };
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

#[derive(Default)]
struct Permissions {
    groups: HashMap<String, bool>,
    items: HashMap<(String, String), (bool, String)>,
    loaded: bool,
}

impl Permissions {
    fn allows(&self, kind: Kind, name: &str, value: &str) -> bool {
        if !self.loaded {
            return false;
        }
        let key = kind.as_str();
        let group = self.groups.get(key).copied();
        match self.items.get(&(key.to_owned(), name.to_owned())) {
            Some((false, _)) => false,
            Some((true, approved)) if kind == Kind::Command || group == Some(false) => {
                approved == value
            }
            Some((true, _)) => true,
            None => group.unwrap_or(kind != Kind::Command),
        }
    }
}

fn permissions(id: &str) -> Result<Permissions, String> {
    let conn = try_connection().map_err(text)?;
    let mut groups = conn
        .prepare("SELECT kind, automatic FROM app_access_groups WHERE app_id = ?1")
        .map_err(text)?;
    let groups = groups
        .query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))
        .and_then(Iterator::collect)
        .map_err(text)?;
    let mut items = conn
        .prepare("SELECT kind, name, allowed, value FROM app_access WHERE app_id = ?1")
        .map_err(text)?;
    let items = items
        .query_map([id], |row| {
            Ok(((row.get(0)?, row.get(1)?), (row.get(2)?, row.get(3)?)))
        })
        .and_then(Iterator::collect)
        .map_err(text)?;
    Ok(Permissions {
        groups,
        items,
        loaded: true,
    })
}

pub fn access_groups(id: &str) -> HashMap<String, bool> {
    permissions(id)
        .map(|policy| policy.groups)
        .unwrap_or_default()
}

pub(super) fn command_allowed(id: &str, name: &str, path: &str) -> Result<bool, String> {
    Ok(permissions(id)?.allows(Kind::Command, name, path))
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

/// The folders, hosts and commands code may use in one call.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Reachable {
    pub folders: Vec<OpenFolder>,
    pub hosts: Vec<String>,
    pub commands: Vec<String>,
    /// Only owner calls have access to the App's jobs.
    pub app_id: Option<String>,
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
        serde_json::json!({ "folders": folders, "network": self.hosts, "commands": self.commands })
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
                Kind::Command => reachable.commands.push(item.name),
                // The page's, not the code's.
                Kind::Microphone | Kind::Schedule => {}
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
    if uses_nothing(manifest) && manifest.access.commands.is_empty() {
        return Reachable::default();
    }
    let mut reach = Reachable::of(access(id, manifest), |item| {
        Some(if item.write {
            Level::Write
        } else {
            Level::Read
        })
    });
    reach.app_id = Some(id.to_owned());
    reach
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
    permissions(id)?;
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

/// A group decision replaces all previous decisions for that kind.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Group {
    pub kind: Kind,
    pub future: bool,
}

#[cfg(test)]
pub fn decide(id: &str, answers: &[Answer], allow: bool) -> Result<(), String> {
    decide_access(id, answers, allow, None)
}

pub fn decide_access(
    id: &str,
    answers: &[Answer],
    allow: bool,
    group: Option<Group>,
) -> Result<(), String> {
    let live = super::live(id);
    let mut jobs = live.jobs.lock().unwrap();
    if let Some(group) = group {
        if answers.iter().any(|item| item.kind != group.kind) || (!allow && group.future) {
            return Err("Invalid group decision".into());
        }
        if allow {
            let version = live.version.lock().unwrap();
            let manifest = &version
                .as_ref()
                .ok_or("This app has no running version")?
                .manifest;
            let current = access(id, manifest);
            let available = current
                .iter()
                .filter(|item| item.kind == group.kind && item.state != State::Unavailable)
                .map(|item| (&item.name, &item.value))
                .collect::<std::collections::HashSet<_>>();
            let reviewed = answers
                .iter()
                .map(|item| (&item.name, &item.value))
                .collect::<std::collections::HashSet<_>>();
            if available.is_empty() || available != reviewed {
                return Err(
                    "The permissions changed. Refresh the app and review the group.".into(),
                );
            }
        }
    } else if allow && answers.iter().any(|item| item.kind == Kind::Command) {
        let version = live.version.lock().unwrap();
        let manifest = &version
            .as_ref()
            .ok_or("This app has no running version")?
            .manifest;
        for item in answers.iter().filter(|item| item.kind == Kind::Command) {
            if !manifest.access.commands.contains(&item.name)
                || super::commands::resolve(&item.name)? != item.value
            {
                return Err(
                    "The requested command changed. Refresh the app and check its path.".into(),
                );
            }
        }
    }
    let conn = try_connection().map_err(text)?;
    let transaction = conn.unchecked_transaction().map_err(text)?;
    if let Some(group) = group {
        transaction
            .execute(
                "DELETE FROM app_access WHERE app_id = ?1 AND kind = ?2",
                params![id, group.kind.as_str()],
            )
            .map_err(text)?;
        transaction.execute(
            "INSERT OR REPLACE INTO app_access_groups (app_id, kind, automatic) VALUES (?1, ?2, ?3)",
            params![id, group.kind.as_str(), group.future],
        ).map_err(text)?;
    }
    for answer in answers
        .iter()
        .filter(|_| group.is_none_or(|g| allow && !g.future))
    {
        transaction.execute(
            "INSERT OR REPLACE INTO app_access (app_id, kind, name, value, allowed, decided_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, answer.kind.as_str(), answer.name, answer.value, allow, now()],
        )
        .map_err(text)?;
    }
    transaction.commit().map_err(text)?;
    drop(conn);
    if !allow && group.is_some_and(|group| group.kind == Kind::Command) {
        jobs.retain_commands(&[]);
    } else if !allow {
        for item in answers.iter().filter(|item| item.kind == Kind::Command) {
            jobs.cancel(&item.name);
        }
    }
    drop(jobs);
    announce(id, Change::Status);
    Ok(())
}
