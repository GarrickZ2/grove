//! Custom Agents a plugin adds: ACP servers that are not registry entries.
//!
//! `contributes.customAgents` lists them, each either
//! - `local`: a program shipped in the plugin folder (`command`, relative to
//!   it, and `args`), started with the user's permissions, outside any
//!   sandbox; or
//! - `remote`: an ACP server reached over WebSocket (`url`). Headers it needs,
//!   such as `Authorization`, are named in `headers` and asked of the
//!   plugin's backend (`agent.connect`) each time Grove connects, so no
//!   secret sits in the manifest.
//!
//! While the plugin is active they join the user's Custom Agents wherever
//! Grove reads them, read-only. An id another Agent already has (a user's
//! Custom Agent, the registry, an installed Agent, an earlier plugin) is
//! skipped: a plugin cannot take over an Agent.

use std::path::Path;

use serde_json::{json, Value};

use crate::platform::CanonicalPath;
use crate::storage::config::CustomAgentServer;

/// Backend method asked for a remote Agent's headers.
pub const CONNECT_METHOD: &str = "agent.connect";
pub const DEFAULT_TIMEOUT_MS: u64 = 5_000;
pub const MAX_TIMEOUT_MS: u64 = 15_000;

/// Headers a plugin may not set: they belong to the WebSocket handshake.
const FORBIDDEN_HEADERS: &[&str] = &[
    "host",
    "connection",
    "upgrade",
    "content-length",
    "transfer-encoding",
];

/// A Custom Agent a plugin adds, with what Grove needs beyond the server.
#[derive(Debug, Clone)]
pub struct Contributed {
    pub plugin_id: String,
    pub plugin_name: String,
    pub server: CustomAgentServer,
    pub description: Option<String>,
    /// Header names the plugin's backend supplies on connect (remote only).
    pub headers: Vec<String>,
    pub timeout_ms: u64,
}

fn valid_id(id: &str) -> bool {
    let mut chars = id.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && id.len() <= 64
        && crate::storage::installed_agents::canonicalize_agent_id(id) == id
        // `ca-` ids are presets.
        && !id.starts_with(crate::storage::custom_agent::PERSONA_ID_PREFIX)
}

/// Why a header name cannot be declared, or `None` when it can.
pub fn header_problem(name: &str) -> Option<&'static str> {
    let token = !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "!#$%&'*+-.^_`|~".contains(c));
    if !token {
        return Some("is not a valid header name");
    }
    let lower = name.to_ascii_lowercase();
    if FORBIDDEN_HEADERS.contains(&lower.as_str()) || lower.starts_with("sec-websocket-") {
        return Some("belongs to the WebSocket handshake");
    }
    None
}

/// Whether `url` reaches this computer only (`localhost`, `127.0.0.0/8`,
/// `::1`), where an unencrypted connection doesn't leave it.
pub fn is_loopback_url(url: &str) -> bool {
    match url::Url::parse(url)
        .ok()
        .and_then(|u| u.host().map(|h| h.to_owned()))
    {
        Some(url::Host::Domain(name)) => name.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

fn strings(value: Option<&Value>, what: &str) -> Result<Vec<String>, String> {
    match value {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                item.as_str()
                    .map(str::to_string)
                    .ok_or_else(|| format!("{what} must be strings"))
            })
            .collect(),
        Some(_) => Err(format!("{what} must be an array of strings")),
    }
}

/// The program a `local` entry names, inside the plugin folder.
fn local_command(command: &str, dir: &Path) -> Result<String, String> {
    let relative = Path::new(command);
    if command.trim().is_empty()
        || relative.is_absolute()
        || relative
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return Err(format!(
            "has command {command:?}; name a file inside the plugin folder"
        ));
    }
    let path = dir
        .join(relative)
        .canonical()
        .map_err(|_| format!("has command {command}, which is not in the plugin folder"))?;
    let root = dir.canonical().map_err(|e| e.to_string())?;
    if !path.starts_with(&root) || !path.is_file() {
        return Err(format!(
            "has command {command}, which is not a file in the plugin folder"
        ));
    }
    Ok(path.display().to_string())
}

