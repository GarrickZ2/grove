//! Presets a plugin adds: a base Agent with settings and a system prompt.
//!
//! `contributes.presets` lists them. While the plugin is active they join
//! the user's presets wherever Grove reads them (`custom_agent::list` and
//! `get`), read-only: they cannot be changed, hidden or deleted, only
//! duplicated into a preset of the user's own. Their ids are
//! `ca-plugin-<plugin name>-<id>`, so chats that use one keep finding it
//! across plugin updates. A plugin name without ASCII letters or digits is
//! written as a hash of it, and a preset whose id another plugin's preset
//! already has gets a hash of its plugin's id added, instead of being
//! dropped.

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::{json, Value};

use crate::platform::CanonicalPath;
use crate::storage::custom_agent::CustomAgent;

/// Prefix of every plugin preset id.
pub const ID_PREFIX: &str = "ca-plugin-";
/// Largest system prompt file read from a plugin folder.
const MAX_PROMPT_BYTES: u64 = 256 * 1024;

/// A preset a plugin adds, with the plugin it came from.
#[derive(Debug, Clone)]
pub struct Contributed {
    pub plugin_id: String,
    pub plugin_name: String,
    pub preset: CustomAgent,
}

fn slug(text: &str) -> String {
    let mut out = String::new();
    for c in text.trim().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').to_string()
}

/// A short, stable hash of `text`, for ids a name can't give.
fn short_hash(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes())
        .iter()
        .take(4)
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The id Grove gives preset `id` of plugin `plugin_name`:
/// `ca-plugin-<plugin name>-<id>`. A name with no ASCII letters or digits
/// (e.g. one in Chinese) is written as `h` and a hash of it, so it still
/// tells plugins apart. Two plugins whose names and ids join the same way
/// are told apart in `contributed`.
pub fn preset_id(plugin_name: &str, id: &str) -> String {
    let mut name = slug(plugin_name);
    if name.is_empty() {
        name = format!("h{}", short_hash(plugin_name.trim()));
    }
    format!("{ID_PREFIX}{name}-{id}")
}

/// The id of a preset whose usual id another plugin's preset already has:
/// the usual id with a hash of its plugin's id, which stays the same for as
/// long as the plugin is installed.
fn disambiguated_id(id: &str, plugin_id: &str) -> String {
    format!("{id}-{}", short_hash(plugin_id))
}

/// Whether `id` names a plugin's preset.
pub fn is_plugin_preset(id: &str) -> bool {
    id.starts_with(ID_PREFIX)
}

fn valid_id(id: &str) -> bool {
    let mut chars = id.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && id.len() <= 64
}

fn read_prompt_file(file: &str, dir: &Path) -> Result<String, String> {
    let relative = Path::new(file);
    if relative.is_absolute()
        || relative
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return Err(format!(
            "has systemPromptFile {file:?}; name a file inside the plugin folder"
        ));
    }
    let path = dir
        .join(relative)
        .canonical()
        .map_err(|_| format!("has systemPromptFile {file}, which is not in the plugin folder"))?;
    let root = dir.canonical().map_err(|e| e.to_string())?;
    if !path.starts_with(&root) || !path.is_file() {
        return Err(format!(
            "has systemPromptFile {file}, which is not a file in the plugin folder"
        ));
    }
    if std::fs::metadata(&path).map_err(|e| e.to_string())?.len() > MAX_PROMPT_BYTES {
        return Err(format!("has systemPromptFile {file}, larger than 256 KB"));
    }
    std::fs::read_to_string(&path)
        .map_err(|_| format!("has systemPromptFile {file}, which is not UTF-8 text"))
}

