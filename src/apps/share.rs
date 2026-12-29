//! Sharing an App: the version other people use, the links to it and who
//! opened them. Only the user releases, links, and removes people.

use super::host::Hidden;
use super::store::{By, Shared};
use super::{announce, Change};
use crate::storage::database::try_connection;
use crate::storage::shares::{clean_name, hash_key, parse_time, random_hex, random_token};
use rusqlite::{params, OptionalExtension, Row};
use serde::Serialize;
use std::collections::HashMap;

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

/// Strangers' requests end in the runner, so it needs a system sandbox.
pub fn supported() -> Result<(), String> {
    if cfg!(target_os = "macos") {
        Ok(())
    } else {
        Err("Sharing an app needs Grove on a Mac: this system has no sandbox for it yet".into())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Release {
    pub digest: String,
    /// The roles the user let in.
    pub roles: Vec<String>,
    pub released_at: String,
    /// What the user had before and keeps to themselves.
    pub hidden: Hidden,
    /// Folders and hosts of the user's that they let people use.
    pub shared: Vec<Shared>,
}

pub fn release(id: &str) -> Result<Option<Release>, String> {
    try_connection()
        .map_err(text)?
        .query_row(
            "SELECT digest, roles, released_at, hidden, shared FROM app_releases WHERE app_id = ?1",
            [id],
            |row| {
                Ok(Release {
                    digest: row.get(0)?,
                    roles: serde_json::from_str(&row.get::<_, String>(1)?).unwrap_or_default(),
                    released_at: row.get(2)?,
                    // Unreadable is an error: it must never mean "nothing hidden".
                    hidden: serde_json::from_str(&row.get::<_, String>(3)?).map_err(|error| {
                        rusqlite::Error::FromSqlConversionFailure(
                            3,
                            rusqlite::types::Type::Text,
                            Box::new(error),
                        )
                    })?,
                    shared: serde_json::from_str(&row.get::<_, String>(4)?).unwrap_or_default(),
                })
            },
        )
        .optional()
        .map_err(text)
}

pub(super) fn set_release(
    id: &str,
    digest: &str,
    roles: &[String],
    hidden: &Hidden,
    shared: &[Shared],
) -> Result<(), String> {
    let hidden = serde_json::to_string(hidden).map_err(text)?;
    let shared = serde_json::to_string(shared).map_err(text)?;
    let conn = try_connection().map_err(text)?;
    conn.execute(
        "INSERT OR REPLACE INTO app_releases (app_id, digest, roles, released_at, hidden, shared) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, digest, serde_json::to_string(roles).unwrap_or_default(), now(), hidden, shared],
    )
    .map_err(text)?;
    conn.execute("DELETE FROM app_release_requests WHERE app_id = ?1", [id])
        .map_err(text)?;
    Ok(())
}

/// Nobody but the user can use the App any more. Its data stays.
pub fn stop(id: &str) -> Result<(), String> {
    let conn = try_connection().map_err(text)?;
    conn.execute("DELETE FROM app_releases WHERE app_id = ?1", [id])
        .map_err(text)?;
    conn.execute("DELETE FROM app_release_requests WHERE app_id = ?1", [id])
        .map_err(text)?;
    conn.execute(
        "UPDATE app_links SET revoked_at = ?2 WHERE app_id = ?1 AND revoked_at IS NULL",
        params![id, now()],
    )
    .map_err(text)?;
    drop(conn);
    announce(id, Change::Release);
    Ok(())
}

/// The App is going away, with everything about sharing it.
pub(super) fn forget(id: &str) -> Result<(), String> {
    let conn = try_connection().map_err(text)?;
    for table in [
        "app_releases",
        "app_release_requests",
        "app_links",
        "app_visitors",
    ] {
        conn.execute(&format!("DELETE FROM {table} WHERE app_id = ?1"), [id])
            .map_err(text)?;
    }
    Ok(())
}

/// An Agent waiting for the user to release what the App is now.
#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    pub app: String,
    pub note: String,
    pub by: By,
}

pub fn ask(id: &str, note: &str, by: &By) -> Result<(), String> {
    let (project, task) = by.session.clone().unzip();
    let note: String = note.trim().chars().take(500).collect();
    try_connection()
        .map_err(text)?
        .execute(
            "INSERT OR REPLACE INTO app_release_requests (app_id, note, chat, project, task, requested_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, note, by.id, project, task, now()],
        )
        .map_err(text)?;
    announce(id, Change::Status);
    Ok(())
}

pub fn decline(id: &str) -> Result<(), String> {
    try_connection()
        .map_err(text)?
        .execute("DELETE FROM app_release_requests WHERE app_id = ?1", [id])
        .map_err(text)?;
    announce(id, Change::Status);
    Ok(())
}

const REQUEST_COLUMNS: &str = "app_id, note, chat, project, task";

fn read_request(row: &Row) -> rusqlite::Result<Request> {
    let project: Option<String> = row.get(3)?;
    let task: Option<String> = row.get(4)?;
    Ok(Request {
        app: row.get(0)?,
        note: row.get(1)?,
        by: By {
            id: row.get(2)?,
            session: project.zip(task),
        },
    })
}

pub fn request(id: &str) -> Result<Option<Request>, String> {
    try_connection()
        .map_err(text)?
        .query_row(
            &format!("SELECT {REQUEST_COLUMNS} FROM app_release_requests WHERE app_id = ?1"),
            [id],
            read_request,
        )
        .optional()
        .map_err(text)
}

/// Requests from Sessions of one Task.
pub fn requests_in(project: &str, task: &str) -> Result<Vec<Request>, String> {
    let conn = try_connection().map_err(text)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {REQUEST_COLUMNS} FROM app_release_requests WHERE project = ?1 AND task = ?2 ORDER BY requested_at"
        ))
        .map_err(text)?;
    let requests = stmt
        .query_map([project, task], read_request)
        .and_then(Iterator::collect)
        .map_err(text);
    requests
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkState {
    Active,
    Expired,
    /// Everyone it was for has opened it.
    Exhausted,
    Revoked,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub token: String,
    #[serde(skip)]
    pub app: String,
    pub role: String,
    pub expires_at: Option<String>,
    pub max_people: Option<u32>,
    pub people: u32,
    pub created_at: String,
    #[serde(skip)]
    revoked: bool,
}

