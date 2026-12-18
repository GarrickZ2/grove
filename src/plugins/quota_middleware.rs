//! Agent quota middleware: plugin backends asked for an Agent's quota before
//! Grove's own sources (the Agent's ACP report, then the built-in readers).
//!
//! A plugin declares `contributes.quotaMiddleware` (optionally narrowed to
//! some Agent ids) and the `agent:quota` permission. For each quota request,
//! plugins that cover the Agent are asked in installation order; the first
//! to answer with a usage wins. `null`, an error, a timeout or a malformed
//! answer all pass the request on.
//!
//! How the plugin gets the quota (files, network, its own cache) is up to it.
//! It may set how long Grove waits (`quotaMiddleware.timeoutMs`) and how long
//! Grove keeps each answer (`ttlSeconds` in the answer).

use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::agent_usage::{AgentUsage, ExtraInfo, UsageWindow};
use crate::storage::installed_agents::canonicalize_agent_id;

/// Backend method a quota middleware implements.
pub const METHOD: &str = "quota.fetch";
pub const PERMISSION: &str = "agent:quota";
pub const DEFAULT_TIMEOUT_MS: u64 = 3_000;
/// Longest a plugin may make a quota request wait.
pub const MAX_TIMEOUT_MS: u64 = 15_000;
/// Longest a plugin may ask Grove to keep one answer fresh.
pub const MAX_TTL_SECONDS: u64 = 24 * 60 * 60;

/// Which Agents a plugin's quota middleware answers for.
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

/// A usable `contributes.quotaMiddleware` declaration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Declaration {
    pub scope: Scope,
    pub timeout_ms: u64,
}

/// The declaration in a manifest, or `None` when it declares no usable quota
/// middleware (missing permission or backend, or a malformed declaration).
pub fn declaration(manifest: &Value) -> Option<Declaration> {
    let decl = manifest.get("contributes")?.get("quotaMiddleware")?;
    let timeout_ms = match decl.get("timeoutMs") {
        None | Some(Value::Null) => DEFAULT_TIMEOUT_MS,
        Some(value) => value.as_u64()?.clamp(1, MAX_TIMEOUT_MS),
    };
    Some(Declaration {
        scope: scope(manifest)?,
        timeout_ms,
    })
}

fn scope(manifest: &Value) -> Option<Scope> {
    agent_scope(manifest, "quotaMiddleware", PERMISSION)
}

/// The Agents an Agent-facing middleware (`contributes.<key>`) covers, or
/// `None` when the declaration is unusable: not an object, no backend, the
/// permission missing, or `agents` neither a list nor null.
pub(crate) fn agent_scope(manifest: &Value, key: &str, permission: &str) -> Option<Scope> {
    let contributes = manifest.get("contributes")?;
    let decl = contributes.get(key)?.as_object()?;
    contributes.get("backend")?;
    let permitted = manifest
        .get("permissions")
        .and_then(Value::as_array)
        .is_some_and(|perms| perms.iter().any(|p| p.as_str() == Some(permission)));
    if !permitted {
        return None;
    }
    match decl.get("agents") {
        None | Some(Value::Null) => Some(Scope::All),
        Some(Value::Array(items)) => {
            let ids: Vec<String> = items
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(canonicalize_agent_id)
                .collect();
            if ids.is_empty() || ids.iter().any(|id| id == "*") {
                Some(Scope::All)
            } else {
                Some(Scope::Agents(ids))
            }
        }
        _ => None,
    }
}

pub(crate) fn manifest_of(plugin: &crate::storage::plugins::Plugin) -> Option<Value> {
    std::fs::read_to_string(std::path::Path::new(&plugin.local_path).join("plugin.json"))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
}

/// Whether an installed plugin declares a quota middleware (any scope).
pub fn declared(plugin: &crate::storage::plugins::Plugin) -> bool {
    manifest_of(plugin).as_ref().and_then(declaration).is_some()
}

