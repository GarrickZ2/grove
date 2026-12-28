//! Antigravity agent — quota through the Google sign-in Antigravity keeps.
//!
//! Follows the Raycast "Agent Usage" extension: read the OAuth credentials
//! Antigravity stores (macOS login keychain `gemini` / `antigravity`, else
//! `~/.gemini/antigravity-cli/antigravity-oauth-token`), refresh an expired
//! access token in memory only (never written back), then ask Cloud Code for
//! `retrieveUserQuotaSummary`, plus the plan and account email.

use super::super::{
    clamp_percent, iso_to_seconds_remaining, AcpQuotaProvider, AgentUsage, ExtraInfo, UsageWindow,
    HTTP_TIMEOUT_GEMINI,
};
use base64::Engine;
use once_cell::sync::Lazy;
use serde_json::Value;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const QUOTA_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";
const LOAD_CODE_ASSIST_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";
const USERINFO_URL: &str = "https://openidconnect.googleapis.com/v1/userinfo";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";

// Antigravity's installed-app public OAuth client (RFC 8252): not a user secret.
const CLIENT_ID: &str = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com";
const CLIENT_SECRET: &str = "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";

const KEYRING_PREFIX: &str = "go-keyring-base64:";
const TOKEN_FILE: &str = ".gemini/antigravity-cli/antigravity-oauth-token";
/// Treat a token this close to expiry as expired.
const EXPIRY_SKEW: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq)]
struct OAuthToken {
    access_token: String,
    refresh_token: Option<String>,
    /// RFC 3339.
    expiry: Option<String>,
}

/// An access token refreshed here, tied to the credential it came from.
struct Refreshed {
    access_token: String,
    expires_at: Instant,
    credential_key: String,
}

static REFRESHED: Lazy<Mutex<Option<Refreshed>>> = Lazy::new(|| Mutex::new(None));

pub struct AntigravityProvider;

impl AcpQuotaProvider for AntigravityProvider {
    fn provider_id(&self) -> &str {
        "antigravity"
    }

    fn quota_id(&self, _model: Option<&str>) -> String {
        "antigravity".to_string()
    }

    fn fetch_usage(&self, _model: Option<&str>) -> Result<AgentUsage, String> {
        let token = read_credentials().ok_or("antigravity credentials not found")?;
        let http = ureq::AgentBuilder::new()
            .timeout(HTTP_TIMEOUT_GEMINI)
            .build();
        let access_token = access_token(&http, &token)?;

        let quota = post_json(&http, QUOTA_URL, &access_token)
            .map_err(|e| format!("retrieveUserQuotaSummary failed: {e}"))?;
        let plan = post_json(&http, LOAD_CODE_ASSIST_URL, &access_token)
            .ok()
            .and_then(|v| plan_of(&v));
        let email = http
            .get(USERINFO_URL)
            .set("Authorization", &format!("Bearer {access_token}"))
            .call()
            .ok()
            .and_then(|r| r.into_json::<Value>().ok())
            .and_then(|v| v.get("email").and_then(Value::as_str).map(str::to_string));

        let mut usage = usage_from_summary(&quota).ok_or("no quota buckets in response")?;
        usage.plan = plan;
        if let Some(email) = email {
            usage.extras.push(ExtraInfo {
                label: "Account".into(),
                value: email,
            });
        }
        usage.finalize().ok_or_else(|| "no quota buckets".into())
    }
}

fn post_json(http: &ureq::Agent, url: &str, access_token: &str) -> Result<Value, String> {
    http.post(url)
        .set("Authorization", &format!("Bearer {access_token}"))
        .set("User-Agent", &user_agent())
        .send_json(serde_json::json!({}))
        .map_err(|e| e.to_string())?
        .into_json()
        .map_err(|e| format!("parse quota response: {e}"))
}

fn user_agent() -> String {
    format!(
        "antigravity/1.11.3 {}/{}",
        std::env::consts::OS,
        std::env::consts::ARCH
    )
}

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------

fn read_credentials() -> Option<OAuthToken> {
    #[cfg(target_os = "macos")]
    if let Some(token) = read_keychain().as_deref().and_then(parse_secret) {
        return Some(token);
    }
    let path = dirs::home_dir()?.join(TOKEN_FILE);
    parse_secret(&std::fs::read_to_string(path).ok()?)
}

#[cfg(target_os = "macos")]
fn read_keychain() -> Option<String> {
    let output = std::process::Command::new("security")
        .args([
            "find-generic-password",
            "-a",
            "antigravity",
            "-s",
            "gemini",
            "-w",
        ])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8(output.stdout).ok())
        .flatten()
}

