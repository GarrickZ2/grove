//! Agent usage quota fetching with provider-based architecture.
//!
//! Each ACP agent (claude, codex, gemini, opencode, …) implements the
//! [`AcpQuotaProvider`] trait, which both resolves credentials and calls the
//! upstream API in one go. The provider also computes the cache key
//! (`quota_id`) — for standalone agents it's just the agent name; multi-
//! provider agents (e.g. opencode) may derive a richer key from the selected
//! model so different upstream pools don't collide.
//!
//! Reads local credential files (OAuth tokens) and, for Claude Code and
//! Antigravity on macOS, the login keychain. We never write credentials back;
//! only Antigravity's expired access token is refreshed, in memory. If a token is expired or any upstream call fails,
//! the function returns `None` and the frontend hides the quota badge.
//!
//! Results are cached in memory per `quota_id` with a 60s fresh TTL plus an
//! indefinite "last successful value" fallback. Callers can pass `force = true`
//! to bypass the fresh cache and fetch live.
//!
//! Before any of that, plugins with a quota middleware are asked (see
//! [`crate::plugins::quota_middleware`]); the first to answer wins, and the
//! rest of this module is only reached when none does.
//!
//! Multi-provider agents can reuse the lower-level token-taking helpers
//! exposed by each upstream module (e.g. [`claude::fetch_with_credentials`],
//! [`codex::fetch_with_token`]) to avoid duplicating upstream API code.

pub mod acp_quota;
mod agents;
mod hermes_auth;
mod opencode_auth;
mod providers;

use once_cell::sync::Lazy;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

/// Cache TTL for agent usage data.
const CACHE_TTL: Duration = Duration::from_secs(60);

/// Per-agent HTTP timeouts for outbound upstream calls. Matches the reference
/// Raycast extension's values (Gemini's two-step flow is slightly slower).
pub(crate) const HTTP_TIMEOUT_CLAUDE: Duration = Duration::from_secs(10);
pub(crate) const HTTP_TIMEOUT_CODEX: Duration = Duration::from_secs(10);
pub(crate) const HTTP_TIMEOUT_GEMINI: Duration = Duration::from_secs(15);
pub(crate) const HTTP_TIMEOUT_COPILOT: Duration = Duration::from_secs(10);
pub(crate) const HTTP_TIMEOUT_KIMI: Duration = Duration::from_secs(10);
pub(crate) const HTTP_TIMEOUT_SYNTHETIC: Duration = Duration::from_secs(10);
pub(crate) const HTTP_TIMEOUT_ZAI: Duration = Duration::from_secs(10);
pub(crate) const HTTP_TIMEOUT_MINIMAX: Duration = Duration::from_secs(10);

/// A single rate-limit window reported to the frontend.
#[derive(Debug, Clone, Serialize)]
pub struct UsageWindow {
    /// Human-readable label, e.g. "5h limit", "7d limit", "Gemini 2.5 Pro".
    pub label: String,
    /// Remaining percentage (0.0 - 100.0).
    pub percentage_remaining: f32,
    /// ISO 8601 timestamp at which the window resets, if known.
    pub resets_at: Option<String>,
    /// Seconds until reset, if known (fallback when `resets_at` is unavailable).
    pub resets_in_seconds: Option<i64>,
    /// Total window duration in seconds (e.g. 18000 for a 5h window). Used by
    /// the frontend to compute the on-pace safe-guard line without having to
    /// parse the label string. `None` for open-ended buckets where there is
    /// no fixed reset cadence (e.g. some Gemini per-model buckets).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_window_seconds: Option<i64>,
}

/// An extra info row for the tooltip (credits balance, account email, tier, …).
#[derive(Debug, Clone, Serialize)]
pub struct ExtraInfo {
    pub label: String,
    pub value: String,
}

/// A page where the user can see their usage or manage their limits.
#[derive(Debug, Clone, Serialize)]
pub struct UsageLink {
    pub label: String,
    pub url: String,
}

