//! One inbox for this machine and the ones it is paired with.
//!
//! Every new notification goes to every connected machine as it happens (see
//! [`relay`]), whatever its windows are looking at, and each renders it for
//! the person sitting there. The lists are not copied: a notification lives on
//! the machine it is about, and is read, removed and answered there.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::Duration;

use axum::body::Body;
use axum::extract::Request as HttpRequest;
use axum::http::{header, Method};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::link::{self, Call, Frame};
use super::proxy;
use crate::api::handlers::hooks::entries;
use crate::error::{GroveError, Result};
use crate::hooks::{self, HookRef};
use crate::radio::{HookNotice, RadioEvent};
use crate::storage::machines::{self as store, Peer};

const LIMIT: Duration = Duration::from_secs(8);
const BODY_LIMIT: usize = 8 * 1024 * 1024;
const REMEMBERED: usize = 256;

/// An answer to a pending permission request.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PermissionAnswer {
    pub project_id: String,
    pub task_id: String,
    pub chat_id: String,
    pub option_id: String,
}

/// What a machine this one has no address for is asked over the link.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
    List,
    Remove { items: Vec<HookRef> },
    Answer(PermissionAnswer),
}

/// Whether the person here works with several machines at all.
fn wanted() -> bool {
    crate::storage::config::load_config().web.multi_machine
}

// ─── As they happen ─────────────────────────────────────────────────────────

/// Pass a new notification of this machine's on to every connected one.
pub fn relay(hook: &HookNotice) {
    link::broadcast(&Frame::Notification {
        id: uuid::Uuid::new_v4().simple().to_string(),
        hook: hook.clone(),
    });
}

/// This machine's inbox changed other than by a new notification.
pub fn announce_change() {
    crate::radio::publish(RadioEvent::NotificationsChanged { machine_id: None });
    link::broadcast(&Frame::NotificationsChanged);
}

/// A pair that added each other holds two connections, and both carry every
/// notification.
fn first_time(id: &str) -> bool {
    static SEEN: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    if seen.iter().any(|known| known == id) {
        return false;
    }
    seen.push_back(id.to_string());
    if seen.len() > REMEMBERED {
        seen.pop_front();
    }
    true
}

pub(super) fn received(machine: &str, id: &str, hook: HookNotice) {
    if !first_time(id) || !wanted() {
        return;
    }
    let Ok(Some(peer)) = store::peer(machine) else {
        return;
    };
    crate::radio::publish(RadioEvent::MachineHookAdded {
        machine_id: machine.to_string(),
        machine_name: peer.profile.name,
        hook,
    });
}

/// A machine's inbox is another one than last read, or it came or went.
pub(super) fn changed(machine: &str) {
    crate::radio::publish(RadioEvent::NotificationsChanged {
        machine_id: Some(machine.to_string()),
    });
}

// ─── The inbox ──────────────────────────────────────────────────────────────

fn known(id: &str) -> Result<Peer> {
    store::peer(id)?.ok_or_else(|| GroveError::not_found("Machine not found"))
}

fn is_here(machine: Option<&str>) -> Result<bool> {
    Ok(match machine {
        None => true,
        Some(id) => id == super::this()?.id,
    })
}

