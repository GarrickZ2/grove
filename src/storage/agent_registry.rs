//! ACP registry cache.
//!
//! Fetches the official ACP agent registry from
//! https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json and
//! caches it under `~/.grove/registry/registry.json` with a tiny meta sidecar.
//!
//! Refresh policy:
//!   - On startup grove kicks off a background refresh if the cache is older
//!     than `STALE_AFTER`.
//!   - Manual refresh available via `POST /api/v1/agents/marketplace/refresh`.
//!   - When refresh fails we fall back to the existing cache (offline-safe).
//!   - With no cache at all (a first start that cannot reach the CDN) the copy
//!     of the registry shipped inside Grove stands in, so there is always a
//!     full catalog. `make registry` brings that copy up to date.
//!
//! We deliberately do NOT block the marketplace API on a fresh fetch — stale
//! data is always better than no data. The merge layer can still show
//! installed/auto-detected agents from supplement even with zero cached
//! registry entries.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::Duration;

use crate::error::Result;

const REGISTRY_URL: &str = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const STALE_AFTER: Duration = Duration::from_secs(60 * 60 * 24); // 24h
const FETCH_TIMEOUT: Duration = Duration::from_secs(15);
/// The registry as it was when this build was made.
const BUNDLED_JSON: &str = include_str!("bundled_registry.json");

/// The registry shipped with Grove. Never written to the cache, so the next
/// start still asks the CDN for a current one.
fn bundled() -> RegistryDocument {
    serde_json::from_str(BUNDLED_JSON).unwrap_or(RegistryDocument {
        version: "0.0.0".to_string(),
        agents: Vec::new(),
    })
}

fn with_grove_entries(mut doc: RegistryDocument) -> RegistryDocument {
    inject_synthetic_entries(&mut doc);
    inject_grove_supplements(&mut doc);
    doc
}

/// A single registry agent entry. We mirror only the fields we use; the rest
/// passes through as opaque JSON via #[serde(flatten)] is intentionally
/// avoided — we don't want to silently propagate unknown distribution kinds.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegistryAgent {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repository: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub website: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub authors: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default)]
    pub distribution: Distribution,
}

/// Tagged distribution methods. Each key may or may not be present; an entry
/// with all-empty distribution still appears (just can't be installed).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Distribution {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub npx: Option<NpxDistribution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uvx: Option<UvxDistribution>,
    /// Per-platform binary targets keyed by `<os>-<arch>` (e.g. `darwin-aarch64`).
    #[serde(default, skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub binary: std::collections::HashMap<String, BinaryTarget>,
    /// Legacy field — unused since v2.6. Kept on the struct so older
    /// `~/.grove/registry/registry.json` caches still deserialize.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local: Option<LocalDistribution>,
}