/// The stored secret: JSON `{ token: { access_token, refresh_token, expiry } }`,
/// optionally wrapped as `go-keyring-base64:<base64>`.
fn parse_secret(secret: &str) -> Option<OAuthToken> {
    let mut text = secret.trim().to_string();
    if let Some(encoded) = text.strip_prefix(KEYRING_PREFIX) {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded.trim())
            .ok()?;
        text = String::from_utf8(bytes).ok()?;
    }
    let value: Value = serde_json::from_str(&text).ok()?;
    let token = value.get("token")?;
    let field = |name: &str| {
        token
            .get(name)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    Some(OAuthToken {
        access_token: field("access_token")?,
        refresh_token: field("refresh_token"),
        expiry: field("expiry"),
    })
}

fn is_fresh(token: &OAuthToken, now: chrono::DateTime<chrono::Utc>) -> bool {
    token
        .expiry
        .as_deref()
        .and_then(|e| chrono::DateTime::parse_from_rfc3339(e).ok())
        .is_some_and(|expiry| {
            expiry.with_timezone(&chrono::Utc) - chrono::Duration::from_std(EXPIRY_SKEW).unwrap()
                > now
        })
}

/// The stored access token while it is fresh, else one refreshed in memory.
fn access_token(http: &ureq::Agent, token: &OAuthToken) -> Result<String, String> {
    if is_fresh(token, chrono::Utc::now()) {
        return Ok(token.access_token.clone());
    }
    let refresh = token
        .refresh_token
        .as_deref()
        .ok_or("antigravity access_token expired")?;
    let mut cached = REFRESHED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(c) = cached.as_ref() {
        if c.credential_key == refresh && c.expires_at > Instant::now() + EXPIRY_SKEW {
            return Ok(c.access_token.clone());
        }
    }
    let data: Value = http
        .post(TOKEN_URL)
        .send_form(&[
            ("client_id", CLIENT_ID),
            ("client_secret", CLIENT_SECRET),
            ("refresh_token", refresh),
            ("grant_type", "refresh_token"),
        ])
        .map_err(|e| format!("antigravity token refresh failed: {e}"))?
        .into_json()
        .map_err(|e| format!("parse token response: {e}"))?;
    let access = data
        .get("access_token")
        .and_then(Value::as_str)
        .ok_or("missing access_token")?
        .to_string();
    let expires_in = data.get("expires_in").and_then(Value::as_u64).unwrap_or(0);
    *cached = Some(Refreshed {
        access_token: access.clone(),
        expires_at: Instant::now() + Duration::from_secs(expires_in),
        credential_key: refresh.to_string(),
    });
    Ok(access)
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/// `paidTier.name`, else `currentTier.name`, from `loadCodeAssist`.
fn plan_of(value: &Value) -> Option<String> {
    ["paidTier", "currentTier"].iter().find_map(|tier| {
        value
            .get(tier)?
            .get("name")?
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    })
}

/// One window per bucket, labelled `<group> · <limit>`. Accepts `{ groups }`,
/// `{ response: { groups } }` and `{ summary: { groups } }`.
fn usage_from_summary(value: &Value) -> Option<AgentUsage> {
    let container = value
        .get("response")
        .or_else(|| value.get("summary"))
        .unwrap_or(value);
    let mut usage = AgentUsage::new("antigravity-acp");
    for group in container.get("groups")?.as_array()? {
        let group_name = group
            .get("displayName")
            .and_then(Value::as_str)
            .unwrap_or("Quota");
        let first = usage.windows.len();
        for bucket in group
            .get("buckets")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(fraction) = bucket.get("remainingFraction").and_then(Value::as_f64) else {
                continue;
            };
            let name = bucket
                .get("displayName")
                .and_then(Value::as_str)
                .unwrap_or("Limit");
            let window = bucket.get("window").and_then(Value::as_str).unwrap_or("");
            let resets_at = bucket
                .get("resetTime")
                .and_then(Value::as_str)
                .map(str::to_string);
            usage.windows.push(UsageWindow {
                label: format!("{group_name} · {}", short_limit_name(name)),
                percentage_remaining: clamp_percent(fraction as f32 * 100.0),
                resets_in_seconds: resets_at.as_deref().and_then(iso_to_seconds_remaining),
                resets_at,
                total_window_seconds: window_seconds(name).or_else(|| window_seconds(window)),
            });
        }
        // The API lists the weekly limit first; show the shortest one first,
        // as for the other Agents. Limits of unknown length stay last.
        usage.windows[first..].sort_by_key(|w| w.total_window_seconds.unwrap_or(i64::MAX));
    }
    (!usage.windows.is_empty()).then_some(usage)
}

