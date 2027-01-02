//! Quota reported by the Agent itself over ACP (`quota/status`,
//! `quota/status_update`).
//!
//! When an Agent's connection advertises the `quota` capability, the snapshots
//! it reports are what Grove shows for that Agent, and Grove's own upstream
//! readers in this module's siblings are not asked. Agents that do not
//! advertise it keep using those readers.
//!
//! Quota belongs to the account, not to a session, so the latest snapshot is
//! kept per Agent id and outlives the connection that reported it.

use once_cell::sync::Lazy;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Mutex;

use super::{
    clamp_percent, iso_to_seconds_remaining, AgentUsage, ExtraInfo, UsageLink, UsageWindow,
};

#[derive(Clone, Default)]
struct Entry {
    /// Empty until the Agent reports its first snapshot.
    pools: Vec<Pool>,
    fetched_at_iso: Option<String>,
}

/// Canonical Agent id → what that Agent reported. An Agent is in here once a
/// connection to it advertised the `quota` capability.
static AGENTS: Lazy<Mutex<HashMap<String, Entry>>> = Lazy::new(|| Mutex::new(HashMap::new()));

fn canonical(agent: &str) -> String {
    crate::storage::installed_agents::canonicalize_agent_id(agent)
}

/// A connection to `agent` advertised the `quota` capability.
pub fn mark_supported(agent: &str) {
    if let Ok(mut agents) = AGENTS.lock() {
        agents.entry(canonical(agent)).or_default();
    }
}

/// Store a snapshot from `quota/status` or `quota/status_update`. `pools` is
/// the snapshot's `pools` array as the protocol sends it (v1 and v2 share the
/// wire shape).
pub fn store_snapshot(agent: &str, pools: serde_json::Value) {
    let pools: Vec<Pool> = match serde_json::from_value(pools) {
        Ok(pools) => pools,
        Err(_) => return,
    };
    if let Ok(mut agents) = AGENTS.lock() {
        agents.insert(
            canonical(agent),
            Entry {
                pools,
                fetched_at_iso: Some(chrono::Utc::now().to_rfc3339()),
            },
        );
    }
}

/// What to tell the user when a turn failed with `-32003` (Quota exceeded).
/// `data` is the error's data. The meter it names is marked as used up in
/// the snapshot until the Agent reports a new one.
pub fn quota_exceeded(agent: &str, data: Option<&serde_json::Value>) -> String {
    #[derive(Deserialize, Default)]
    #[serde(rename_all = "camelCase", default)]
    struct Data {
        pool_id: Option<String>,
        meter_id: Option<String>,
        resets_at: Option<String>,
    }
    let data: Data = data
        .and_then(|data| serde_json::from_value(data.clone()).ok())
        .unwrap_or_default();
    let mut label = None;
    let mut resets_at = data.resets_at;
    if let (Some(pool_id), Ok(mut agents)) = (&data.pool_id, AGENTS.lock()) {
        if let Some(pool) = agents
            .get_mut(&canonical(agent))
            .and_then(|entry| entry.pools.iter_mut().find(|pool| &pool.pool_id == pool_id))
        {
            let meter = data
                .meter_id
                .as_ref()
                .and_then(|id| pool.meters.iter_mut().find(|meter| &meter.meter_id == id));
            match meter {
                Some(meter) => {
                    meter.used_percent = Some(100.0);
                    meter.status = Some("exceeded".into());
                    resets_at = resets_at.or_else(|| meter.resets_at.clone());
                    label = meter.label.clone().or_else(|| pool.label.clone());
                }
                None => label = pool.label.clone(),
            }
        }
    }
    let mut message = match label {
        Some(label) => format!("Quota exceeded: {label}."),
        None => "Quota exceeded.".to_string(),
    };
    if let Some(at) = resets_at
        .as_deref()
        .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
    {
        let at = at.with_timezone(&chrono::Local);
        message.push_str(&format!(" Resets {}.", at.format("%b %-d, %H:%M")));
    }
    message
}

