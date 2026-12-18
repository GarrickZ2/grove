//! Model list middleware: plugin backends shape how an Agent's model list is
//! shown in Grove's model pickers.
//!
//! A plugin declares `contributes.modelMiddleware` (optionally narrowed to some
//! Agent ids) and the `agent:models` permission. When a picker shows an
//! Agent's models, plugins that cover the Agent are asked in installation
//! order with the models the Agent reported; the first to answer wins.
//! `null`, an error, a timeout or a malformed answer pass the request on.
//!
//! An answer renames models, replaces or extends their descriptions, adds
//! badges and a meter, styles the row, hides, disables or reorders models.
//! Model ids never change: what Grove sends to the Agent stays the Agent's own.
//! Styles are CSS, limited to properties and values that only change how the
//! row looks (no URLs, no layout escapes).

use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::quota_middleware::{agent_scope, manifest_of, Scope};

/// Backend method a model middleware implements.
pub const METHOD: &str = "models.annotate";
pub const PERMISSION: &str = "agent:models";
pub const DEFAULT_TIMEOUT_MS: u64 = 2_000;
/// Longest a plugin may make a picker wait.
pub const MAX_TIMEOUT_MS: u64 = 10_000;
/// How long an answer is kept when the plugin sets no `ttlSeconds`.
pub const DEFAULT_TTL_SECONDS: u64 = 60;
pub const MAX_TTL_SECONDS: u64 = 24 * 60 * 60;

const MAX_MODELS: usize = 500;
const MAX_BADGES: usize = 8;
const MAX_NAME: usize = 120;
const MAX_DESCRIPTION: usize = 500;
const MAX_BADGE_TEXT: usize = 48;
const MAX_TITLE: usize = 300;
const MAX_STYLE_VALUE: usize = 240;

/// CSS properties an answer may set. They change how text and boxes look,
/// never where they sit, so a plugin can't cover the rest of Grove.
const STYLE_PROPERTIES: &[&str] = &[
    "color",
    "background",
    "backgroundColor",
    "backgroundImage",
    "border",
    "borderColor",
    "borderWidth",
    "borderStyle",
    "borderRadius",
    "boxShadow",
    "outline",
    "outlineColor",
    "opacity",
    "filter",
    "padding",
    "fontWeight",
    "fontStyle",
    "fontSize",
    "fontFamily",
    "fontVariantNumeric",
    "letterSpacing",
    "lineHeight",
    "textDecoration",
    "textDecorationColor",
    "textTransform",
    "textShadow",
];

/// A usable `contributes.modelMiddleware` declaration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Declaration {
    pub scope: Scope,
    pub timeout_ms: u64,
}

/// The declaration in a manifest, or `None` when it declares no usable model
/// middleware (missing permission or backend, or a malformed declaration).
pub fn declaration(manifest: &Value) -> Option<Declaration> {
    let decl = manifest.get("contributes")?.get("modelMiddleware")?;
    let timeout_ms = match decl.get("timeoutMs") {
        None | Some(Value::Null) => DEFAULT_TIMEOUT_MS,
        Some(value) => value.as_u64()?.clamp(1, MAX_TIMEOUT_MS),
    };
    Some(Declaration {
        scope: agent_scope(manifest, "modelMiddleware", PERMISSION)?,
        timeout_ms,
    })
}

/// Whether an installed plugin declares a model middleware (any scope).
pub fn declared(plugin: &crate::storage::plugins::Plugin) -> bool {
    manifest_of(plugin).as_ref().and_then(declaration).is_some()
}

struct Candidate {
    plugin_id: String,
    timeout_ms: u64,
}