/// A request to a machine this one has the address and key of.
async fn over_http(id: &str, method: Method, path: &str, body: Option<Value>) -> Result<Value> {
    let request = HttpRequest::builder()
        .method(method)
        .uri(format!("/machines/{id}/via{path}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(body.map_or_else(Body::empty, |body| Body::from(body.to_string())))
        .map_err(|e| GroveError::invalid_data(e.to_string()))?;
    let answer = async {
        let response = proxy::via(id, request).await?;
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), BODY_LIMIT)
            .await
            .map_err(|e| GroveError::storage(e.to_string()))?;
        if !status.is_success() {
            return Err(GroveError::storage(format!(
                "That machine answered {}",
                status.as_u16()
            )));
        }
        Ok(serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    };
    tokio::time::timeout(LIMIT, answer)
        .await
        .map_err(|_| GroveError::storage("That machine did not answer in time"))?
}

async fn over_link(id: &str, request: Request) -> Result<Value> {
    link::ask(id, Call::Notifications(request), LIMIT)
        .await
        .map_err(GroveError::storage)
}

/// Answer a paired machine that has no address for this one.
pub(super) async fn answer(request: Request) -> Result<Value> {
    match request {
        Request::List => Ok(json!({ "hooks": entries()? })),
        Request::Remove { items } => {
            hooks::remove_hooks(&items)?;
            Ok(Value::Null)
        }
        Request::Answer(answer) => {
            // The same switch and the same limit as its Grove MCP calls: this
            // machine never gave the other one a key of its own.
            if !crate::storage::config::load_config().mcp.enabled {
                return Err(GroveError::invalid_data(
                    "That machine doesn't take answers from others",
                ));
            }
            let session = session_of(&answer)?;
            let once = session
                .pending_permission_id()
                .and_then(|id| session.pending_permission_option(&id, &answer.option_id))
                .is_some_and(|option| !option.kind.contains("always"));
            if !once {
                return Err(GroveError::invalid_data(
                    "That request is no longer pending",
                ));
            }
            respond(&answer)
        }
    }
}

async fn list_of(peer: &Peer) -> Result<Value> {
    let answer = if peer.url.is_some() {
        over_http(&peer.profile.id, Method::GET, "/api/v1/hooks", None).await?
    } else {
        over_link(&peer.profile.id, Request::List).await?
    };
    answer
        .get("hooks")
        .cloned()
        .ok_or_else(|| GroveError::storage("That machine sent no notifications"))
}

/// The notifications of every machine, or of `only` one. A machine that can't
/// be read is listed with why; it holds up none of the others.
pub async fn inbox(only: Option<&str>) -> Result<Value> {
    let this = super::this()?;
    let mut machines = Vec::new();
    if only.is_none_or(|id| id == this.id) {
        machines.push(json!({
            "id": this.id, "name": this.name, "icon": this.icon, "status": "online",
            "live": true, "error": null, "hooks": entries()?,
        }));
    }
    if wanted() {
        let peers = store::peers()?;
        let asked = peers
            .iter()
            .filter(|peer| only.is_none_or(|id| id == peer.profile.id))
            .map(|peer| async move {
                let id = &peer.profile.id;
                let status = link::status(id);
                let (list, error) = if status == "online" {
                    match list_of(peer).await {
                        Ok(list) => (list, None),
                        Err(error) => (json!([]), Some(error.to_string())),
                    }
                } else {
                    (json!([]), None)
                };
                json!({
                    "id": id, "name": peer.profile.name, "icon": peer.profile.icon,
                    "status": status, "live": link::sends_notifications(id),
                    "error": error, "hooks": list,
                })
            });
        machines.extend(futures::future::join_all(asked).await);
    }
    Ok(json!({ "this": this.id, "machines": machines }))
}

/// Take notifications out of the inbox of the machine they are on.
pub async fn remove(machine: Option<&str>, items: Vec<HookRef>) -> Result<()> {
    let Some(id) = machine.filter(|_| !matches!(is_here(machine), Ok(true))) else {
        return hooks::remove_hooks(&items);
    };
    let peer = known(id)?;
    if peer.url.is_none() {
        over_link(id, Request::Remove { items }).await?;
        return Ok(());
    }
    if link::sends_notifications(id) {
        let body = json!({ "items": items });
        over_http(id, Method::POST, "/api/v1/hooks/remove", Some(body)).await?;
        return Ok(());
    }
    // An older Grove removes a Task's at a time.
    let encode =
        |part: &str| -> String { url::form_urlencoded::byte_serialize(part.as_bytes()).collect() };
    for item in items {
        let path = format!(
            "/api/v1/projects/{}/hooks/{}",
            encode(&item.project_id),
            encode(&item.task_id)
        );
        over_http(id, Method::DELETE, &path, None).await?;
    }
    Ok(())
}

fn session_of(answer: &PermissionAnswer) -> Result<std::sync::Arc<crate::acp::AcpSessionHandle>> {
    let key = format!(
        "{}:{}:{}",
        answer.project_id, answer.task_id, answer.chat_id
    );
    crate::acp::get_session_handle(&key)
        .ok_or_else(|| GroveError::not_found("That Session is not running"))
}

fn respond(answer: &PermissionAnswer) -> Result<Value> {
    if session_of(answer)?.respond_permission(answer.option_id.clone()) {
        Ok(Value::Null)
    } else {
        Err(GroveError::invalid_data(
            "That request is no longer pending",
        ))
    }
}

/// Answer a permission request where its Session runs.
pub async fn resolve_permission(machine: Option<&str>, answer: PermissionAnswer) -> Result<()> {
    let Some(id) = machine.filter(|_| !matches!(is_here(machine), Ok(true))) else {
        return respond(&answer).map(|_| ());
    };
    if known(id)?.url.is_none() {
        over_link(id, Request::Answer(answer)).await?;
        return Ok(());
    }
    let query: String = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("projectId", &answer.project_id)
        .append_pair("taskId", &answer.task_id)
        .append_pair("chatId", &answer.chat_id)
        .append_pair("optionId", &answer.option_id)
        .finish();
    let path = format!("/api/v1/gui/resolve-permission?{query}");
    over_http(id, Method::POST, &path, None).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_notification_carried_twice_counts_once() {
        assert!(first_time("notice-test-a"));
        assert!(!first_time("notice-test-a"));
        assert!(first_time("notice-test-b"));
    }

    #[test]
    fn a_relayed_notification_keeps_its_wire_format() {
        let event = RadioEvent::MachineHookAdded {
            machine_id: "m1".into(),
            machine_name: "Dev box".into(),
            hook: HookNotice {
                project_id: "p".into(),
                task_id: "t".into(),
                kind: Some("turn_complete".into()),
                ..Default::default()
            },
        };
        assert_eq!(
            serde_json::to_value(&event).unwrap(),
            json!({
                "type": "machine_hook_added", "machine_id": "m1", "machine_name": "Dev box",
                "project_id": "p", "task_id": "t", "kind": "turn_complete",
            })
        );
        // This machine's own keep the shape older surfaces know.
        let own = RadioEvent::HookAdded(HookNotice {
            project_id: "p".into(),
            task_id: "t".into(),
            ..Default::default()
        });
        assert_eq!(
            serde_json::to_value(&own).unwrap(),
            json!({"type": "hook_added", "project_id": "p", "task_id": "t"})
        );
    }
}