/// `None` when the Agent has not advertised `quota`, so the caller falls back
/// to Grove's own readers. `Some(None)` when it has, but reported nothing
/// Grove can show.
pub fn lookup(agent: &str) -> Option<Option<AgentUsage>> {
    let agents = AGENTS.lock().ok()?;
    let agent = canonical(agent);
    let entry = agents.get(&agent)?;
    Some(to_usage(&agent, &entry.pools).map(|mut usage| {
        usage.fetched_at = entry.fetched_at_iso.clone();
        usage.source = "live".to_string();
        usage
    }))
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pool {
    pool_id: String,
    #[serde(default)]
    label: Option<String>,
    /// A page where the user can see the pool's usage or manage its limits.
    #[serde(default, deserialize_with = "web_url")]
    url: Option<String>,
    #[serde(default)]
    meters: Vec<Meter>,
}

/// An `http(s)` URL, or `None` for anything else: an Agent's link is opened
/// in the user's browser, so no other scheme is kept, and a malformed one
/// does not cost the rest of the snapshot.
fn web_url<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value
        .as_str()
        .and_then(|url| url::Url::parse(url).ok())
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .map(String::from))
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Meter {
    meter_id: String,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    used_percent: Option<f64>,
    #[serde(default)]
    used: Option<f64>,
    #[serde(default)]
    limit: Option<f64>,
    #[serde(default)]
    remaining: Option<f64>,
    #[serde(default)]
    unit: Option<String>,
    #[serde(default)]
    window: Option<String>,
    #[serde(default)]
    resets_at: Option<String>,
    #[serde(default)]
    status: Option<String>,
}

impl Meter {
    /// An amount that is topped up rather than a share of a limit, such as
    /// bought credits.
    fn is_balance(&self) -> bool {
        self.remaining.is_some()
            && self.used_percent.is_none()
            && self.used.is_none()
            && self.limit.is_none()
    }

    /// Share of the limit still left, 0–100, when the meter says enough to
    /// tell.
    fn percentage_remaining(&self) -> Option<f32> {
        let used = self
            .used_percent
            .or(match (self.used, self.limit) {
                (Some(used), Some(limit)) if limit > 0.0 => Some(used / limit * 100.0),
                _ => None,
            })
            .or(match (self.remaining, self.limit) {
                (Some(remaining), Some(limit)) if limit > 0.0 => {
                    Some((limit - remaining) / limit * 100.0)
                }
                _ => None,
            })
            .or_else(|| (self.status.as_deref() == Some("exceeded")).then_some(100.0))?;
        Some(clamp_percent((100.0 - used) as f32))
    }
}

fn to_usage(agent: &str, pools: &[Pool]) -> Option<AgentUsage> {
    let mut usage = AgentUsage::new(agent);
    let several_pools = pools.len() > 1;
    let mut empty_balances = Vec::new();
    for pool in pools {
        let pool_label = pool.label.clone().unwrap_or_else(|| pool.pool_id.clone());
        if let Some(url) = &pool.url {
            usage.links.push(UsageLink {
                label: if several_pools {
                    format!("{pool_label} usage")
                } else {
                    "Usage & limits".to_string()
                },
                url: url.clone(),
            });
        }
        for meter in &pool.meters {
            let meter_label = meter
                .label
                .clone()
                .unwrap_or_else(|| meter.meter_id.clone());
            let label = if several_pools {
                format!("{pool_label} · {meter_label}")
            } else {
                meter_label
            };
            match meter.percentage_remaining() {
                Some(percentage_remaining) => {
                    let window = UsageWindow {
                        label,
                        percentage_remaining,
                        resets_in_seconds: meter
                            .resets_at
                            .as_deref()
                            .and_then(iso_to_seconds_remaining),
                        resets_at: meter.resets_at.clone(),
                        total_window_seconds: meter.window.as_deref().and_then(duration_seconds),
                    };
                    if meter.is_balance() {
                        empty_balances.push(window);
                    } else {
                        usage.windows.push(window);
                    }
                }
                // A balance or a count with no limit: show it as it is.
                None => {
                    if let Some(amount) = meter.remaining.or(meter.used) {
                        let unit = meter.unit.as_deref().unwrap_or_default();
                        usage.extras.push(ExtraInfo {
                            label,
                            value: format!("{amount} {unit}").trim().to_string(),
                        });
                    }
                }
            }
        }
    }
    // Having no credits is normal on a plan with limits of its own, so an empty
    // balance counts only when there is nothing else to go by.
    if usage.windows.is_empty() {
        usage.windows = empty_balances;
    }
    if !several_pools {
        usage.plan = pools.first().and_then(|pool| pool.label.clone());
    }
    usage.finalize()
}