/// Parse one `contributes.presets` entry for plugin `plugin_name`, or say
/// what is wrong with it.
pub fn parse(item: &Value, dir: &Path, plugin_name: &str) -> Result<CustomAgent, String> {
    let object = item.as_object().ok_or("is not an object")?;
    let text = |key: &str| -> Result<Option<String>, String> {
        match object.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(s)) => Ok(Some(s.trim().to_string()).filter(|s| !s.is_empty())),
            Some(_) => Err(format!("has a {key} that is not a string")),
        }
    };
    let id = text("id")?.unwrap_or_default();
    if !valid_id(&id) {
        return Err(format!(
            "has id {id:?}; use letters, digits, '-', '_' and '.' (64 at most)"
        ));
    }
    let name = text("name")?.ok_or("has no name")?;
    let base_agent = crate::storage::installed_agents::canonicalize_agent_id(
        &text("baseAgent")?.ok_or("has no baseAgent")?,
    );
    let system_prompt = match (text("systemPrompt")?, text("systemPromptFile")?) {
        (Some(_), Some(_)) => return Err("has both systemPrompt and systemPromptFile".into()),
        (Some(prompt), None) => prompt,
        (None, Some(file)) => read_prompt_file(&file, dir)?,
        (None, None) => String::new(),
    };
    let agent_config = match object.get("config") {
        None | Some(Value::Null) => crate::agent_config::AgentConfigSelection::default(),
        Some(Value::Object(values)) => {
            let mut parsed = BTreeMap::new();
            for (key, value) in values {
                let value = match value {
                    Value::String(s) => crate::acp::ConfigOptionValue::Select(s.clone()),
                    Value::Bool(b) => crate::acp::ConfigOptionValue::Boolean(*b),
                    _ => return Err(format!("has config.{key} that is not a string or boolean")),
                };
                parsed.insert(key.clone(), value);
            }
            crate::agent_config::AgentConfigSelection::ConfigOptions {
                agent_id: Some(base_agent.clone()),
                values: parsed,
            }
        }
        Some(_) => return Err("has a config that is not an object".into()),
    };
    let epoch = chrono::DateTime::<chrono::Utc>::UNIX_EPOCH;
    Ok(CustomAgent {
        id: preset_id(plugin_name, &id),
        name,
        base_agent,
        agent_config,
        model: text("model")?,
        mode: text("mode")?,
        effort: text("effort")?,
        duty: text("description")?,
        system_prompt,
        hidden: false,
        args_override: Vec::new(),
        env_override: Default::default(),
        acp_protocol_version: None,
        created_at: epoch,
        updated_at: epoch,
    })
}

fn items(manifest: &Value) -> Option<&Value> {
    manifest.get("contributes")?.get("presets")
}

