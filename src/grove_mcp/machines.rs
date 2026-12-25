//! Grove MCP on the user's other machines. A tool called with `machine` runs
//! whole on that machine, over the connection the pair already keeps
//! ([`crate::machines::link`]); this one only passes the call and its answer
//! on. That goes for MCP Tasks too: the Task lives where its Session does, and
//! its id here says which machine that is.

use super::App;
use crate::error::{GroveError, Result};
use crate::machines::link::{self, Call};
use crate::storage::machines::{self as store, Peer};
use rmcp::model::{InputResponses, JsonObject, Tool};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

/// Longer than any tool takes to answer (`wait` holds on for 240s), and within
/// the 300s after which the stdio bridge gives up.
const ANSWER_LIMIT: Duration = Duration::from_secs(280);
/// Reading or answering a Task is immediate there.
const TASK_LIMIT: Duration = Duration::from_secs(15);

/// What a machine asks of another's Grove MCP.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
    Tool {
        app: App,
        tool: String,
        arguments: JsonObject,
        /// The app takes MCP Tasks.
        tasks: bool,
    },
    GetTask {
        task: String,
    },
    UpdateTask {
        task: String,
        responses: InputResponses,
    },
    CancelTask {
        task: String,
    },
}

/// This machine and the ones paired with it, with the id `machine` takes.
pub fn list() -> Result<Value> {
    let this = crate::machines::this()?;
    let mut machines = vec![json!({
        "id": this.id,
        "name": this.name,
        "description": this.description,
        "this": true,
        "status": "online",
    })];
    for peer in store::peers()? {
        let id = &peer.profile.id;
        let status = link::status(id);
        let mut entry = json!({
            "id": id,
            "name": peer.profile.name,
            "description": peer.profile.description,
            "this": false,
            "status": status,
        });
        if status == "online" && !link::serves_grove_mcp(id) {
            entry["needs_update"] = json!(true);
        }
        machines.push(entry);
    }
    Ok(json!({ "machines": machines }))
}

/// Take `machine` out of a tool's arguments: the paired machine it names, or
/// `None` for this one.
pub fn take(arguments: &mut JsonObject) -> Result<Option<Peer>> {
    match arguments.remove("machine") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(reference)) => find(&reference),
        Some(_) => Err(GroveError::invalid_data(
            "machine is an id or name from list_machines",
        )),
    }
}

fn find(reference: &str) -> Result<Option<Peer>> {
    let reference = reference.trim();
    if reference.is_empty() {
        return Ok(None);
    }
    let this = crate::machines::this()?;
    if this.id == reference {
        return Ok(None);
    }
    let peers = store::peers()?;
    if let Some(peer) = peers.iter().find(|peer| peer.profile.id == reference) {
        return Ok(Some(peer.clone()));
    }
    let mut named: Vec<Option<Peer>> = peers
        .into_iter()
        .filter(|peer| peer.profile.name.eq_ignore_ascii_case(reference))
        .map(Some)
        .collect();
    if this.name.eq_ignore_ascii_case(reference) {
        named.push(None);
    }
    match named.len() {
        1 => Ok(named.remove(0)),
        0 => Err(GroveError::not_found(format!(
            "No machine \"{reference}\". Use list_machines."
        ))),
        _ => Err(GroveError::invalid_data(format!(
            "\"{reference}\" names several machines; pass an id from list_machines"
        ))),
    }
}

/// Say in a tool's schema that it takes `machine`.
pub fn add_parameter(tool: &mut Tool) {
    let schema = Arc::make_mut(&mut tool.input_schema);
    let properties = schema.entry("properties").or_insert_with(|| json!({}));
    if let Some(properties) = properties.as_object_mut() {
        properties.insert(
            "machine".into(),
            json!({
                "type": "string",
                "description": "Machine to do this on: an id from list_machines, or its exact name. Leave it out for this machine.",
            }),
        );
    }
}

async fn ask(peer: &Peer, request: Request, limit: Duration) -> Result<Value> {
    link::ask(&peer.profile.id, Call::GroveMcp(request), limit)
        .await
        .map_err(|error| GroveError::invalid_data(format!("{}: {error}", peer.profile.name)))
}

/// Run a tool there. The answer is what [`Reply`] reads.
pub async fn call(
    peer: &Peer,
    app: App,
    tool: String,
    arguments: JsonObject,
    tasks: bool,
) -> Result<Reply> {
    let request = Request::Tool {
        app,
        tool,
        arguments,
        tasks,
    };
    let answer = ask(peer, request, ANSWER_LIMIT).await?;
    let mut reply: Reply = serde_json::from_value(answer)?;
    match &mut reply {
        Reply::Complete(result) => mark(result, peer),
        Reply::Task(task) => address(task, peer),
    }
    Ok(reply)
}

/// A tool's answer between machines.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reply {
    /// A `CallToolResult`.
    Complete(Value),
    /// A `CreateTaskResult`.
    Task(Value),
}

