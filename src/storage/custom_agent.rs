//! Custom Agent (Persona) DAO
//!
//! 表：custom_agent。每行是一条用户在 base agent 之上定制的 persona
//! （Engineer / QA Reviewer 等），保存基于 Agent capability snapshot 选择的
//! runtime configuration，以及启动时注入的 system prompt。
//!
//! 注意：这里的 `CustomAgent` 与 `storage::config::CustomAgentServer` 是两个
//! 不同的概念——后者是底层 ACP server 的命令/URL 配置（仍在 TOML 里），前者
//! 是基于该 server 的"身份"配置（在 SQLite 里）。

use chrono::{DateTime, Utc};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use std::collections::HashMap;

use crate::error::Result;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomAgent {
    pub id: String,
    pub name: String,
    pub base_agent: String,
    #[serde(default)]
    pub agent_config: crate::agent_config::AgentConfigSelection,
    // Legacy free-text preferences. New clients persist `agent_config`; these
    // remain readable so existing personas keep their pre-migration behavior.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duty: Option<String>,
    #[serde(default)]
    pub system_prompt: String,
    /// Left out of agent menus and spawn lists; still listed in Settings.
    #[serde(default)]
    pub hidden: bool,
    /// Launch arguments added after the base Agent's own (its installed
    /// `args_override` included).
    #[serde(default)]
    pub args_override: Vec<String>,
    /// Launch environment laid over the base Agent's.
    #[serde(default)]
    pub env_override: HashMap<String, String>,
    /// ACP protocol to speak; `None` follows the base Agent.
    #[serde(default)]
    pub acp_protocol_version: Option<u8>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CustomAgentInput {
    pub name: String,
    pub base_agent: String,
    #[serde(default)]
    pub agent_config: crate::agent_config::AgentConfigSelection,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub duty: Option<String>,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default)]
    pub args_override: Vec<String>,
    #[serde(default)]
    pub env_override: HashMap<String, String>,
    #[serde(default)]
    pub acp_protocol_version: Option<u8>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CustomAgentPatch {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub base_agent: Option<String>,
    #[serde(default)]
    pub agent_config: Option<crate::agent_config::AgentConfigSelection>,
    #[serde(default)]
    pub model: Option<Option<String>>,
    #[serde(default)]
    pub mode: Option<Option<String>>,
    #[serde(default)]
    pub effort: Option<Option<String>>,
    #[serde(default)]
    pub duty: Option<Option<String>>,
    #[serde(default)]
    pub system_prompt: Option<String>,
    #[serde(default)]
    pub hidden: Option<bool>,
    #[serde(default)]
    pub args_override: Option<Vec<String>>,
    #[serde(default)]
    pub env_override: Option<HashMap<String, String>>,
    /// `Some(None)` (JSON `null`) goes back to following the base Agent.
    #[serde(default, deserialize_with = "double_option")]
    pub acp_protocol_version: Option<Option<u8>>,
}

/// Tells an absent field (`None`) from an explicit `null` (`Some(None)`).
fn double_option<'de, D, T>(deserializer: D) -> std::result::Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

