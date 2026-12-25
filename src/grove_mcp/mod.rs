//! Grove MCP: Grove's tools for apps outside it — Claude Code in a terminal,
//! Cursor, Codex — acting for the user. It is the same set of capabilities a
//! Buddy has (Projects, Tasks, Sessions, Buddies, Routines) without the
//! Buddy's own conversation: an outside app cannot be woken with a result, so
//! it waits for one instead (`wait`, or an MCP Task when the app supports it).
//!
//! Transport and sign-in live in `api::handlers::grove_mcp`; this module is
//! what the tools do.

pub mod machines;

use crate::agent_graph::tools::SendConfig;
use crate::error::{GroveError, Result};
use crate::radio::{RadioEvent, TurnActionKind, TurnEvent};
use crate::session_scope::SessionScope;
use crate::storage::tasks;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

/// The app on the other end: who messages carry and lists show.
#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct App {
    /// The approved connection's id, or `local` for this computer. An app
    /// calling through another machine has that machine's id in front.
    pub id: String,
    pub name: String,
}

impl App {
    fn sender(&self) -> String {
        format!("mcp:{}", self.id)
    }
}

/// A prompt from the app, in the v1 `<grove-meta>` envelope every chat
/// surface badges.
pub fn prompt(app: &App, text: &str) -> crate::acp::QueuedMessage {
    let envelope = json!({
        "v": 1,
        "type": "mcp_message",
        "data": {"app": app.name},
        "system-prompt": format!(
            "Sent by {}, an app the user connected to Grove. It acts for the user.",
            app.name
        ),
    });
    crate::acp::QueuedMessage::new(
        format!("<grove-meta>{envelope}</grove-meta>\n{text}"),
        Vec::new(),
        Some(app.sender()),
        false,
        None,
    )
}

fn handle_of(session: &str) -> Result<(String, String, Option<Arc<crate::acp::AcpSessionHandle>>)> {
    let (project, task, _) = tasks::find_chat_session(session)?
        .ok_or_else(|| GroveError::not_found("Session not found. Use list_sessions."))?;
    let handle = crate::acp::get_session_handle(&format!("{project}:{task}:{session}"));
    Ok((project, task, handle))
}

/// Deliver `text` to an existing Session (waking it if needed) with optional
/// settings. Returns the message id the outcome is reported against.
pub async fn send(
    app: &App,
    session: &str,
    text: &str,
    config: Option<&SendConfig>,
    interrupt: bool,
) -> Result<String> {
    if text.trim().is_empty() {
        return Err(GroveError::invalid_data("text is required"));
    }
    let (project, task, running) = handle_of(session)?;
    let running = running
        .filter(|handle| interrupt && handle.is_busy.load(std::sync::atomic::Ordering::Acquire));
    let id = deliver(app, &project, &task, session, text, config).await?;
    // After delivery, so the message is already next in line.
    if let Some(handle) = running {
        handle.attribute_action(SessionScope::App.action(TurnActionKind::Interrupt));
        handle.cancel().await?;
    }
    Ok(id)
}

async fn deliver(
    app: &App,
    project: &str,
    task: &str,
    session: &str,
    text: &str,
    config: Option<&SendConfig>,
) -> Result<String> {
    let (handle, _activity) =
        crate::agent_graph::tools::ensure_target_handle(project, task, session)
            .await
            .map_err(|e| GroveError::storage(e.to_string()))?;
    let mut message = prompt(app, text);
    if let Some(config) = config {
        // Valid settings are only known once the Agent has said what it offers.
        handle
            .wait_until_ready(crate::agent_graph::tools::ACP_SESSION_READY_TIMEOUT)
            .await
            .map_err(GroveError::storage)?;
        message.config = Some(
            crate::agent_graph::tools::session_config(project, task, session, config)
                .map_err(|e| GroveError::invalid_data(e.to_string()))?,
        );
    }
    let id = message.id.clone();
    crate::agent_graph::tools::deliver_prompt(&handle, message)
        .await
        .map_err(|e| GroveError::storage(e.to_string()))?;
    Ok(id)
}