/// Local-probe metadata. Mirrors the shape of an installed binary
/// without going through grove's installer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalDistribution {
    /// Ordered candidates, first PATH hit wins. Always non-empty.
    pub candidates: Vec<String>,
    /// Per-platform binary args (e.g. `["--acp"]` for `claude-agent-acp`).
    /// Optional — defaults to no args.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NpxDistribution {
    pub package: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub env: std::collections::HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UvxDistribution {
    pub package: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub env: std::collections::HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BinaryTarget {
    pub archive: String,
    pub cmd: String,
    /// Other executable names that run this same target with the same
    /// args and env, probed on PATH after `cmd`, in order. Grove-only (the
    /// upstream registry never sets it): Trae ships as `traecli` and `traex`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alt_cmds: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub env: std::collections::HashMap<String, String>,
}

impl BinaryTarget {
    /// Every executable name this target answers to, `cmd` first.
    pub fn cmds(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.cmd.trim_start_matches("./"))
            .chain(self.alt_cmds.iter().map(String::as_str))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegistryDocument {
    pub version: String,
    pub agents: Vec<RegistryAgent>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheMeta {
    pub fetched_at: DateTime<Utc>,
    pub source_url: String,
}

fn registry_dir() -> PathBuf {
    super::grove_dir().join("registry")
}

fn registry_path() -> PathBuf {
    registry_dir().join("registry.json")
}

fn meta_path() -> PathBuf {
    registry_dir().join("meta.json")
}

/// Read the cached registry document. Returns `Ok(None)` when no cache
/// exists yet (first launch before any refresh succeeded).
pub fn load_cached() -> Result<Option<RegistryDocument>> {
    let path = registry_path();
    if !path.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(&path)?;
    let doc: RegistryDocument = serde_json::from_slice(&bytes)
        .map_err(|e| crate::error::GroveError::storage(format!("registry cache parse: {}", e)))?;
    Ok(Some(doc))
}

/// Read cache meta — timestamp of last successful fetch.
pub fn load_meta() -> Result<Option<CacheMeta>> {
    let path = meta_path();
    if !path.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(&path)?;
    let meta: CacheMeta = serde_json::from_slice(&bytes)
        .map_err(|e| crate::error::GroveError::storage(format!("registry meta parse: {}", e)))?;
    Ok(Some(meta))
}

fn write_cache(doc: &RegistryDocument) -> Result<()> {
    let dir = registry_dir();
    std::fs::create_dir_all(&dir)?;
    let bytes = serde_json::to_vec_pretty(doc).map_err(|e| {
        crate::error::GroveError::storage(format!("registry cache serialize: {}", e))
    })?;
    std::fs::write(registry_path(), bytes)?;
    let meta = CacheMeta {
        fetched_at: Utc::now(),
        source_url: REGISTRY_URL.to_string(),
    };
    let meta_bytes = serde_json::to_vec_pretty(&meta).map_err(|e| {
        crate::error::GroveError::storage(format!("registry meta serialize: {}", e))
    })?;
    std::fs::write(meta_path(), meta_bytes)?;
    Ok(())
}

/// Cache is considered stale once it's older than `STALE_AFTER`. Missing cache
/// is also "stale" (needs refresh). Errors reading meta are treated as stale.
pub fn is_stale() -> bool {
    match load_meta() {
        Ok(Some(meta)) => {
            let age = Utc::now().signed_duration_since(meta.fetched_at);
            age.to_std().map(|d| d >= STALE_AFTER).unwrap_or(true)
        }
        _ => true,
    }
}

/// Fetch the registry from the CDN and write to the cache. Never partially
/// updates — either the whole doc lands or the cache stays as it was.
pub async fn refresh() -> Result<RegistryDocument> {
    // Include certificates trusted by the OS (for example, enterprise TLS
    // gateways) alongside reqwest's built-in roots. Verification stays enabled.
    let mut builder = reqwest::Client::builder().timeout(FETCH_TIMEOUT);
    for cert in rustls_native_certs::load_native_certs().certs {
        if let Ok(cert) = reqwest::Certificate::from_der(cert.as_ref()) {
            builder = builder.add_root_certificate(cert);
        }
    }
    let client = builder
        .build()
        .map_err(|e| crate::error::GroveError::storage(format!("reqwest build: {}", e)))?;
    let resp = client
        .get(REGISTRY_URL)
        .send()
        .await
        .map_err(|e| crate::error::GroveError::storage(format!("registry fetch: {e:#}")))?;
    if !resp.status().is_success() {
        return Err(crate::error::GroveError::storage(format!(
            "registry fetch HTTP {}",
            resp.status()
        )));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| crate::error::GroveError::storage(format!("registry body: {}", e)))?;
    let doc: RegistryDocument = serde_json::from_slice(&bytes)
        .map_err(|e| crate::error::GroveError::storage(format!("registry parse: {}", e)))?;
    write_cache(&doc)?;
    crate::radio::publish(crate::radio::RadioEvent::AgentsChanged);
    Ok(doc)
}

/// Returns the cached registry document with grove's synthetic entries
/// (Trae, DeepSeek Harness and the PATH-only ACP agents) always appended. The synthetics
/// make those binaries first-class citizens of the Marketplace catalog
/// regardless of whether they are on the user's PATH — install state is
/// tracked by `installed_agents::auto_scan_path_binaries()`, which walks
/// every registry agent (Trae included) and writes / removes External
/// `installed_agents` channels based on PATH presence.
///
/// This is THE only place Trae specific data lives in the catalog — the
/// launch commands (`traecli`, or `traex`) and ACP argv (`["acp",
/// "serve"]`) ride on `RegistryAgent.distribution.binary`, and the rest
/// of the codebase treats it as an ordinary registry entry.
///
/// Agents active plugins add (`contributes.agents`) come last; they never
/// replace an entry already here.
pub fn get() -> RegistryDocument {
    get_with_plugin_agents().0
}

/// `get()`, plus which of its Agents came from plugins.
pub fn get_with_plugin_agents() -> (RegistryDocument, Vec<crate::plugins::agents::Contributed>) {
    let mut doc = with_grove_entries(load_cached().ok().flatten().unwrap_or_else(bundled));
    let added = crate::plugins::agents::merge(&mut doc, crate::plugins::agents::contributed());
    (doc, added)
}

fn with_plugin_agents(mut doc: RegistryDocument) -> RegistryDocument {
    crate::plugins::agents::merge(&mut doc, crate::plugins::agents::contributed());
    doc
}

fn has_onboarding_contract(doc: &RegistryDocument) -> bool {
    crate::storage::curated_agents::onboarding_agent_ids()
        .iter()
        .all(|id| {
            doc.agents
                .iter()
                .find(|agent| agent.id == *id)
                .is_some_and(|agent| agent.distribution.npx.is_some())
        })
}

/// Resolve the registry snapshot used by startup auto install.
///
/// Cache-first: a complete cached contract is immediately usable. If the
/// cache is absent, corrupt, or predates one of the onboarding agents, perform
/// one blocking network refresh before startup proceeds, so a first start
/// installs from current package/version metadata. When that refresh cannot
/// be had (offline, a blocked CDN) the registry shipped with Grove is used:
/// a start never fails for want of the network.
pub async fn get_for_auto_install() -> Result<RegistryDocument> {
    if let Some(cached) = load_cached().ok().flatten().map(with_grove_entries) {
        if has_onboarding_contract(&cached) {
            return Ok(cached);
        }
    }

    let fresh = match refresh().await {
        Ok(doc) => with_grove_entries(doc),
        Err(error) => {
            eprintln!("[warning] agent registry not reachable, using the built-in copy: {error}");
            with_grove_entries(bundled())
        }
    };
    if !has_onboarding_contract(&fresh) {
        let missing = crate::storage::curated_agents::onboarding_agent_ids()
            .iter()
            .filter(|id| {
                fresh
                    .agents
                    .iter()
                    .find(|agent| agent.id.as_str() == **id)
                    .is_none_or(|agent| agent.distribution.npx.is_none())
            })
            .copied()
            .collect::<Vec<_>>()
            .join(", ");
        return Err(crate::error::GroveError::storage(format!(
            "ACP registry is missing onboarding npx distributions: {}",
            missing
        )));
    }
    Ok(fresh)
}

/// grove-only data overlays on top of the upstream ACP registry. This is
/// the ONE place agent-specific knowledge lives — code elsewhere is
/// data-driven off whatever this writes.
///
/// Currently patches:
///   - npm packages whose published bin name differs from the package
///     basename heuristic — synthesizes a binary distribution entry so
///     `auto_scan_path_binaries` finds the real bin on PATH and
///     `external_args_for` matches it to the right args.
///
/// Adding a future agent here = one entry, zero code changes elsewhere.
fn inject_grove_supplements(doc: &mut RegistryDocument) {
    // External bin-name overrides for npm packages whose published bin
    // name doesn't match the package basename (the heuristic in
    // `installed_agents::probe_registry_agent`):
    //   - `@google/gemini-cli` ships bin `gemini`     (basename = `gemini-cli`)
    //   - `@github/copilot`    ships bin `copilot`   (id     = `github-copilot-cli`)
    //   - `droid`              ships bin `droid`     (id     = `factory-droid`)
    //
    // For each, we synthesize a binary distribution entry (archive empty
    // so the Marketplace install handler still rejects "binary install" —
    // the archive guard makes that a uniform data check, not a code
    // check), with cmd = the real bin name and args mirrored from the
    // npx distribution. Auto-scan probes `binary.<platform>.cmd` first,
    // so it picks up the right binary on PATH; `external_args_for`
    // matches the bin name to `binary.cmd` and pulls `binary.args` —
    // identical effect to running `npx <pkg> <args>` but with the
    // already-installed global binary.
    let bin_overrides: &[(&str, &str)] = &[
        ("gemini", "gemini"),
        ("github-copilot-cli", "copilot"),
        ("factory-droid", "droid"),
    ];
    let platform = crate::storage::agent_install::current_platform_key().to_string();
    for (agent_id, bin_name) in bin_overrides {
        let Some(agent) = doc.agents.iter_mut().find(|a| &a.id == agent_id) else {
            continue;
        };
        // Don't shadow an upstream-declared binary distribution.
        if agent.distribution.binary.contains_key(&platform) {
            continue;
        }
        let args = agent
            .distribution
            .npx
            .as_ref()
            .map(|n| n.args.clone())
            .unwrap_or_default();
        agent.distribution.binary.insert(
            platform.clone(),
            BinaryTarget {
                archive: String::new(),
                cmd: bin_name.to_string(),
                alt_cmds: Vec::new(),
                args,
                env: std::collections::HashMap::new(),
            },
        );
    }
}

/// Always-on synthetic entries: agents the public ACP registry doesn't
/// carry. No PATH probing here — the entries appear in the catalog
/// unconditionally; install state is layered in by the marketplace handler
/// via `installed_agents`.
///
/// A PATH agent uses `binary.<platform>` with an empty `archive` (so the
/// install handler short-circuits — it isn't downloadable); an npm one
/// uses `npx`, installable like any registry agent.
fn inject_synthetic_entries(doc: &mut RegistryDocument) {
    let platform = crate::storage::agent_install::current_platform_key();

    // ByteDance internal — `<bin> acp serve` argv contract. `traecli` and
    // `traex` are two names for the same binary, so one agent: whichever is
    // on PATH (`traecli` first). TraeX used to be listed as an agent of its
    // own; its id is migrated onto Trae's.
    // Description intentionally empty — these are internal CLIs, the
    // public Marketplace doesn't need a tagline.
    inject_one_synthetic(
        doc,
        SyntheticAgent {
            id: crate::storage::installed_agents::TRAE_ID,
            name: "Trae",
            launch: Launch::Path {
                cmd: "traecli",
                alt_cmds: &["traex"],
                args: &["acp", "serve"],
            },
            description: "",
            repository: Some("https://www.trae.ai/"),
            authors: &["ByteDance"],
        },
        platform,
    );

    // PATH-only ACP agents that don't ship through the public ACP
    // registry — same shape as Trae but `<bin> acp` (no `serve`).
    inject_one_synthetic(
        doc,
        SyntheticAgent {
            id: "hermes",
            name: "Hermes",
            launch: Launch::Path {
                cmd: "hermes",
                alt_cmds: &[],
                args: &["acp"],
            },
            description: "Hermes — Nous Research's open-source agentic CLI.",
            repository: Some("https://github.com/NousResearch/hermes-cli"),
            authors: &["Nous Research"],
        },
        platform,
    );
    inject_one_synthetic(
        doc,
        SyntheticAgent {
            id: "kiro",
            name: "Kiro",
            launch: Launch::Path {
                cmd: "kiro-cli",
                alt_cmds: &[],
                args: &["acp"],
            },
            description: "Kiro — AWS's agentic coding CLI.",
            repository: Some("https://kiro.dev/"),
            authors: &["Amazon Web Services"],
        },
        platform,
    );
    inject_one_synthetic(
        doc,
        SyntheticAgent {
            id: "openclaw",
            name: "OpenClaw",
            launch: Launch::Path {
                cmd: "openclaw",
                alt_cmds: &[],
                args: &["acp"],
            },
            description: "OpenClaw — open-source ACP coding agent.",
            repository: None,
            authors: &[],
        },
        platform,
    );
    // DeepSeek Harness — not in the public ACP registry. npm package
    // `@deepseek-ai/dsh` (bin `dsh`); `--profile acp` serves ACP on stdio.
    // Installable through npx, and picked up from PATH after
    // `npm install -g @deepseek-ai/dsh`.
    inject_one_synthetic(
        doc,
        SyntheticAgent {
            id: "dsh-acp",
            name: "DeepSeek Harness",
            launch: Launch::Npx {
                package: "@deepseek-ai/dsh",
                args: &["--profile", "acp"],
            },
            description: "DeepSeek Harness — DeepSeek's agent harness, over ACP.",
            repository: Some("https://github.com/deepseek-ai/deepseek-harness"),
            authors: &["DeepSeek"],
        },
        platform,
    );
}

/// Description of one synthetic agent's data. All fields static so the
/// table above is dense and grep-able.
struct SyntheticAgent {
    id: &'static str,
    name: &'static str,
    launch: Launch,
    description: &'static str,
    repository: Option<&'static str>,
    authors: &'static [&'static str],
}

/// How a synthetic agent is started.
enum Launch {
    /// A CLI the user installs themselves; Grove finds it on PATH. Not
    /// installable from the Marketplace.
    Path {
        cmd: &'static str,
        alt_cmds: &'static [&'static str],
        args: &'static [&'static str],
    },
    /// An npm package: installable through npx, and found on PATH under the
    /// package's basename when installed globally.
    Npx {
        package: &'static str,
        args: &'static [&'static str],
    },
}

