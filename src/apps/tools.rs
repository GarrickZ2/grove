//! The `app_*` tools. One implementation behind every MCP server Grove
//! offers: Task Agents, Buddies and apps connected through Grove MCP.

use super::store::{self, App, By, State};
use crate::session_approval::{self, Capability, Decision, Requester};
use rmcp::handler::server::tool::schema_for_type;
use rmcp::model::{Tool, ToolAnnotations};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

const APPROVAL_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Deserialize, JsonSchema)]
struct NoInput {}

#[derive(Deserialize, JsonSchema)]
struct CreateInput {
    /// A short name, as the user would call it.
    name: String,
    /// One line on what it does.
    #[serde(default)]
    description: String,
}

#[derive(Deserialize, JsonSchema)]
struct AppInput {
    /// The app's id from app_list or app_create.
    app: String,
}

#[derive(Deserialize, JsonSchema)]
struct RunInput {
    /// The app's id from app_list or app_create.
    app: String,
    /// A function in server/index.js.
    function: String,
    /// What the function receives as its second argument.
    #[serde(default)]
    args: serde_json::Map<String, Value>,
}

#[derive(Deserialize, JsonSchema)]
struct LogsInput {
    /// The app's id from app_list or app_create.
    app: String,
    /// How many calls, newest first (default 20, at most 200).
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Deserialize, JsonSchema)]
struct DataInput {
    /// The app's id from app_list or app_create.
    app: String,
    /// all, count, insert, update or remove on a table; files.list,
    /// files.read, files.write or files.remove on the app's files.
    op: String,
    /// The table, for a table operation.
    #[serde(default)]
    table: Option<String>,
    /// For all and count: { where, orderBy, desc, limit, offset }.
    #[serde(default)]
    query: Option<serde_json::Map<String, Value>>,
    /// The row, for update and remove.
    #[serde(default)]
    id: Option<i64>,
    /// The fields, for insert and update.
    #[serde(default)]
    row: Option<serde_json::Map<String, Value>>,
    /// The file or folder, for a files operation.
    #[serde(default)]
    path: Option<String>,
    /// What to write, for files.write.
    #[serde(default)]
    content: Option<String>,
    /// The content is base64.
    #[serde(default)]
    base64: bool,
}

pub fn is_tool(name: &str) -> bool {
    matches!(
        name,
        "app_create"
            | "app_list"
            | "app_status"
            | "app_read_me"
            | "app_run"
            | "app_logs"
            | "app_data"
    )
}

pub fn list() -> Vec<Tool> {
    let hints = || ToolAnnotations::new().open_world(false);
    let read = || hints().read_only(true);
    let add = || hints().destructive(false);
    // A function, and what it fetches, can do anything the app may.
    let change = || ToolAnnotations::new().destructive(true);
    vec![
        Tool::new(
            "app_list",
            "List the user's Grove Apps: small web apps with their own data that run in Grove. Check here before creating one; the user may mean an app that exists.",
            schema_for_type::<NoInput>(),
        )
        .with_annotations(read()),
        Tool::new(
            "app_read_me",
            "How to build a Grove App: file layout, app.json, the page and backend APIs, and limits. Read it before writing an app's code.",
            schema_for_type::<NoInput>(),
        )
        .with_annotations(read()),
        Tool::new(
            "app_create",
            "Create a Grove App for the user: a small tool, form, tracker or dashboard with a page, backend functions and its own database. Returns the source folder; write the code there with your own file tools. It opens right away and reloads as you edit.",
            schema_for_type::<CreateInput>(),
        )
        .with_annotations(add()),
        Tool::new(
            "app_status",
            "An app's source folder, address, whether its latest source loads (and the error if not), its functions and tables, and what the user allowed it to use. Call it after editing.",
            schema_for_type::<AppInput>(),
        )
        .with_annotations(read()),
        Tool::new(
            "app_run",
            "Call one of an app's backend functions to test it. It really runs: what it writes stays in the app's data. The user may have to approve every call, so do bulk work, like importing data, in as few as you can. The user is asked first if this Session did not create the app.",
            schema_for_type::<RunInput>(),
        )
        .with_annotations(change()),
        Tool::new(
            "app_logs",
            "An app's recent function calls, from its page and from Agents, with errors and what the code logged. The user is asked first if this Session did not create the app.",
            schema_for_type::<LogsInput>(),
        )
        .with_annotations(read()),
        Tool::new(
            "app_data",
            "Read or change an app's rows and files directly. Rows are data the user entered: change or remove only what the user asked for. The user is asked first if this Session did not create the app.",
            schema_for_type::<DataInput>(),
        )
        .with_annotations(change()),
    ]
}

fn parse<T: serde::de::DeserializeOwned>(args: Value) -> Result<T, String> {
    serde_json::from_value(args).map_err(|error| error.to_string())
}

/// App code and storage block; keep them off the async threads.
pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

fn find(id: &str) -> Result<App, String> {
    store::get(id.trim())?
        .ok_or_else(|| format!("No app `{id}`. app_list shows the ones there are."))
}

