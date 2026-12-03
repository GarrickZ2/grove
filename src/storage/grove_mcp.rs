//! Who may use Grove MCP from outside: apps the user approved over OAuth, and
//! processes on this computer that can read the local token file.
//!
//! An approved app is a *connection*: one access token, stored only as its
//! SHA-256, listed in Settings and revoked there. Apps register themselves
//! first (OAuth dynamic client registration); a registration grants nothing.
//! Authorization codes live in memory for a few minutes and are single use.

use super::database;
use crate::error::{GroveError, Result};
use once_cell::sync::Lazy;
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::Mutex;

/// How long an authorization code may wait to be exchanged.
const CODE_TTL_SECS: i64 = 300;
/// Connections unused this long stop working, as login devices do.
const IDLE_EXPIRY_SECS: i64 = super::auth_devices::IDLE_EXPIRY_SECS;

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn random_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).expect("random bytes");
    hex::encode(bytes)
}

fn hash(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

/// An app's registration (RFC 7591). Public client: no secret.
#[derive(Debug, Clone, Serialize)]
pub struct Client {
    pub client_id: String,
    pub name: String,
    pub redirect_uris: Vec<String>,
}

/// An approved app, as Settings lists it.
#[derive(Debug, Clone, Serialize)]
pub struct Connection {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub last_used_at: i64,
}

/// Loopback addresses may use any port (RFC 8252 §7.3); anything else must be
/// HTTPS, or a private-use scheme an app registered for itself.
fn redirect_allowed(uri: &str) -> bool {
    let Ok(url) = url::Url::parse(uri) else {
        return false;
    };
    if url.fragment().is_some() {
        return false;
    }
    match url.scheme() {
        "https" => true,
        "http" => matches!(
            url.host_str(),
            Some("localhost") | Some("127.0.0.1") | Some("[::1]")
        ),
        "javascript" | "data" | "file" | "about" | "blob" | "vbscript" => false,
        _ => true,
    }
}

pub fn register_client(name: &str, redirect_uris: &[String]) -> Result<Client> {
    if redirect_uris.is_empty() {
        return Err(GroveError::invalid_data("redirect_uris is required"));
    }
    if let Some(bad) = redirect_uris.iter().find(|uri| !redirect_allowed(uri)) {
        return Err(GroveError::invalid_data(format!(
            "redirect_uri not allowed: {bad}"
        )));
    }
    let name = name.trim();
    let client = Client {
        client_id: uuid::Uuid::new_v4().to_string(),
        name: if name.is_empty() {
            "MCP app".to_owned()
        } else {
            name.chars().take(80).collect()
        },
        redirect_uris: redirect_uris.to_vec(),
    };
    database::connection().execute(
        "INSERT INTO grove_mcp_clients (client_id, name, redirect_uris, created_at)
         VALUES (?1, ?2, ?3, ?4)",
        params![
            client.client_id,
            client.name,
            serde_json::to_string(&client.redirect_uris)?,
            now()
        ],
    )?;
    Ok(client)
}

pub fn client(client_id: &str) -> Result<Option<Client>> {
    let row = database::connection()
        .query_row(
            "SELECT client_id, name, redirect_uris FROM grove_mcp_clients WHERE client_id = ?1",
            [client_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;
    Ok(row.map(|(client_id, name, uris)| Client {
        client_id,
        name,
        redirect_uris: serde_json::from_str(&uris).unwrap_or_default(),
    }))
}

/// The registered app behind `client_id`, if `redirect_uri` is one it
/// registered. Everything the authorize page shows or approves goes through here.
pub fn client_for_redirect(client_id: &str, redirect_uri: &str) -> Result<Client> {
    let client = client(client_id)?
        .ok_or_else(|| GroveError::not_found("This app is not registered with Grove"))?;
    if !client.redirect_uris.iter().any(|uri| uri == redirect_uri) {
        return Err(GroveError::invalid_data(
            "redirect_uri does not match the app's registration",
        ));
    }
    Ok(client)
}

struct PendingCode {
    client_id: String,
    redirect_uri: String,
    challenge: String,
    expires_at: i64,
}

static CODES: Lazy<Mutex<HashMap<String, PendingCode>>> = Lazy::new(Mutex::default);

/// The user approved `client_id`: a one-time code for its redirect. PKCE S256
/// is required, so a code alone is useless to whoever intercepts it.
pub fn issue_code(client_id: &str, redirect_uri: &str, challenge: &str) -> Result<String> {
    client_for_redirect(client_id, redirect_uri)?;
    if challenge.len() < 43 || challenge.len() > 128 {
        return Err(GroveError::invalid_data(
            "code_challenge (S256) is required",
        ));
    }
    let code = random_token();
    let mut codes = CODES.lock().unwrap();
    let cutoff = now();
    codes.retain(|_, pending| pending.expires_at > cutoff);
    codes.insert(
        code.clone(),
        PendingCode {
            client_id: client_id.into(),
            redirect_uri: redirect_uri.into(),
            challenge: challenge.into(),
            expires_at: cutoff + CODE_TTL_SECS,
        },
    );
    Ok(code)
}

fn s256(verifier: &str) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// Exchange a code for an access token: a new connection. The code is gone
/// after the first attempt, right or wrong.
pub fn redeem_code(
    code: &str,
    client_id: &str,
    redirect_uri: &str,
    verifier: &str,
) -> Result<String> {
    let pending = CODES
        .lock()
        .unwrap()
        .remove(code)
        .ok_or_else(|| GroveError::invalid_data("invalid_grant"))?;
    if pending.expires_at < now()
        || pending.client_id != client_id
        || pending.redirect_uri != redirect_uri
        || s256(verifier) != pending.challenge
    {
        return Err(GroveError::invalid_data("invalid_grant"));
    }
    let client = client(client_id)?.ok_or_else(|| GroveError::invalid_data("invalid_client"))?;
    let token = random_token();
    let at = now();
    database::connection().execute(
        "INSERT INTO grove_mcp_connections (id, client_id, name, token_hash, created_at, last_used_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        params![
            uuid::Uuid::new_v4().to_string(),
            client.client_id,
            client.name,
            hash(&token),
            at
        ],
    )?;
    Ok(token)
}

/// The connection an access token belongs to, renewing its last use.
pub fn connection_for_token(token: &str) -> Result<Option<Connection>> {
    let db = database::connection();
    let found = db
        .query_row(
            "SELECT id, name, created_at, last_used_at FROM grove_mcp_connections
             WHERE token_hash = ?1 AND last_used_at >= ?2",
            params![hash(token), now() - IDLE_EXPIRY_SECS],
            |row| {
                Ok(Connection {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    created_at: row.get(2)?,
                    last_used_at: row.get(3)?,
                })
            },
        )
        .optional()?;
    if let Some(connection) = &found {
        db.execute(
            "UPDATE grove_mcp_connections SET last_used_at = ?2
             WHERE id = ?1 AND last_used_at < ?2 - 60",
            params![connection.id, now()],
        )?;
    }
    Ok(found)
}

pub fn connections() -> Result<Vec<Connection>> {
    let db = database::connection();
    db.execute(
        "DELETE FROM grove_mcp_connections WHERE last_used_at < ?1",
        [now() - IDLE_EXPIRY_SECS],
    )?;
    let mut statement = db.prepare(
        "SELECT id, name, created_at, last_used_at FROM grove_mcp_connections
         ORDER BY last_used_at DESC",
    )?;
    let rows = statement.query_map([], |row| {
        Ok(Connection {
            id: row.get(0)?,
            name: row.get(1)?,
            created_at: row.get(2)?,
            last_used_at: row.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn revoke(id: &str) -> Result<bool> {
    Ok(
        database::connection().execute("DELETE FROM grove_mcp_connections WHERE id = ?1", [id])?
            > 0,
    )
}

/// The token `grove mcp serve` presents on this computer. Whoever can read
/// `~/.grove` already has all of Grove, so the file is the whole check.
pub fn local_token_path() -> std::path::PathBuf {
    super::grove_dir().join("grove-mcp.token")
}

/// Read the local token, writing a new one (owner-only) when there is none.
pub fn local_token() -> Result<String> {
    let path = local_token_path();
    if let Ok(token) = std::fs::read_to_string(&path) {
        let token = token.trim();
        if token.len() >= 32 {
            return Ok(token.to_owned());
        }
    }
    let token = random_token();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    std::fs::write(&tmp, &token)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(&tmp, &path)?;
    Ok(token)
}

/// Compare in constant time, so a wrong guess learns nothing from timing.
pub fn local_token_matches(candidate: &str) -> bool {
    let Ok(token) = local_token() else {
        return false;
    };
    let (a, b) = (hash(candidate), hash(&token));
    a.bytes()
        .zip(b.bytes())
        .fold(0u8, |acc, (x, y)| acc | (x ^ y))
        == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn code_exchange_needs_the_verifier_and_works_once() {
        let _lock = database::test_lock().lock().await;
        let client = register_client("Claude Code", &["http://localhost:5555/cb".into()]).unwrap();
        let verifier = "a".repeat(50);
        let code = issue_code(
            &client.client_id,
            "http://localhost:5555/cb",
            &s256(&verifier),
        )
        .unwrap();
        assert!(redeem_code(
            &code,
            &client.client_id,
            "http://localhost:5555/cb",
            "wrong"
        )
        .is_err());
        // A failed attempt spends the code.
        assert!(redeem_code(
            &code,
            &client.client_id,
            "http://localhost:5555/cb",
            &verifier
        )
        .is_err());

        let code = issue_code(
            &client.client_id,
            "http://localhost:5555/cb",
            &s256(&verifier),
        )
        .unwrap();
        let token = redeem_code(
            &code,
            &client.client_id,
            "http://localhost:5555/cb",
            &verifier,
        )
        .unwrap();
        let connection = connection_for_token(&token).unwrap().unwrap();
        assert_eq!(connection.name, "Claude Code");
        assert!(revoke(&connection.id).unwrap());
        assert!(connection_for_token(&token).unwrap().is_none());
    }

    #[tokio::test]
    async fn redirects_must_be_registered_and_safe() {
        let _lock = database::test_lock().lock().await;
        assert!(register_client("x", &["http://evil.example/cb".into()]).is_err());
        assert!(register_client("x", &["javascript:alert(1)".into()]).is_err());
        let client = register_client("x", &["https://app.example/cb".into()]).unwrap();
        assert!(client_for_redirect(&client.client_id, "https://other.example/cb").is_err());
        assert!(issue_code(
            &client.client_id,
            "https://other.example/cb",
            &"x".repeat(43)
        )
        .is_err());
    }
}
