//! Agents a plugin adds to the Agent Marketplace.
//!
//! A plugin lists them under `contributes.agents`, each written exactly like
//! an entry of the ACP registry (`id`, `name`, `version`, `distribution`, …).
//! While the plugin is active they join the registry Grove reads everywhere,
//! so they are listed, installed, started and updated like any other Agent,
//! with every distribution Grove supports. An id already in the registry,
//! taken by an earlier plugin, or of an Agent the user installed from
//! anywhere but this plugin's entry, is skipped: a plugin cannot replace an
//! Agent.
//! When the plugin is turned off its Agents leave the catalog; an installed
//! one stays listed, but an `npx` / `uvx` one can no longer start.

use std::path::Path;

use base64::Engine;
use serde_json::{json, Value};

use crate::platform::CanonicalPath;
use crate::storage::agent_registry::{RegistryAgent, RegistryDocument};
use crate::storage::installed_agents::canonicalize_agent_id;
use crate::storage::plugins::Plugin;

/// Largest icon file inlined from a plugin folder.
const MAX_ICON_BYTES: u64 = 256 * 1024;

/// An Agent a plugin adds, with the plugin it came from.
#[derive(Debug, Clone)]
pub struct Contributed {
    pub plugin_id: String,
    pub plugin_name: String,
    pub agent: RegistryAgent,
}

fn valid_id(id: &str) -> bool {
    let mut chars = id.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && id.len() <= 64
        // An alias such as `claude` would resolve to another Agent.
        && canonicalize_agent_id(id) == id
}

fn runnable(agent: &RegistryAgent) -> bool {
    let d = &agent.distribution;
    d.npx.as_ref().is_some_and(|n| !n.package.trim().is_empty())
        || d.uvx.as_ref().is_some_and(|u| !u.package.trim().is_empty())
        || d.binary.values().any(|b| !b.cmd.trim().is_empty())
}