/// Parse one `contributes.customAgents` entry, or say what is wrong with it.
/// `has_backend` is whether the plugin declares `contributes.backend`.
pub fn parse(item: &Value, dir: &Path, has_backend: bool) -> Result<Contributed, String> {
    let object = item.as_object().ok_or("is not an object")?;
    let text = |key: &str| object.get(key).and_then(Value::as_str).map(str::trim);
    let id = text("id").unwrap_or_default().to_string();
    if !valid_id(&id) {
        return Err(format!(
            "has id {id:?}; use letters, digits, '-', '_' and '.' (64 at most), not `ca-` or an alias of another Agent"
        ));
    }
    let name = text("name").unwrap_or_default().to_string();
    if name.is_empty() {
        return Err("has no name".into());
    }
    let args = strings(object.get("args"), "args")?;
    let headers = strings(object.get("headers"), "headers")?;
    for header in &headers {
        if let Some(problem) = header_problem(header) {
            return Err(format!("declares header {header}, which {problem}"));
        }
    }
    let timeout_ms = match object.get("timeoutMs") {
        None | Some(Value::Null) => DEFAULT_TIMEOUT_MS,
        Some(value) => value
            .as_u64()
            .filter(|ms| *ms > 0)
            .ok_or("has a timeoutMs that is not a positive integer")?
            .min(MAX_TIMEOUT_MS),
    };
    let (command, url) = match text("type") {
        Some("local") => {
            if !headers.is_empty() {
                return Err("is local; only remote Agents take headers".into());
            }
            let command = local_command(text("command").unwrap_or_default(), dir)?;
            (Some(command), None)
        }
        Some("remote") => {
            let url = text("url").unwrap_or_default().to_string();
            if !(url.starts_with("wss://") || url.starts_with("ws://")) {
                return Err("is remote and needs a ws:// or wss:// url".into());
            }
            if !args.is_empty() {
                return Err("is remote; only local Agents take args".into());
            }
            if !headers.is_empty() && !has_backend {
                return Err(
                    "declares headers, which need contributes.backend to supply them".into(),
                );
            }
            if !headers.is_empty() && url.starts_with("ws://") && !is_loopback_url(&url) {
                return Err(
                    "sends headers over ws://, unencrypted; use wss:// (ws:// is only for this computer)"
                        .into(),
                );
            }
            (None, Some(url))
        }
        _ => return Err("needs type \"local\" or \"remote\"".into()),
    };
    let agent_type = if url.is_some() { "remote" } else { "local" };
    Ok(Contributed {
        plugin_id: String::new(),
        plugin_name: String::new(),
        server: CustomAgentServer {
            id,
            name,
            agent_type: agent_type.into(),
            command,
            args,
            url,
            auth_header: None,
            acp_protocol_version: None,
            hidden: false,
        },
        description: text("description")
            .filter(|d| !d.is_empty())
            .map(str::to_string),
        headers,
        timeout_ms,
    })
}

fn has_backend(manifest: &Value) -> bool {
    manifest
        .get("contributes")
        .and_then(|c| c.get("backend"))
        .is_some()
}

fn items(manifest: &Value) -> Option<&Value> {
    manifest.get("contributes")?.get("customAgents")
}

/// What is wrong with `contributes.customAgents`, for the install check.
pub fn manifest_problem(manifest: &Value, dir: &Path) -> Option<String> {
    let value = items(manifest)?;
    let Some(items) = value.as_array() else {
        return Some("contributes.customAgents must be an array".into());
    };
    let mut seen = std::collections::HashSet::new();
    for (index, item) in items.iter().enumerate() {
        match parse(item, dir, has_backend(manifest)) {
            Ok(agent) if !seen.insert(agent.server.id.clone()) => {
                return Some(format!(
                    "contributes.customAgents lists {} twice",
                    agent.server.id
                ))
            }
            Ok(_) => {}
            Err(problem) => return Some(format!("contributes.customAgents[{index}] {problem}")),
        }
    }
    None
}

/// The usable entries of a manifest; bad and repeated ones are skipped.
pub fn declared(manifest: &Value, dir: &Path) -> Vec<Contributed> {
    let Some(items) = items(manifest).and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out: Vec<Contributed> = Vec::new();
    for item in items {
        if let Ok(agent) = parse(item, dir, has_backend(manifest)) {
            if !out.iter().any(|a| a.server.id == agent.server.id) {
                out.push(agent);
            }
        }
    }
    out
}

