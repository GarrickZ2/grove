//! Buddy's loopback-only MCP transport. Tokens bind to a single active Segment.
use super::session_mcp;
use crate::session_scope::SessionScope;
use axum::http::request::Parts;
use once_cell::sync::Lazy;
use rmcp::handler::server::{
    tool::{Extension, ToolRouter},
    wrapper::Parameters,
};
use rmcp::schemars::{self, JsonSchema};
use rmcp::transport::streamable_http_server::{
    session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
};
use rmcp::{model::*, tool, tool_router, ErrorData as McpError, ServerHandler};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, RwLock};

static TOKENS: Lazy<RwLock<HashMap<String, String>>> = Lazy::new(RwLock::default);

pub fn register_token(token: &str, session: &str) {
    TOKENS.write().unwrap().insert(token.into(), session.into());
}
pub fn unregister_token(token: &str) {
    TOKENS.write().unwrap().remove(token);
}
pub fn build_mcp_url(token: &str) -> Option<String> {
    Some(format!(
        "http://127.0.0.1:{}/buddy-mcp/{token}",
        super::agent_graph_mcp::listener_port()?
    ))
}

pub(crate) fn caller(parts: &Parts) -> Result<(crate::storage::buddies::Buddy, String), McpError> {
    let token = parts
        .uri
        .path()
        .trim_end_matches('/')
        .strip_prefix("/buddy-mcp/")
        .ok_or_else(|| McpError::invalid_request("Invalid Buddy MCP route", None))?;
    let session = TOKENS
        .read()
        .unwrap()
        .get(token)
        .cloned()
        .ok_or_else(|| McpError::invalid_request("Invalid Buddy token", None))?;
    let conn = crate::storage::database::connection();
    crate::storage::buddies::ensure_session_writable_on(&conn, &session).map_err(internal)?;
    let segment = crate::storage::buddies::get_segment(&conn, &session).map_err(internal)?;
    let buddy_id = match segment {
        Some(segment) => segment.buddy_id,
        None => {
            crate::storage::buddy_groups::member_by_session(&conn, &session)
                .map_err(internal)?
                .ok_or_else(|| McpError::invalid_request("Not a Buddy Segment", None))?
                .buddy_id
        }
    };
    let buddy = crate::storage::buddies::get(&conn, &buddy_id)
        .map_err(internal)?
        .ok_or_else(|| McpError::invalid_request("Buddy not found", None))?;
    Ok((buddy, session))
}
/// A reference the Buddy got wrong; the message says what would work.
fn invalid(error: impl std::fmt::Display) -> McpError {
    McpError::invalid_params(error.to_string(), None)
}

fn internal(error: impl std::fmt::Display) -> McpError {
    McpError::internal_error(error.to_string(), None)
}