fn inject_one_synthetic(doc: &mut RegistryDocument, a: SyntheticAgent, platform: &str) {
    // If the upstream registry ever ships an entry with one of these
    // ids, prefer the synthetic (which carries our hardcoded launch
    // contract). This is defensive — these ids aren't expected in the
    // public registry but guard against future collisions.
    if doc.agents.iter().any(|x| x.id == a.id) {
        return;
    }
    let strings = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let mut binary = std::collections::HashMap::new();
    let mut npx = None;
    match a.launch {
        Launch::Path {
            cmd,
            alt_cmds,
            args,
        } => {
            binary.insert(
                platform.to_string(),
                BinaryTarget {
                    // Empty archive → not downloadable. The install handler
                    // rejects install attempts with a clear "not installable"
                    // error so a user can't accidentally poison the table.
                    archive: String::new(),
                    cmd: cmd.to_string(),
                    alt_cmds: strings(alt_cmds),
                    args: strings(args),
                    env: std::collections::HashMap::new(),
                },
            );
        }
        Launch::Npx { package, args } => {
            npx = Some(NpxDistribution {
                package: package.to_string(),
                args: strings(args),
                env: std::collections::HashMap::new(),
            });
        }
    }
    doc.agents.push(RegistryAgent {
        id: a.id.to_string(),
        name: a.name.to_string(),
        // Version is intentionally blank — synthetic entries don't track
        // catalog-wide versions; the actual installed version comes from
        // `installed_agents.installations[*].version` if present. For an npx
        // entry that leaves the install unpinned: npx runs the latest.
        version: String::new(),
        description: a.description.to_string(),
        repository: a.repository.map(|s| s.to_string()),
        website: None,
        authors: a.authors.iter().map(|s| s.to_string()).collect(),
        license: None,
        icon: None,
        distribution: Distribution {
            npx,
            uvx: None,
            binary,
            local: None,
        },
    });
}