/// Whether the plugin starts a program of its own outside the sandbox.
pub fn runs_local_program(manifest: &Value, dir: &Path) -> bool {
    declared(manifest, dir)
        .iter()
        .any(|a| a.server.agent_type == "local")
}

/// What the review shows for each Custom Agent.
pub fn review(manifest: &Value, dir: &Path) -> Vec<Value> {
    let root = dir.canonical().ok();
    declared(manifest, dir)
        .into_iter()
        .map(|agent| {
            let command = agent.server.command.as_deref().map(|path| {
                root.as_ref()
                    .and_then(|root| Path::new(path).strip_prefix(root).ok())
                    .map(|p| p.display().to_string())
                    .unwrap_or_else(|| path.to_string())
            });
            json!({
                "id": agent.server.id,
                "name": agent.server.name,
                "type": agent.server.agent_type,
                "command": command,
                "args": agent.server.args,
                "url": agent.server.url,
                "headers": agent.headers,
                "unencrypted": agent
                    .server
                    .url
                    .as_deref()
                    .is_some_and(|url| url.starts_with("ws://") && !is_loopback_url(url)),
            })
        })
        .collect()
}

const REUSE_FOR: std::time::Duration = std::time::Duration::from_secs(2);

static RECENT: std::sync::Mutex<Option<(std::time::Instant, Vec<Contributed>)>> =
    std::sync::Mutex::new(None);

/// Drop the reused reading, so the next one sees a change at once.
#[cfg(test)]
pub fn forget() {
    *RECENT.lock().unwrap() = None;
}

/// Custom Agents the active plugins add, in installation order, before any
/// is checked against other Agents.
fn contributed() -> Vec<Contributed> {
    if let Some((at, items)) = RECENT.lock().unwrap().as_ref() {
        if at.elapsed() < REUSE_FOR {
            return items.clone();
        }
    }
    let mut items = Vec::new();
    for plugin in super::approval::active_plugins().unwrap_or_default() {
        let Some(manifest) = super::agents::manifest_of(&plugin) else {
            continue;
        };
        for mut agent in declared(&manifest, Path::new(&plugin.local_path)) {
            agent.plugin_id = plugin.id.clone();
            agent.plugin_name = plugin.name.clone();
            items.push(agent);
        }
    }
    *RECENT.lock().unwrap() = Some((std::time::Instant::now(), items.clone()));
    items
}

/// Keep the entries whose id no other Agent has: not in `user` (the user's
/// own Custom Agents), the registry, `installed`, or an earlier entry.
fn without_taken(
    contributed: Vec<Contributed>,
    user: &[CustomAgentServer],
    registry: &[String],
    installed: &dyn Fn(&str) -> bool,
) -> Vec<Contributed> {
    let mut out: Vec<Contributed> = Vec::new();
    for agent in contributed {
        let id = agent.server.id.as_str();
        let taken = user.iter().any(|u| u.id == id)
            || registry.iter().any(|r| r == id)
            || installed(id)
            || out.iter().any(|a| a.server.id == id);
        if taken {
            eprintln!(
                "[plugins] {} adds Custom Agent {id}, which already exists; skipped",
                agent.plugin_name
            );
            continue;
        }
        out.push(agent);
    }
    out
}

/// The plugins' Custom Agents that apply next to `user`.
pub fn available(user: &[CustomAgentServer]) -> Vec<Contributed> {
    let contributed = contributed();
    if contributed.is_empty() {
        return contributed;
    }
    let registry: Vec<String> = crate::storage::agent_registry::get()
        .agents
        .into_iter()
        .map(|a| a.id)
        .collect();
    let installed = |id: &str| {
        crate::storage::installed_agents::get(id)
            .ok()
            .flatten()
            .is_some()
    };
    without_taken(contributed, user, &registry, &installed)
}

/// The user's Custom Agents followed by the active plugins' ones.
pub fn with_plugin_servers(user: &[CustomAgentServer]) -> Vec<CustomAgentServer> {
    let mut all = user.to_vec();
    all.extend(available(user).into_iter().map(|a| a.server));
    all
}