/// Unified agent usage payload returned to the frontend.
#[derive(Debug, Clone, Serialize)]
pub struct AgentUsage {
    /// Provider / agent identifier, e.g. "claude", "codex", "gemini".
    pub agent: String,
    /// Plan or tier name, e.g. "Claude Max", "ChatGPT Pro", "Gemini Paid".
    pub plan: Option<String>,
    /// The aggregated `percentage_remaining` for the badge. Each provider picks
    /// its own aggregator via [`AgentUsage::finalize_with`] — the default is
    /// the smallest across all windows (the most constrained quota), but a
    /// provider with distinct short- and long-term windows (e.g. MiniMax's
    /// rolling interval vs weekly) may prefer the short-term one so the badge
    /// surfaces what throttles you "now" rather than what throttles you "by
    /// end of week". All windows are still exposed via `windows` for detail
    /// views — the frontend reads this field as-is.
    pub percentage_remaining: f32,
    /// All windows — shown as rows in the badge's hover tooltip.
    pub windows: Vec<UsageWindow>,
    /// Additional informational rows for the tooltip (credits, email, etc.).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub extras: Vec<ExtraInfo>,
    /// Pages for the tooltip where the user can see usage or manage limits.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<UsageLink>,
    /// True when the response is serving the last successful value because a
    /// fresh upstream fetch failed.
    pub outdated: bool,
    /// ISO 8601 timestamp when this value was last fetched successfully.
    pub fetched_at: Option<String>,
    /// "fresh_cache" | "live" | "last_success_fallback"
    pub source: String,
}

#[derive(Debug, Clone)]
pub enum UsageError {
    UnsupportedAgent,
    Unauthorized(String),
    Forbidden(String),
    RateLimited(String),
    Upstream(String),
    Internal(String),
}

impl UsageError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::UnsupportedAgent => "unsupported_agent",
            Self::Unauthorized(_) => "unauthorized",
            Self::Forbidden(_) => "forbidden",
            Self::RateLimited(_) => "rate_limited",
            Self::Upstream(_) => "upstream_error",
            Self::Internal(_) => "internal_error",
        }
    }

    pub fn message(&self) -> &str {
        match self {
            Self::UnsupportedAgent => "Unsupported agent",
            Self::Unauthorized(msg)
            | Self::Forbidden(msg)
            | Self::RateLimited(msg)
            | Self::Upstream(msg)
            | Self::Internal(msg) => msg,
        }
    }
}

impl AgentUsage {
    pub fn new(agent: impl Into<String>) -> Self {
        Self {
            agent: agent.into(),
            plan: None,
            percentage_remaining: 100.0,
            windows: Vec::new(),
            extras: Vec::new(),
            links: Vec::new(),
            outdated: false,
            fetched_at: None,
            source: "live".to_string(),
        }
    }

    /// Finalize: round each window's percentage, then compute the minimum
    /// across all windows. Rounding happens on the backend so the frontend's
    /// displayed number and its color-threshold check stay in sync — e.g.
    /// 49.6 becomes 50 (green), not "50% in amber". Returns `None` if there
    /// are zero windows.
    ///
    /// Use [`AgentUsage::finalize_with`] when a provider needs a different
    /// aggregate (e.g. "min across short-term windows only").
    pub fn finalize(self) -> Option<Self> {
        self.finalize_with(|windows| {
            windows
                .iter()
                .map(|w| w.percentage_remaining)
                .fold(f32::INFINITY, f32::min)
        })
    }

    /// Finalize using a provider-specified aggregator over the windows.
    /// Each window's percentage is rounded first (same contract as
    /// [`AgentUsage::finalize`]); the closure then picks the final
    /// `percentage_remaining` value, which is clamped to `0.0..=100.0`.
    /// Returns `None` if there are zero windows.
    pub fn finalize_with<F: FnOnce(&[UsageWindow]) -> f32>(mut self, aggregate: F) -> Option<Self> {
        if self.windows.is_empty() {
            return None;
        }
        for w in &mut self.windows {
            w.percentage_remaining = w.percentage_remaining.clamp(0.0, 100.0).round();
        }
        self.percentage_remaining = aggregate(&self.windows).clamp(0.0, 100.0);
        Some(self)
    }
}

// ---------------------------------------------------------------------------
// Provider trait
// ---------------------------------------------------------------------------

/// An ACP agent that can provide quota data. Each agent (claude, codex,
/// gemini, opencode, …) implements this trait. A single method resolves
/// credentials and calls the upstream API — keeping the two together lets
/// providers pass creds-adjacent metadata (plan tier, id_token email) to
/// their fetch logic without reading credential stores twice.
pub trait AcpQuotaProvider: Send + Sync {
    /// Provider identifier (e.g. "claude", "codex", "gemini").
    #[allow(dead_code)]
    fn provider_id(&self) -> &str;