/// Refresh, then upgrade the Agents that have auto update on. The registry is
/// fresh even when an upgrade fails; that Agent keeps its version.
pub async fn refresh_and_update() -> Result<()> {
    refresh().await?;
    crate::storage::agent_auto_update::run(&get()).await;
    Ok(())
}

/// At startup: refresh if due, then upgrade whatever is still behind the cached
/// registry. Never the copy shipped with Grove, which may be older than what is
/// installed.
pub async fn update_at_startup() {
    refresh_if_stale().await;
    if let Ok(Some(cached)) = load_cached() {
        crate::storage::agent_auto_update::run(&with_plugin_agents(with_grove_entries(cached)))
            .await;
    }
}

/// Background-refresh helper. Fire-and-forget; logs but doesn't propagate
/// errors (offline-safe). Caller should spawn this on a tokio runtime.
pub async fn refresh_if_stale() {
    if !is_stale() {
        return;
    }
    if let Err(e) = refresh_and_update().await {
        eprintln!("[agent_registry] background refresh failed: {}", e);
    }
}

/// Node.js versions an agent's npm package needs (its `engines.node`), for
/// agents that refuse to start on older ones. Each range is a minimum
/// version and, if bounded, the first major it no longer covers.
/// A minimum (major, minor, patch) and, if bounded, the first major past it.
type NodeRange = ((u32, u32, u32), Option<u32>);