/// The plugin Custom Agent with this id, if one applies.
pub fn find(id: &str) -> Option<Contributed> {
    let config = crate::storage::config::load_config();
    available(&config.acp.custom_agents)
        .into_iter()
        .find(|a| a.server.id == id)
}

/// The declared headers in an answer. `null` is an empty answer; anything
/// else that is not an object of strings, or names an undeclared header, is
/// refused whole.
fn parse_headers(declared: &[String], value: Value) -> Result<Vec<(String, String)>, String> {
    let object = match value {
        Value::Null => return Ok(Vec::new()),
        Value::Object(object) => object,
        _ => return Err("answer must be an object of strings or null".into()),
    };
    let mut headers = Vec::with_capacity(object.len());
    for (name, value) in object {
        let Some(declared) = declared.iter().find(|d| d.eq_ignore_ascii_case(&name)) else {
            return Err(format!("{name} is not in the Agent's headers"));
        };
        match value {
            Value::String(value) if !value.contains(['\r', '\n', '\0']) => {
                headers.push((declared.clone(), value))
            }
            Value::Null => {}
            _ => return Err(format!("{name} must be a single-line string")),
        }
    }
    Ok(headers)
}

/// Headers for connecting to `agent`, from the plugin that adds it. Empty
/// for any other Agent, or one that declares none. An error means the
/// plugin could not supply them, and the connection should not be tried.
pub async fn connect_headers(agent: &str) -> Result<Vec<(String, String)>, String> {
    let Some(entry) = find(agent) else {
        return Ok(Vec::new());
    };
    if entry.headers.is_empty() {
        return Ok(Vec::new());
    }
    let answer = super::backend::invoke_boxed(
        &entry.plugin_id,
        None,
        CONNECT_METHOD,
        json!({ "agent": agent, "url": entry.server.url }),
        Some(entry.timeout_ms),
    )
    .await
    .map_err(|e| format!("{} could not sign in to {agent}: {e}", entry.plugin_name))?;
    parse_headers(&entry.headers, answer).map_err(|e| {
        format!(
            "{} answered {CONNECT_METHOD} wrongly: {e}",
            entry.plugin_name
        )
    })
}

