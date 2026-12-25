//! Grove MCP's server: the tools an outside app gets (`crate::grove_mcp`),
//! served over Streamable HTTP at `/mcp` (OAuth access tokens) and on the
//! loopback listener at `/grove-mcp/{token}` for `grove mcp serve` (the local
//! token file). Sign-in and Settings endpoints are in `grove_mcp_auth`.

use super::buddy_mcp::success;
use super::session_mcp;
use crate::agent_graph::tools::SendConfig;
use crate::grove_mcp::{
    self,
    machines::{self, Reply, Request},
    App, NewSession, Outcome,
};
use crate::session_scope::SessionScope;
use axum::http::request::Parts;
use once_cell::sync::Lazy;
use rmcp::handler::server::{
    tool::{Extension, ToolRouter},
    wrapper::Parameters,
};
use rmcp::schemars::{self, JsonSchema};
use rmcp::task_manager::{TaskExit, TaskManager, TaskOptions};
use rmcp::transport::streamable_http_server::{
    session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
};
use rmcp::{model::*, tool, tool_router, ErrorData as McpError, ServerHandler};
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;

/// Who is calling, set by the transport's sign-in check on the request.
#[derive(Debug, Clone)]
pub enum Caller {
    /// `grove mcp serve` on this computer.
    Local,
    /// An app the user approved over OAuth.
    Connection { id: String, name: String },
}

/// How long `send` waits inline for an app that cannot take an MCP Task.
const INLINE_WAIT: Duration = Duration::from_secs(50);
/// The longest one `wait` call may block. The stdio bridge gives up at 300s.
const MAX_WAIT_SECS: u64 = 240;
/// An MCP Task for a turn lives this long before it is given up on.
const TASK_TTL_MS: u64 = 24 * 60 * 60 * 1000;

/// One store for every connection: task ids are unguessable, and `tasks/get`
/// may arrive on a different HTTP request than the one that created it.
static TASKS: Lazy<TaskManager> = Lazy::new(TaskManager::new);

const INSTRUCTIONS: &str =
    "Grove runs coding and design Agents for the user, each in its own Task \
(a git worktree or Studio folder) with one or more Sessions (Agent conversations). You act for \
the user: find or create the Project and Task, hand work to a Session with send, and read the \
outcome it returns. Code changes belong in a Task of the target Project. send waits for the \
turn to finish; if it comes back still running, call wait with the same session. A waiting \
Session needs an answer: respond to it, or tell the user. Everything happens on this machine \
unless you pass machine: list_machines shows the user's others. Ids, names and file paths belong \
to the machine they came from, so pass the same machine with them. For a small tool, form or tracker of \
the user's own, make a Grove App with the app_ tools; writing its code needs file access to this \
computer, so without it, hand the work to a Session. Use read_session to look at a \
Session's history and list_agents to pick an Agent.";

fn invalid(error: impl std::fmt::Display) -> McpError {
    McpError::invalid_params(error.to_string(), None)
}

fn internal(error: impl std::fmt::Display) -> McpError {
    McpError::internal_error(error.to_string(), None)
}

fn failed(error: impl std::fmt::Display) -> CallToolResult {
    CallToolResult::error(vec![ContentBlock::text(error.to_string())])
}