fn candidates(agent: &str) -> Vec<Candidate> {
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

/// One model as the Agent reported it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// An Agent's models and current model as its last session reported them
/// (the capability snapshot): the model setting's values, with their
/// descriptions, or else the older model list. Empty when no session has
/// reported any.
pub fn models_from_snapshot(snapshot: &Value) -> (Vec<ModelInfo>, Option<String>) {
    let text = |value: &Value| {
        value
            .as_str()
            .filter(|text| !text.is_empty())
            .map(str::to_string)
    };
    let setting = snapshot
        .get("config_options")
        .and_then(Value::as_array)
        .and_then(|options| {
            options.iter().find(|option| {
                option.get("type").and_then(Value::as_str) == Some("select")
                    && option
                        .get("category")
                        .and_then(Value::as_str)
                        .is_some_and(|category| category.eq_ignore_ascii_case("model"))
            })
        });
    if let Some(setting) = setting {
        let mut models = Vec::new();
        for entry in setting
            .get("options")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            // A group holds its values under `options`.
            let values = match entry.get("options").and_then(Value::as_array) {
                Some(group) => group.iter().collect::<Vec<_>>(),
                None => vec![entry],
            };
            for value in values {
                let Some(id) = value.get("value").and_then(text) else {
                    continue;
                };
                models.push(ModelInfo {
                    name: value
                        .get("name")
                        .and_then(text)
                        .unwrap_or_else(|| id.clone()),
                    description: value.get("description").and_then(text),
                    id,
                });
            }
        }
        return (models, setting.get("currentValue").and_then(text));
    }
    let listed = snapshot.get("models");
    let models = listed
        .and_then(|models| models.get("available"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|pair| {
            let id = pair.get(0).and_then(text)?;
            Some(ModelInfo {
                name: pair.get(1).and_then(text).unwrap_or_else(|| id.clone()),
                description: None,
                id,
            })
        })
        .collect();
    (
        models,
        listed
            .and_then(|models| models.get("current"))
            .and_then(text),
    )
}

pub type Style = BTreeMap<String, String>;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    Neutral,
    Info,
    Success,
    Warning,
    Danger,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Badge {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tone: Option<Tone>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style: Option<Style>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Meter {
    /// 0 to 1.
    pub value: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tone: Option<Tone>,
    /// A CSS color or gradient for the filled part.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Styles {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row: Option<Style>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<Style>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<Style>,
}

impl Styles {
    fn is_empty(&self) -> bool {
        self.row.is_none() && self.name.is_none() && self.description.is_none()
    }
}

/// How one model is shown. Fields left out keep what the Agent reported.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct ModelAnnotation {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// The description to show, already combined with the Agent's own when
    /// the plugin asked to append.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub disabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disabled_reason: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub badges: Vec<Badge>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meter: Option<Meter>,
    #[serde(skip_serializing_if = "Styles::is_empty")]
    pub styles: Styles,
}

/// What a picker applies to an Agent's model list.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ModelAnnotations {
    pub plugin_id: String,
    pub models: BTreeMap<String, ModelAnnotation>,
    /// Model ids to show first, in this order; the rest keep the Agent's order.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub order: Vec<String>,
    /// How long the picker may show this before asking again.
    pub ttl_seconds: u64,
}