    /// Compute the cache key (quota_id) for the given model.
    ///
    /// For standalone agents (claude/codex/gemini) all models share one quota
    /// pool, so the quota_id is just the provider name. For multi-provider
    /// agents (e.g. opencode), the quota_id includes the underlying provider
    /// group derived from the model name.
    fn quota_id(&self, model: Option<&str>) -> String;

    /// Resolve credentials and fetch usage. `model` is an optional hint that
    /// multi-provider agents use to pick the right upstream. Errors are
    /// returned as plain strings; see [`classify_error`] for how they map to
    /// [`UsageError`].
    fn fetch_usage(&self, model: Option<&str>) -> Result<AgentUsage, String>;
}

// ---------------------------------------------------------------------------
// Provider registry
// ---------------------------------------------------------------------------

/// Static registry of all known ACP quota providers, keyed by agent name.
static PROVIDERS: Lazy<HashMap<&'static str, Box<dyn AcpQuotaProvider>>> = Lazy::new(|| {
    let mut m: HashMap<&'static str, Box<dyn AcpQuotaProvider>> = HashMap::new();
    // Keys are CANONICAL agent ids (post-v2.6). Only used for Agents that do
    // not report their own quota over ACP (see `acp_quota`).
    m.insert(
        "antigravity-acp",
        Box::new(agents::antigravity::AntigravityProvider),
    );
    m.insert("claude-acp", Box::new(agents::claude::ClaudeProvider));
    m.insert("codex-acp", Box::new(agents::codex::CodexProvider));
    m.insert("gemini", Box::new(agents::gemini::GeminiProvider));
    m.insert(
        "github-copilot-cli",
        Box::new(providers::copilot::CopilotProvider),
    );
    m.insert("kimi", Box::new(providers::kimi::KimiProvider));
    m.insert("opencode", Box::new(agents::opencode::OpencodeProvider));
    m.insert("minimax", Box::new(providers::minimax::MiniMaxProvider));
    m.insert("hermes", Box::new(agents::hermes::HermesProvider));
    m
});

/// Look up a provider by agent name.
pub fn get_provider(agent: &str) -> Option<&'static dyn AcpQuotaProvider> {
    PROVIDERS.get(agent).map(|p| p.as_ref())
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct CacheEntry {
    usage: AgentUsage,
    fetched_at: Instant,
    fetched_at_iso: String,
    /// How long this entry counts as fresh.
    ttl: Duration,
}

static CACHE: Lazy<Mutex<HashMap<String, CacheEntry>>> = Lazy::new(|| Mutex::new(HashMap::new()));

/// Fetch usage for the given agent and optional model.
///
/// When `force` is false, a cached entry newer than `CACHE_TTL` is returned
/// without hitting the upstream API. When `force` is true, the fresh cache is
/// bypassed and a live fetch is attempted.
///
/// On fetch failure, the last successful value (if any) is returned with
/// `outdated = true`. If no successful value has ever been cached, `None`
/// is returned and the frontend hides the badge.
pub async fn fetch_usage(
    agent: &str,
    model: Option<&str>,
    force: bool,
) -> Result<AgentUsage, UsageError> {
    if let Some(usage) = fetch_from_plugins(agent, model, force).await {
        return Ok(usage);
    }
    // An Agent that reports its own quota over ACP is shown as it reports it.
    if let Some(reported) = acp_quota::lookup(agent) {
        return reported.ok_or(UsageError::UnsupportedAgent);
    }
    let provider = get_provider(agent).ok_or(UsageError::UnsupportedAgent)?;
    let quota_id = provider.quota_id(model);

    if !force {
        if let Some(cached) = get_fresh_cached(&quota_id) {
            return Ok(cached);
        }
    }

    let agent_owned = agent.to_string();
    let model_owned = model.map(|m| m.to_string());
    let fetched =
        tokio::task::spawn_blocking(move || fetch_blocking(&agent_owned, model_owned.as_deref()))
            .await
            .ok()
            .unwrap_or_else(|| Err(UsageError::Internal("quota fetch task failed".into())));

    match fetched {
        Ok(usage) => Ok(put_cached(&quota_id, usage, CACHE_TTL)),
        Err(err) => get_last_success(&quota_id).ok_or(err),
    }
}

