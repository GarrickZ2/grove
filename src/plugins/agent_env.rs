//! Agent environment: plugin backends asked for environment variables to
//! start a local ACP Agent with.
//!
//! A plugin declares `contributes.agentEnv` with the variable names it may set
//! (`keys`), optionally narrowed to some Agent ids, and the `agent:env`
//! permission. Each time Grove starts a local Agent process, plugins covering
//! the Agent are asked in installation order. Only declared keys are taken;
//! a key Grove or the user already set for the launch, or an earlier plugin
//! set, is kept. `null`, an error, a timeout or a malformed answer add
//! nothing, so the Agent starts as it would without the plugin.
//!
//! The typical use is routing an Agent's model traffic through a local proxy
//! (`ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`), which lets the plugin see
//! everything the Agent sends; the install review says so.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::storage::installed_agents::canonicalize_agent_id;

/// Backend method an agent-env plugin implements.
pub const METHOD: &str = "agent.env";
pub const PERMISSION: &str = "agent:env";
pub const DEFAULT_TIMEOUT_MS: u64 = 3_000;
/// Longest a plugin may hold up an Agent's start.
pub const MAX_TIMEOUT_MS: u64 = 10_000;

/// Names a plugin may never set: they choose what code runs in the Agent
/// process, or belong to Grove.
const FORBIDDEN_KEYS: &[&str] = &[
    "PATH",
    "HOME",
    "SHELL",
    "ENV",
    "BASH_ENV",
    "ZDOTDIR",
    "NODE_OPTIONS",
    "NODE_PATH",
    "PYTHONPATH",
    "PYTHONSTARTUP",
    "PYTHONHOME",
    "PERL5OPT",
    "PERL5LIB",
    "RUBYOPT",
    "RUBYLIB",
    "JAVA_TOOL_OPTIONS",
    "_JAVA_OPTIONS",
    "ELECTRON_RUN_AS_NODE",
];
const FORBIDDEN_PREFIXES: &[&str] = &["GROVE_", "LD_", "DYLD_"];

/// Why a key cannot be declared, or `None` when it can.
pub fn key_problem(key: &str) -> Option<&'static str> {
    let mut chars = key.chars();
    let valid = chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_');
    if !valid {
        return Some("is not a valid environment variable name");
    }
    let upper = key.to_ascii_uppercase();
    if FORBIDDEN_KEYS.contains(&upper.as_str())
        || FORBIDDEN_PREFIXES.iter().any(|p| upper.starts_with(p))
    {
        return Some("cannot be set by a plugin");
    }
    None
}

/// Which Agents a plugin's environment applies to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Scope {
    All,
    Agents(Vec<String>),
}

impl Scope {
    pub fn covers(&self, agent: &str) -> bool {
        match self {
            Self::All => true,
            Self::Agents(ids) => ids.iter().any(|id| id == agent),
        }
    }
}

/// A usable `contributes.agentEnv` declaration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Declaration {
    pub scope: Scope,
    pub keys: Vec<String>,
    pub timeout_ms: u64,
}

/// The declaration in a manifest, or `None` when it declares no usable
/// agent environment (missing permission or backend, no keys, a forbidden
/// key, or a malformed declaration).
pub fn declaration(manifest: &Value) -> Option<Declaration> {
    let contributes = manifest.get("contributes")?;
    let decl = contributes.get("agentEnv")?.as_object()?;
    contributes.get("backend")?;
    let permitted = manifest
        .get("permissions")
        .and_then(Value::as_array)
        .is_some_and(|perms| perms.iter().any(|p| p.as_str() == Some(PERMISSION)));
    if !permitted {
        return None;
    }
    let keys: Vec<String> = decl
        .get("keys")?
        .as_array()?
        .iter()
        .map(|k| k.as_str().map(str::to_string))
        .collect::<Option<_>>()?;
    if keys.is_empty() || keys.iter().any(|k| key_problem(k).is_some()) {
        return None;
    }
    let scope = match decl.get("agents") {
        None | Some(Value::Null) => Scope::All,
        Some(Value::Array(items)) => {
            let ids: Vec<String> = items
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(canonicalize_agent_id)
                .collect();
            if ids.is_empty() || ids.iter().any(|id| id == "*") {
                Scope::All
            } else {
                Scope::Agents(ids)
            }
        }
        _ => return None,
    };
    let timeout_ms = match decl.get("timeoutMs") {
        None | Some(Value::Null) => DEFAULT_TIMEOUT_MS,
        Some(value) => value.as_u64()?.clamp(1, MAX_TIMEOUT_MS),
    };
    Some(Declaration {
        scope,
        keys,
        timeout_ms,
    })
}

fn manifest_of(plugin: &crate::storage::plugins::Plugin) -> Option<Value> {
    std::fs::read_to_string(std::path::Path::new(&plugin.local_path).join("plugin.json"))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
}

/// Whether an installed plugin declares an agent environment (any scope).
pub fn declared(plugin: &crate::storage::plugins::Plugin) -> bool {
    manifest_of(plugin).as_ref().and_then(declaration).is_some()
}

/// Where the Agent is being started, passed to the plugin.
pub struct Launch<'a> {
    pub agent: &'a str,
    pub project_id: &'a str,
    pub task_id: &'a str,
    pub chat_id: Option<&'a str>,
}