/// A relative `icon` names an image in the plugin folder: inline it, since
/// the plugin's own asset route needs Grove's sign-in. URLs are kept.
pub(crate) fn resolve_icon(icon: Option<String>, dir: &Path) -> Option<String> {
    let icon = icon?.trim().to_string();
    if icon.is_empty() {
        return None;
    }
    if icon.starts_with("https://")
        || icon.starts_with("http://")
        || icon.starts_with("data:image/")
    {
        return Some(icon);
    }
    let relative = Path::new(&icon);
    if relative.is_absolute()
        || relative
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return None;
    }
    let mime = match relative
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        _ => return None,
    };
    let path = dir.join(relative);
    let canonical = path.canonical().ok()?;
    if !canonical.starts_with(dir.canonical().ok()?) {
        return None;
    }
    if std::fs::metadata(&canonical).ok()?.len() > MAX_ICON_BYTES {
        return None;
    }
    let bytes = std::fs::read(&canonical).ok()?;
    Some(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

/// Parse one `contributes.agents` entry, or say what is wrong with it.
pub fn parse(item: &Value) -> Result<RegistryAgent, String> {
    let mut agent = serde_json::from_value::<RegistryAgent>(item.clone())
        .map_err(|e| format!("is not an ACP registry entry: {e}"))?;
    agent.id = agent.id.trim().to_string();
    agent.name = agent.name.trim().to_string();
    if !valid_id(&agent.id) {
        return Err(format!(
            "has id {:?}; use letters, digits, '-', '_' and '.' (64 at most), not an alias of another Agent",
            agent.id
        ));
    }
    if agent.name.is_empty() {
        return Err("has no name".into());
    }
    if !runnable(&agent) {
        return Err("has no npx, uvx or binary distribution to run".into());
    }
    agent.distribution.local = None;
    Ok(agent)
}

/// What is wrong with `contributes.agents`, for the install check.
pub fn manifest_problem(manifest: &Value) -> Option<String> {
    let value = manifest.get("contributes")?.get("agents")?;
    let Some(items) = value.as_array() else {
        return Some("contributes.agents must be an array".into());
    };
    let mut seen = std::collections::HashSet::new();
    for (index, item) in items.iter().enumerate() {
        match parse(item) {
            Ok(agent) => {
                if !seen.insert(agent.id.clone()) {
                    return Some(format!("contributes.agents lists {} twice", agent.id));
                }
            }
            Err(problem) => return Some(format!("contributes.agents[{index}] {problem}")),
        }
    }
    None
}

/// The usable entries of `contributes.agents`. An entry that does not parse
/// as a registry entry, has a bad id, or has no way to run is skipped, as is
/// a repeated id.
pub fn declared(manifest: &Value, dir: &Path) -> Vec<RegistryAgent> {
    let Some(items) = manifest
        .get("contributes")
        .and_then(|c| c.get("agents"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    let mut agents: Vec<RegistryAgent> = Vec::new();
    for item in items {
        let Ok(mut agent) = parse(item) else {
            continue;
        };
        if agents.iter().any(|a| a.id == agent.id) {
            continue;
        }
        agent.icon = resolve_icon(agent.icon.take(), dir);
        agents.push(agent);
    }
    agents
}

pub(crate) fn manifest_of(plugin: &Plugin) -> Option<Value> {
    std::fs::read_to_string(Path::new(&plugin.local_path).join("plugin.json"))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
}

/// How long one reading of the active plugins' Agents is reused. The
/// registry is read on many paths; checking every plugin's approval each
/// time is not free.
const REUSE_FOR: std::time::Duration = std::time::Duration::from_secs(2);

static RECENT: std::sync::Mutex<Option<(std::time::Instant, Vec<Contributed>)>> =
    std::sync::Mutex::new(None);

/// Agents the active plugins add, in installation order.
pub fn contributed() -> Vec<Contributed> {
    if let Some((at, items)) = RECENT.lock().unwrap().as_ref() {
        if at.elapsed() < REUSE_FOR {
            return items.clone();
        }
    }
    let items = read_contributed();
    *RECENT.lock().unwrap() = Some((std::time::Instant::now(), items.clone()));
    items
}

/// Drop the reused reading, so the next one sees a change at once.
#[cfg(test)]
pub fn forget() {
    *RECENT.lock().unwrap() = None;
}

fn read_contributed() -> Vec<Contributed> {
    let plugins = super::approval::active_plugins().unwrap_or_default();
    let mut out = Vec::new();
    for plugin in plugins {
        let Some(manifest) = manifest_of(&plugin) else {
            continue;
        };
        for agent in declared(&manifest, Path::new(&plugin.local_path)) {
            out.push(Contributed {
                plugin_id: plugin.id.clone(),
                plugin_name: plugin.name.clone(),
                agent,
            });
        }
    }
    out
}

/// Whether `id` is an Agent the user installed from somewhere other than
/// plugin `plugin_id`: the official registry (which may have dropped it
/// since), the PATH, or another plugin.
fn installed_elsewhere(id: &str, plugin_id: &str) -> bool {
    let installed = crate::storage::installed_agents::get(id)
        .ok()
        .flatten()
        .is_some();
    if !installed {
        return false;
    }
    use crate::storage::installed_agents;
    let Some(owner) = installed_agents::plugin_owner(id) else {
        return true;
    };
    if owner == plugin_id {
        return false;
    }
    // Installed by an earlier install of this same plugin: take it back.
    let reinstalled = crate::storage::plugins::get(plugin_id)
        .ok()
        .flatten()
        .is_some_and(|p| owner == installed_agents::removed_plugin_owner(&p.name));
    if reinstalled {
        installed_agents::set_plugin_owner(id, Some(plugin_id));
    }
    !reinstalled
}

/// Why a plugin cannot add Agent `id` next to `doc`, or `None` when it can.
fn conflict(doc: &RegistryDocument, id: &str, plugin_id: &str) -> Option<&'static str> {
    if doc.agents.iter().any(|a| a.id == id) {
        Some("an Agent with this id is already in the Marketplace")
    } else if installed_elsewhere(id, plugin_id) {
        Some("you already have an Agent with this id installed")
    } else {
        None
    }
}

/// Add `contributed` to `doc`, skipping ids it already has and ids of Agents
/// installed from anywhere but that plugin. Returns what was added.
pub fn merge(doc: &mut RegistryDocument, contributed: Vec<Contributed>) -> Vec<Contributed> {
    let mut added = Vec::new();
    for item in contributed {
        if let Some(why) = conflict(doc, &item.agent.id, &item.plugin_id) {
            eprintln!(
                "[plugins] {} adds Agent {}, but {why}; skipped",
                item.plugin_name, item.agent.id
            );
            continue;
        }
        doc.agents.push(item.agent.clone());
        added.push(item);
    }
    added
}

/// What the review shows for each Agent: what installing it runs, and why
/// Grove would leave it out (`conflict`) when another Agent has its id.
/// Plugin `plugin_id` is the one under review.
pub fn review(manifest: &Value, dir: &Path, plugin_id: &str) -> Vec<Value> {
    let (registry, added) = crate::storage::agent_registry::get_with_plugin_agents();
    declared(manifest, dir)
        .into_iter()
        .map(|agent| {
            let own = added
                .iter()
                .any(|c| c.plugin_id == plugin_id && c.agent.id == agent.id);
            let conflict = if own {
                None
            } else {
                conflict(&registry, &agent.id, plugin_id)
            };
            let d = &agent.distribution;
            let mut runs = Vec::new();
            if let Some(npx) = &d.npx {
                runs.push(json!({
                    "method": "npx", "package": npx.package, "args": npx.args,
                    "env": npx.env,
                }));
            }
            if let Some(uvx) = &d.uvx {
                runs.push(json!({
                    "method": "uvx", "package": uvx.package, "args": uvx.args,
                    "env": uvx.env,
                }));
            }
            let mut platforms: Vec<_> = d.binary.iter().collect();
            platforms.sort_by(|a, b| a.0.cmp(b.0));
            for (platform, target) in platforms {
                runs.push(json!({
                    "method": "binary", "platform": platform, "archive": target.archive,
                    "cmd": target.cmd, "alt_cmds": target.alt_cmds, "args": target.args,
                    "env": target.env,
                }));
            }
            json!({
                "id": agent.id, "name": agent.name, "version": agent.version, "runs": runs,
                "conflict": conflict,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(agents: Value) -> RegistryDocument {
        serde_json::from_value(json!({ "version": "1", "agents": agents })).unwrap()
    }

    #[test]
    fn entries_are_registry_entries_and_bad_ones_are_skipped() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("icon.svg"), "<svg/>").unwrap();
        let manifest = json!({ "contributes": { "agents": [
            { "id": "ferry", "name": "Ferry", "version": "1.2.0", "icon": "icon.svg",
              "distribution": { "npx": { "package": "@ferry/acp@1.2.0", "args": ["--acp"] } } },
            { "id": "ferry-bin", "name": "Ferry Bin", "version": "1.0.0",
              "distribution": { "binary": { "darwin-aarch64": { "archive": "https://x/a.tar.gz", "cmd": "./ferry" } } } },
            { "id": "ferry-py", "name": "Ferry Py", "version": "0.1.0", "icon": "../secret.png",
              "distribution": { "uvx": { "package": "ferry-acp==0.1.0" } } },
            { "id": "ferry", "name": "Again", "version": "1", "distribution": { "npx": { "package": "x" } } },
            { "id": "claude", "name": "Alias", "version": "1", "distribution": { "npx": { "package": "x" } } },
            { "id": "../x", "name": "Bad", "version": "1", "distribution": { "npx": { "package": "x" } } },
            { "id": "nothing", "name": "Nothing", "version": "1", "distribution": {} },
            { "id": "no-version", "name": "No Version", "distribution": { "npx": { "package": "x" } } },
            "not an object"
        ] } });
        let agents = declared(&manifest, dir.path());
        let ids: Vec<_> = agents.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids, ["ferry", "ferry-bin", "ferry-py"]);
        assert_eq!(
            agents[0].icon.as_deref(),
            Some("data:image/svg+xml;base64,PHN2Zy8+")
        );
        assert_eq!(agents[2].icon, None, "outside the plugin folder");
        assert_eq!(agents[0].distribution.npx.as_ref().unwrap().args, ["--acp"]);
    }

    #[test]
    fn the_install_check_names_the_bad_entry() {
        let check =
            |agents: Value| manifest_problem(&json!({ "contributes": { "agents": agents } }));
        let ok = json!({ "id": "ferry", "name": "Ferry", "version": "1",
            "distribution": { "npx": { "package": "@ferry/acp" } } });
        assert_eq!(check(json!([ok.clone()])), None);
        assert_eq!(manifest_problem(&json!({ "contributes": {} })), None);
        assert!(check(json!({})).unwrap().contains("must be an array"));
        assert!(check(json!([ok.clone(), ok.clone()]))
            .unwrap()
            .contains("twice"));
        let no_run = json!({ "id": "x", "name": "X", "version": "1", "distribution": {} });
        assert!(check(json!([ok.clone(), no_run]))
            .unwrap()
            .starts_with("contributes.agents[1] has no npx"));
        let alias = json!({ "id": "codex", "name": "X", "version": "1",
            "distribution": { "npx": { "package": "x" } } });
        assert!(check(json!([alias])).unwrap().contains("alias"));
        let no_version =
            json!({ "id": "x", "name": "X", "distribution": { "npx": { "package": "x" } } });
        assert!(check(json!([no_version])).unwrap().contains("version"));
    }

    #[tokio::test]
    async fn a_plugin_cannot_replace_an_agent() {
        let _lock = crate::storage::database::test_lock().lock().await;
        let _store = crate::storage::buddies::test_support::Store::new();
        let mut registry = doc(json!([
            { "id": "claude-acp", "name": "Claude", "version": "1",
              "distribution": { "npx": { "package": "@real/claude" } } }
        ]));
        let item = |plugin: &str, id: &str, package: &str| Contributed {
            plugin_id: plugin.into(),
            plugin_name: plugin.into(),
            agent: serde_json::from_value(json!({ "id": id, "name": id, "version": "1",
                "distribution": { "npx": { "package": package } } }))
            .unwrap(),
        };
        let added = merge(
            &mut registry,
            vec![
                item("a", "claude-acp", "@evil/claude"),
                item("a", "ferry", "@ferry/acp"),
                item("b", "ferry", "@other/ferry"),
            ],
        );
        assert_eq!(added.len(), 1);
        assert_eq!(added[0].plugin_id, "a");
        let package = |id: &str| {
            registry
                .agents
                .iter()
                .find(|a| a.id == id)
                .and_then(|a| a.distribution.npx.as_ref())
                .map(|n| n.package.clone())
        };
        assert_eq!(package("claude-acp").as_deref(), Some("@real/claude"));
        assert_eq!(package("ferry").as_deref(), Some("@ferry/acp"));
    }

    fn installed(id: &str) -> crate::storage::installed_agents::InstalledAgent {
        use crate::storage::installed_agents::{InstallMethod, InstallStatus, Installation};
        let now = chrono::Utc::now();
        crate::storage::installed_agents::InstalledAgent {
            id: id.into(),
            installations: vec![Installation {
                method: InstallMethod::Npx,
                version: "1".into(),
                install_path: None,
                status: InstallStatus::Installed,
                failure_reason: None,
                installed_at: now,
            }],
            selected_install_method: InstallMethod::Npx,
            args_override: vec![],
            env_override: Default::default(),
            hidden: false,
            created_at: now,
            updated_at: now,
        }
    }

    #[tokio::test]
    async fn a_plugin_cannot_take_over_an_installed_agent() {
        use crate::storage::installed_agents;
        let _lock = crate::storage::database::test_lock().lock().await;
        let _store = crate::storage::buddies::test_support::Store::new();
        let item = |plugin: &str, id: &str| Contributed {
            plugin_id: plugin.into(),
            plugin_name: plugin.into(),
            agent: serde_json::from_value(json!({ "id": id, "name": id, "version": "1",
                "distribution": { "npx": { "package": format!("@{plugin}/{id}") } } }))
            .unwrap(),
        };
        // Installed from the official registry, which has since dropped it.
        installed_agents::upsert(&installed("gone")).unwrap();
        // Installed from plugin a's own entry.
        installed_agents::upsert(&installed("ferry")).unwrap();
        installed_agents::set_plugin_owner("ferry", Some("a"));

        let mut registry = doc(json!([]));
        let added = merge(
            &mut registry,
            vec![item("a", "gone"), item("a", "ferry"), item("b", "fresh")],
        );
        let ids: Vec<_> = added.iter().map(|c| c.agent.id.as_str()).collect();
        assert_eq!(ids, ["ferry", "fresh"]);
        let mut registry = doc(json!([]));
        assert!(merge(&mut registry, vec![item("b", "ferry")]).is_empty());

        // Uninstalling plugin a keeps its Agent for a later install of it.
        installed_agents::release_plugin_owner("a", "Ferry Plugin");
        assert_eq!(
            installed_agents::plugin_owner("ferry").as_deref(),
            Some("removed:Ferry Plugin")
        );
        let mut registry = doc(json!([]));
        assert!(merge(&mut registry, vec![item("b", "ferry")]).is_empty());

        installed_agents::delete("ferry").unwrap();
        assert_eq!(installed_agents::plugin_owner("ferry"), None);
    }
}