/// "Weekly Limit Remaining" → "Weekly".
fn short_limit_name(name: &str) -> String {
    let trimmed = name
        .trim()
        .trim_end_matches("Remaining")
        .trim()
        .trim_end_matches("Limit")
        .trim();
    if trimmed.is_empty() {
        name.trim().to_string()
    } else {
        trimmed.to_string()
    }
}

fn window_seconds(text: &str) -> Option<i64> {
    let t = text.to_ascii_lowercase().replace(['_', '-'], " ");
    if t.contains("week") {
        Some(7 * 86_400)
    } else if t.contains("five hour") || t.contains("5 hour") || t.contains("5h") {
        Some(5 * 3_600)
    } else if t.contains("day") || t.contains("daily") {
        Some(86_400)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_parses_plain_and_keyring_wrapped() {
        let json = r#"{"token":{"access_token":"a","refresh_token":"r","expiry":"2026-12-09T00:00:00Z"},"auth_method":"oauth"}"#;
        let expected = OAuthToken {
            access_token: "a".into(),
            refresh_token: Some("r".into()),
            expiry: Some("2026-12-09T00:00:00Z".into()),
        };
        assert_eq!(parse_secret(json), Some(expected.clone()));
        let wrapped = format!(
            "{KEYRING_PREFIX}{}\n",
            base64::engine::general_purpose::STANDARD.encode(json)
        );
        assert_eq!(parse_secret(&wrapped), Some(expected));
        assert_eq!(parse_secret(r#"{"token":{}}"#), None);
    }

    #[test]
    fn freshness_respects_expiry() {
        let now = chrono::Utc::now();
        let token = |expiry: Option<String>| OAuthToken {
            access_token: "a".into(),
            refresh_token: None,
            expiry,
        };
        assert!(is_fresh(
            &token(Some((now + chrono::Duration::hours(1)).to_rfc3339())),
            now
        ));
        assert!(!is_fresh(
            &token(Some((now + chrono::Duration::seconds(30)).to_rfc3339())),
            now
        ));
        assert!(!is_fresh(&token(None), now));
    }

    #[test]
    fn summary_becomes_one_window_per_bucket() {
        let value = serde_json::json!({
            "response": {
                "groups": [
                    {
                        "displayName": "Gemini Models",
                        "buckets": [
                            {"displayName": "Weekly Limit Remaining", "remainingFraction": 0.79,
                             "resetTime": "2026-12-15T07:07:00Z", "window": "WEEKLY"},
                            {"displayName": "Five Hour Limit Remaining", "remainingFraction": 0.97}
                        ]
                    },
                    {"displayName": "Claude and GPT models", "buckets": [
                        {"displayName": "Weekly Limit Remaining", "remainingFraction": 1.0},
                        {"displayName": "Disabled"}
                    ]},
                    {"displayName": "Empty", "buckets": []}
                ]
            }
        });
        let usage = usage_from_summary(&value).unwrap().finalize().unwrap();
        let labels: Vec<_> = usage.windows.iter().map(|w| w.label.as_str()).collect();
        assert_eq!(
            labels,
            [
                "Gemini Models · Five Hour",
                "Gemini Models · Weekly",
                "Claude and GPT models · Weekly"
            ]
        );
        assert_eq!(usage.percentage_remaining, 79.0);
        assert_eq!(usage.windows[0].total_window_seconds, Some(5 * 3_600));
        assert_eq!(usage.windows[1].total_window_seconds, Some(7 * 86_400));
        assert_eq!(
            usage.windows[1].resets_at.as_deref(),
            Some("2026-12-15T07:07:00Z")
        );
    }

    #[test]
    fn summary_without_figures_gives_nothing() {
        assert!(usage_from_summary(&serde_json::json!({"groups": []})).is_none());
        assert!(usage_from_summary(&serde_json::json!({})).is_none());
    }

    #[test]
    fn plan_prefers_paid_tier() {
        let v = serde_json::json!({"currentTier": {"name": "Free"}, "paidTier": {"name": "Google AI Pro"}});
        assert_eq!(plan_of(&v).as_deref(), Some("Google AI Pro"));
        let v = serde_json::json!({"currentTier": {"name": "Free"}});
        assert_eq!(plan_of(&v).as_deref(), Some("Free"));
    }
}