/// Where a new Session goes.
#[derive(Debug, serde::Deserialize, rmcp::schemars::JsonSchema)]
pub struct NewSession {
    /// Project id from list_projects, or its exact name.
    pub project: String,
    /// An existing Task (id from list_tasks, or its exact name). Leave it out
    /// to create a Task named `title` first.
    #[serde(default)]
    pub task: Option<String>,
    /// Session title; also the new Task's name when `task` is left out.
    pub title: String,
    /// Notes for a new Task: spec, context, constraints.
    #[serde(default)]
    pub notes: Option<String>,
    /// Agent to run, an id from list_agents. Leave it out for the user's default.
    #[serde(default)]
    pub agent: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Started {
    pub project: String,
    pub task: String,
    pub session: String,
    pub message_id: String,
}

/// Start a Session (and its Task when none is named) with `text` as the brief.
pub async fn start(
    app: &App,
    new: NewSession,
    text: &str,
    config: Option<&SendConfig>,
) -> Result<Started> {
    if text.trim().is_empty() || new.title.trim().is_empty() {
        return Err(GroveError::invalid_data("text and new.title are required"));
    }
    let project = crate::buddy::tools::resolve_project(&new.project)?;
    let agent = match new.agent.as_deref() {
        Some(agent) => crate::buddy::delegations::resolve_agent(agent)?,
        None => default_agent()?,
    };
    let task = match new.task.as_deref() {
        Some(task) => crate::buddy::tools::resolve_task(&project, task)?,
        None => {
            crate::buddy::tools::create_task_as(
                &app.sender(),
                &project,
                new.title.clone(),
                new.notes,
                &[],
            )?
            .id
        }
    };
    let session = tasks::generate_chat_id();
    tasks::add_chat_session(
        &project,
        &task,
        tasks::ChatSession {
            id: session.clone(),
            title: new.title,
            agent,
            acp_session_id: None,
            created_at: chrono::Utc::now(),
            duty: None,
        },
    )?;
    let message_id = deliver(app, &project, &task, &session, text, config).await?;
    Ok(Started {
        project,
        task,
        session,
        message_id,
    })
}

fn default_agent() -> Result<String> {
    crate::storage::config::load_config()
        .acp
        .agent_command
        .filter(|agent| crate::acp::resolve_agent(agent).is_some())
        .or_else(crate::acp::pick_first_available_acp_agent)
        .ok_or_else(|| {
            GroveError::invalid_data("No Agent is installed. Install one in Grove first.")
        })
}

/// What a Session is doing, as an app waiting on it needs to know.
#[derive(Debug, Clone, Serialize)]
pub struct Outcome {
    pub session: String,
    /// `idle` (finished), `running` (still going when the wait ended),
    /// `waiting` (needs an answer: see `request`), `failed`, `stopped`.
    pub status: &'static str,
    /// The Agent's final message for a finished turn, or what went wrong.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub text: String,
    /// The question it waits on: answer it with `respond`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request: Option<Value>,
}

impl Outcome {
    pub fn is_settled(&self) -> bool {
        self.status != "running"
    }
}

fn permission_request(request_id: &str, permission: &crate::radio::PermissionInfo) -> Value {
    json!({
        "kind": "permission",
        "request_id": request_id,
        "description": permission.description,
        "options": permission.options.iter().map(|o| json!({
            "option_id": o.option_id, "name": o.name, "kind": o.kind,
        })).collect::<Vec<_>>(),
    })
}

fn form_request(form: &crate::radio::TurnForm) -> Value {
    json!({"kind": "form", "request_id": form.request_id, "form": form})
}

/// What the Session waits on right now, if anything.
fn pending_request(handle: &crate::acp::AcpSessionHandle) -> Option<Value> {
    if let Some((id, permission)) = handle.pending_permission() {
        return Some(permission_request(&id, &permission));
    }
    let snapshot = handle.pending_elicitation_snapshot()?;
    handle
        .pending_turn_form(&snapshot.request_id)
        .map(|form| form_request(&form))
}

fn last_reply(project: &str, task: &str, session: &str) -> String {
    crate::buddy::session_entries(project, task, session, false)
        .into_iter()
        .rev()
        .find(|entry| entry.role == "assistant")
        .map(|entry| entry.text)
        .unwrap_or_default()
}

/// The Session's state without waiting.
pub fn status(session: &str) -> Result<Outcome> {
    let (project, task, handle) = handle_of(session)?;
    let Some(handle) = handle else {
        return Ok(Outcome {
            session: session.into(),
            status: "idle",
            text: last_reply(&project, &task, session),
            request: None,
        });
    };
    if let Some(request) = pending_request(&handle) {
        return Ok(Outcome {
            session: session.into(),
            status: "waiting",
            text: String::new(),
            request: Some(request),
        });
    }
    if handle.is_busy.load(std::sync::atomic::Ordering::Acquire) || !handle.get_queue().is_empty() {
        return Ok(Outcome {
            session: session.into(),
            status: "running",
            text: String::new(),
            request: None,
        });
    }
    Ok(Outcome {
        session: session.into(),
        status: "idle",
        text: last_reply(&project, &task, session),
        request: None,
    })
}

/// Turn events for one Session, subscribed before anything is sent so even
/// the fastest turn is seen.
pub struct Watch {
    session: String,
    events: crate::radio::Subscription,
}

pub fn watch(session: &str) -> Watch {
    Watch {
        session: session.into(),
        events: crate::radio::subscribe(),
    }
}

impl Watch {
    /// Wait until the Session settles — its turn (the one for `message_id`,
    /// when given) ends, it waits on an answer, or its Session ends — or until
    /// `limit` passes, which reports `running`.
    pub async fn until_settled(
        mut self,
        message_id: Option<&str>,
        limit: Option<Duration>,
    ) -> Result<Outcome> {
        let session = self.session.clone();
        // Already settled (nothing sent, or it finished before we got here).
        let now = status(&session)?;
        if now.status == "waiting" || (now.status == "idle" && message_id.is_none()) {
            return Ok(now);
        }
        let wait = async {
            while let Some(event) = self.events.recv().await {
                let RadioEvent::Turn {
                    chat_id,
                    message_ids,
                    event,
                    ..
                } = event
                else {
                    continue;
                };
                if chat_id != session {
                    continue;
                }
                let ours = message_id.is_none_or(|id| message_ids.iter().any(|m| m == id));
                let outcome = |status, text: String, request| Outcome {
                    session: session.clone(),
                    status,
                    text,
                    request,
                };
                match event {
                    TurnEvent::PermissionRequired {
                        request_id,
                        permission,
                    } => {
                        return Ok(outcome(
                            "waiting",
                            String::new(),
                            Some(permission_request(&request_id, &permission)),
                        ))
                    }
                    TurnEvent::FormRequired { form } => {
                        return Ok(outcome("waiting", String::new(), Some(form_request(&form))))
                    }
                    TurnEvent::AskFormRequired {
                        form_id,
                        definition,
                    } if ours => {
                        return Ok(outcome(
                            "waiting",
                            format!(
                                "It asked the user to fill in a form ({form_id}); the answer comes from the user in Grove."
                            ),
                            Some(json!({"kind": "user_form", "form_id": form_id, "form": definition})),
                        ))
                    }
                    TurnEvent::Completed {
                        stop_reason,
                        message,
                        action,
                        ..
                    } if ours => {
                        let stopped = crate::radio::is_stop_reason(&stop_reason);
                        let text = match action {
                            Some(action) if message.is_empty() => action.notice(),
                            Some(action) => format!("{}\n\n{message}", action.notice()),
                            None => message,
                        };
                        return Ok(outcome(if stopped { "stopped" } else { "idle" }, text, None));
                    }
                    TurnEvent::Failed { message } if ours => {
                        return Ok(outcome("failed", message, None))
                    }
                    TurnEvent::Removed { action } if ours => {
                        let text = action.map(|a| a.notice()).unwrap_or_else(|| {
                            "The message was removed from the queue before it was read.".into()
                        });
                        return Ok(outcome("stopped", text, None));
                    }
                    TurnEvent::SessionEnded { action } => {
                        let text = action.map(|a| a.notice()).unwrap_or_else(|| {
                            "The Agent Session ended before finishing.".into()
                        });
                        return Ok(outcome("failed", text, None));
                    }
                    _ => {}
                }
            }
            Err(GroveError::storage("Grove stopped reporting events"))
        };
        let result = match limit {
            Some(limit) => match tokio::time::timeout(limit, wait).await {
                Ok(result) => result,
                Err(_) => Ok(Outcome {
                    session: session.clone(),
                    status: "running",
                    text: String::new(),
                    request: None,
                }),
            },
            None => wait.await,
        };
        result
    }
}

/// Answer what a Session waits on. One-time permission choices only: standing
/// ("always") permissions stay the user's call in Grove.
pub fn respond(
    session: &str,
    request_id: &str,
    option_id: Option<&str>,
    fields: Option<std::collections::HashMap<String, String>>,
    decline: bool,
) -> Result<Value> {
    let (_, _, handle) = handle_of(session)?;
    let handle = handle.ok_or_else(|| GroveError::invalid_data("That Session is not running"))?;
    match option_id {
        Some(option_id) => {
            let option = handle
                .pending_permission_option(request_id, option_id)
                .ok_or_else(|| {
                    GroveError::invalid_data("That request or option is no longer pending")
                })?;
            if option.kind.contains("always") {
                return Err(GroveError::invalid_data(
                    "Standing permissions are the user's call; choose a one-time option or ask the user",
                ));
            }
            if !handle.respond_permission_for(request_id, option_id.to_owned()) {
                return Err(GroveError::invalid_data(
                    "That request is no longer pending",
                ));
            }
            Ok(json!({"answered": option.name}))
        }
        None => {
            handle
                .respond_turn_form(request_id, !decline, &fields.unwrap_or_default())
                .map_err(GroveError::invalid_data)?;
            Ok(json!({"answered": if decline { "declined" } else { "form" }}))
        }
    }
}

/// Stop a Session's current turn. It keeps its context and queue.
pub async fn stop(session: &str) -> Result<Value> {
    let (_, _, handle) = handle_of(session)?;
    let Some(handle) = handle.filter(|h| h.is_busy.load(std::sync::atomic::Ordering::Acquire))
    else {
        return Ok(json!({"stopped": false, "reason": "Nothing is running"}));
    };
    handle.attribute_action(SessionScope::App.action(TurnActionKind::Cancel));
    handle.cancel().await?;
    Ok(json!({"stopped": true}))
}

/// Tell one of the user's Buddies something. It reads it in its conversation
/// and answers the user there, not the app.
pub async fn message_buddy(app: &App, reference: &str, text: &str) -> Result<Value> {
    if text.trim().is_empty() {
        return Err(GroveError::invalid_data("text is required"));
    }
    let reference = reference.trim();
    let buddies = crate::storage::buddies::list(&crate::storage::database::connection(), false)?;
    let named: Vec<(crate::storage::buddies::Buddy, String)> = buddies
        .into_iter()
        .map(|buddy| {
            let name = crate::buddy::tools::buddy_name(&buddy);
            (buddy, name)
        })
        .collect();
    let found: Vec<_> = named
        .iter()
        .filter(|(buddy, name)| buddy.id == reference || name.eq_ignore_ascii_case(reference))
        .collect();
    let (buddy, name) = match found.as_slice() {
        [one] => (one.0.clone(), one.1.clone()),
        [] => {
            return Err(GroveError::not_found(format!(
                "No Buddy \"{reference}\". Use list_buddies: {}",
                named
                    .iter()
                    .map(|(b, n)| format!("{n} ({})", b.id))
                    .collect::<Vec<_>>()
                    .join(", ")
            )))
        }
        _ => {
            return Err(GroveError::invalid_data(format!(
                "\"{reference}\" matches several Buddies; pass an id from list_buddies"
            )))
        }
    };
    crate::buddy::chat::deliver_from_app(&buddy, prompt(app, text)).await?;
    Ok(json!({"id": buddy.id, "name": name}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acp::{AcpUpdate, PermOptionData};
    use crate::storage::buddies::test_support::{seed_session, Store};
    use crate::storage::database;

    fn app() -> App {
        App {
            id: "local".into(),
            name: "Test App".into(),
        }
    }

    /// A Session whose Agent is a test handle: busy, so prompts queue and only
    /// the events the test emits reach Radio.
    fn session(id: &str) -> (Arc<crate::acp::AcpSessionHandle>, impl Drop) {
        seed_session(&database::connection(), "p-mcp", "t-mcp", id);
        let (handle, _, guard) =
            crate::acp::new_handle_for_test(&format!("p-mcp:t-mcp:{id}"), "p-mcp", "t-mcp", id);
        handle
            .is_busy
            .store(true, std::sync::atomic::Ordering::Release);
        (handle, guard)
    }

    #[tokio::test]
    async fn send_reports_the_finished_turn() {
        let _lock = database::test_lock().lock().await;
        let _store = Store::new();
        let (handle, _guard) = session("s-done");
        let watch = watch("s-done");
        let id = send(&app(), "s-done", "do it", None, false).await.unwrap();
        // The message carries the app's envelope and sender.
        let queued = handle.get_queue();
        let mine = queued.iter().find(|m| m.id == id).unwrap();
        assert_eq!(mine.sender.as_deref(), Some("mcp:local"));
        assert!(mine.text.contains("\"mcp_message\""));

        handle.emit(AcpUpdate::PromptStarted {
            message_ids: vec![id.clone()],
        });
        handle.emit(AcpUpdate::MessageChunk {
            message_id: None,
            text: "all done".into(),
        });
        handle.emit(AcpUpdate::PromptCompleted {
            message_ids: vec![id.clone()],
            stop_reason: "end_turn".into(),
        });
        let outcome = watch
            .until_settled(Some(&id), Some(Duration::from_secs(5)))
            .await
            .unwrap();
        assert_eq!(outcome.status, "idle");
        assert!(outcome.text.contains("all done"), "{}", outcome.text);
    }

    #[tokio::test]
    async fn wait_reports_running_then_a_permission_to_answer() {
        let _lock = database::test_lock().lock().await;
        let _store = Store::new();
        let (handle, _guard) = session("s-wait");
        let outcome = watch("s-wait")
            .until_settled(None, Some(Duration::from_millis(100)))
            .await
            .unwrap();
        assert_eq!(outcome.status, "running");

        let watch = watch("s-wait");
        handle.emit(AcpUpdate::PromptStarted {
            message_ids: vec!["m1".into()],
        });
        handle.emit_with_origin(
            AcpUpdate::PermissionRequest {
                id: "perm-1".into(),
                title: None,
                detail: None,
                summary: None,
                description: "git push".into(),
                options: vec![PermOptionData {
                    option_id: "allow".into(),
                    name: "Allow".into(),
                    kind: "allow_once".into(),
                }],
            },
            handle.active_turn_origin(),
        );
        let outcome = watch
            .until_settled(None, Some(Duration::from_secs(5)))
            .await
            .unwrap();
        assert_eq!(outcome.status, "waiting");
        let request = outcome.request.unwrap();
        assert_eq!(request["request_id"], "perm-1");
        assert_eq!(request["options"][0]["option_id"], "allow");
    }

    #[tokio::test]
    async fn new_sessions_need_a_known_agent() {
        let _lock = database::test_lock().lock().await;
        let _store = Store::new();
        let error = start(
            &app(),
            NewSession {
                project: "nowhere".into(),
                task: None,
                title: "x".into(),
                notes: None,
                agent: None,
            },
            "hi",
            None,
        )
        .await
        .unwrap_err();
        assert!(error.to_string().contains("No Project"), "{error}");
    }
}