/// An active plugin whose quota middleware covers the requested Agent.
pub struct Candidate {
    pub plugin_id: String,
    pub timeout_ms: u64,
}

/// Active plugins whose quota middleware covers `agent` (canonical id), in
/// installation order.
pub fn candidates(agent: &str) -> Vec<Candidate> {
    super::approval::active_plugins()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|plugin| {
            let decl = manifest_of(&plugin).as_ref().and_then(declaration)?;
            decl.scope.covers(agent).then_some(Candidate {
                plugin_id: plugin.id,
                timeout_ms: decl.timeout_ms,
            })
        })
        .collect()
}

/// What happened when one plugin was asked.
pub enum Answer {
    /// The usage, and how long the plugin wants it kept fresh (`None`: Grove's default).
    Hit(AgentUsage, Option<Duration>),
    Miss,
    Failed(String),
}

/// Ask one plugin's backend for `agent`'s quota.
pub async fn ask(candidate: &Candidate, agent: &str, model: Option<&str>, force: bool) -> Answer {
    let response = super::backend::invoke_boxed(
        &candidate.plugin_id,
        None,
        METHOD,
        json!({ "agent": agent, "model": model, "force": force }),
        Some(candidate.timeout_ms),
    )
    .await;
    match response {
        Ok(value) => parse(agent, value),
        Err(error) => Answer::Failed(error.to_string()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireWindow {
    label: String,
    percentage_remaining: f32,
    #[serde(default)]
    resets_at: Option<String>,
    #[serde(default)]
    resets_in_seconds: Option<i64>,
    #[serde(default)]
    total_window_seconds: Option<i64>,
}

#[derive(Deserialize)]
struct WireExtra {
    label: String,
    value: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireUsage {
    #[serde(default)]
    plan: Option<String>,
    windows: Vec<WireWindow>,
    #[serde(default)]
    extras: Vec<WireExtra>,
    /// Overrides the badge's aggregate; defaults to the smallest window.
    #[serde(default)]
    percentage_remaining: Option<f32>,
    /// How long Grove keeps this answer fresh before asking again.
    #[serde(default)]
    ttl_seconds: Option<u64>,
}

fn parse(agent: &str, value: Value) -> Answer {
    if value.is_null() {
        return Answer::Miss;
    }
    let wire: WireUsage = match serde_json::from_value(value) {
        Ok(wire) => wire,
        Err(error) => return Answer::Failed(format!("invalid quota answer: {error}")),
    };
    if wire
        .windows
        .iter()
        .any(|w| !w.percentage_remaining.is_finite())
        || wire.percentage_remaining.is_some_and(|p| !p.is_finite())
    {
        return Answer::Failed("invalid quota answer: percentage is not a number".into());
    }
    let mut usage = AgentUsage::new(agent);
    usage.plan = wire.plan.filter(|plan| !plan.trim().is_empty());
    usage.windows = wire
        .windows
        .into_iter()
        .map(|w| UsageWindow {
            resets_in_seconds: w.resets_in_seconds.or_else(|| {
                w.resets_at
                    .as_deref()
                    .and_then(crate::agent_usage::iso_to_seconds_remaining)
            }),
            label: w.label,
            percentage_remaining: w.percentage_remaining,
            resets_at: w.resets_at,
            total_window_seconds: w.total_window_seconds,
        })
        .collect();
    usage.extras = wire
        .extras
        .into_iter()
        .map(|e| ExtraInfo {
            label: e.label,
            value: e.value,
        })
        .collect();
    let ttl = wire
        .ttl_seconds
        .map(|secs| Duration::from_secs(secs.min(MAX_TTL_SECONDS)));
    let aggregate = wire.percentage_remaining;
    let finalized = usage.finalize_with(|windows| {
        aggregate.unwrap_or_else(|| {
            windows
                .iter()
                .map(|w| w.percentage_remaining)
                .fold(f32::INFINITY, f32::min)
        })
    });
    match finalized {
        Some(usage) => Answer::Hit(usage, ttl),
        None => Answer::Failed("invalid quota answer: no windows".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(perms: &[&str], decl: Value) -> Value {
        json!({ "permissions": perms, "contributes": { "backend": {}, "quotaMiddleware": decl } })
    }

    #[test]
    fn declaration_reads_and_caps_timeout() {
        let decl = |value: Value| declaration(&manifest(&[PERMISSION], value));
        assert_eq!(decl(json!({})).unwrap().timeout_ms, DEFAULT_TIMEOUT_MS);
        assert_eq!(decl(json!({ "timeoutMs": 8000 })).unwrap().timeout_ms, 8000);
        assert_eq!(
            decl(json!({ "timeoutMs": 600000 })).unwrap().timeout_ms,
            MAX_TIMEOUT_MS
        );
        assert_eq!(decl(json!({ "timeoutMs": "slow" })), None);
    }

    #[test]
    fn scope_needs_permission_and_backend() {
        assert_eq!(scope(&manifest(&[], json!({}))), None);
        let no_backend =
            json!({ "permissions": [PERMISSION], "contributes": { "quotaMiddleware": {} } });
        assert_eq!(scope(&no_backend), None);
        assert_eq!(scope(&manifest(&[PERMISSION], json!({}))), Some(Scope::All));
        assert_eq!(
            scope(&manifest(&[PERMISSION], json!({ "agents": ["*"] }))),
            Some(Scope::All)
        );
        assert_eq!(
            scope(&manifest(&[PERMISSION], json!({ "agents": "traecli" }))),
            None
        );
    }

    #[test]
    fn scope_canonicalizes_agent_ids() {
        let scope = scope(&manifest(
            &[PERMISSION],
            json!({ "agents": ["traecli", "claude"] }),
        ))
        .unwrap();
        assert!(scope.covers("traecli"));
        assert!(scope.covers("claude-acp"));
        assert!(!scope.covers("codex-acp"));
    }

    #[test]
    fn parse_hit_miss_and_invalid() {
        assert!(matches!(parse("traecli", Value::Null), Answer::Miss));
        assert!(matches!(
            parse("traecli", json!({ "windows": [] })),
            Answer::Failed(_)
        ));
        assert!(matches!(
            parse("traecli", json!({ "plan": 1 })),
            Answer::Failed(_)
        ));
        let Answer::Hit(usage, ttl) = parse(
            "traecli",
            json!({
                "plan": "Pro",
                "ttlSeconds": 300,
                "windows": [
                    { "label": "5h", "percentageRemaining": 80.4, "totalWindowSeconds": 18000 },
                    { "label": "7d", "percentageRemaining": 120 }
                ],
                "extras": [{ "label": "Account", "value": "me" }]
            }),
        ) else {
            panic!("expected a hit");
        };
        assert_eq!(usage.agent, "traecli");
        assert_eq!(usage.plan.as_deref(), Some("Pro"));
        assert_eq!(usage.windows[0].percentage_remaining, 80.0);
        assert_eq!(usage.windows[1].percentage_remaining, 100.0);
        assert_eq!(usage.percentage_remaining, 80.0);
        assert_eq!(usage.extras.len(), 1);
        assert_eq!(ttl, Some(Duration::from_secs(300)));
    }

    #[test]
    fn parse_honors_aggregate_override() {
        let Answer::Hit(usage, ttl) = parse(
            "traecli",
            json!({
                "windows": [
                    { "label": "5h", "percentageRemaining": 90 },
                    { "label": "7d", "percentageRemaining": 10 }
                ],
                "percentageRemaining": 90
            }),
        ) else {
            panic!("expected a hit");
        };
        assert_eq!(usage.percentage_remaining, 90.0);
        assert_eq!(ttl, None);
    }
}