/// Ask the plugins whose quota middleware covers `agent`, in installation
/// order. `None` passes the request on to Grove's own sources.
///
/// A plugin that fails or times out after answering before keeps serving its
/// last answer (marked outdated), as the built-in readers do; one that has
/// never answered, or answers `null`, is passed over.
async fn fetch_from_plugins(agent: &str, model: Option<&str>, force: bool) -> Option<AgentUsage> {
    use crate::plugins::quota_middleware::{self, Answer};
    for candidate in quota_middleware::candidates(agent) {
        let quota_id = format!(
            "plugin:{}/{}/{}",
            candidate.plugin_id,
            agent,
            model.unwrap_or_default()
        );
        if !force {
            if let Some(cached) = get_fresh_cached(&quota_id) {
                return Some(cached);
            }
        }
        match quota_middleware::ask(&candidate, agent, model, force).await {
            Answer::Hit(usage, ttl) => {
                return Some(put_cached(&quota_id, usage, ttl.unwrap_or(CACHE_TTL)));
            }
            Answer::Miss => forget(&quota_id),
            Answer::Failed(reason) => {
                // Asked only on mount, after a turn and on refresh, so this
                // stays quiet enough to keep for plugin authors.
                eprintln!("[plugin:{}] quota.fetch: {reason}", candidate.plugin_id);
                if let Some(last) = get_last_success(&quota_id) {
                    return Some(last);
                }
            }
        }
    }
    None
}

/// Return cached entry only if it's within the normal TTL (fresh).
fn get_fresh_cached(quota_id: &str) -> Option<AgentUsage> {
    let guard = CACHE.lock().ok()?;
    let entry = guard.get(quota_id)?;
    if entry.fetched_at.elapsed() < entry.ttl {
        Some(with_metadata(
            &entry.usage,
            false,
            Some(entry.fetched_at_iso.clone()),
            "fresh_cache",
        ))
    } else {
        None
    }
}

/// Return the last successful value, regardless of age.
fn get_last_success(quota_id: &str) -> Option<AgentUsage> {
    let guard = CACHE.lock().ok()?;
    let entry = guard.get(quota_id)?;
    Some(with_metadata(
        &entry.usage,
        true,
        Some(entry.fetched_at_iso.clone()),
        "last_success_fallback",
    ))
}

fn forget(quota_id: &str) {
    if let Ok(mut guard) = CACHE.lock() {
        guard.remove(quota_id);
    }
}

fn put_cached(quota_id: &str, usage: AgentUsage, ttl: Duration) -> AgentUsage {
    let fetched_at_iso = chrono::Utc::now().to_rfc3339();
    let response = with_metadata(&usage, false, Some(fetched_at_iso.clone()), "live");
    if let Ok(mut guard) = CACHE.lock() {
        guard.insert(
            quota_id.to_string(),
            CacheEntry {
                usage,
                fetched_at: Instant::now(),
                fetched_at_iso: fetched_at_iso.clone(),
                ttl,
            },
        );
    }
    response
}

fn with_metadata(
    usage: &AgentUsage,
    outdated: bool,
    fetched_at: Option<String>,
    source: &str,
) -> AgentUsage {
    let mut usage = usage.clone();
    usage.outdated = outdated;
    usage.fetched_at = fetched_at;
    usage.source = source.to_string();
    usage
}

/// Dispatch to the provider-based blocking fetcher.
///
/// Errors are intentionally swallowed without logging: this feature is
/// designed to be "invisible on failure" (the frontend hides the badge on
/// 404), and a failed fetch happens every minute while credentials are
/// missing — logging would spam stderr.
fn fetch_blocking(agent: &str, model: Option<&str>) -> Result<AgentUsage, UsageError> {
    let provider = get_provider(agent).ok_or(UsageError::UnsupportedAgent)?;
    provider
        .fetch_usage(model)
        .map_err(|e| classify_error(agent, &e))
}