fn enabled() -> bool {
    crate::storage::config::load_config().mcp.enabled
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
    /// Spec, context and constraints the Task's Agents read.
    #[serde(default)]
    notes: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct SendInput {
    /// What to say. For a new Session, the full brief.
    text: String,
    /// An existing Session id to message (from list_sessions).
    #[serde(default)]
    session: Option<String>,
    /// Start a new Session instead.
    #[serde(default)]
    new: Option<NewSession>,
    /// Model / mode / thought level for this message. Valid values for an
    /// existing Session are in list_sessions.
    #[serde(default)]
    config: Option<SendConfig>,
    /// Stop the Session's current turn so it reads this now instead of when
    /// that turn ends. It keeps its context.
    #[serde(default)]
    interrupt: bool,
    /// Wait for the outcome (default true). false returns once delivered.
    #[serde(default = "yes")]
    wait: bool,
}

fn yes() -> bool {
    true
}

#[derive(Deserialize, JsonSchema)]
struct WaitInput {
    session: String,
    /// Seconds to wait at most (default 60, at most 240). A Session still
    /// running then is reported as running; call wait again.
    #[serde(default)]
    timeout_secs: Option<u64>,
}

#[derive(Deserialize, JsonSchema)]
struct SessionInput {
    session: String,
}

#[derive(Deserialize, JsonSchema)]
struct RespondInput {
    /// The waiting Session.
    session: String,
    /// request_id from the waiting outcome.
    request_id: String,
    /// For a permission request: the option to choose. One-time choices only.
    #[serde(default)]
    option_id: Option<String>,
    /// For a form request: field values by name.
    #[serde(default)]
    fields: Option<std::collections::HashMap<String, String>>,
    /// For a form request: decline instead of answering.
    #[serde(default)]
    decline: bool,
}

#[derive(Deserialize, JsonSchema)]
struct MessageBuddyInput {
    /// The Buddy's id from list_buddies, or its exact name.
    buddy: String,
    text: String,
}

#[derive(Deserialize, JsonSchema)]
struct CreateRoutineInput {
    /// The Session it delivers to (`target` self), or whose Task gets a new
    /// Session on each run (`target` new_chat).
    session: String,
    #[serde(flatten)]
    routine: crate::automation::task_routines::TaskRoutineInput,
}

#[derive(Deserialize, JsonSchema)]
struct RoutineRef {
    /// Project id from list_projects, or its exact name.
    project: String,
    /// Task id from list_tasks, or its exact name.
    task: String,
    /// Routine id from list_routines.
    id: String,
}

#[derive(Deserialize, JsonSchema)]
struct UpdateRoutineInput {
    #[serde(flatten)]
    routine: RoutineRef,
    #[serde(flatten)]
    patch: crate::automation::task_routines::TaskRoutinePatch,
}

fn routine_caller(
    project: &str,
    task: &str,
) -> Result<crate::automation::task_routines::Caller, McpError> {
    let project = crate::buddy::tools::resolve_project(project).map_err(invalid)?;
    let task_id = crate::buddy::tools::resolve_task(&project, task).map_err(invalid)?;
    Ok(crate::automation::task_routines::Caller {
        project,
        task_id,
        chat_id: String::new(),
    })
}

fn outcome_result(started: Option<&grove_mcp::Started>, outcome: &Outcome) -> CallToolResult {
    let mut value = json!(outcome);
    if let Some(started) = started {
        value["project"] = json!(started.project);
        value["task"] = json!(started.task);
        value["message_id"] = json!(started.message_id);
    }
    if !outcome.is_settled() {
        value["next"] = json!("Still running. Call wait with this session for the outcome.");
    }
    if outcome.status == "waiting" {
        value["next"] = json!(
            "It waits on an answer: respond with the request_id if the user asked you to or it is clearly safe; otherwise ask the user."
        );
    }
    CallToolResult::structured(value)
}

impl SendInput {
    /// Deliver the message; what was sent, for reporting the outcome against.
    async fn deliver(&self, app: &App) -> Result<grove_mcp::Started, McpError> {
        match (&self.session, &self.new) {
            (Some(session), None) => {
                let message_id = grove_mcp::send(
                    app,
                    session,
                    &self.text,
                    self.config.as_ref(),
                    self.interrupt,
                )
                .await
                .map_err(invalid)?;
                let (project, task, _) = crate::storage::tasks::find_chat_session(session)
                    .map_err(internal)?
                    .ok_or_else(|| invalid("Session not found"))?;
                Ok(grove_mcp::Started {
                    project,
                    task,
                    session: session.clone(),
                    message_id,
                })
            }
            (None, Some(new)) => grove_mcp::start(
                app,
                NewSession {
                    project: new.project.clone(),
                    task: new.task.clone(),
                    title: new.title.clone(),
                    notes: new.notes.clone(),
                    agent: new.agent.clone(),
                },
                &self.text,
                self.config.as_ref(),
            )
            .await
            .map_err(invalid),
            _ => Err(invalid("Pass exactly one of session or new")),
        }
    }

    fn target_session(&self) -> Option<&str> {
        self.session.as_deref()
    }
}

#[derive(Clone)]
pub struct GroveMcpService {
    tool_router: ToolRouter<Self>,
}

impl Default for GroveMcpService {
    fn default() -> Self {
        Self {
            tool_router: Self::tool_router(),
        }
    }
}

#[tool_router]
impl GroveMcpService {
    #[tool(
        annotations(read_only_hint = true),
        name = "list_machines",
        description = "List the machines the other tools can work on: this one and those the user paired with it, each with the id machine takes and whether it is online. needs_update means its Grove is too old for this."
    )]
    async fn list_machines(&self) -> Result<CallToolResult, McpError> {
        success(machines::list().map_err(internal)?)
    }

    #[tool(
        annotations(read_only_hint = true),
        name = "list_projects",
        description = "List the user's Projects (archived ones too), each with the id other tools take."
    )]
    async fn list_projects(&self) -> Result<CallToolResult, McpError> {
        success(crate::buddy::tools::list_projects().map_err(internal)?)
    }

    #[tool(
        annotations(destructive_hint = false),
        name = "create_project",
        description = "Create a Project. kind studio needs only a name. kind coding needs a source: new (empty folder name inside parent_dir, optionally git init), existing (register a folder), or clone (a Git URL, cloned into Grove's folder). Local folders must be inside the user's home; confirm the folder with the user first."
    )]
    async fn create_project(
        &self,
        Parameters(input): Parameters<crate::buddy::tools::CreateProjectInput>,
    ) -> Result<CallToolResult, McpError> {
        match crate::buddy::tools::create_project(input).await {
            Ok(value) => success(value),
            Err(error) => Ok(failed(error)),
        }
    }

    #[tool(
        annotations(read_only_hint = true),
        name = "list_tasks",
        description = "List the active Tasks in a Project."
    )]
    async fn list_tasks(
        &self,
        Parameters(input): Parameters<ProjectInput>,
    ) -> Result<CallToolResult, McpError> {
        let project = crate::buddy::tools::resolve_project(&input.project).map_err(invalid)?;
        success(crate::storage::tasks::load_tasks(&project).map_err(internal)?)
    }

    #[tool(
        annotations(destructive_hint = false, open_world_hint = false),
        name = "create_task",
        description = "Create a Task (its own git worktree, or Studio folder) in a Project, optionally with notes its Agents read. send with new can create one for you too."
    )]
    async fn create_task(
        &self,
        Parameters(input): Parameters<CreateTaskInput>,
        Extension(app): Extension<App>,
    ) -> Result<CallToolResult, McpError> {
        match crate::buddy::tools::create_task_as(
            &format!("mcp:{}", app.id),
            &input.project,
            input.name,
            input.notes,
            &[],
        ) {
            Ok(task) => success(task),
            Err(error) => Ok(failed(error)),
        }
    }

    #[tool(
        annotations(read_only_hint = true),
        name = "list_sessions",
        description = "List a Task's Sessions: status (idle, running or waiting), Agent, and the model / mode / thought level each runs with and can switch to."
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
        description = "Read a Session as numbered entries (user and assistant messages), newest page first. Page with before/after using the returned cursors. include_tools adds one line per tool call and the files touched. history_path is the raw event log for grep when you need detail. status says whether it is idle, running or waiting; queue lists the prompts waiting behind the current one."
    )]
    async fn read_session(
        &self,
        Parameters(input): Parameters<crate::buddy::tools::ReadSessionInput>,
    ) -> Result<CallToolResult, McpError> {
        session_mcp::read_session(&SessionScope::App, input)
    }

    #[tool(
        annotations(read_only_hint = true),
        name = "search_sessions",
        description = "Find messages containing some words in one Session, or across a Project's Sessions. Each match gives the Session and entry index; read around it with read_session (before = index + 1)."
    )]
    async fn search_sessions(
        &self,
        Parameters(input): Parameters<crate::buddy::tools::SearchSessionsInput>,
    ) -> Result<CallToolResult, McpError> {
        session_mcp::search_sessions(&SessionScope::App, input)
    }

    #[tool(
        annotations(read_only_hint = true),
        name = "list_agents",
        description = "List the Agents a new Session can run (send's new.agent): installed agents, custom servers and the user's presets (an Agent with its own instructions and settings)."
    )]
    async fn list_agents(&self) -> Result<CallToolResult, McpError> {
        success(json!({"agents": crate::agent_graph::tools::spawnable_agents()}))
    }

    #[tool(
        annotations(destructive_hint = true),
        name = "send",
        description = "Hand work or a message to a Session and get its outcome: session for an existing one, or new to start one (new.task to use an existing Task, otherwise a Task named new.title is created; new.agent from list_agents, otherwise the user's default Agent). config switches model / mode / thought level. By default this waits for the turn to finish and returns the Agent's final message; if it comes back running, call wait with the session. A waiting outcome carries the request it needs answered."
    )]
    async fn send(
        &self,
        Parameters(input): Parameters<SendInput>,
        Extension(app): Extension<App>,
    ) -> Result<CallToolResult, McpError> {
        if !input.wait {
            let started = input.deliver(&app).await?;
            return success(json!(started));
        }
        // Subscribe first so even a turn that finishes at once is seen.
        let watch = input.target_session().map(grove_mcp::watch);
        let started = input.deliver(&app).await?;
        let watch = watch.unwrap_or_else(|| grove_mcp::watch(&started.session));
        let outcome = watch
            .until_settled(Some(&started.message_id), Some(INLINE_WAIT))
            .await
            .map_err(internal)?;
        Ok(outcome_result(Some(&started), &outcome))
    }

    #[tool(
        annotations(read_only_hint = true),
        name = "wait",
        description = "Wait for a Session to settle: its turn finishes (returns the final message), it waits on an answer, or it fails. Returns at once when it is already idle or waiting. Still running after timeout_secs: call again."
    )]
    async fn wait(
        &self,
        Parameters(input): Parameters<WaitInput>,
    ) -> Result<CallToolResult, McpError> {
        let secs = input.timeout_secs.unwrap_or(60).clamp(1, MAX_WAIT_SECS);
        let outcome = grove_mcp::watch(&input.session)
            .until_settled(None, Some(Duration::from_secs(secs)))
            .await
            .map_err(invalid)?;
        Ok(outcome_result(None, &outcome))
    }

    #[tool(
        annotations(destructive_hint = true),
        name = "respond",
        description = "Answer what a Session waits on, with the request_id from its waiting outcome: option_id answers a permission (one-time options only), fields answers a form, decline refuses it. Only answer for the user when they asked you to or it is clearly safe; otherwise tell the user what is being asked."
    )]
    async fn respond(
        &self,
        Parameters(input): Parameters<RespondInput>,
    ) -> Result<CallToolResult, McpError> {
        match grove_mcp::respond(
            &input.session,
            &input.request_id,
            input.option_id.as_deref(),
            input.fields,
            input.decline,
        ) {
            Ok(value) => success(value),
            Err(error) => Ok(failed(error)),
        }
    }

    #[tool(
        annotations(destructive_hint = true),
        name = "manage_queue",
        description = "Work on a Session's queue, as the user can in the composer: edit or remove a queued prompt by its id from read_session, or send_now to stop the current turn so the next queued prompt runs (with nothing queued, this just stops the turn). The result is the queue afterwards."
    )]
    async fn manage_queue(
        &self,
        Parameters(input): Parameters<crate::buddy::tools::ManageQueueInput>,
    ) -> Result<CallToolResult, McpError> {
        session_mcp::manage_queue(&SessionScope::App, input).await
    }

    #[tool(
        annotations(destructive_hint = true),
        name = "stop",
        description = "Stop a Session's current turn. It keeps its context and its queue."
    )]
    async fn stop(
        &self,
        Parameters(input): Parameters<SessionInput>,
    ) -> Result<CallToolResult, McpError> {
        match grove_mcp::stop(&input.session).await {
            Ok(value) => success(value),
            Err(error) => Ok(failed(error)),
        }
    }

    #[tool(
        annotations(read_only_hint = true),
        name = "list_buddies",
        description = "List the user's Buddies on a machine: id, name, role and whether each is idle, running or waiting."
    )]
    async fn list_buddies(&self) -> Result<CallToolResult, McpError> {
        success(json!({"buddies": crate::buddy::chat::here(None).map_err(internal)?}))
    }

    #[tool(
        annotations(destructive_hint = false, open_world_hint = false),
        name = "message_buddy",
        description = "Tell one of the user's Buddies something. It reads it in its own conversation and answers the user there, not you."
    )]
    async fn message_buddy(
        &self,
        Parameters(input): Parameters<MessageBuddyInput>,
        Extension(app): Extension<App>,
    ) -> Result<CallToolResult, McpError> {
        match grove_mcp::message_buddy(&app, &input.buddy, &input.text).await {
            Ok(value) => success(value),
            Err(error) => Ok(failed(error)),
        }
    }

    #[tool(
        annotations(destructive_hint = false, open_world_hint = false),
        name = "create_routine",
        description = "Schedule a prompt for a Session: one-time (run_once_at, unix seconds) or recurring (schedule_cron, 5-field cron in the computer's local time, optionally bounded by starts_at / ends_at). target self (default) delivers it to that Session once its turn is free; new_chat starts a new Session in its Task with the same Agent on each run."
    )]
    async fn create_routine(
        &self,
        Parameters(input): Parameters<CreateRoutineInput>,
    ) -> Result<CallToolResult, McpError> {
        let (project, task_id, _) = crate::storage::tasks::find_chat_session(&input.session)
            .map_err(internal)?
            .ok_or_else(|| invalid("Session not found"))?;
        let caller = crate::automation::task_routines::Caller {
            project,
            task_id,
            chat_id: input.session,
        };
        match crate::automation::task_routines::create(&caller, input.routine) {
            Ok(routine) => success(crate::automation::task_routines::describe(
                &caller, &routine,
            )),
            Err(error) => Ok(failed(error)),
        }
    }

    #[tool(
        annotations(read_only_hint = true),
        name = "list_routines",
        description = "List the Routines that deliver into a Task, the user's own included. target is new_chat or chat:<session id>."
    )]
    async fn list_routines(
        &self,
        Parameters(input): Parameters<TaskInput>,
    ) -> Result<CallToolResult, McpError> {
        let caller = routine_caller(&input.project, &input.task)?;
        let routines = crate::automation::task_routines::list(&caller).map_err(internal)?;
        success(json!({"routines": routines
            .iter()
            .map(|routine| crate::automation::task_routines::describe(&caller, routine))
            .collect::<Vec<_>>()}))
    }

    #[tool(
        annotations(destructive_hint = true),
        name = "update_routine",
        description = "Change a Routine in a Task. Pass only what changes; enabled turns it on or off; null for run_once_at, starts_at or ends_at clears it."
    )]
    async fn update_routine(
        &self,
        Parameters(input): Parameters<UpdateRoutineInput>,
    ) -> Result<CallToolResult, McpError> {
        let caller = routine_caller(&input.routine.project, &input.routine.task)?;
        match crate::automation::task_routines::update(&caller, &input.routine.id, input.patch) {
            Ok(routine) => success(crate::automation::task_routines::describe(
                &caller, &routine,
            )),
            Err(error) => Ok(failed(error)),
        }
    }

    #[tool(
        annotations(destructive_hint = true),
        name = "delete_routine",
        description = "Delete a Routine in a Task."
    )]
    async fn delete_routine(
        &self,
        Parameters(input): Parameters<RoutineRef>,
    ) -> Result<CallToolResult, McpError> {
        let caller = routine_caller(&input.project, &input.task)?;
        match crate::automation::task_routines::delete(&caller, &input.id) {
            Ok(()) => success(json!({"deleted": input.id})),
            Err(error) => Ok(failed(error)),
        }
    }
}