#[derive(Clone)]
pub struct BuddyMcpService {
    tool_router: ToolRouter<Self>,
}
impl Default for BuddyMcpService {
    fn default() -> Self {
        Self {
            tool_router: Self::tool_router(),
        }
    }
}
impl ServerHandler for BuddyMcpService {
    fn get_info(&self) -> ServerConfig {
        let mut info = ServerConfig::new(ServerCapabilities::builder().enable_tools().build());
        info.server_info = Implementation::new("grove-buddy", env!("CARGO_PKG_VERSION"));
        info
    }
    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<CallToolResponse, McpError> {
        let parts = context
            .extensions
            .get::<Parts>()
            .ok_or_else(|| McpError::invalid_request("Missing Buddy context", None))?;
        let (buddy, session) = caller(parts)?;
        // MCP requests can outlive the Agent turn that issued them. Keep their
        // source Segment admitted until the operation has finished.
        let key = format!("{}:_local:{session}", buddy.project_hash);
        let handle = crate::acp::get_session_handle(&key)
            .ok_or_else(|| McpError::invalid_request("Buddy runtime is no longer active", None))?;
        let _activity = handle.begin_activity().map_err(internal)?;
        if self.tool_router.has_route(&request.name) {
            let call = rmcp::handler::server::tool::ToolCallContext::new(self, request, context);
            self.tool_router.call(call).await
        } else {
            let trusted = crate::storage::tasks::find_chat_session(&session)
                .map_err(internal)?
                .ok_or_else(|| McpError::invalid_request("Missing Buddy Session", None))?;
            super::agent_graph_mcp::call_shared_tool(
                &request.name,
                trusted,
                serde_json::Value::Object(request.arguments.unwrap_or_default()),
            )
            .await
            .map(Into::into)
        }
    }
    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        context: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<ListToolsResult, McpError> {
        let parts = context
            .extensions
            .get::<Parts>()
            .ok_or_else(|| McpError::invalid_request("Missing Buddy context", None))?;
        let (buddy, _) = caller(parts)?;
        let mut tools = self.tool_router.list_all();
        tools.extend(super::agent_graph_mcp::shared_tools(&buddy.project_hash));
        Ok(ListToolsResult::with_all_items(tools))
    }
}
pub fn streamable_service() -> StreamableHttpService<BuddyMcpService, LocalSessionManager> {
    StreamableHttpService::new(
        || Ok(BuddyMcpService::default()),
        Arc::new(LocalSessionManager::default()),
        StreamableHttpServerConfig::default()
            .with_legacy_session_mode(true)
            .with_json_response(false),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{buddies, database};

    #[test]
    fn every_tool_says_whether_it_changes_things() {
        crate::api::handlers::session_mcp::assert_marked(BuddyMcpService::tool_router().list_all());
    }
    #[test]
    fn buddy_tool_surface_excludes_graph_and_title_tools() {
        let names: Vec<_> = BuddyMcpService::tool_router()
            .list_all()
            .into_iter()
            .map(|t| t.name.to_string())
            .collect();
        assert!(names.iter().any(|name| name == "send"));
        assert!(names.iter().all(|name| !name.starts_with("buddy_")));
        // call_tool dispatches by registered name; shared tools must never shadow it.
        let router = BuddyMcpService::tool_router();
        assert!(names.iter().all(|name| router.has_route(name)));
        assert!([
            "memory_recall",
            "memory_append_log",
            "ask_form",
            "speak",
            "browser"
        ]
        .iter()
        .all(|name| !router.has_route(name)));
        assert!(!names
            .iter()
            .any(|name| name == "set_title" || name == "grove_complete_task"));
    }

    #[test]
    fn list_results_are_text_because_structured_content_must_be_an_object() {
        let list = success(vec![serde_json::json!({"id":"p"})]).unwrap();
        assert!(list.structured_content.is_none());
        let text = serde_json::to_value(&list.content).unwrap().to_string();
        assert!(text.contains("\\\"id\\\": \\\"p\\\""), "{text}");
        let object = success(serde_json::json!({"deleted":true})).unwrap();
        assert_eq!(
            object.structured_content,
            Some(serde_json::json!({"deleted":true}))
        );
    }

    #[test]
    fn tokens_expire_and_ended_callers_are_rejected() {
        let _lock = database::test_lock().blocking_lock();
        let _store = buddies::test_support::Store::new();
        let buddy = buddies::test_support::seed_buddy(&database::connection(), "token");
        let session = buddy.active_session_id.unwrap();
        let parts = axum::http::Request::builder()
            .uri("/buddy-mcp/test-token/")
            .body(())
            .unwrap()
            .into_parts()
            .0;
        assert!(caller(&parts).is_err());
        register_token("test-token", &session);
        assert_eq!(caller(&parts).unwrap().0.id, buddy.id);
        buddies::end_segment(&database::connection(), &buddy.id, &session, "ended").unwrap();
        assert!(caller(&parts).is_err());
        unregister_token("test-token");
        assert!(!TOKENS.read().unwrap().contains_key("test-token"));
    }
}

/// MCP `structuredContent` must be a JSON object; clients reject arrays and
/// scalars. Lists therefore go out as pretty JSON text, like Agent Graph tools.
pub(super) fn success(value: impl serde::Serialize) -> Result<CallToolResult, McpError> {
    let value = serde_json::to_value(value).map_err(internal)?;
    if value.is_object() {
        return Ok(CallToolResult::structured(value));
    }
    Ok(CallToolResult::success(vec![ContentBlock::text(
        serde_json::to_string_pretty(&value).map_err(internal)?,
    )]))
}
#[derive(Deserialize, JsonSchema)]
struct ProjectInput {
    /// Project id from list_projects, or its exact name.
    project: String,
}
#[derive(Deserialize, JsonSchema)]
struct TaskInput {
    /// Project id from list_projects, or its exact name.
    project: String,
    /// Task id from list_tasks, or its exact name.
    task: String,
}
#[derive(Deserialize, JsonSchema)]
struct CreateTaskInput {
    /// Project id from list_projects, or its exact name.
    project: String,
    name: String,
    notes: Option<String>,
    #[serde(flatten)]
    files: FilesInput,
}
/// Files to hand on with a message or a new Task.
#[derive(Deserialize, JsonSchema, Default)]
struct FilesInput {
    /// Absolute paths (or file:// URIs) of files to attach, e.g. paths listed by read_session.
    #[serde(default)]
    attachments: Vec<String>,
    /// Attach the images and files from the user's most recent message to you that had any.
    #[serde(default)]
    forward_user_attachments: bool,
}
impl FilesInput {
    fn resolve(
        &self,
        buddy: &crate::storage::buddies::Buddy,
        session: &str,
    ) -> Result<Vec<crate::buddy::attachments::Outgoing>, McpError> {
        let mut files = Vec::new();
        if self.forward_user_attachments {
            files.extend(
                crate::buddy::attachments::latest_from_user(
                    &buddy.project_hash,
                    &crate::buddy::group::session_task(session),
                    session,
                )
                .map_err(|e| McpError::invalid_params(e.to_string(), None))?,
            );
        }
        files.extend(
            crate::buddy::attachments::from_paths(&self.attachments)
                .map_err(|e| McpError::invalid_params(e.to_string(), None))?,
        );
        Ok(files)
    }
}
#[derive(Deserialize, JsonSchema)]
struct SendInput {
    /// What to say. For a new Session, this is the full brief.
    text: String,
    /// An existing Session ID to message.
    #[serde(default)]
    session: Option<String>,
    /// Start a new Session instead.
    #[serde(default)]
    new: Option<NewSessionInput>,
    /// Report the outcome back to you (default true). false just delivers.
    #[serde(default = "follow_default")]
    follow: bool,
    /// Stop the target Session's current turn so it gets to your message now
    /// instead of when that turn ends. The Session keeps its context.
    #[serde(default)]
    interrupt: bool,
    /// Model / mode / thought level to switch the Session to with this
    /// message. Valid values for an existing Session are in list_sessions.
    #[serde(default)]
    config: Option<crate::agent_graph::tools::SendConfig>,
    #[serde(flatten)]
    files: FilesInput,
}
/// Tool results are read at the moment an Agent decides whether to wait.
const FOLLOWUP_NEXT: &str = "Sent. End your turn unless you have other work to finish: the outcome comes back as a message and cannot reach you while this turn is running. Do not sleep, poll or re-read the Session to wait.";

fn follow_default() -> bool {
    true
}

#[derive(Deserialize, JsonSchema)]
struct StayQuietInput {
    /// A few words on why this doesn't need the user, shown beside the quiet turn.
    reason: String,
}

#[derive(Deserialize, JsonSchema)]
struct NewSessionInput {
    title: String,
    target: crate::buddy::delegations::Target,
    /// Agent to run, an id from list_agents. Leave it out to run your own
    /// Agent with your settings.
    #[serde(default)]
    agent: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct MessageBuddyInput {
    /// The Buddy's id from list_buddies, or its exact name.
    buddy: String,
    /// What to say.
    text: String,
    /// When answering a Buddy's message, its message id.
    #[serde(default)]
    reply_to: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct FollowupId {
    id: String,
}

#[derive(Deserialize, JsonSchema)]
struct RoutineId {
    id: String,
}
#[derive(Deserialize, JsonSchema)]
struct RoutineUpdate {
    id: String,
    #[serde(flatten)]
    patch: crate::buddy::routines::RoutinePatch,
}

#[cfg(test)]
pub(super) fn tool_list() -> Vec<rmcp::model::Tool> {
    BuddyMcpService::tool_router().list_all()
}

#[tool_router]
impl BuddyMcpService {
    #[tool(
        annotations(destructive_hint = false, open_world_hint = false),
        name = "create_routine",
        description = "Create a scheduled prompt for this Buddy: recurring (schedule_cron, optionally bounded by starts_at / ends_at) or one-time (run_once_at). Timestamps are unix seconds. Runs always use the current Segment and Agent settings."
    )]
    async fn routine_create(
        &self,
        Parameters(input): Parameters<crate::buddy::routines::RoutineInput>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, _) = caller(&parts)?;
        success(crate::buddy::routines::save(&buddy, None, input).map_err(internal)?)
    }
    #[tool(
        annotations(read_only_hint = true),
        name = "list_routines",
        description = "List this Buddy's user-managed Routines. Memory organization is managed separately."
    )]
    async fn routine_list(
        &self,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, _) = caller(&parts)?;
        success(crate::buddy::routines::list(&buddy).map_err(internal)?)
    }
    #[tool(
        annotations(destructive_hint = true),
        name = "update_routine",
        description = "Update a Routine owned by this Buddy. Pass only what changes; everything else stays as it is. Set enabled to turn it on or off. Pass null for run_once_at, starts_at or ends_at to clear it."
    )]
    async fn routine_update(
        &self,
        Parameters(input): Parameters<RoutineUpdate>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, _) = caller(&parts)?;
        success(crate::buddy::routines::update(&buddy, &input.id, input.patch).map_err(internal)?)
    }
    #[tool(
        annotations(destructive_hint = true),
        name = "delete_routine",
        description = "Delete a Routine owned by this Buddy. Cannot delete Memory organization."
    )]
    async fn routine_delete(
        &self,
        Parameters(input): Parameters<RoutineId>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, _) = caller(&parts)?;
        crate::buddy::routines::delete(&buddy, &input.id).map_err(internal)?;
        success(serde_json::json!({"deleted":true}))
    }
    #[tool(
        annotations(destructive_hint = true),
        name = "run_routine",
        description = "Trigger this Buddy's Routine now, using the current Segment."
    )]
    async fn routine_run(
        &self,
        Parameters(input): Parameters<RoutineId>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, _) = caller(&parts)?;
        let routine = crate::buddy::routines::get(&buddy, &input.id).map_err(internal)?;
        let result = crate::automation::executor::run(&routine, "manual").await;
        success(
            serde_json::json!({"run_id":result.run_id,"status":result.status,"error":result.error,"session":result.resolved_chat_id}),
        )
    }
    #[tool(
        annotations(destructive_hint = true),
        name = "send",
        description = "Send work or a message to a Session and, by default, get its outcome back. Pass session to message an existing Session (any Task or Project), or new to start one: target self for light research in your Local Task, task for an existing Task, new_task to create one; code changes belong in a Task of the target Project. A new Session runs your own Agent unless you pick one with new.agent (list_agents); config sets its model, mode or thought level. Results, failures and requests waiting for approval or input come back to you as messages, but only after you end your turn: they cannot reach you while it is running, so end your turn once you have sent. Never sleep, poll or re-read the Session to wait. A message to a busy Session waits until its current turn ends; set interrupt to stop that turn. Files the user sent you are not passed on by themselves: set forward_user_attachments to hand on their latest attachments, or list paths in attachments."
    )]
    async fn send(
        &self,
        Parameters(input): Parameters<SendInput>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, session) = caller(&parts)?;
        let files = input.files.resolve(&buddy, &session)?;
        let running = match input.session.as_deref().filter(|_| input.interrupt) {
            Some(target) => crate::buddy::tools::running_session(target).map_err(internal)?,
            None => None,
        };
        let result = match (input.session, input.new) {
            (Some(target), None) if input.follow => {
                let (followup, message_id) = crate::buddy::delegations::follow(
                    &buddy,
                    &session,
                    &target,
                    &input.text,
                    &files,
                    input.config.as_ref(),
                )
                .await
                .map_err(internal)?;
                serde_json::json!({"message_id":message_id,"followup":followup,"next":FOLLOWUP_NEXT})
            }
            (Some(target), None) => {
                let message_id = crate::buddy::tools::send(
                    &buddy,
                    &target,
                    &input.text,
                    &files,
                    input.config.as_ref(),
                )
                .await
                .map_err(internal)?;
                serde_json::json!({"message_id":message_id})
            }
            (None, Some(new)) => {
                let followup = crate::buddy::delegations::delegate(
                    &buddy,
                    &session,
                    crate::buddy::delegations::DelegateInput {
                        title: new.title,
                        brief: input.text,
                        target: new.target,
                        agent: new.agent,
                        config: input.config,
                        files,
                    },
                )
                .await
                .map_err(internal)?;
                serde_json::json!({"message_id":followup.round_message_id,"followup":followup,"next":FOLLOWUP_NEXT})
            }
            _ => {
                return Err(McpError::invalid_params(
                    "Pass exactly one of session or new",
                    None,
                ))
            }
        };
        // After sending, so the follow-up already waits on the new message.
        if let Some(handle) = running {
            handle.attribute_action(crate::radio::TurnAction::buddy(
                crate::radio::TurnActionKind::Interrupt,
            ));
            handle.cancel().await.map_err(internal)?;
        }
        success(result)
    }
    #[tool(
        annotations(read_only_hint = true),
        name = "list_buddies",
        description = "List the user's other Buddies, including those on their other connected machines: id, name, role, whether each is idle, running or waiting, and the machine when it is another one."
    )]
    async fn list_buddies(
        &self,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, _) = caller(&parts)?;
        success(crate::buddy::chat::all(&buddy).await.map_err(internal)?)
    }
    #[tool(
        annotations(destructive_hint = false, open_world_hint = false),
        name = "message_buddy",
        description = "Send a message to another of the user's Buddies. It arrives in their conversation, waiting until they are free; they answer with message_buddy and reply_to only if a reply is useful, and that answer reaches you only after you end your turn, so don't wait for it inside one. Use it to ask or tell another Buddy something in their area; hand real work to Sessions with send. Don't reply just to acknowledge, and after a few messages back and forth without the user, stop and tell the user instead."
    )]
    async fn message_buddy(
        &self,
        Parameters(input): Parameters<MessageBuddyInput>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, session) = caller(&parts)?;
        success(
            crate::buddy::chat::send(
                &buddy,
                &session,
                &input.buddy,
                &input.text,
                input.reply_to.as_deref(),
            )
            .await
            .map_err(invalid)?,
        )
    }
    #[tool(
        annotations(read_only_hint = true),
        name = "list_followups",
        description = "List the Sessions you are following and their last status/result. After a Grove restart, unfinished ones are marked interrupted; check the Session and send again if needed."
    )]
    async fn followups(
        &self,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, _) = caller(&parts)?;
        success(
            crate::storage::buddies::list_delegations(
                &crate::storage::database::connection(),
                &buddy.id,
            )
            .map_err(internal)?,
        )
    }
    #[tool(
        annotations(destructive_hint = true),
        name = "cancel_followup",
        description = "Stop a follow-up: cancels the target Session's current turn and drops your queued messages there. You can message the Session again afterwards."
    )]
    async fn cancel_followup(
        &self,
        Parameters(input): Parameters<FollowupId>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, _) = caller(&parts)?;
        success(
            crate::buddy::delegations::cancel(&buddy.id, &input.id)
                .await
                .map_err(internal)?,
        )
    }
    #[tool(
        annotations(destructive_hint = false, open_world_hint = false),
        name = "say",
        description = "Send the user one chat message: a short bubble of a sentence or two, the way a person presses send once they know what to say. This is the only way the user hears you: plain reply text is not a message to them. Call it again for each further bubble, in order. Add a card to show numbers, trends, timelines or how things relate instead of describing them, choices whenever your question asks the user to pick, so they can tap an answer, and react to answer with an emoji alone."
    )]
    async fn say(
        &self,
        Parameters(input): Parameters<crate::buddy::say::SayInput>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, session) = caller(&parts)?;
        crate::buddy::say::say(&buddy, &session, input).map_err(invalid)?;
        Ok(CallToolResult::success(vec![ContentBlock::text(
            "Sent. The user can see it now; don't send it again.",
        )]))
    }
    #[tool(
        annotations(read_only_hint = true),
        name = "card_read_me",
        description = "How to draw a card for say: size, colors, what a card may and may not contain. Read it before your first card."
    )]
    async fn card_read_me(&self) -> Result<CallToolResult, McpError> {
        Ok(CallToolResult::success(vec![ContentBlock::text(
            crate::buddy::say::CARD_GUIDE,
        )]))
    }
    #[tool(
        annotations(destructive_hint = true),
        name = "change_look",
        description = "Change how you look in Grove: your shape and color, or a body you drew yourself as an SVG (image); where your eyes sit on it and their color; eye style, glasses, headwear, something on your face or neck, texture, and the one color your accessories share. Pass only what changes. Do it when the user asks you to change your look or to design one for yourself. When the presets can't give what they asked for (ears, a color not listed, a creature), draw it: read look_read_me first. Then tell them what you picked or drew."
    )]
    async fn change_look(
        &self,
        Parameters(input): Parameters<crate::buddy::look::LookInput>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, session) = caller(&parts)?;
        let avatar = crate::buddy::look::change(&buddy, &session, input)
            .await
            .map_err(invalid)?;
        success(
            serde_json::json!({"avatar": serde_json::from_str::<serde_json::Value>(&avatar).unwrap_or_default()}),
        )
    }
    #[tool(
        annotations(read_only_hint = true),
        name = "look_read_me",
        description = "How to draw your own body for change_look: canvas, where the eyes go, what to leave out. Read it before you draw yourself."
    )]
    async fn look_read_me(&self) -> Result<CallToolResult, McpError> {
        Ok(CallToolResult::success(vec![ContentBlock::text(
            crate::buddy::look::LOOK_GUIDE,
        )]))
    }
    #[tool(
        annotations(destructive_hint = false, open_world_hint = false),
        name = "stay_quiet",
        description = "Don't bother the user with this turn: nothing you say in it is shown to them, and they get no notification. Use it when a Routine, another Buddy or a finished Session woke you and the user has nothing to learn or decide. In a group, use it when a message wasn't really for you: nothing goes to the group. You keep working normally, so save anything worth remembering. Refused when the user sent the message or named you in a group, or when a Session failed or is waiting."
    )]
    async fn stay_quiet(
        &self,
        Parameters(input): Parameters<StayQuietInput>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, session) = caller(&parts)?;
        crate::buddy::quiet::stay_quiet(&buddy, &session, &input.reason).map_err(invalid)?;
        success(serde_json::json!({"quiet":true}))
    }
    #[tool(
        annotations(read_only_hint = true),
        name = "read_group",
        description = "Who is in a group you belong to, what each of them does and whether they are working, plus its messages newest last. Page back with before_seq. Outside a group, leave group empty to list your groups."
    )]
    async fn read_group(
        &self,
        Parameters(input): Parameters<crate::buddy::group::ReadGroupInput>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, session) = caller(&parts)?;
        success(crate::buddy::group::read(&buddy, &session, input).map_err(invalid)?)
    }
    #[tool(
        annotations(destructive_hint = true),
        name = "manage_queue",
        description = "Work on a Session's queue, as the user can in the composer: edit or remove a queued prompt by its id from read_session, or send_now to stop the current turn so the next queued prompt runs (with nothing queued, this just stops the turn). The result is the queue afterwards."
    )]
    async fn manage_queue(
        &self,
        Parameters(input): Parameters<crate::buddy::tools::ManageQueueInput>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, _) = caller(&parts)?;
        session_mcp::manage_queue(&SessionScope::Buddy(buddy), input).await
    }
    #[tool(
        annotations(destructive_hint = true),
        name = "respond",
        description = "Answer a request a followed Session is waiting on, using the request_id from its waiting notice. option_id answers a permission (one-time options only); fields answers a form, decline refuses it. Only answer on the user's behalf when they asked you to or it is clearly safe; otherwise tell the user what is being asked."
    )]
    async fn respond(
        &self,
        Parameters(input): Parameters<crate::buddy::delegations::RespondInput>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, _) = caller(&parts)?;
        success(crate::buddy::delegations::respond(&buddy, input).map_err(internal)?)
    }
    #[tool(
        annotations(destructive_hint = false),
        name = "create_project",
        description = "Create a Project. kind studio needs only a name. kind coding needs a source: new (empty folder name inside parent_dir, optionally git init), existing (register a folder), or clone (a Git URL, cloned into Grove's folder). Local folders must be inside the user's home; confirm the folder with the user first."
    )]
    async fn create_project(
        &self,
        Parameters(input): Parameters<crate::buddy::tools::CreateProjectInput>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        caller(&parts)?;
        success(
            crate::buddy::tools::create_project(input)
                .await
                .map_err(internal)?,
        )
    }
    #[tool(
        annotations(read_only_hint = true),
        name = "list_agents",
        description = "List the Agents a new Session can run, for send's new.agent: installed agents, custom servers and the user's presets (a preset is an Agent with its own instructions and settings)."
    )]
    async fn list_agents(&self) -> Result<CallToolResult, McpError> {
        success(crate::agent_graph::tools::spawnable_agents())
    }
    #[tool(
        annotations(read_only_hint = true),
        name = "list_projects",
        description = "List all registered ordinary Projects, including archived Projects, each with the id other tools take. Buddy Projects are hidden."
    )]
    async fn list_projects(&self) -> Result<CallToolResult, McpError> {
        success(crate::buddy::tools::list_projects().map_err(internal)?)
    }
    #[tool(
        annotations(read_only_hint = true),
        name = "list_tasks",
        description = "List active Tasks in a Project."
    )]
    async fn list_tasks(
        &self,
        Parameters(input): Parameters<ProjectInput>,
    ) -> Result<CallToolResult, McpError> {
        let project = crate::buddy::tools::resolve_project(&input.project).map_err(invalid)?;
        success(crate::storage::tasks::load_tasks(&project).map_err(internal)?)
    }
    #[tool(
        annotations(read_only_hint = true),
        name = "list_sessions",
        description = "List a Task's Sessions and their idle, running or waiting status."
    )]
    async fn list_sessions(
        &self,
        Parameters(input): Parameters<TaskInput>,
    ) -> Result<CallToolResult, McpError> {
        let project = crate::buddy::tools::resolve_project(&input.project).map_err(invalid)?;
        let task = crate::buddy::tools::resolve_task(&project, &input.task).map_err(invalid)?;
        success(crate::buddy::tools::list_sessions(&project, &task).map_err(internal)?)
    }
    #[tool(
        annotations(read_only_hint = true),
        name = "read_session",
        description = "Read a Session you can reach as numbered entries (user and assistant messages; Grove envelopes removed), newest page first. Page with before/after using the returned cursors. include_tools adds one line per tool call and the files touched. Entries list their images and files with paths; the page's newest images are shown to you. history_path is the raw event log for grep when you need detail. status says whether the Session is idle, running or waiting; current_prompt is what it is working on; queue lists the prompts waiting behind it, next to run first. This is not a way to wait for a reply: replies come as your next message after you end your turn."
    )]
    async fn read_session(
        &self,
        Parameters(input): Parameters<crate::buddy::tools::ReadSessionInput>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, _) = caller(&parts)?;
        session_mcp::read_session(&SessionScope::Buddy(buddy), input)
    }
    #[tool(
        annotations(read_only_hint = true),
        name = "search_sessions",
        description = "Find messages containing some words in one Session, or across the Sessions of a Project you can reach. Each match gives the Session and entry index; read around it with read_session (before = index + 1)."
    )]
    async fn search_sessions(
        &self,
        Parameters(input): Parameters<crate::buddy::tools::SearchSessionsInput>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, _) = caller(&parts)?;
        session_mcp::search_sessions(&SessionScope::Buddy(buddy), input)
    }
    #[tool(
        annotations(destructive_hint = false, open_world_hint = false),
        name = "create_task",
        description = "Create a Task in a Repo or Studio Project, optionally with notes and attachments (listed in the notes by path). Code changes must run in a Task of the target Project."
    )]
    async fn create_task(
        &self,
        Parameters(input): Parameters<CreateTaskInput>,
        Extension(parts): Extension<Parts>,
    ) -> Result<CallToolResult, McpError> {
        let (buddy, session) = caller(&parts)?;
        let files = input.files.resolve(&buddy, &session)?;
        success(
            crate::buddy::tools::create_task(
                &buddy,
                &input.project,
                input.name,
                input.notes,
                &files,
            )
            .map_err(internal)?,
        )
    }
}