fn classify_error(agent: &str, message: &str) -> UsageError {
    let msg = message.to_ascii_lowercase();

    if msg.contains("status code 429") || msg.contains("rate limited") || msg.contains("rate_limit")
    {
        return UsageError::RateLimited(format!("{} quota upstream rate limited", agent));
    }
    if msg.contains("status code 401")
        || msg.contains("credentials not found")
        || msg.contains("missing access_token")
        || msg.contains("missing tokens.access_token")
        || msg.contains("empty access_token")
        || msg.contains("access_token expired")
    {
        return UsageError::Unauthorized(format!("{} credentials unavailable or expired", agent));
    }
    if msg.contains("status code 403")
        || msg.contains("unsupported auth type")
        || msg.contains("missing required scopes")
    {
        return UsageError::Forbidden(format!("{} credentials do not have required access", agent));
    }
    if msg.contains("parse usage response")
        || msg.contains("parse quota response")
        || msg.contains("used_percent missing")
        || msg.contains("no usage windows")
        || msg.contains("no quota buckets")
    {
        return UsageError::Upstream(format!(
            "{} quota upstream returned an unexpected response",
            agent
        ));
    }
    if msg.contains("usage api call failed")
        || msg.contains("retrieveuserquota failed")
        || msg.contains("read ")
    {
        return UsageError::Upstream(format!("{} quota upstream request failed", agent));
    }
    if msg.contains("does not map to a known upstream") {
        return UsageError::UnsupportedAgent;
    }

    UsageError::Internal(format!("{} quota fetch failed", agent))
}

/// Convert an ISO 8601 timestamp into seconds remaining from "now". Returns
/// `None` if the string cannot be parsed.
pub(crate) fn iso_to_seconds_remaining(iso: &str) -> Option<i64> {
    let target = chrono::DateTime::parse_from_rfc3339(iso).ok()?;
    let now = chrono::Utc::now();
    Some((target.with_timezone(&chrono::Utc) - now).num_seconds())
}

/// Clamp a percentage to `[0, 100]` and round to a whole number.
pub(crate) fn clamp_percent(v: f32) -> f32 {
    if !v.is_finite() {
        return 0.0;
    }
    v.clamp(0.0, 100.0).round()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn win(label: &str, pct: f32) -> UsageWindow {
        UsageWindow {
            label: label.to_string(),
            percentage_remaining: pct,
            resets_at: None,
            resets_in_seconds: None,
            total_window_seconds: None,
        }
    }

    #[test]
    fn finalize_default_picks_global_min() {
        let mut usage = AgentUsage::new("test");
        usage.windows.push(win("a", 80.0));
        usage.windows.push(win("b", 40.0));
        usage.windows.push(win("c", 60.0));
        let u = usage.finalize().unwrap();
        assert_eq!(u.percentage_remaining, 40.0);
        assert_eq!(u.windows[0].percentage_remaining, 80.0);
    }

    #[test]
    fn finalize_with_filters_to_short_term_windows() {
        let mut usage = AgentUsage::new("minimax");
        usage.windows.push(win("general (interval)", 98.0));
        usage.windows.push(win("general (weekly)", 92.0));
        usage.windows.push(win("video (interval)", 100.0));
        usage.windows.push(win("video (weekly)", 100.0));
        let u = usage
            .finalize_with(|windows| {
                windows
                    .iter()
                    .filter(|w| w.label.ends_with("(interval)"))
                    .map(|w| w.percentage_remaining)
                    .fold(f32::INFINITY, f32::min)
            })
            .unwrap();
        assert_eq!(u.percentage_remaining, 98.0);
        assert_eq!(u.windows.len(), 4);
    }

    #[test]
    fn finalize_with_falls_back_to_global_min_when_no_match() {
        let mut usage = AgentUsage::new("minimax");
        usage.windows.push(win("general (weekly)", 42.0));
        let u = usage
            .finalize_with(|windows| {
                let short = windows
                    .iter()
                    .filter(|w| w.label.ends_with("(interval)"))
                    .map(|w| w.percentage_remaining)
                    .fold(f32::INFINITY, f32::min);
                if short.is_finite() {
                    short
                } else {
                    windows
                        .iter()
                        .map(|w| w.percentage_remaining)
                        .fold(f32::INFINITY, f32::min)
                }
            })
            .unwrap();
        assert_eq!(u.percentage_remaining, 42.0);
    }

    #[test]
    fn finalize_returns_none_for_empty_windows() {
        assert!(AgentUsage::new("test").finalize().is_none());
    }

    #[test]
    fn finalize_clamps_and_rounds() {
        let mut usage = AgentUsage::new("test");
        usage.windows.push(win("a", 49.6));
        let u = usage.finalize().unwrap();
        assert_eq!(u.percentage_remaining, 50.0);
        assert_eq!(u.windows[0].percentage_remaining, 50.0);
    }
}