fn parse<T: serde::de::DeserializeOwned>(arguments: JsonObject) -> Result<Parameters<T>, McpError> {
    serde_json::from_value(serde_json::Value::Object(arguments))
        .map(Parameters)
        .map_err(invalid)
}

impl GroveMcpService {
    /// Run a tool on this machine, whichever machine the app is connected to.
    async fn run(
        &self,
        app: App,
        tool: &str,
        arguments: JsonObject,
        tasks: bool,
    ) -> Result<CallToolResponse, McpError> {
        if crate::apps::tools::is_tool(tool) {
            let by = crate::apps::store::By {
                id: format!("mcp:{}", app.id),
                session: None,
            };
            let arguments = serde_json::Value::Object(arguments);
            return Ok(crate::apps::tools::call_mcp(tool, by, arguments)
                .await
                .into());
        }
        let result = match tool {
            "send" => {
                let Parameters(input) = parse::<SendInput>(arguments)?;
                if tasks && input.wait {
                    return send_as_task(app, input).await;
                }
                self.send(Parameters(input), Extension(app)).await
            }
            "wait" => {
                let Parameters(input) = parse::<WaitInput>(arguments)?;
                if tasks {
                    grove_mcp::status(&input.session).map_err(invalid)?;
                    return Ok(wait_as_task(input.session));
                }
                self.wait(Parameters(input)).await
            }
            "list_machines" => self.list_machines().await,
            "list_projects" => self.list_projects().await,
            "create_project" => self.create_project(parse(arguments)?).await,
            "list_tasks" => self.list_tasks(parse(arguments)?).await,
            "create_task" => self.create_task(parse(arguments)?, Extension(app)).await,
            "list_sessions" => self.list_sessions(parse(arguments)?).await,
            "read_session" => self.read_session(parse(arguments)?).await,
            "search_sessions" => self.search_sessions(parse(arguments)?).await,
            "list_agents" => self.list_agents().await,
            "respond" => self.respond(parse(arguments)?).await,
            "manage_queue" => self.manage_queue(parse(arguments)?).await,
            "stop" => self.stop(parse(arguments)?).await,
            "list_buddies" => self.list_buddies().await,
            "message_buddy" => self.message_buddy(parse(arguments)?, Extension(app)).await,
            "create_routine" => self.create_routine(parse(arguments)?).await,
            "list_routines" => self.list_routines(parse(arguments)?).await,
            "update_routine" => self.update_routine(parse(arguments)?).await,
            "delete_routine" => self.delete_routine(parse(arguments)?).await,
            _ => return Err(invalid(format!("Unknown tool {tool}"))),
        };
        result.map(Into::into)
    }
}