/// Name the machine in a result about a Session, so the next call goes there.
fn mark(result: &mut Value, peer: &Peer) {
    let Some(content) = result
        .get_mut("structuredContent")
        .filter(|content| content.get("session").is_some())
    else {
        return;
    };
    content["machine"] = json!(peer.profile.id);
    if let Some(next) = content.get("next").and_then(Value::as_str) {
        content["next"] = json!(format!("{next} Pass the same machine."));
    }
    let text = content.to_string();
    result["content"] = json!([{ "type": "text", "text": text }]);
}

fn address(task: &mut Value, peer: &Peer) {
    if let Some(id) = task.get("taskId").and_then(Value::as_str) {
        task["taskId"] = json!(format!("{}/{id}", peer.profile.id));
    }
}

/// The machine and id behind a Task on another machine; `None` for one here.
pub fn remote_task(id: &str) -> Result<Option<(Peer, String)>> {
    let Some((machine, task)) = id.split_once('/') else {
        return Ok(None);
    };
    let peer = store::peer(machine)?
        .ok_or_else(|| GroveError::not_found("That Task's machine is no longer paired"))?;
    Ok(Some((peer, task.to_owned())))
}

/// A `GetTaskResult` from there.
pub async fn get_task(peer: &Peer, task: String) -> Result<Value> {
    let mut answer = ask(peer, Request::GetTask { task }, TASK_LIMIT).await?;
    address(&mut answer, peer);
    if let Some(result) = answer.get_mut("result") {
        mark(result, peer);
    }
    Ok(answer)
}

pub async fn update_task(peer: &Peer, task: String, responses: InputResponses) -> Result<()> {
    ask(peer, Request::UpdateTask { task, responses }, TASK_LIMIT).await?;
    Ok(())
}

pub async fn cancel_task(peer: &Peer, task: String) -> Result<()> {
    ask(peer, Request::CancelTask { task }, TASK_LIMIT).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::buddies::test_support::Store;
    use crate::storage::database;
    use crate::storage::machines::Profile;

    fn peer(id: &str, name: &str) -> Peer {
        Peer {
            url: None,
            device_id: None,
            device_key: None,
            proxy_port: None,
            headers: Default::default(),
            profile: Profile {
                id: id.into(),
                name: name.into(),
                description: String::new(),
                icon: "server".into(),
            },
        }
    }

    fn named(machine: Value) -> Result<Option<String>> {
        let mut arguments = JsonObject::from_iter([("machine".into(), machine)]);
        let found = take(&mut arguments)?;
        assert!(arguments.is_empty());
        Ok(found.map(|peer| peer.profile.id))
    }

    #[tokio::test]
    async fn machine_is_an_id_or_a_name_and_this_one_when_left_out() {
        let _lock = database::test_lock().lock().await;
        let _store = Store::new();
        let this = crate::machines::this().unwrap();
        for (id, name) in [("a", "Studio Mac"), ("b", "Box"), ("c", "box")] {
            store::save_peer(peer(id, name)).unwrap();
        }
        assert!(take(&mut JsonObject::new()).unwrap().is_none());
        assert_eq!(named(Value::Null).unwrap(), None);
        assert_eq!(named(json!(" ")).unwrap(), None);
        assert_eq!(named(json!(this.id)).unwrap(), None);
        assert_eq!(named(json!(this.name)).unwrap(), None);
        assert_eq!(named(json!("a")).unwrap().as_deref(), Some("a"));
        assert_eq!(named(json!("studio mac")).unwrap().as_deref(), Some("a"));
        assert!(named(json!("Box"))
            .unwrap_err()
            .to_string()
            .contains("several"));
        assert!(named(json!("gone")).is_err());
        assert!(named(json!(3)).is_err());

        let machines = list().unwrap()["machines"].as_array().unwrap().clone();
        assert_eq!(machines.len(), 4);
        assert_eq!(machines[0]["this"], true);
        assert_eq!(machines[1]["status"], "offline");

        assert!(remote_task("local-task").unwrap().is_none());
        let (found, task) = remote_task("a/t-1").unwrap().unwrap();
        assert_eq!((found.profile.id.as_str(), task.as_str()), ("a", "t-1"));
        assert!(remote_task("gone/t-1").is_err());
    }

    #[test]
    fn results_about_a_session_name_its_machine() {
        let there = peer("a", "Studio Mac");
        let mut result = json!({
            "content": [{"type": "text", "text": "old"}],
            "structuredContent": {"session": "s", "next": "Call wait."},
        });
        mark(&mut result, &there);
        assert_eq!(result["structuredContent"]["machine"], "a");
        assert!(result["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Pass the same machine"));

        let mut other = json!({"content": [], "structuredContent": {"projects": []}});
        let before = other.clone();
        mark(&mut other, &there);
        assert_eq!(other, before);

        let mut task = json!({"taskId": "t-1"});
        address(&mut task, &there);
        assert_eq!(task["taskId"], "a/t-1");
    }
}
