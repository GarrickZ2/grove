//! Everything a list of a whole machine's Sessions needs, in one answer.
//!
//! A window showing every Session asks each machine again and again, most of
//! them over the network. It names the content it already has (`known`), and
//! while nothing changed gets only what is live.
use axum::{extract::Query, http::StatusCode, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::{buddies, projects};
use crate::storage::tasks;

#[derive(Default, Deserialize)]
pub struct SessionsQuery {
    /// The `rev` of the content the caller already has.
    #[serde(default)]
    known: Option<String>,
}

#[derive(Serialize)]
struct Content {
    projects: Value,
    buddies: Value,
    sessions: Vec<tasks::ListedSession>,
}

/// GET /api/v1/sessions — the Projects, Buddies and Sessions of this machine,
/// archived ones left out, and the live state of its running Sessions.
pub async fn list_all(Query(query): Query<SessionsQuery>) -> Result<Json<Value>, StatusCode> {
    let Json(listed) = projects::list_projects(Query(Default::default())).await?;
    let Json(buddies) = buddies::list(Query(Default::default()))
        .await
        .map_err(|(status, _)| status)?;
    let content = Content {
        projects: serde_json::to_value(listed.projects)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?,
        buddies: Value::Array(buddies),
        sessions: tasks::load_listed_sessions().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?,
    };
    Ok(Json(answer(
        &content,
        query.known.as_deref(),
        json!(crate::acp::snapshot_active_chats()),
    )))
}

fn answer(content: &Content, known: Option<&str>, live: Value) -> Value {
    let content = json!(content);
    let rev: String = Sha256::digest(content.to_string().as_bytes())[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    if known == Some(rev.as_str()) {
        return json!({ "rev": rev, "live": live });
    }
    let mut full = content;
    full["rev"] = json!(rev);
    full["live"] = live;
    full
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unchanged_content_is_not_sent_again() {
        let content = |name: &str| Content {
            projects: json!([{ "id": "p", "name": name }]),
            buddies: json!([]),
            sessions: Vec::new(),
        };
        let first = answer(&content("One"), None, json!([]));
        assert_eq!(first["projects"][0]["name"], "One");
        let rev = first["rev"].as_str().unwrap();

        let same = answer(&content("One"), Some(rev), json!([{ "chat_id": "c" }]));
        assert!(same.get("projects").is_none());
        assert_eq!(same["live"][0]["chat_id"], "c");

        let renamed = answer(&content("Two"), Some(rev), json!([]));
        assert_eq!(renamed["projects"][0]["name"], "Two");
        assert_ne!(renamed["rev"].as_str(), Some(rev));
    }
}