/// Answer a paired machine whose app works on this one. This machine's own
/// Grove MCP switch decides whether it may.
pub(crate) async fn answer_machine(
    machine: &str,
    request: Request,
) -> crate::error::Result<serde_json::Value> {
    use crate::error::GroveError;
    if !enabled() {
        return Err(GroveError::invalid_data(
            "Grove MCP is turned off in that machine's Settings",
        ));
    }
    let refused = |error: McpError| GroveError::invalid_data(error.message);
    match request {
        Request::Tool {
            mut app,
            tool,
            arguments,
            tasks,
        } => {
            app.id = format!("{machine}/{}", app.id);
            let response = GroveMcpService::default()
                .run(app, &tool, arguments, tasks)
                .await
                .map_err(refused)?;
            let reply = match response {
                CallToolResponse::Complete(result) => {
                    Reply::Complete(serde_json::to_value(result)?)
                }
                CallToolResponse::Task(task) => Reply::Task(serde_json::to_value(task)?),
                _ => return Err(GroveError::storage("Unexpected answer from the tool")),
            };
            Ok(serde_json::to_value(reply)?)
        }
        Request::GetTask { task } => {
            let task = TASKS.get_task(&task).map_err(refused)?;
            Ok(serde_json::to_value(GetTaskResult::new(task))?)
        }
        Request::UpdateTask { task, responses } => {
            TASKS.update_task(&task, responses).map_err(refused)?;
            Ok(json!({}))
        }
        Request::CancelTask { task } => {
            TASKS.cancel_task(&task).map_err(refused)?;
            Ok(json!({}))
        }
    }
}