fn describe(app: &App, by: &By) -> Value {
    let changed_by = if app.last.id == by.id {
        json!("this Session")
    } else {
        match crate::storage::tasks::find_chat_session(&app.last.id) {
            Ok(Some((_, _, chat))) => json!({ "session": chat.id, "title": chat.title }),
            _ => Value::Null,
        }
    };
    json!({
        "id": app.id,
        "name": app.name,
        "description": app.description,
        "source": super::source_dir(&app.id),
        "link": format!("grove://apps/{}", app.id),
        "last_changed": app.updated_at,
        "last_changed_by": changed_by,
    })
}

/// Reading or changing the data of an App someone else made needs the user's
/// word, once per Session.
async fn may_use_data(app: &App, by: &By) -> Result<(), String> {
    if app.created_by == by.id {
        return Ok(());
    }
    let Some((project, task)) = by.session.clone() else {
        return Err("This connection may only use the data of apps it created. Use send to have an Agent in Grove do it; the user can allow it there.".into());
    };
    let requester = Requester {
        project,
        task,
        chat: by.id.clone(),
    };
    match session_approval::wait_for(&requester, Capability::AppData, &app.id, APPROVAL_TIMEOUT).await {
        Decision::Allowed => Ok(()),
        Decision::Denied => Err(format!("The user refused to let you use the data in {}. Ask them directly if you need it.", app.name)),
        Decision::Unanswered => Err(format!("The user did not answer the request to use the data in {} within 2 minutes; they may be away. Try again later.", app.name)),
    }
}

/// Run a tool. The error is for the Agent to read.
pub async fn call(name: &str, by: By, args: Value) -> Result<Value, String> {
    match name {
        "app_list" => {
            blocking(move || {
                Ok(json!({ "apps": store::list()?.iter().map(|app| describe(app, &by)).collect::<Vec<_>>() }))
            })
            .await
        }
        "app_read_me" => Ok(json!(super::README)),
        "app_create" => {
            let input: CreateInput = parse(args)?;
            blocking(move || {
                let app = super::create(&input.name, input.description.trim(), &by)?;
                let mut value = describe(&app, &by);
                value["next"] = json!("Write the code in `source` (app_read_me has the reference), check it with app_status and app_run, commit with git, and give the user the link on its own line.");
                Ok(value)
            })
            .await
        }
        "app_status" => {
            let input: AppInput = parse(args)?;
            blocking(move || {
                let app = find(&input.app)?;
                super::attribute(&app.id, &by);
                let synced = super::sync(&app.id);
                let status = super::status(&app.id);
                let mut value = describe(&find(&app.id)?, &by);
                value["works"] = json!(synced.is_ok());
                if let Err(error) = synced {
                    value["error"] = json!(error);
                    if status.version.is_some() {
                        value["running"] = json!("Open windows still show the last version that worked.");
                    }
                }
                value["functions"] = json!(status.functions);
                value["tables"] = json!(status.tables);
                value["access"] = json!(status.access);
                if status.access.iter().any(|item| item.state == State::Pending) {
                    value["note"] = json!("The user is being asked to allow what is pending. Until then, using it throws.");
                }
                Ok(value)
            })
            .await
        }
        "app_run" => {
            let input: RunInput = parse(args)?;
            let app = blocking({
                let id = input.app.clone();
                move || find(&id)
            })
            .await?;
            may_use_data(&app, &by).await?;
            blocking(move || {
                super::attribute(&app.id, &by);
                super::sync(&app.id).map_err(|error| format!("The latest source does not load: {error}"))?;
                let result = super::call(&app.id, &input.function, &Value::Object(input.args), "agent");
                let entry = super::logs(&app.id, 1).pop();
                let mut value = match result {
                    Ok(result) => json!({ "result": result }),
                    Err(error) => json!({ "error": error }),
                };
                if let Some(entry) = entry {
                    value["ms"] = json!(entry.ms);
                    if !entry.lines.is_empty() {
                        value["logs"] = json!(entry.lines);
                    }
                }
                Ok(value)
            })
            .await
        }
        "app_logs" => {
            let input: LogsInput = parse(args)?;
            let app = blocking(move || find(&input.app)).await?;
            may_use_data(&app, &by).await?;
            Ok(json!({ "calls": super::logs(&app.id, input.limit.unwrap_or(20).min(200)) }))
        }
        "app_data" => {
            let input: DataInput = parse(args)?;
            let app = blocking({
                let id = input.app.clone();
                move || find(&id)
            })
            .await?;
            may_use_data(&app, &by).await?;
            blocking(move || {
                let message = json!({
                    "op": input.op, "table": input.table, "query": input.query, "id": input.id,
                    "row": input.row, "path": input.path, "content": input.content, "base64": input.base64,
                });
                super::operate(&app.id, &message).map(|result| json!({ "result": result }))
            })
            .await
        }
        _ => Err(format!("Unknown tool {name}")),
    }
}

/// `call` as an MCP result.
pub async fn call_mcp(name: &str, by: By, args: Value) -> rmcp::model::CallToolResult {
    use rmcp::model::{CallToolResult, ContentBlock};
    match call(name, by, args).await {
        Ok(Value::String(text)) => CallToolResult::success(vec![ContentBlock::text(text)]),
        Ok(value) => CallToolResult::success(vec![ContentBlock::text(
            serde_json::to_string_pretty(&value).unwrap_or_default(),
        )]),
        Err(error) => CallToolResult::error(vec![ContentBlock::text(error)]),
    }
}