// ── Wire format (what a plugin returns) ────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireBadge {
    text: String,
    #[serde(default)]
    tone: Option<Tone>,
    #[serde(default)]
    style: Option<HashMap<String, Value>>,
    #[serde(default)]
    title: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireMeter {
    value: f64,
    #[serde(default)]
    tone: Option<Tone>,
    #[serde(default)]
    color: Option<String>,
    #[serde(default)]
    label: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct WireStyles {
    #[serde(default)]
    row: Option<HashMap<String, Value>>,
    #[serde(default)]
    name: Option<HashMap<String, Value>>,
    #[serde(default)]
    description: Option<HashMap<String, Value>>,
}

#[derive(Deserialize, Default, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum DescriptionMode {
    #[default]
    Replace,
    Append,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireModel {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    description_mode: DescriptionMode,
    #[serde(default)]
    hidden: bool,
    /// `true`, or the reason shown for it.
    #[serde(default)]
    disabled: Option<Value>,
    #[serde(default)]
    badges: Vec<WireBadge>,
    #[serde(default)]
    meter: Option<WireMeter>,
    #[serde(default)]
    style: WireStyles,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireAnswer {
    #[serde(default)]
    models: HashMap<String, WireModel>,
    #[serde(default)]
    order: Vec<String>,
    #[serde(default)]
    ttl_seconds: Option<u64>,
}

fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        text.to_string()
    } else {
        let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

fn kebab_to_camel(key: &str) -> String {
    let mut out = String::with_capacity(key.len());
    let mut upper = false;
    for ch in key.trim().chars() {
        if ch == '-' {
            upper = !out.is_empty();
        } else if upper {
            out.extend(ch.to_uppercase());
            upper = false;
        } else {
            out.push(ch);
        }
    }
    out
}

/// A CSS value an answer may use: no URLs, scripts, imports or ways out of the
/// declaration.
pub fn safe_css_value(value: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > MAX_STYLE_VALUE {
        return None;
    }
    if !value
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || " #%().,-+_/*".contains(c))
    {
        return None;
    }
    let lower = value.to_ascii_lowercase();
    const BLOCKED: &[&str] = &[
        "url(",
        "image(",
        "image-set(",
        "element(",
        "expression",
        "attr(",
        "src(",
        "binding",
        "/*",
        "*/",
    ];
    if BLOCKED.iter().any(|blocked| lower.contains(blocked)) {
        return None;
    }
    Some(value.to_string())
}

fn style(raw: Option<HashMap<String, Value>>) -> Option<Style> {
    let mut out = Style::new();
    for (key, value) in raw? {
        let key = kebab_to_camel(&key);
        if !STYLE_PROPERTIES.contains(&key.as_str()) {
            continue;
        }
        let value = match value {
            Value::String(text) => text,
            Value::Number(number) => number.to_string(),
            _ => continue,
        };
        if let Some(value) = safe_css_value(&value) {
            out.insert(key, value);
        }
    }
    (!out.is_empty()).then_some(out)
}

fn optional_text(text: Option<String>, max: usize) -> Option<String> {
    text.map(|text| clip(&text, max)).filter(|t| !t.is_empty())
}

fn annotation(model: &ModelInfo, wire: WireModel) -> ModelAnnotation {
    let description = optional_text(wire.description, MAX_DESCRIPTION).map(|text| {
        match (wire.description_mode, model.description.as_deref()) {
            (DescriptionMode::Append, Some(own)) if !own.trim().is_empty() => {
                format!("{} {}", own.trim(), text)
            }
            _ => text,
        }
    });
    let (disabled, disabled_reason) = match wire.disabled {
        Some(Value::Bool(flag)) => (flag, None),
        Some(Value::String(reason)) => (true, optional_text(Some(reason), MAX_TITLE)),
        _ => (false, None),
    };
    let badges = wire
        .badges
        .into_iter()
        .filter_map(|badge| {
            let text = clip(&badge.text, MAX_BADGE_TEXT);
            (!text.is_empty()).then(|| Badge {
                text,
                tone: badge.tone,
                style: style(badge.style),
                title: optional_text(badge.title, MAX_TITLE),
            })
        })
        .take(MAX_BADGES)
        .collect();
    let meter = wire
        .meter
        .filter(|meter| meter.value.is_finite())
        .map(|meter| Meter {
            value: meter.value.clamp(0.0, 1.0),
            tone: meter.tone,
            color: meter.color.as_deref().and_then(safe_css_value),
            label: optional_text(meter.label, MAX_BADGE_TEXT),
        });
    ModelAnnotation {
        name: optional_text(wire.name, MAX_NAME),
        description,
        hidden: wire.hidden,
        disabled,
        disabled_reason,
        badges,
        meter,
        styles: Styles {
            row: style(wire.style.row),
            name: style(wire.style.name),
            description: style(wire.style.description),
        },
    }
}

/// What happened when one plugin was asked.
enum Answer {
    Hit(ModelAnnotations),
    Miss,
    Failed(String),
}

fn parse(plugin_id: &str, models: &[ModelInfo], value: Value) -> Answer {
    if value.is_null() {
        return Answer::Miss;
    }
    let wire: WireAnswer = match serde_json::from_value(value) {
        Ok(wire) => wire,
        Err(error) => return Answer::Failed(format!("invalid model answer: {error}")),
    };
    let by_id: HashMap<&str, &ModelInfo> = models.iter().map(|m| (m.id.as_str(), m)).collect();
    let mut annotated = BTreeMap::new();
    for (id, model) in wire.models {
        // Only models the Agent reported: a plugin can't add models.
        if let Some(info) = by_id.get(id.as_str()) {
            annotated.insert(id, annotation(info, model));
        }
    }
    let mut seen = std::collections::HashSet::new();
    let order = wire
        .order
        .into_iter()
        .filter(|id| by_id.contains_key(id.as_str()) && seen.insert(id.clone()))
        .collect();
    Answer::Hit(ModelAnnotations {
        plugin_id: plugin_id.to_string(),
        models: annotated,
        order,
        ttl_seconds: wire
            .ttl_seconds
            .unwrap_or(DEFAULT_TTL_SECONDS)
            .clamp(1, MAX_TTL_SECONDS),
    })
}

async fn ask(
    candidate: &Candidate,
    agent: &str,
    current: Option<&str>,
    models: &[ModelInfo],
) -> Answer {
    let response = super::backend::invoke_boxed(
        &candidate.plugin_id,
        None,
        METHOD,
        json!({ "agent": agent, "current": current, "models": models }),
        Some(candidate.timeout_ms),
    )
    .await;
    match response {
        Ok(value) => parse(&candidate.plugin_id, models, value),
        Err(error) => Answer::Failed(error.to_string()),
    }
}

// ── Cache ───────────────────────────────────────────────────────────────────

struct Cached {
    annotations: Option<ModelAnnotations>,
    at: Instant,
    ttl: Duration,
}

/// Keyed by plugin, Agent and the exact model list it was asked about. A
/// `None` remembers that the plugin passed, so a picker that polls doesn't
/// ask again before the default TTL.
static CACHE: Lazy<Mutex<HashMap<String, Cached>>> = Lazy::new(|| Mutex::new(HashMap::new()));

fn cache_key(plugin_id: &str, agent: &str, models: &[ModelInfo]) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    models.hash(&mut hasher);
    format!("{plugin_id}/{agent}/{:x}", hasher.finish())
}