/// Variables the active plugins covering `launch.agent` set for this start.
/// Keys already in `existing` are left alone; earlier plugins win over later
/// ones. Failures are logged and skipped.
pub async fn collect(
    launch: &Launch<'_>,
    existing: &HashMap<String, String>,
) -> HashMap<String, String> {
    let agent = canonicalize_agent_id(launch.agent);
    let mut added = HashMap::new();
    let plugins = super::approval::active_plugins().unwrap_or_default();
    for plugin in plugins {
        let Some(decl) = manifest_of(&plugin).as_ref().and_then(declaration) else {
            continue;
        };
        if !decl.scope.covers(&agent) {
            continue;
        }
        let response = super::backend::invoke_boxed(
            &plugin.id,
            None,
            METHOD,
            json!({
                "agent": agent,
                "projectId": launch.project_id,
                "taskId": launch.task_id,
                "chatId": launch.chat_id,
            }),
            Some(decl.timeout_ms),
        )
        .await;
        match response {
            Ok(value) => match parse(&decl.keys, value) {
                Ok(vars) => {
                    for (key, value) in vars {
                        if !existing.contains_key(&key) && !added.contains_key(&key) {
                            added.insert(key, value);
                        }
                    }
                }
                Err(error) => eprintln!("[plugin:{}] agent.env for {agent}: {error}", plugin.id),
            },
            Err(error) => eprintln!(
                "[plugin:{}] agent.env for {agent} failed: {error}",
                plugin.id
            ),
        }
    }
    added
}

/// The declared keys in an answer. `null` is an empty answer; anything that
/// is not an object of strings, or names an undeclared key, is refused whole.
fn parse(keys: &[String], value: Value) -> Result<Vec<(String, String)>, String> {
    let object = match value {
        Value::Null => return Ok(Vec::new()),
        Value::Object(object) => object,
        _ => return Err("answer must be an object of strings or null".into()),
    };
    let mut vars = Vec::with_capacity(object.len());
    for (key, value) in object {
        if !keys.contains(&key) {
            return Err(format!("{key} is not in agentEnv.keys"));
        }
        match value {
            Value::String(value) if !value.contains('\0') => vars.push((key, value)),
            Value::Null => {}
            _ => return Err(format!("{key} must be a string")),
        }
    }
    Ok(vars)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(perms: &[&str], decl: Value) -> Value {
        json!({ "permissions": perms, "contributes": { "backend": {}, "agentEnv": decl } })
    }

    #[test]
    fn declaration_needs_permission_backend_and_keys() {
        let keys = json!({ "keys": ["ANTHROPIC_BASE_URL"] });
        assert!(declaration(&manifest(&[PERMISSION], keys.clone())).is_some());
        assert!(declaration(&manifest(&[], keys.clone())).is_none());
        let no_backend =
            json!({ "permissions": [PERMISSION], "contributes": { "agentEnv": keys } });
        assert!(declaration(&no_backend).is_none());
        assert!(declaration(&manifest(&[PERMISSION], json!({}))).is_none());
        assert!(declaration(&manifest(&[PERMISSION], json!({ "keys": [] }))).is_none());
        assert!(declaration(&manifest(&[PERMISSION], json!({ "keys": "X" }))).is_none());
    }

    #[test]
    fn declaration_refuses_forbidden_keys() {
        for key in [
            "PATH",
            "NODE_OPTIONS",
            "GROVE_TASK_ID",
            "DYLD_INSERT_LIBRARIES",
            "ld_preload",
            "1X",
            "A-B",
        ] {
            assert!(
                declaration(&manifest(&[PERMISSION], json!({ "keys": ["OK", key] }))).is_none(),
                "{key} accepted"
            );
        }
    }

    #[test]
    fn declaration_reads_scope_and_timeout() {
        let decl = declaration(&manifest(
            &[PERMISSION],
            json!({ "keys": ["A"], "agents": ["claude", "codex-acp"], "timeoutMs": 60000 }),
        ))
        .unwrap();
        assert!(decl.scope.covers("claude-acp"));
        assert!(decl.scope.covers("codex-acp"));
        assert!(!decl.scope.covers("gemini"));
        assert_eq!(decl.timeout_ms, MAX_TIMEOUT_MS);
        let all = declaration(&manifest(
            &[PERMISSION],
            json!({ "keys": ["A"], "agents": ["*"] }),
        ))
        .unwrap();
        assert_eq!(all.scope, Scope::All);
        assert_eq!(all.timeout_ms, DEFAULT_TIMEOUT_MS);
    }

    #[test]
    fn parse_takes_only_declared_strings() {
        let keys = vec!["A".to_string(), "B".to_string()];
        assert_eq!(parse(&keys, Value::Null).unwrap(), vec![]);
        assert_eq!(
            parse(&keys, json!({ "A": "1", "B": null })).unwrap(),
            vec![("A".to_string(), "1".to_string())]
        );
        assert!(parse(&keys, json!({ "C": "1" })).is_err());
        assert!(parse(&keys, json!({ "A": 1 })).is_err());
        assert!(parse(&keys, json!(["A"])).is_err());
    }
}