/// Seconds in an ISO 8601 duration such as `PT5H`, `P7D` or `P1M` (a month
/// counts as 30 days, a year as 365).
fn duration_seconds(duration: &str) -> Option<i64> {
    let rest = duration.strip_prefix('P')?;
    let (date, time) = rest.split_once('T').unwrap_or((rest, ""));
    let mut total = 0f64;
    let mut parse = |part: &str, units: &[(char, f64)]| -> Option<()> {
        let mut number = String::new();
        for c in part.chars() {
            if c.is_ascii_digit() || c == '.' {
                number.push(c);
                continue;
            }
            let (_, seconds) = units.iter().find(|(unit, _)| *unit == c)?;
            total += number.parse::<f64>().ok()? * seconds;
            number.clear();
        }
        number.is_empty().then_some(())
    };
    parse(
        date,
        &[
            ('Y', 365.0 * 86400.0),
            ('M', 30.0 * 86400.0),
            ('W', 7.0 * 86400.0),
            ('D', 86400.0),
        ],
    )?;
    parse(time, &[('H', 3600.0), ('M', 60.0), ('S', 1.0)])?;
    (total > 0.0).then_some(total as i64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pool_links() {
        let meter = json!({ "meterId": "5h", "usedPercent": 40 });
        let pools: Vec<Pool> = serde_json::from_value(json!([
            { "poolId": "a", "label": "Pro", "url": "https://provider.example/usage", "meters": [meter] },
            { "poolId": "b", "url": "javascript:alert(1)", "meters": [meter] },
            { "poolId": "c", "url": 7, "meters": [meter] },
        ]))
        .unwrap();
        let usage = to_usage("agent", &pools).unwrap();
        assert_eq!(usage.links.len(), 1);
        assert_eq!(usage.links[0].label, "Pro usage");
        assert_eq!(usage.links[0].url, "https://provider.example/usage");

        let usage = to_usage("agent", &pools[..1]).unwrap();
        assert_eq!(usage.links[0].label, "Usage & limits");
    }

    #[test]
    fn durations() {
        assert_eq!(duration_seconds("PT5H"), Some(18000));
        assert_eq!(duration_seconds("P7D"), Some(604800));
        assert_eq!(duration_seconds("P1M"), Some(2592000));
        assert_eq!(duration_seconds("P1DT30M"), Some(88200));
        assert_eq!(duration_seconds("5h"), None);
        assert_eq!(duration_seconds("P"), None);
    }

    #[test]
    fn meters_become_windows_and_balances_extras() {
        let pools: Vec<Pool> = serde_json::from_value(json!([{
            "poolId": "max",
            "label": "Claude Max",
            "meters": [
                { "meterId": "5h", "label": "5-hour limit", "usedPercent": 30.4,
                  "window": "PT5H", "resetsAt": "2099-01-01T00:00:00Z" },
                { "meterId": "7d", "used": 90, "limit": 100 },
                { "meterId": "credits", "label": "Credits", "remaining": 12.5, "unit": "USD" },
                { "meterId": "hit", "status": "exceeded" }
            ]
        }]))
        .unwrap();
        let usage = to_usage("claude-acp", &pools).unwrap();
        assert_eq!(usage.plan.as_deref(), Some("Claude Max"));
        assert_eq!(usage.windows.len(), 3);
        assert_eq!(usage.windows[0].label, "5-hour limit");
        assert_eq!(usage.windows[0].percentage_remaining, 70.0);
        assert_eq!(usage.windows[0].total_window_seconds, Some(18000));
        assert_eq!(usage.windows[1].label, "7d");
        assert_eq!(usage.windows[1].percentage_remaining, 10.0);
        assert_eq!(usage.windows[2].percentage_remaining, 0.0);
        assert_eq!(usage.percentage_remaining, 0.0);
        assert_eq!(usage.extras[0].value, "12.5 USD");
    }

    #[test]
    fn several_pools_prefix_their_labels() {
        let pools: Vec<Pool> = serde_json::from_value(json!([
            { "poolId": "a", "label": "Kimi", "meters": [{ "meterId": "m", "usedPercent": 10 }] },
            { "poolId": "b", "meters": [{ "meterId": "m", "label": "Daily", "usedPercent": 50 }] }
        ]))
        .unwrap();
        let usage = to_usage("opencode", &pools).unwrap();
        assert_eq!(usage.plan, None);
        assert_eq!(usage.windows[0].label, "Kimi · m");
        assert_eq!(usage.windows[1].label, "b · Daily");
        assert_eq!(usage.percentage_remaining, 50.0);
    }

    #[test]
    fn an_empty_balance_does_not_use_up_the_plan() {
        let pools: Vec<Pool> = serde_json::from_value(json!([
            { "poolId": "codex", "meters": [
                { "meterId": "primary", "label": "Weekly limit", "usedPercent": 0, "window": "P7D" }
            ]},
            { "poolId": "credits", "label": "Credits", "state": "exhausted", "meters": [
                { "meterId": "balance", "unit": "credits", "remaining": 0, "status": "exceeded" }
            ]}
        ]))
        .unwrap();
        let usage = to_usage("codex", &pools).unwrap();
        assert_eq!(usage.windows.len(), 1);
        assert_eq!(usage.windows[0].label, "codex · Weekly limit");
        assert!(usage.extras.is_empty());
        assert_eq!(usage.percentage_remaining, 100.0);

        // An account that runs on credits alone is out of quota.
        let usage = to_usage("codex", &pools[1..]).unwrap();
        assert_eq!(usage.windows.len(), 1);
        assert_eq!(usage.percentage_remaining, 0.0);
    }

    #[test]
    fn nothing_to_show() {
        assert!(to_usage("x", &[]).is_none());
    }

    #[test]
    fn quota_exceeded_names_the_meter_and_uses_it_up() {
        let agent = "acp-quota-exceeded-agent";
        mark_supported(agent);
        store_snapshot(
            agent,
            json!([{ "poolId": "p", "label": "Pro", "meters": [
                { "meterId": "5h", "label": "5-hour limit", "usedPercent": 90,
                  "resetsAt": "2099-01-01T08:00:00Z" },
                { "meterId": "7d", "usedPercent": 10 }
            ]}]),
        );
        let message = quota_exceeded(agent, Some(&json!({ "poolId": "p", "meterId": "5h" })));
        assert!(
            message.starts_with("Quota exceeded: 5-hour limit. Resets "),
            "{message}"
        );
        let usage = lookup(agent).unwrap().unwrap();
        assert_eq!(usage.windows[0].percentage_remaining, 0.0);
        assert_eq!(usage.windows[1].percentage_remaining, 90.0);
        assert_eq!(usage.percentage_remaining, 0.0);

        assert_eq!(quota_exceeded("unknown-agent", None), "Quota exceeded.");
        assert_eq!(
            quota_exceeded("unknown-agent", Some(&json!({ "resetsAt": "bad" }))),
            "Quota exceeded."
        );
    }

    #[test]
    fn supported_agent_is_served_from_its_snapshot() {
        let agent = "acp-quota-test-agent";
        assert!(lookup(agent).is_none());
        mark_supported(agent);
        assert!(matches!(lookup(agent), Some(None)));
        store_snapshot(
            agent,
            json!([{ "poolId": "p", "meters": [{ "meterId": "m", "usedPercent": 25 }] }]),
        );
        let usage = lookup(agent).unwrap().unwrap();
        assert_eq!(usage.percentage_remaining, 75.0);
        assert!(usage.fetched_at.is_some());
    }
}