struct NodeRequirement {
    agent: &'static str,
    name: &'static str,
    /// As the package states it, for the message.
    text: &'static str,
    ranges: &'static [NodeRange],
}

const NODE_REQUIREMENTS: &[NodeRequirement] = &[NodeRequirement {
    agent: "dsh-acp",
    name: "DeepSeek Harness",
    text: "^24.22.3 || >=26.13.1",
    ranges: &[((24, 22, 3), Some(25)), ((26, 13, 1), None)],
}];

/// `v24.1.0` → (24, 1, 0).
fn parse_node_version(raw: &str) -> Option<(u32, u32, u32)> {
    let mut parts = raw.trim().trim_start_matches('v').split('.');
    let mut next = || -> Option<u32> {
        let part = parts.next()?;
        let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
        digits.parse().ok()
    };
    Some((next()?, next().unwrap_or(0), next().unwrap_or(0)))
}

/// Why `found` (the output of `node --version`, `None` when there is no
/// node) cannot run this agent, or `None` when it can or the agent states
/// no Node requirement.
fn node_requirement_problem(agent_id: &str, found: Option<&str>) -> Option<String> {
    let req = NODE_REQUIREMENTS.iter().find(|r| r.agent == agent_id)?;
    let Some(raw) = found else {
        return Some(format!(
            "{} needs Node.js {}, and no `node` was found on PATH.",
            req.name, req.text
        ));
    };
    let version = parse_node_version(raw)?;
    let ok = req
        .ranges
        .iter()
        .any(|(min, below)| version >= *min && below.is_none_or(|major| version.0 < major));
    (!ok).then(|| {
        format!(
            "{} needs Node.js {}, but `node --version` reports {}. Install a supported Node.js and reconnect.",
            req.name,
            req.text,
            raw.trim()
        )
    })
}