fn parse_dt(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

fn row_to_agent(row: &rusqlite::Row<'_>) -> rusqlite::Result<CustomAgent> {
    let agent_config_json: String = row.get(3)?;
    let created_at_s: String = row.get(9)?;
    let updated_at_s: String = row.get(10)?;
    Ok(CustomAgent {
        id: row.get(0)?,
        name: row.get(1)?,
        base_agent: row.get(2)?,
        agent_config: serde_json::from_str(&agent_config_json).unwrap_or_default(),
        model: row.get(4)?,
        mode: row.get(5)?,
        effort: row.get(6)?,
        duty: row.get(7)?,
        system_prompt: row.get(8)?,
        hidden: row.get::<_, i64>(11)? != 0,
        args_override: row
            .get::<_, String>(12)
            .ok()
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default(),
        env_override: row
            .get::<_, String>(13)
            .ok()
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default(),
        acp_protocol_version: row
            .get::<_, Option<i64>>(14)?
            .and_then(|v| u8::try_from(v).ok())
            .filter(|v| matches!(v, 1 | 2)),
        created_at: parse_dt(&created_at_s),
        updated_at: parse_dt(&updated_at_s),
    })
}

const SELECT_COLS: &str =
    "id, name, base_agent, agent_config_json, model, mode, effort, duty, system_prompt, created_at, updated_at, hidden, args_override_json, env_override_json, acp_protocol_version";

/// 列出所有 custom agent（按 created_at 升序）。Buddy persona 属于 Buddy 本身，
/// 不作为可选的 custom agent 出现（Agent 选择器、Agent Graph 可派生列表等）。
pub fn list() -> Result<Vec<CustomAgent>> {
    let conn = crate::storage::database::connection();
    let sql = format!(
        "SELECT {} FROM custom_agent WHERE id NOT IN (SELECT custom_agent_id FROM buddies) ORDER BY created_at ASC",
        SELECT_COLS
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], row_to_agent)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    drop(stmt);
    drop(conn);
    // Presets active plugins add, read-only (`plugins::presets`).
    out.extend(
        crate::plugins::presets::contributed()
            .into_iter()
            .map(|c| c.preset),
    );
    Ok(out)
}

/// 取一条
pub fn get(id: &str) -> Result<Option<CustomAgent>> {
    if crate::plugins::presets::is_plugin_preset(id) {
        return Ok(crate::plugins::presets::find(id).map(|c| c.preset));
    }
    let conn = crate::storage::database::connection();
    let sql = format!("SELECT {} FROM custom_agent WHERE id = ?1", SELECT_COLS);
    let mut stmt = conn.prepare(&sql)?;
    stmt.query_row(params![id], row_to_agent)
        .optional()
        .map_err(Into::into)
}

/// Whether this persona backs a Buddy. Those are managed through the Buddy API only.
pub fn is_buddy_persona(id: &str) -> Result<bool> {
    let conn = crate::storage::database::connection();
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM buddies WHERE custom_agent_id = ?1)",
        params![id],
        |row| row.get(0),
    )?)
}

/// Persona id prefix. Server-generated ids are always `ca-<uuid>`; the prefix
/// lets agent resolvers cheaply skip the SQLite lookup for built-in agent
/// names ("claude" / "codex" / …) and avoids any chance of a built-in name
/// collision shadowing a real persona.
pub const PERSONA_ID_PREFIX: &str = "ca-";

/// Whether a preset may not set environment variable `key`: Grove's own
/// `GROVE_*` variables (the task, the Grove MCP port and token) are set by
/// Grove for every launch, and a preset must not change them.
pub fn is_reserved_env_key(key: &str) -> bool {
    key.trim().to_ascii_uppercase().starts_with("GROVE_")
}

/// The first variable in `env` a preset may not set.
pub fn reserved_env_key(env: &HashMap<String, String>) -> Option<&str> {
    let mut keys: Vec<&str> = env
        .keys()
        .map(String::as_str)
        .filter(|key| is_reserved_env_key(key))
        .collect();
    keys.sort_unstable();
    keys.first().copied()
}

/// A preset's launch argument with a leading `~` or `~/` turned into the
/// home folder, as a shell would: Agents are started without one.
pub fn expand_home_arg(arg: String) -> String {
    let rest = if arg == "~" {
        ""
    } else if let Some(rest) = arg.strip_prefix("~/") {
        rest
    } else {
        return arg;
    };
    match dirs::home_dir() {
        Some(home) if rest.is_empty() => home.display().to_string(),
        Some(home) => home.join(rest).display().to_string(),
        None => arg,
    }
}

/// Convenience: only hit SQLite when `agent` looks like a persona id. Returns
/// `Ok(None)` for any non-`ca-` string without consulting the DB.
pub fn try_get_persona(agent: &str) -> Result<Option<CustomAgent>> {
    if !agent.starts_with(PERSONA_ID_PREFIX) {
        return Ok(None);
    }
    get(agent)
}