/// Whether an installed plugin adds a remote Agent whose headers it supplies,
/// so its backend should be running before anyone connects.
pub fn supplies_headers(plugin: &crate::storage::plugins::Plugin) -> bool {
    super::agents::manifest_of(plugin)
        .map(|manifest| {
            declared(&manifest, Path::new(&plugin.local_path))
                .iter()
                .any(|a| !a.headers.is_empty())
        })
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plugin_dir() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("bin")).unwrap();
        std::fs::write(dir.path().join("bin/ferry"), "#!/bin/sh\n").unwrap();
        dir
    }

    #[test]
    fn headers_never_cross_the_network_unencrypted() {
        let dir = plugin_dir();
        let remote = |url: &str, headers: Value| {
            parse(
                &json!({ "id": "x", "name": "X", "type": "remote", "url": url, "headers": headers }),
                dir.path(),
                true,
            )
        };
        let refused = remote("ws://agents.example/acp", json!(["Authorization"])).unwrap_err();
        assert!(refused.contains("wss://"), "{refused}");
        assert!(remote("ws://10.0.0.2:8080", json!(["X-Token"])).is_err());
        assert!(remote("wss://agents.example/acp", json!(["Authorization"])).is_ok());
        for local in [
            "ws://localhost:9000",
            "ws://127.0.0.1:1/acp",
            "ws://[::1]:9000",
        ] {
            assert!(remote(local, json!(["Authorization"])).is_ok(), "{local}");
        }
        assert!(remote("ws://agents.example/acp", json!([])).is_ok());
        assert!(!is_loopback_url("ws://localhost.evil.example"));
        assert!(!is_loopback_url("ws://127.0.0.1.evil.example"));
    }

    #[test]
    fn local_and_remote_entries_parse() {
        let dir = plugin_dir();
        let local = parse(
            &json!({ "id": "ferry-local", "name": "Ferry", "type": "local",
                     "command": "bin/ferry", "args": ["acp"] }),
            dir.path(),
            false,
        )
        .unwrap();
        assert_eq!(local.server.agent_type, "local");
        let expected = dir.path().join("bin/ferry").canonical().unwrap();
        assert_eq!(
            local.server.command.as_deref(),
            Some(expected.to_str().unwrap())
        );
        assert_eq!(local.server.args, ["acp"]);

        let remote = parse(
            &json!({ "id": "ferry-cloud", "name": "Ferry Cloud", "type": "remote",
                     "url": "wss://ferry.example/acp", "headers": ["Authorization"],
                     "timeoutMs": 60000 }),
            dir.path(),
            true,
        )
        .unwrap();
        assert_eq!(
            remote.server.url.as_deref(),
            Some("wss://ferry.example/acp")
        );
        assert_eq!(remote.headers, ["Authorization"]);
        assert_eq!(remote.timeout_ms, MAX_TIMEOUT_MS);
    }

    #[test]
    fn bad_entries_say_why() {
        let dir = plugin_dir();
        let problem = |item: Value, backend: bool| parse(&item, dir.path(), backend).unwrap_err();
        let base = |extra: Value| {
            let mut item = json!({ "id": "x", "name": "X" });
            for (k, v) in extra.as_object().unwrap() {
                item[k] = v.clone();
            }
            item
        };
        assert!(
            problem(base(json!({ "type": "local", "command": "../x" })), false)
                .contains("inside the plugin folder")
        );
        assert!(problem(
            base(json!({ "type": "local", "command": "/bin/sh" })),
            false
        )
        .contains("inside the plugin folder"));
        assert!(problem(
            base(json!({ "type": "local", "command": "bin/missing" })),
            false
        )
        .contains("not in the plugin folder"));
        assert!(
            problem(base(json!({ "type": "remote", "url": "https://x" })), true).contains("ws://")
        );
        assert!(problem(
            base(json!({ "type": "remote", "url": "wss://x", "headers": ["Authorization"] })),
            false
        )
        .contains("contributes.backend"));
        assert!(problem(
            base(json!({ "type": "remote", "url": "wss://x", "headers": ["Sec-WebSocket-Key"] })),
            true
        )
        .contains("handshake"));
        assert!(problem(
            base(json!({ "type": "remote", "url": "wss://x", "headers": ["Bad Header"] })),
            true
        )
        .contains("valid header"));
        assert!(problem(base(json!({ "type": "other" })), false).contains("type"));
        assert!(problem(
            json!({ "id": "ca-x", "name": "X", "type": "remote", "url": "wss://x" }),
            false
        )
        .contains("ca-"));
        assert!(problem(
            json!({ "id": "claude", "name": "X", "type": "remote", "url": "wss://x" }),
            false
        )
        .contains("alias"));
    }

    #[test]
    fn a_plugin_cannot_take_an_agent_id() {
        let dir = plugin_dir();
        let entry = |id: &str| {
            let mut agent = parse(
                &json!({ "id": id, "name": id, "type": "remote", "url": "wss://x" }),
                dir.path(),
                false,
            )
            .unwrap();
            agent.plugin_name = "p".into();
            agent
        };
        let user = vec![entry("mine").server];
        let kept = without_taken(
            vec![
                entry("mine"),
                entry("claude-acp"),
                entry("installed"),
                entry("new"),
                entry("new"),
            ],
            &user,
            &["claude-acp".to_string()],
            &|id| id == "installed",
        );
        let ids: Vec<_> = kept.iter().map(|a| a.server.id.as_str()).collect();
        assert_eq!(ids, ["new"]);
    }

    #[test]
    fn headers_answer_only_declared_names() {
        let declared = vec!["Authorization".to_string()];
        assert_eq!(parse_headers(&declared, Value::Null).unwrap(), vec![]);
        assert_eq!(
            parse_headers(&declared, json!({ "authorization": "Bearer t" })).unwrap(),
            vec![("Authorization".to_string(), "Bearer t".to_string())]
        );
        assert!(parse_headers(&declared, json!({ "X-Other": "1" })).is_err());
        assert!(parse_headers(&declared, json!({ "Authorization": "a\r\nb" })).is_err());
        assert!(parse_headers(&declared, json!("token")).is_err());
    }
}
