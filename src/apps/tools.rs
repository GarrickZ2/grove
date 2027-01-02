//! The `app_*` tools. One implementation behind every MCP server Grove
//! offers: Task Agents, Buddies and apps connected through Grove MCP.

use super::store::{self, App, By};
use crate::session_approval::{self, Capability, Decision, Requester};
use rmcp::handler::server::tool::schema_for_type;
use rmcp::model::{Tool, ToolAnnotations};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

/// Under the minute after which some Agents give up on a tool.
const CREATE_TIMEOUT: Duration = Duration::from_secs(45);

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
    /// A role in app.json, to see what someone with it gets. The user when left out.
    #[serde(default)]
    role: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct ReleaseInput {
    /// The app's id from app_list or app_create.
    app: String,
    /// One or two sentences for the user: what is new, and what people can do.
    #[serde(default)]
    note: String,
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
            | "app_release"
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
            "Create a Grove App for the user: a small tool, form, tracker or dashboard with a page, backend functions and its own database. Returns the source folder; write the code there with your own file tools. The user is asked first. It opens right away and reloads as you edit.",
            schema_for_type::<CreateInput>(),
        )
        .with_annotations(add()),
        Tool::new(
            "app_status",
            "An app's source folder, address, whether its latest source loads (and the error if not), its functions, tables, access requests and command approvals. Call it after editing.",
            schema_for_type::<AppInput>(),
        )
        .with_annotations(read()),
        Tool::new(
            "app_run",
            "Call one of an app's backend functions to test it. It really runs: what it writes stays in the app's data. The user may have to approve every call, so do bulk work, like importing data, in as few as you can.",
            schema_for_type::<RunInput>(),
        )
        .with_annotations(change()),
        Tool::new(
            "app_logs",
            "An app's recent function calls, from its page, its schedules and Agents, with errors and what the code logged.",
            schema_for_type::<LogsInput>(),
        )
        .with_annotations(read()),
        Tool::new(
            "app_data",
            "Read or change an app's rows and files directly. Rows are data the user entered: change or remove only what the user asked for.",
            schema_for_type::<DataInput>(),
        )
        .with_annotations(change()),
        Tool::new(
            "app_release",
            "Ask the user to let other people use an app, or to give them its latest version. Only when the user wants it shared. Without `roles` in app.json there are two: `reader` sees everything, `writer` also changes it. Add your own when people need something else, and try each one with app_run. The user can also release it without you. The user reviews it and then sends out links; nothing changes for anyone until then.",
            schema_for_type::<ReleaseInput>(),
        )
        .with_annotations(add()),
    ]
}

fn parse<T: serde::de::DeserializeOwned>(args: Value) -> Result<T, String> {
    serde_json::from_value(args).map_err(|error| error.to_string())
}

/// App code and storage block; keep them off the async threads.
pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    // The override is per thread: without it a test writes the real ~/.grove.
    #[cfg(test)]
    let work = {
        let dir = crate::storage::grove_dir_override();
        move || {
            crate::storage::set_grove_dir_override(dir);
            let result = work();
            crate::storage::set_grove_dir_override(None);
            result
        }
    };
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

/// Creating an App takes the user's word. A connection from outside asks in
/// its own app: Grove has no chat to show the card in.
async fn may_create(name: &str, by: &By) -> Result<(), String> {
    let Some((project, task)) = by.session.clone() else {
        return Ok(());
    };
    let requester = Requester {
        project,
        task,
        chat: by.id.clone(),
    };
    match session_approval::ask_once(&requester, Capability::AppCreate, name, CREATE_TIMEOUT).await {
        Decision::Allowed => Ok(()),
        Decision::Denied => Err("The user does not want this app created. Don't ask again unless they bring it up.".into()),
        Decision::Unanswered => Err("Nothing is created yet: the user has not answered. The request stays in this chat. Tell them it is waiting, and call app_create again with the same name once they have answered.".into()),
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
            let mut input: CreateInput = parse(args)?;
            input.name = input.name.trim().to_string();
            super::check_name(&input.name)?;
            may_create(&input.name, &by).await?;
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
                value["access_groups"] = json!(status.access_groups);
                let sharing = &status.sharing;
                value["roles"] = json!(sharing.roles);
                value["shared"] = json!({
                    "released_at": sharing.released_at,
                    "roles": sharing.allowed,
                    "people": super::share::visitors(&app.id)?.len(),
                    "newer_version_not_released": sharing.unreleased,
                    "waiting_for_the_user": sharing.requested.is_some(),
                });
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
            blocking(move || {
                super::attribute(&app.id, &by);
                super::sync(&app.id).map_err(|error| format!("The latest source does not load: {error}"))?;
                let args = Value::Object(input.args);
                let result = match &input.role {
                    Some(role) => super::call_as(&app.id, role, &input.function, &args),
                    None => super::call(&app.id, &input.function, &args, "agent"),
                };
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
            Ok(json!({ "calls": super::logs(&app.id, input.limit.unwrap_or(20).min(200)) }))
        }
        "app_data" => {
            let input: DataInput = parse(args)?;
            let app = blocking({
                let id = input.app.clone();
                move || find(&id)
            })
            .await?;
            blocking(move || {
                let message = json!({
                    "op": input.op, "table": input.table, "query": input.query, "id": input.id,
                    "row": input.row, "path": input.path, "content": input.content, "base64": input.base64,
                });
                super::operate(&app.id, &message).map(|result| json!({ "result": result }))
            })
            .await
        }
        "app_release" => {
            let input: ReleaseInput = parse(args)?;
            blocking(move || {
                super::share::supported()?;
                let app = find(&input.app)?;
                super::attribute(&app.id, &by);
                super::sync(&app.id).map_err(|error| format!("The latest source does not load: {error}"))?;
                let sharing = super::status(&app.id).sharing;
                if sharing.released_at.is_some() && !sharing.unreleased {
                    return Ok(json!({ "status": "People already have this version." }));
                }
                super::share::ask(&app.id, &input.note, &by)?;
                Ok(json!({ "status": "Waiting for the user, who reviews it in this chat or on the app's page in Extensions. Tell them it is ready to review; don't wait or ask again." }))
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