/// Is this id a recognized base agent for persona creation? Three sources:
///   - the live ACP registry (incl. the synthetic Trae entry),
///   - the user's installed_agents table (anything they've installed),
///   - the user's `config.acp.custom_agents` (any user-defined agent).
///
/// Canonicalizes legacy ids first so inbound HTTP requests carrying
/// `claude` / `gh-copilot` / etc. resolve to their post-v2.6 canonical
/// rows.
pub(crate) fn is_known_base_agent(id: &str) -> bool {
    let canonical = crate::storage::installed_agents::canonicalize_agent_id(id);
    let registry = crate::storage::agent_registry::get();
    if registry.agents.iter().any(|a| a.id == canonical) {
        return true;
    }
    if crate::storage::installed_agents::get(&canonical)
        .ok()
        .flatten()
        .is_some()
    {
        return true;
    }
    let config = crate::storage::config::load_config();
    crate::plugins::custom_agents::with_plugin_servers(&config.acp.custom_agents)
        .iter()
        .any(|a| a.id == canonical)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn home_is_expanded_only_at_the_start() {
        let home = dirs::home_dir().unwrap();
        assert_eq!(
            expand_home_arg("~/notes".into()),
            home.join("notes").display().to_string()
        );
        assert_eq!(expand_home_arg("~".into()), home.display().to_string());
        assert_eq!(expand_home_arg("a~/b".into()), "a~/b");
        assert_eq!(expand_home_arg("~other/x".into()), "~other/x");
    }

    #[test]
    fn unknown_id_rejected() {
        assert!(!is_known_base_agent("definitely-not-a-real-agent-xyz"));
    }
}

/// 创建。生成新的 id 并填充时间戳，返回创建后的完整记录。
///
/// 校验 base_agent 必须是已知 ACP agent (registry / installed_agents /
/// custom_agents 中存在)。`acp::resolve_agent` 不行 —— 它要求 agent 现在
/// 是可启动的，但 persona 是逻辑引用，base 不必现在可用。
pub fn create(input: CustomAgentInput) -> Result<CustomAgent> {
    if !is_known_base_agent(&input.base_agent) {
        return Err(crate::error::GroveError::storage_tagged(
            "unknown_base_agent",
            format!("unknown base_agent: {}", input.base_agent),
        ));
    }
    let conn = crate::storage::database::connection();
    let agent = create_on(&conn, input)?;
    drop(conn);
    crate::radio::publish(crate::radio::RadioEvent::AgentsChanged);
    Ok(agent)
}

/// Caller validates the base Agent before acquiring the database connection.
pub(crate) fn create_on(
    conn: &rusqlite::Connection,
    input: CustomAgentInput,
) -> Result<CustomAgent> {
    let id = format!("ca-{}", uuid::Uuid::new_v4());
    let now = Utc::now();
    let now_s = now.to_rfc3339();
    let agent_config_json = serde_json::to_string(&input.agent_config)?;
    let args_json = serde_json::to_string(&input.args_override)?;
    let env_json = serde_json::to_string(&input.env_override)?;
    let protocol = input.acp_protocol_version.filter(|v| matches!(v, 1 | 2));
    conn.execute(
        "INSERT INTO custom_agent
         (id, name, base_agent, agent_config_json, model, mode, effort, duty, system_prompt, created_at, updated_at,
          args_override_json, env_override_json, acp_protocol_version)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?11, ?12, ?13)",
        params![
            id,
            input.name,
            input.base_agent,
            agent_config_json,
            input.model,
            input.mode,
            input.effort,
            input.duty,
            input.system_prompt,
            now_s,
            args_json,
            env_json,
            protocol,
        ],
    )?;
    Ok(CustomAgent {
        id,
        name: input.name,
        base_agent: input.base_agent,
        agent_config: input.agent_config,
        model: input.model,
        mode: input.mode,
        effort: input.effort,
        duty: input.duty,
        system_prompt: input.system_prompt,
        hidden: false,
        args_override: input.args_override,
        env_override: input.env_override,
        acp_protocol_version: protocol,
        created_at: now,
        updated_at: now,
    })
}