/// For an agent that failed to start or dropped: a note when the Node.js on
/// PATH is one the agent's package refuses, which it otherwise reports only
/// as a broken connection.
pub fn node_requirement_hint(agent_id: &str) -> Option<String> {
    if !NODE_REQUIREMENTS.iter().any(|r| r.agent == agent_id) {
        return None;
    }
    let found = std::process::Command::new("node")
        .arg("--version")
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).into_owned());
    node_requirement_problem(agent_id, found.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deepseek_harness_node_requirement() {
        let problem = |v: Option<&str>| node_requirement_problem("dsh-acp", v);
        assert!(problem(Some("v24.22.3\n")).is_none());
        assert!(problem(Some("v24.30.0")).is_none());
        assert!(problem(Some("v26.13.1")).is_none());
        assert!(problem(Some("v27.0.0")).is_none());
        assert!(problem(Some("v24.22.2"))
            .unwrap()
            .contains("^24.22.3 || >=26.13.1"));
        assert!(problem(Some("v25.9.0")).unwrap().contains("v25.9.0"));
        assert!(problem(Some("v26.13.0")).is_some());
        assert!(problem(Some("v22.11.0")).is_some());
        assert!(problem(None).unwrap().contains("no `node`"));
        assert!(node_requirement_problem("claude-acp", Some("v18.0.0")).is_none());
        assert!(node_requirement_hint("claude-acp").is_none());
    }

    #[test]
    fn deepseek_harness_runs_through_npx() {
        let doc = get();
        let dsh = doc.agents.iter().find(|a| a.id == "dsh-acp").unwrap();
        assert!(dsh.distribution.binary.is_empty());
        let rec = crate::storage::installed_agents::InstalledAgent {
            id: dsh.id.clone(),
            installations: vec![crate::storage::installed_agents::Installation {
                method: crate::storage::installed_agents::InstallMethod::Npx,
                version: String::new(),
                install_path: None,
                status: crate::storage::installed_agents::InstallStatus::Installed,
                failure_reason: None,
                installed_at: Utc::now(),
            }],
            selected_install_method: crate::storage::installed_agents::InstallMethod::Npx,
            args_override: Vec::new(),
            env_override: std::collections::HashMap::new(),
            hidden: false,
            created_at: Utc::now(),
            updated_at: Utc::now(),
        };
        let (cmd, args) = crate::storage::installed_agents::spawn_for(&rec, Some(dsh)).unwrap();
        assert_eq!(cmd, "npx");
        assert_eq!(args, ["-y", "@deepseek-ai/dsh", "--profile", "acp"]);
    }

    #[test]
    fn the_registry_shipped_with_grove_can_stand_in_for_the_network() {
        let doc = with_grove_entries(bundled());
        assert!(doc.agents.len() > 10, "a full catalog, not a stub");
        // A first start with no network installs the onboarding agents from this copy.
        assert!(has_onboarding_contract(&doc), "run `make registry`");
    }

    #[test]
    fn parse_real_registry_snapshot() {
        // Minimal snapshot mirroring the real CDN payload shape.
        let json = r#"{
            "version": "1.0.0",
            "agents": [
                {
                    "id": "claude-acp",
                    "name": "Claude Code",
                    "version": "0.36.1",
                    "description": "Claude via ACP",
                    "icon": "https://example/icon.svg",
                    "distribution": {
                        "npx": {
                            "package": "@agentclientprotocol/claude-agent-acp@0.36.1"
                        }
                    }
                },
                {
                    "id": "amp-acp",
                    "name": "Amp",
                    "version": "0.7.0",
                    "distribution": {
                        "binary": {
                            "darwin-aarch64": {
                                "archive": "https://example/amp-darwin-aarch64.tar.gz",
                                "cmd": "./amp-acp"
                            }
                        }
                    }
                }
            ]
        }"#;
        let doc: RegistryDocument = serde_json::from_str(json).unwrap();
        assert_eq!(doc.agents.len(), 2);
        assert!(doc.agents[0].distribution.npx.is_some());
        assert_eq!(doc.agents[1].distribution.binary.len(), 1);
    }
}