/// The app behind a request: the approved connection, or the local client
/// named by what it sent at initialize.
fn app_of(context: &rmcp::service::RequestContext<rmcp::RoleServer>) -> Result<App, McpError> {
    let caller = context
        .extensions
        .get::<Parts>()
        .and_then(|parts| parts.extensions.get::<Caller>().cloned())
        .ok_or_else(|| McpError::invalid_request("Not signed in to Grove MCP", None))?;
    Ok(match caller {
        Caller::Connection { id, name } => App { id, name },
        Caller::Local => {
            let name = context
                .client_info()
                .map(|info| info.title.filter(|t| !t.is_empty()).unwrap_or(info.name))
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| "An app on this computer".into());
            App {
                id: "local".into(),
                name,
            }
        }
    })
}

impl ServerHandler for GroveMcpService {
    fn get_info(&self) -> ServerConfig {
        let mut info = ServerConfig::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_tasks()
                .build(),
        );
        info.server_info = Implementation::new("grove", env!("CARGO_PKG_VERSION"));
        info.instructions = Some(INSTRUCTIONS.into());
        info
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<CallToolResponse, McpError> {
        if !enabled() {
            return Err(McpError::invalid_request(
                "Grove MCP is turned off in Grove's Settings",
                None,
            ));
        }
        let app = app_of(&context)?;
        let tasks = context
            .client_capabilities()
            .is_some_and(|caps| caps.supports_tasks());
        let tool = request.name.into_owned();
        let mut arguments = request.arguments.unwrap_or_default();
        let Some(peer) = machines::take(&mut arguments).map_err(invalid)? else {
            return self.run(app, &tool, arguments, tasks).await;
        };
        if tool == "list_machines" {
            return Err(invalid("list_machines takes no machine"));
        }
        Ok(
            match machines::call(&peer, app, tool, arguments, tasks).await {
                Ok(Reply::Complete(result)) => serde_json::from_value::<CallToolResult>(result)
                    .map_err(internal)?
                    .into(),
                Ok(Reply::Task(task)) => {
                    CallToolResponse::Task(serde_json::from_value(task).map_err(internal)?)
                }
                Err(error) => failed(error).into(),
            },
        )
    }

    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<ListToolsResult, McpError> {
        if !enabled() {
            return Ok(ListToolsResult::with_all_items(Vec::new()));
        }
        let mut tools = self.tool_router.list_all();
        tools.extend(crate::apps::tools::list());
        for tool in tools.iter_mut().filter(|t| t.name != "list_machines") {
            machines::add_parameter(tool);
        }
        Ok(ListToolsResult::with_all_items(tools))
    }