impl Link {
    pub fn state(&self) -> LinkState {
        let expires = self.expires_at.as_deref().and_then(parse_time);
        if self.revoked {
            LinkState::Revoked
        } else if expires.is_some_and(|at| at <= chrono::Utc::now()) {
            LinkState::Expired
        } else if self.max_people.is_some_and(|max| self.people >= max) {
            LinkState::Exhausted
        } else {
            LinkState::Active
        }
    }

    /// It still works for people who opened it before.
    fn open(&self) -> bool {
        matches!(self.state(), LinkState::Active | LinkState::Exhausted)
    }
}

const LINK_COLUMNS: &str =
    "token, app_id, role, expires_at, max_people, people, created_at, revoked_at IS NOT NULL";

fn read_link(row: &Row) -> rusqlite::Result<Link> {
    Ok(Link {
        token: row.get(0)?,
        app: row.get(1)?,
        role: row.get(2)?,
        expires_at: row.get(3)?,
        max_people: row.get(4)?,
        people: row.get(5)?,
        created_at: row.get(6)?,
        revoked: row.get(7)?,
    })
}

pub fn link(token: &str) -> Result<Option<Link>, String> {
    try_connection()
        .map_err(text)?
        .query_row(
            &format!("SELECT {LINK_COLUMNS} FROM app_links WHERE token = ?1"),
            [token],
            read_link,
        )
        .optional()
        .map_err(text)
}

/// Newest first.
pub fn links(id: &str) -> Result<Vec<Link>, String> {
    let conn = try_connection().map_err(text)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {LINK_COLUMNS} FROM app_links WHERE app_id = ?1 ORDER BY created_at DESC"
        ))
        .map_err(text)?;
    let links = stmt
        .query_map([id], read_link)
        .and_then(Iterator::collect)
        .map_err(text);
    links
}