fn plugin_name(manifest: &Value) -> &str {
    manifest
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

/// What is wrong with `contributes.presets`, for the install check.
pub fn manifest_problem(manifest: &Value, dir: &Path) -> Option<String> {
    let value = items(manifest)?;
    let Some(items) = value.as_array() else {
        return Some("contributes.presets must be an array".into());
    };
    let mut seen = std::collections::HashSet::new();
    for (index, item) in items.iter().enumerate() {
        match parse(item, dir, plugin_name(manifest)) {
            Ok(preset) if !seen.insert(preset.id.clone()) => {
                return Some(format!("contributes.presets[{index}] repeats an id"))
            }
            Ok(_) => {}
            Err(problem) => return Some(format!("contributes.presets[{index}] {problem}")),
        }
    }
    None
}

/// The usable entries of a manifest; bad and repeated ones are skipped.
/// `name` is the plugin's registered name.
pub fn declared(manifest: &Value, dir: &Path, name: &str) -> Vec<CustomAgent> {
    let Some(items) = items(manifest).and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out: Vec<CustomAgent> = Vec::new();
    for item in items {
        if let Ok(preset) = parse(item, dir, name) {
            if !out.iter().any(|p| p.id == preset.id) {
                out.push(preset);
            }
        }
    }
    out
}

/// What the review shows for each preset, the full system prompt included.
pub fn review(manifest: &Value, dir: &Path) -> Vec<Value> {
    declared(manifest, dir, plugin_name(manifest))
        .into_iter()
        .map(|p| {
            let config = match &p.agent_config {
                crate::agent_config::AgentConfigSelection::ConfigOptions { values, .. } => {
                    json!(values)
                }
                _ => json!({}),
            };
            json!({
                "name": p.name, "base_agent": p.base_agent, "model": p.model,
                "mode": p.mode, "effort": p.effort, "config": config,
                "system_prompt": p.system_prompt,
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

/// Presets the active plugins add, in installation order.
pub fn contributed() -> Vec<Contributed> {
    if let Some((at, items)) = RECENT.lock().unwrap().as_ref() {
        if at.elapsed() < REUSE_FOR {
            return items.clone();
        }
    }
    let mut items: Vec<Contributed> = Vec::new();
    for plugin in super::approval::active_plugins().unwrap_or_default() {
        let Some(manifest) = super::agents::manifest_of(&plugin) else {
            continue;
        };
        for mut preset in declared(&manifest, Path::new(&plugin.local_path), &plugin.name) {
            if let Some(other) = items.iter().find(|c| c.preset.id == preset.id) {
                let id = disambiguated_id(&preset.id, &plugin.id);
                eprintln!(
                    "[plugins] presets of {} and {} would both be {}; {}'s is {id}",
                    other.plugin_name, plugin.name, preset.id, plugin.name
                );
                if items.iter().any(|c| c.preset.id == id) {
                    continue;
                }
                preset.id = id;
            }
            preset.created_at = plugin.created_at;
            preset.updated_at = plugin.updated_at;
            items.push(Contributed {
                plugin_id: plugin.id.clone(),
                plugin_name: plugin.name.clone(),
                preset,
            });
        }
    }
    *RECENT.lock().unwrap() = Some((std::time::Instant::now(), items.clone()));
    items
}

/// The active plugin preset with this id.
pub fn find(id: &str) -> Option<Contributed> {
    if !is_plugin_preset(id) {
        return None;
    }
    contributed().into_iter().find(|c| c.preset.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entries_become_read_only_presets() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("prompts")).unwrap();
        std::fs::write(dir.path().join("prompts/qa.md"), "You review code.").unwrap();
        let preset = parse(
            &json!({ "id": "qa", "name": "QA Reviewer", "baseAgent": "claude",
                     "description": "Reviews diffs", "systemPromptFile": "prompts/qa.md",
                     "model": "opus", "config": { "effort": "high", "thinking": true } }),
            dir.path(),
            "Ferry Agents",
        )
        .unwrap();
        assert_eq!(preset.id, "ca-plugin-ferry-agents-qa");
        assert!(is_plugin_preset(&preset.id));
        assert_eq!(preset.base_agent, "claude-acp");
        assert_eq!(preset.system_prompt, "You review code.");
        assert_eq!(preset.duty.as_deref(), Some("Reviews diffs"));
        assert_eq!(preset.model.as_deref(), Some("opus"));
        match preset.agent_config {
            crate::agent_config::AgentConfigSelection::ConfigOptions { agent_id, values } => {
                assert_eq!(agent_id.as_deref(), Some("claude-acp"));
                assert_eq!(values.len(), 2);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn ids_tell_plugins_apart() {
        assert_eq!(preset_id("Ferry Agents", "qa"), "ca-plugin-ferry-agents-qa");
        let chinese = preset_id("代码助手", "qa");
        let japanese = preset_id("コード", "qa");
        assert!(chinese.starts_with("ca-plugin-h"), "{chinese}");
        assert_ne!(chinese, japanese);
        assert_ne!(chinese, "ca-plugin--qa");
        assert_eq!(chinese, preset_id("代码助手", "qa"), "stable");
        // `a-b` + `c` and `a` + `b-c` join the same way; the later plugin's
        // preset is told apart by its plugin id, not dropped.
        assert_eq!(preset_id("a-b", "c"), preset_id("a", "b-c"));
        let other = disambiguated_id(&preset_id("a", "b-c"), "plugin-2");
        assert_ne!(other, preset_id("a-b", "c"));
        assert_eq!(other, disambiguated_id(&preset_id("a", "b-c"), "plugin-2"));
        assert!(is_plugin_preset(&other));
    }

    #[tokio::test]
    async fn colliding_presets_are_both_kept() {
        use crate::storage::plugins;
        let _lock = crate::storage::database::test_lock().lock().await;
        let _store = crate::storage::buddies::test_support::Store::new();
        let mut dirs = Vec::new();
        for (name, id) in [("a-b", "c"), ("a", "b-c")] {
            let dir = tempfile::tempdir().unwrap();
            let manifest = json!({ "name": name, "version": "1.0.0", "contributes": {
                "presets": [{ "id": id, "name": format!("{name} {id}"), "baseAgent": "claude-acp" }] } });
            std::fs::write(dir.path().join("plugin.json"), manifest.to_string()).unwrap();
            let path = dir.path().canonicalize().unwrap().display().to_string();
            let plugin = plugins::upsert(
                &plugins::new_id(),
                name,
                "1.0.0",
                "local",
                &path,
                None,
                None,
            )
            .unwrap();
            let digest = super::super::approval::current_digest(&plugin);
            plugins::set_approved_digest(&plugin.id, digest.as_deref()).unwrap();
            dirs.push(dir);
        }
        forget();
        let presets = contributed();
        forget();
        let ids: Vec<_> = presets.iter().map(|c| c.preset.id.clone()).collect();
        assert_eq!(presets.len(), 2, "{ids:?}");
        assert_ne!(ids[0], ids[1]);
        assert!(ids.contains(&"ca-plugin-a-b-c".to_string()));
        for id in &ids {
            assert!(find(id).is_some());
        }
    }

    #[test]
    fn bad_entries_say_why() {
        let dir = tempfile::tempdir().unwrap();
        let problem = |item: Value| parse(&item, dir.path(), "p").unwrap_err();
        assert!(problem(json!({ "id": "a", "name": "A" })).contains("baseAgent"));
        assert!(problem(json!({ "id": "a b", "name": "A", "baseAgent": "x" })).contains("id"));
        assert!(problem(json!({ "id": "a", "name": "A", "baseAgent": "x",
            "systemPrompt": "x", "systemPromptFile": "y" }))
        .contains("both"));
        assert!(problem(json!({ "id": "a", "name": "A", "baseAgent": "x",
            "systemPromptFile": "../secret" }))
        .contains("inside the plugin folder"));
        assert!(problem(json!({ "id": "a", "name": "A", "baseAgent": "x",
            "config": { "n": 1 } }))
        .contains("config.n"));
        let manifest = json!({ "name": "p", "contributes": { "presets": [
            { "id": "a", "name": "A", "baseAgent": "x" },
            { "id": "a", "name": "B", "baseAgent": "x" }
        ] } });
        assert!(manifest_problem(&manifest, dir.path())
            .unwrap()
            .contains("repeats"));
    }
}