    async fn get_task(
        &self,
        request: GetTaskParams,
        _: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<GetTaskResult, McpError> {
        match machines::remote_task(&request.task_id).map_err(invalid)? {
            Some((peer, task)) => {
                let result = machines::get_task(&peer, task).await.map_err(internal)?;
                serde_json::from_value(result).map_err(internal)
            }
            None => Ok(GetTaskResult::new(TASKS.get_task(&request.task_id)?)),
        }
    }

    async fn update_task(
        &self,
        request: UpdateTaskParams,
        _: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<(), McpError> {
        match machines::remote_task(&request.task_id).map_err(invalid)? {
            Some((peer, task)) => machines::update_task(&peer, task, request.input_responses)
                .await
                .map_err(internal),
            None => TASKS.update_task(&request.task_id, request.input_responses),
        }
    }

    async fn cancel_task(
        &self,
        request: CancelTaskParams,
        _: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<(), McpError> {
        match machines::remote_task(&request.task_id).map_err(invalid)? {
            Some((peer, task)) => machines::cancel_task(&peer, task).await.map_err(internal),
            None => TASKS.cancel_task(&request.task_id),
        }
    }
}

/// `send` for an app that takes MCP Tasks: deliver now (so a bad request
/// fails at once), then report the turn's outcome as the Task's result.
async fn send_as_task(app: App, input: SendInput) -> Result<CallToolResponse, McpError> {
    let watch = input.target_session().map(grove_mcp::watch);
    let started = input.deliver(&app).await?;
    let watch = watch.unwrap_or_else(|| grove_mcp::watch(&started.session));
    let session = started.session.clone();
    Ok(turn_task(session, Some(started), watch))
}

/// `wait` for an app that takes MCP Tasks: no time limit, the Task carries it.
fn wait_as_task(session: String) -> CallToolResponse {
    let watch = grove_mcp::watch(&session);
    turn_task(session, None, watch)
}

/// A Task that follows the Session until it settles. A question the Agent
/// asks on the way (a permission, a form) puts the Task in `input_required`
/// and the app answers it inside the Task; once answered there, or by the
/// user in Grove, the Task follows the turn on. Cancelling it stops the turn.
fn turn_task(
    session: String,
    started: Option<grove_mcp::Started>,
    watch: grove_mcp::Watch,
) -> CallToolResponse {
    let task = TASKS.spawn(
        TaskOptions::new()
            .with_ttl_ms(TASK_TTL_MS)
            .with_poll_interval_ms(2_000)
            .with_status_message(format!("Working in Session {session}")),
        move |ctx| {
            Box::pin(async move {
                let result = tokio::select! {
                    _ = ctx.cancelled() => Err(TaskExit::Cancelled),
                    result = follow_turn(&ctx, &session, started.as_ref(), watch) => result,
                };
                // A cancel can land first in a question the Task waits on.
                if ctx.is_cancel_requested() {
                    let _ = grove_mcp::stop(&session).await;
                    return Err(TaskExit::Cancelled);
                }
                result
            })
        },
    );
    CallToolResponse::Task(CreateTaskResult::new(task))
}

async fn follow_turn(
    ctx: &rmcp::task_manager::TaskContext,
    session: &str,
    started: Option<&grove_mcp::Started>,
    mut watch: grove_mcp::Watch,
) -> Result<CallToolResult, TaskExit> {
    let message_id = started.map(|s| s.message_id.clone());
    let mut asked = 0u32;
    loop {
        let outcome = watch
            .until_settled(message_id.as_deref(), None)
            .await
            .map_err(|e| TaskExit::Error(internal(e)))?;
        let Some((request_id, question)) = outcome
            .request
            .as_ref()
            .filter(|_| outcome.status == "waiting")
            .and_then(question_for)
        else {
            return Ok(outcome_result(started, &outcome));
        };
        let request = outcome.request.clone().unwrap_or_default();
        asked += 1;
        let key = format!("{request_id}-{asked}");
        ctx.set_status_message("Waiting on an answer");
        // Subscribed before answering, so the rest of the turn is seen.
        watch = grove_mcp::watch(session);
        tokio::select! {
            answer = ctx.request_input(key.clone(), question) => {
                if !apply_answer(session, &request, &answer?).map_err(|e| TaskExit::Error(invalid(e)))? {
                    return Ok(outcome_result(started, &outcome));
                }
            }
            _ = answered_elsewhere(session, &request_id) => {
                // The user answered in Grove: withdraw the question.
                let _ = TASKS.update_task(ctx.task_id(), [(key, json!({"action": "cancel"}))]);
            }
        }
        ctx.set_status_message(format!("Working in Session {session}"));
    }
}

/// Resolves once `request_id` is no longer what the Session waits on.
async fn answered_elsewhere(session: &str, request_id: &str) {
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let pending = grove_mcp::status(session).ok().and_then(|outcome| {
            outcome
                .request
                .and_then(|r| r["request_id"].as_str().map(str::to_owned))
        });
        if pending.as_deref() != Some(request_id) {
            return;
        }
    }
}

/// The Agent's question as an MCP elicitation. A permission offers its
/// one-time options only; a form keeps its fields. Questions for the user
/// themself (`user_form`) are not the app's to answer.
fn question_for(request: &serde_json::Value) -> Option<(String, InputRequest)> {
    let request_id = request["request_id"].as_str()?.to_owned();
    let (message, schema) = match request["kind"].as_str()? {
        "permission" => {
            let options: Vec<_> = request["options"]
                .as_array()?
                .iter()
                .filter(|o| !o["kind"].as_str().unwrap_or_default().contains("always"))
                .map(|o| json!({"const": o["option_id"], "title": o["name"]}))
                .collect();
            if options.is_empty() {
                return None;
            }
            let message = request["description"]
                .as_str()
                .filter(|d| !d.is_empty())
                .unwrap_or("The Agent asks for permission");
            (
                message.to_owned(),
                json!({
                    "type": "object",
                    "properties": {"choice": {"type": "string", "title": "Answer", "oneOf": options}},
                    "required": ["choice"],
                }),
            )
        }
        "form" => {
            let form = &request["form"];
            let mut properties = serde_json::Map::new();
            let mut required = Vec::new();
            for field in form["fields"].as_array()? {
                let name = field["name"].as_str()?;
                let choices: Vec<_> = field["options"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|pair| json!({"const": pair[0], "title": pair[1]}))
                    .collect();
                let mut property = match field["kind"].as_str()? {
                    "integer" => json!({"type": "integer"}),
                    "number" => json!({"type": "number"}),
                    "boolean" => json!({"type": "boolean"}),
                    "string_array" if !choices.is_empty() => {
                        json!({"type": "array", "items": {"anyOf": choices}})
                    }
                    "string_array" => json!({"type": "array", "items": {"type": "string"}}),
                    _ if !choices.is_empty() => json!({"type": "string", "oneOf": choices}),
                    _ => json!({"type": "string"}),
                };
                property["title"] = field["label"].clone();
                if let Some(description) = field["description"].as_str() {
                    property["description"] = json!(description);
                }
                if field["required"].as_bool() == Some(true) {
                    required.push(json!(name));
                }
                properties.insert(name.to_owned(), property);
            }
            (
                form["message"]
                    .as_str()
                    .unwrap_or("The Agent asks")
                    .to_owned(),
                json!({"type": "object", "properties": properties, "required": required}),
            )
        }
        _ => return None,
    };
    let question = serde_json::from_value(json!({
        "method": "elicitation/create",
        "params": {"message": message, "requestedSchema": schema},
    }))
    .ok()?;
    Some((request_id, question))
}

/// Pass the app's answer to the Session. `false` when the app dismissed the
/// question without answering: the Task then ends with the Session waiting.
fn apply_answer(
    session: &str,
    request: &serde_json::Value,
    answer: &serde_json::Value,
) -> Result<bool, crate::error::GroveError> {
    let request_id = request["request_id"].as_str().unwrap_or_default();
    let content = &answer["content"];
    match (request["kind"].as_str(), answer["action"].as_str()) {
        (_, Some("cancel")) | (_, None) => Ok(false),
        (Some("permission"), Some("accept")) => {
            let choice = content["choice"].as_str().unwrap_or_default();
            grove_mcp::respond(session, request_id, Some(choice), None, false).map(|_| true)
        }
        (Some("permission"), _) => {
            // Declined: the one-time refusal, when the Agent offers one.
            let reject = request["options"].as_array().and_then(|options| {
                options
                    .iter()
                    .find(|o| o["kind"].as_str() == Some("reject_once"))
                    .and_then(|o| o["option_id"].as_str())
            });
            match reject {
                Some(option) => {
                    grove_mcp::respond(session, request_id, Some(option), None, false).map(|_| true)
                }
                None => Ok(false),
            }
        }
        (_, Some("accept")) => {
            let fields = content
                .as_object()
                .into_iter()
                .flatten()
                .map(|(name, value)| {
                    let text = match value {
                        serde_json::Value::String(s) => s.clone(),
                        serde_json::Value::Array(items) => items
                            .iter()
                            .map(|v| {
                                v.as_str()
                                    .map(str::to_owned)
                                    .unwrap_or_else(|| v.to_string())
                            })
                            .collect::<Vec<_>>()
                            .join(","),
                        other => other.to_string(),
                    };
                    (name.clone(), text)
                })
                .collect();
            grove_mcp::respond(session, request_id, None, Some(fields), false).map(|_| true)
        }
        _ => grove_mcp::respond(session, request_id, None, None, true).map(|_| true),
    }
}

/// `public`: served on Grove's own address, reached by LAN names and tunnel
/// hostnames, so rmcp's localhost-only Host check is off there; the access
/// token is what guards it. The loopback route keeps the check.
pub fn streamable_service(
    public: bool,
) -> StreamableHttpService<GroveMcpService, LocalSessionManager> {
    let config = StreamableHttpServerConfig::default()
        .with_legacy_session_mode(true)
        .with_json_response(false);
    let config = if public {
        config.disable_allowed_hosts()
    } else {
        config
    };
    StreamableHttpService::new(
        || Ok(GroveMcpService::default()),
        Arc::new(LocalSessionManager::default()),
        config,
    )
}

#[cfg(test)]
pub(crate) fn tool_names() -> Vec<String> {
    GroveMcpService::default()
        .tool_router
        .list_all()
        .into_iter()
        .map(|tool| tool.name.to_string())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_tool_says_whether_it_changes_things() {
        crate::api::handlers::session_mcp::assert_marked(GroveMcpService::tool_router().list_all());
    }

    #[tokio::test]
    async fn every_listed_tool_runs() {
        let _lock = crate::storage::database::test_lock().lock().await;
        let _store = crate::storage::buddies::test_support::Store::new();
        let app = || App {
            id: "local".into(),
            name: "Test App".into(),
        };
        for name in tool_names() {
            // Bad input is fine; a tool nobody runs is not.
            let result = GroveMcpService::default()
                .run(app(), &name, JsonObject::new(), false)
                .await;
            if let Err(error) = result {
                assert!(!error.message.contains("Unknown tool"), "{name}");
            }
        }
        assert!(GroveMcpService::default()
            .run(app(), "nope", JsonObject::new(), false)
            .await
            .is_err());
    }

    #[test]
    fn no_tool_has_its_own_machine_input() {
        let mut tools = GroveMcpService::tool_router().list_all();
        tools.extend(crate::apps::tools::list());
        for mut tool in tools {
            let has = |tool: &Tool| {
                tool.input_schema
                    .get("properties")
                    .and_then(|p| p.get("machine"))
                    .is_some()
            };
            assert!(!has(&tool), "{}", tool.name);
            machines::add_parameter(&mut tool);
            assert!(has(&tool), "{}", tool.name);
        }
    }

    #[test]
    fn a_permission_becomes_a_question_with_one_time_options() {
        let request = json!({
            "kind": "permission",
            "request_id": "p1",
            "description": "Run rm -rf build",
            "options": [
                {"option_id": "a1", "name": "Allow once", "kind": "allow_once"},
                {"option_id": "a2", "name": "Always allow", "kind": "allow_always"},
                {"option_id": "r1", "name": "Reject", "kind": "reject_once"},
            ],
        });
        let (id, question) = question_for(&request).unwrap();
        assert_eq!(id, "p1");
        let wire = serde_json::to_value(&question).unwrap();
        assert_eq!(wire["method"], "elicitation/create");
        assert_eq!(wire["params"]["message"], "Run rm -rf build");
        let choices = wire["params"]["requestedSchema"]["properties"]["choice"]["oneOf"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["const"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        assert_eq!(choices, ["a1", "r1"]);
    }

    #[test]
    fn a_form_keeps_its_fields_and_user_forms_stay_with_the_user() {
        let request = json!({
            "kind": "form",
            "request_id": "f1",
            "form": {
                "request_id": "f1",
                "message": "Which port?",
                "fields": [
                    {"name": "port", "label": "Port", "description": null, "required": true, "kind": "integer", "options": []},
                    {"name": "env", "label": "Env", "description": null, "required": false, "kind": "text", "options": [["dev", "Dev"], ["prod", "Prod"]]},
                ],
            },
        });
        let (_, question) = question_for(&request).unwrap();
        let schema = serde_json::to_value(&question).unwrap()["params"]["requestedSchema"].clone();
        assert_eq!(schema["properties"]["port"]["type"], "integer");
        assert_eq!(schema["properties"]["env"]["oneOf"][1]["const"], "prod");
        assert_eq!(schema["required"], json!(["port"]));

        assert!(question_for(&json!({"kind": "user_form", "form_id": "x"})).is_none());
    }

    #[test]
    fn a_dismissed_question_leaves_the_session_waiting() {
        let request = json!({"kind": "permission", "request_id": "p1", "options": []});
        assert!(!apply_answer("no-such-session", &request, &json!({"action": "cancel"})).unwrap());
    }
}