/// Whether any link of any App works, so visitors need a way in.
pub fn any_open() -> bool {
    let links = || -> Result<Vec<Link>, String> {
        let conn = try_connection().map_err(text)?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {LINK_COLUMNS} FROM app_links WHERE revoked_at IS NULL
                 AND app_id IN (SELECT app_id FROM app_releases)"
            ))
            .map_err(text)?;
        let links = stmt
            .query_map([], read_link)
            .and_then(Iterator::collect)
            .map_err(text);
        links
    };
    links().is_ok_and(|links| links.iter().any(Link::open))
}

pub fn create_link(
    id: &str,
    role: &str,
    expires_in_days: Option<u32>,
    max_people: Option<u32>,
) -> Result<Link, String> {
    supported()?;
    let release = release(id)?.ok_or("Release the app before sharing it")?;
    if !release.roles.iter().any(|allowed| allowed == role) {
        return Err("This role is not part of the release".into());
    }
    let token = random_token();
    let expires = expires_in_days
        .filter(|days| *days > 0)
        .map(|days| (chrono::Utc::now() + chrono::Duration::days(days.into())).to_rfc3339());
    try_connection()
        .map_err(text)?
        .execute(
            "INSERT INTO app_links (token, app_id, role, expires_at, max_people, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![token, id, role, expires, max_people.filter(|max| *max > 0), now()],
        )
        .map_err(text)?;
    announce(id, Change::Release);
    link(&token)?.ok_or_else(|| "The link was not saved".into())
}

pub fn stop_link(id: &str, token: &str) -> Result<(), String> {
    try_connection()
        .map_err(text)?
        .execute(
            "UPDATE app_links SET revoked_at = ?3 WHERE app_id = ?1 AND token = ?2 AND revoked_at IS NULL",
            params![id, token, now()],
        )
        .map_err(text)?;
    announce(id, Change::Release);
    Ok(())
}

pub fn delete_link(id: &str, token: &str) -> Result<(), String> {
    let conn = try_connection().map_err(text)?;
    conn.execute(
        "UPDATE app_visitors SET removed_at = ?3 WHERE app_id = ?1 AND token = ?2 AND removed_at IS NULL",
        params![id, token, now()],
    )
    .map_err(text)?;
    conn.execute(
        "DELETE FROM app_links WHERE app_id = ?1 AND token = ?2",
        params![id, token],
    )
    .map_err(text)?;
    drop(conn);
    announce(id, Change::Release);
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Visitor {
    pub id: String,
    #[serde(skip)]
    pub token: String,
    pub name: String,
    pub role: String,
    #[serde(skip)]
    key_hash: String,
    pub created_at: String,
    pub last_seen_at: Option<String>,
    #[serde(skip)]
    removed: bool,
}

const VISITOR_COLUMNS: &str =
    "id, token, name, role, key_hash, created_at, last_seen_at, removed_at IS NOT NULL";

fn read_visitor(row: &Row) -> rusqlite::Result<Visitor> {
    Ok(Visitor {
        id: row.get(0)?,
        token: row.get(1)?,
        name: row.get(2)?,
        role: row.get(3)?,
        key_hash: row.get(4)?,
        created_at: row.get(5)?,
        last_seen_at: row.get(6)?,
        removed: row.get(7)?,
    })
}

/// Everyone who can use the App now, in the order they came.
pub fn visitors(id: &str) -> Result<Vec<Visitor>, String> {
    let conn = try_connection().map_err(text)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {VISITOR_COLUMNS} FROM app_visitors WHERE app_id = ?1 AND removed_at IS NULL ORDER BY created_at"
        ))
        .map_err(text)?;
    let visitors = stmt
        .query_map([id], read_visitor)
        .and_then(Iterator::collect)
        .map_err(text);
    visitors
}

/// Names by id, people who were removed included.
pub fn names(id: &str) -> HashMap<String, String> {
    let read = || -> Result<HashMap<String, String>, String> {
        let conn = try_connection().map_err(text)?;
        let mut stmt = conn
            .prepare("SELECT id, name FROM app_visitors WHERE app_id = ?1")
            .map_err(text)?;
        let names = stmt
            .query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))
            .and_then(Iterator::collect)
            .map_err(text);
        names
    };
    read().unwrap_or_default()
}