/// 更新（只覆盖 patch 里 Some 的字段）。返回更新后的记录；id 不存在时返回 None。
///
/// H7: 用事务包裹 read-modify-write，并以 UPDATE 影响行数判定记录是否还在，
/// 避免并发 delete 导致返回 stale 数据（旧实现先 SELECT 再 UPDATE，
/// 命中 zero rows 时仍返回 Ok(Some(stale))）。
pub fn update(id: &str, patch: CustomAgentPatch) -> Result<Option<CustomAgent>> {
    // 与 create 一致：patch 改 base_agent 时校验合法。
    if let Some(ref new_base) = patch.base_agent {
        if !is_known_base_agent(new_base) {
            return Err(crate::error::GroveError::storage_tagged(
                "unknown_base_agent",
                format!("unknown base_agent: {}", new_base),
            ));
        }
    }
    let conn = crate::storage::database::connection();
    let tx = conn.unchecked_transaction()?;

    let result = update_on(&tx, id, patch)?;
    tx.commit()?;
    drop(conn);
    if result.is_some() {
        crate::radio::publish(crate::radio::RadioEvent::AgentsChanged);
    }
    Ok(result)
}

pub(crate) fn update_on(
    conn: &rusqlite::Connection,
    id: &str,
    patch: CustomAgentPatch,
) -> Result<Option<CustomAgent>> {
    let sql = format!("SELECT {} FROM custom_agent WHERE id = ?1", SELECT_COLS);
    let existing_opt: Option<CustomAgent> = {
        let mut stmt = conn.prepare(&sql)?;
        stmt.query_row(params![id], row_to_agent).optional()?
    };
    let Some(mut existing) = existing_opt else {
        return Ok(None);
    };

    if let Some(name) = patch.name {
        existing.name = name;
    }
    if let Some(base) = patch.base_agent {
        existing.base_agent = base;
    }
    if let Some(agent_config) = patch.agent_config {
        existing.agent_config = agent_config;
    }
    if let Some(model) = patch.model {
        existing.model = model;
    }
    if let Some(mode) = patch.mode {
        existing.mode = mode;
    }
    if let Some(effort) = patch.effort {
        existing.effort = effort;
    }
    if let Some(duty) = patch.duty {
        existing.duty = duty;
    }
    if let Some(prompt) = patch.system_prompt {
        existing.system_prompt = prompt;
    }
    if let Some(hidden) = patch.hidden {
        existing.hidden = hidden;
    }
    if let Some(args) = patch.args_override {
        existing.args_override = args;
    }
    if let Some(env) = patch.env_override {
        existing.env_override = env;
    }
    if let Some(version) = patch.acp_protocol_version {
        existing.acp_protocol_version = version.filter(|v| matches!(v, 1 | 2));
    }
    existing.updated_at = Utc::now();
    let updated_s = existing.updated_at.to_rfc3339();
    let agent_config_json = serde_json::to_string(&existing.agent_config)?;

    let n = conn.execute(
        "UPDATE custom_agent SET
            name = ?2, base_agent = ?3, agent_config_json = ?4, model = ?5,
            mode = ?6, effort = ?7, duty = ?8, system_prompt = ?9, updated_at = ?10,
            hidden = ?11, args_override_json = ?12, env_override_json = ?13,
            acp_protocol_version = ?14
         WHERE id = ?1",
        params![
            existing.id,
            existing.name,
            existing.base_agent,
            agent_config_json,
            existing.model,
            existing.mode,
            existing.effort,
            existing.duty,
            existing.system_prompt,
            updated_s,
            existing.hidden,
            serde_json::to_string(&existing.args_override)?,
            serde_json::to_string(&existing.env_override)?,
            existing.acp_protocol_version,
        ],
    )?;
    Ok((n != 0).then_some(existing))
}

/// 删除。返回 true 表示有行被删除。
pub fn delete(id: &str) -> Result<bool> {
    let conn = crate::storage::database::connection();
    let n = conn.execute("DELETE FROM custom_agent WHERE id = ?1", params![id])?;
    drop(conn);
    if n > 0 {
        crate::radio::publish(crate::radio::RadioEvent::AgentsChanged);
    }
    Ok(n > 0)
}