/// How the plugins that cover `agent` want its model list shown, or `None`
/// when none of them answers. `models` is the list the Agent reported.
pub async fn annotate(
    agent: &str,
    current: Option<&str>,
    models: &[ModelInfo],
) -> Option<ModelAnnotations> {
    if models.is_empty() {
        return None;
    }
    let models = &models[..models.len().min(MAX_MODELS)];
    for candidate in candidates(agent) {
        let key = cache_key(&candidate.plugin_id, agent, models);
        let (fresh, stale) = {
            let cache = CACHE.lock().unwrap();
            match cache.get(&key) {
                Some(entry) if entry.at.elapsed() < entry.ttl => {
                    (Some(entry.annotations.clone()), None)
                }
                Some(entry) => (None, entry.annotations.clone()),
                None => (None, None),
            }
        };
        if let Some(fresh) = fresh {
            match fresh {
                Some(hit) => return Some(hit),
                None => continue,
            }
        }
        match ask(&candidate, agent, current, models).await {
            Answer::Hit(hit) => {
                CACHE.lock().unwrap().insert(
                    key,
                    Cached {
                        annotations: Some(hit.clone()),
                        at: Instant::now(),
                        ttl: Duration::from_secs(hit.ttl_seconds),
                    },
                );
                return Some(hit);
            }
            Answer::Miss => {
                CACHE.lock().unwrap().insert(
                    key,
                    Cached {
                        annotations: None,
                        at: Instant::now(),
                        ttl: Duration::from_secs(DEFAULT_TTL_SECONDS),
                    },
                );
            }
            Answer::Failed(reason) => {
                eprintln!("[plugin:{}] {METHOD}: {reason}", candidate.plugin_id);
                // Keep showing the last good answer rather than flickering
                // back to the plain list on one slow reply.
                if let Some(stale) = stale {
                    return Some(stale);
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(decl: Value, perms: &[&str]) -> Value {
        json!({
            "permissions": perms,
            "contributes": { "backend": { "command": "node" }, "modelMiddleware": decl },
        })
    }

    fn models() -> Vec<ModelInfo> {
        vec![
            ModelInfo {
                id: "seed".into(),
                name: "Seed".into(),
                description: Some("Fast".into()),
            },
            ModelInfo {
                id: "gpt".into(),
                name: "GPT".into(),
                description: None,
            },
        ]
    }

    fn hit(value: Value) -> ModelAnnotations {
        match parse("p", &models(), value) {
            Answer::Hit(hit) => hit,
            Answer::Miss => panic!("miss"),
            Answer::Failed(reason) => panic!("failed: {reason}"),
        }
    }

    #[test]
    fn declaration_needs_permission_backend_and_caps_timeout() {
        let decl = declaration(&manifest(
            json!({ "agents": ["claude"], "timeoutMs": 99_999 }),
            &[PERMISSION],
        ))
        .unwrap();
        assert_eq!(decl.scope, Scope::Agents(vec!["claude-acp".into()]));
        assert_eq!(decl.timeout_ms, MAX_TIMEOUT_MS);
        assert!(declaration(&manifest(json!({}), &["agent:quota"])).is_none());
        let no_backend = json!({
            "permissions": [PERMISSION],
            "contributes": { "modelMiddleware": {} },
        });
        assert!(declaration(&no_backend).is_none());
        assert_eq!(
            declaration(&manifest(json!({}), &[PERMISSION]))
                .unwrap()
                .scope,
            Scope::All
        );
    }

    #[test]
    fn parse_keeps_only_reported_models_and_shapes_them() {
        let answer = hit(json!({
            "models": {
                "seed": {
                    "name": "Seed Code",
                    "description": "· 50% load",
                    "descriptionMode": "append",
                    "disabled": "Overloaded",
                    "badges": [{ "text": "0.01x", "tone": "success" }, { "text": "  " }],
                    "meter": { "value": 1.7, "color": "linear-gradient(90deg, #22c55e, #ef4444)" },
                },
                "gpt": { "hidden": true, "description": "Beta" },
                "invented": { "name": "Not reported" },
            },
            "order": ["gpt", "nope", "gpt", "seed"],
            "ttlSeconds": 0,
        }));
        let seed = &answer.models["seed"];
        assert_eq!(seed.name.as_deref(), Some("Seed Code"));
        assert_eq!(seed.description.as_deref(), Some("Fast · 50% load"));
        assert!(seed.disabled);
        assert_eq!(seed.disabled_reason.as_deref(), Some("Overloaded"));
        assert_eq!(seed.badges.len(), 1);
        assert_eq!(seed.badges[0].tone, Some(Tone::Success));
        let meter = seed.meter.as_ref().unwrap();
        assert_eq!(meter.value, 1.0);
        assert!(meter
            .color
            .as_deref()
            .unwrap()
            .starts_with("linear-gradient"));
        // Append with no description of its own is just the plugin's text.
        assert_eq!(answer.models["gpt"].description.as_deref(), Some("Beta"));
        assert!(answer.models["gpt"].hidden);
        assert!(!answer.models.contains_key("invented"));
        assert_eq!(answer.order, vec!["gpt".to_string(), "seed".to_string()]);
        assert_eq!(answer.ttl_seconds, 1);
    }

    #[test]
    fn styles_keep_only_safe_properties_and_values() {
        let answer = hit(json!({
            "models": { "seed": {
                "style": {
                    "name": {
                        "color": "#ff5500",
                        "font-weight": 700,
                        "position": "fixed",
                        "background": "url(https://example.com/x.png)",
                        "backgroundImage": "linear-gradient(red, blue)",
                    },
                    "row": { "background": "rgb(0 0 0 / 10%)", "boxShadow": "0 0 0 1px red; position: fixed" },
                },
                "badges": [{ "text": "hot", "style": { "color": "expression(alert(1))", "borderRadius": "999px" } }],
            } },
        }));
        let seed = &answer.models["seed"];
        let name = seed.styles.name.as_ref().unwrap();
        assert_eq!(name.get("color").map(String::as_str), Some("#ff5500"));
        assert_eq!(name.get("fontWeight").map(String::as_str), Some("700"));
        assert!(name.contains_key("backgroundImage"));
        assert!(!name.contains_key("position"));
        assert!(!name.contains_key("background"));
        let row = seed.styles.row.as_ref().unwrap();
        assert!(row.contains_key("background"));
        assert!(!row.contains_key("boxShadow"));
        let badge = seed.badges[0].style.as_ref().unwrap();
        assert!(!badge.contains_key("color"));
        assert_eq!(badge.get("borderRadius").map(String::as_str), Some("999px"));
    }

    #[test]
    fn parse_null_and_malformed() {
        assert!(matches!(parse("p", &models(), Value::Null), Answer::Miss));
        assert!(matches!(
            parse("p", &models(), json!({ "models": [] })),
            Answer::Failed(_)
        ));
        assert!(matches!(
            parse(
                "p",
                &models(),
                json!({ "models": { "seed": { "badges": [{ "tone": "loud" }] } } })
            ),
            Answer::Failed(_)
        ));
    }

    #[test]
    fn the_snapshot_gives_ids_with_names() {
        // The older model list: names only.
        let (models, current) = models_from_snapshot(&json!({
            "config_options": [],
            "models": { "available": [["opus", "Opus 5.5"], ["sonnet", ""]], "current": "sonnet" }
        }));
        assert_eq!(current.as_deref(), Some("sonnet"));
        assert_eq!(models[0].name, "Opus 5.5");
        assert_eq!(models[1].name, "sonnet");
        // Nothing reported yet.
        assert_eq!(models_from_snapshot(&json!({})), (vec![], None));
    }
}