pub fn set_role(id: &str, visitor: &str, role: &str) -> Result<(), String> {
    let release = release(id)?.ok_or("This app is not shared")?;
    if !release.roles.iter().any(|allowed| allowed == role) {
        return Err("This role is not part of the release".into());
    }
    try_connection()
        .map_err(text)?
        .execute(
            "UPDATE app_visitors SET role = ?3 WHERE app_id = ?1 AND id = ?2",
            params![id, visitor, role],
        )
        .map_err(text)?;
    announce(id, Change::Release);
    Ok(())
}

pub fn remove_visitor(id: &str, visitor: &str) -> Result<(), String> {
    try_connection()
        .map_err(text)?
        .execute(
            "UPDATE app_visitors SET removed_at = ?3 WHERE app_id = ?1 AND id = ?2 AND removed_at IS NULL",
            params![id, visitor, now()],
        )
        .map_err(text)?;
    announce(id, Change::Release);
    Ok(())
}

/// Why a link does not open, by the code its page explains.
pub type Refused = &'static str;

/// The link, when it leads to an App that is shared.
pub fn find(token: &str) -> Result<Link, Refused> {
    let link = link(token).map_err(|_| "internal")?.ok_or("not_found")?;
    match link.state() {
        LinkState::Revoked => Err("revoked"),
        LinkState::Expired => Err("expired"),
        _ => match release(&link.app) {
            Ok(Some(_)) => Ok(link),
            Ok(None) => Err("revoked"),
            Err(_) => Err("internal"),
        },
    }
}

/// Someone gives a name and takes a place. Returns the credential
/// (`<id>.<key>`) they present from now on.
pub fn join(link: &Link, name: &str) -> Result<String, (Refused, String)> {
    let failed = |error: String| ("internal", error);
    let name = clean_name(name).map_err(|error| ("invalid", error.to_string()))?;
    let (id, key) = (random_hex(12), random_hex(24));
    let conn = try_connection().map_err(text).map_err(failed)?;
    // In one statement, so two people can't both take the last place.
    let placed = conn
        .execute(
            "UPDATE app_links SET people = people + 1
             WHERE token = ?1 AND revoked_at IS NULL AND (max_people IS NULL OR people < max_people)",
            [&link.token],
        )
        .map_err(text)
        .map_err(failed)?;
    if placed == 0 {
        return Err(("exhausted", String::new()));
    }
    conn.execute(
        "INSERT INTO app_visitors (id, app_id, token, name, role, key_hash, created_at, last_seen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        params![id, link.app, link.token, name, link.role, hash_key(&key), now()],
    )
    .map_err(text)
    .map_err(failed)?;
    drop(conn);
    announce(&link.app, Change::Release);
    Ok(format!("{id}.{key}"))
}

pub fn visitor(id: &str) -> Result<Option<Visitor>, String> {
    try_connection()
        .map_err(text)?
        .query_row(
            &format!("SELECT {VISITOR_COLUMNS} FROM app_visitors WHERE id = ?1"),
            [id],
            read_visitor,
        )
        .optional()
        .map_err(text)
}

/// Someone who joined this link and was not removed since.
pub fn member(token: &str, visitor_id: &str) -> Result<(Link, Visitor), Refused> {
    let link = find(token)?;
    let visitor = visitor(visitor_id)
        .map_err(|_| "internal")?
        .filter(|visitor| visitor.token == token)
        .ok_or("name_required")?;
    if visitor.removed {
        return Err("removed");
    }
    Ok((link, visitor))
}

/// The same for the credential they hold.
pub fn authenticate(token: &str, credential: &str) -> Result<(Link, Visitor), Refused> {
    let (id, key) = credential.split_once('.').ok_or("name_required")?;
    let (link, visitor) = member(token, id)?;
    let hash = hash_key(key);
    let same = hash.len() == visitor.key_hash.len()
        && hash
            .bytes()
            .zip(visitor.key_hash.bytes())
            .fold(0, |diff, (a, b)| diff | (a ^ b))
            == 0;
    if same {
        Ok((link, visitor))
    } else {
        Err("name_required")
    }
}

pub fn seen(visitor: &str) {
    if let Ok(conn) = try_connection() {
        let _ = conn.execute(
            "UPDATE app_visitors SET last_seen_at = ?2 WHERE id = ?1",
            params![visitor, now()],
        );
    }
}
