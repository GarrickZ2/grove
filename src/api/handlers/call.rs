//! Agent Call: a realtime voice service (ElevenLabs Agents) in front of a
//! Session's Agent. The browser holds the call; Grove signs each call in to
//! the voice Agent picked in Settings. The Agent's settings are the user's:
//! Settings reads them from ElevenLabs and writes them back only on Sync, and
//! a call overrides none of them.
//!
//! The voice Agent does no work itself. Its four client tools run in the
//! browser and act on the Session: send the user's words, stop the turn,
//! answer a permission request, read the latest reply.

use axum::{http::StatusCode, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::storage::ai::{self, ProviderProfile};
use crate::storage::config;

/// The name of an Agent Grove makes; the user renames it in Settings.
const AGENT_NAME: &str = "Grove Call";
/// ElevenLabs re-engages after this much silence (its maximum); the browser
/// also reports activity so the line stays quiet while the Agent works.
const TURN_TIMEOUT_SECS: u32 = 30;

type ApiResult<T> = Result<Json<T>, (StatusCode, Json<Value>)>;

fn fail(status: StatusCode, message: impl Into<String>) -> (StatusCode, Json<Value>) {
    (status, Json(json!({ "message": message.into() })))
}

fn no_voice_service() -> (StatusCode, Json<Value>) {
    (
        StatusCode::CONFLICT,
        Json(json!({
            "message": "Connect ElevenLabs to make calls.",
            "code": "no_voice_service",
        })),
    )
}

fn is_elevenlabs(provider: &ProviderProfile) -> bool {
    provider.provider_type.eq_ignore_ascii_case("elevenlabs")
}

/// The configured provider, or the first ElevenLabs one there is.
fn call_provider(configured: &str) -> Option<ProviderProfile> {
    let providers = ai::load_providers().providers;
    providers
        .iter()
        .find(|p| p.id == configured && is_elevenlabs(p))
        .or_else(|| providers.iter().find(|p| is_elevenlabs(p)))
        .cloned()
}

// ─── Settings ───────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct CallSettingsDto {
    #[serde(default = "enabled_by_default")]
    pub enabled: bool,
    #[serde(default)]
    pub provider_id: String,
    /// The voice Agent calls use; empty until one is picked or made.
    #[serde(default)]
    pub agent_id: String,
}

fn enabled_by_default() -> bool {
    true
}

/// The Agent picked for this provider's account, if any.
fn selected_agent(call: &config::CallConfig, provider: &ProviderProfile) -> Option<String> {
    (call.agent_provider_id == provider.id && is_agent_id(&call.agent_id))
        .then(|| call.agent_id.clone())
}

/// The Agent a request names, else the picked one. The page names the one it
/// shows, so settings never land on another Agent picked in the meantime.
fn named_agent(
    agent_id: &str,
    call: &config::CallConfig,
    provider: &ProviderProfile,
) -> Option<String> {
    if agent_id.is_empty() {
        selected_agent(call, provider)
    } else {
        is_agent_id(agent_id).then(|| agent_id.to_string())
    }
}

#[derive(Debug, Deserialize)]
pub struct CallAgentQuery {
    #[serde(default)]
    pub agent_id: String,
}

fn settings_dto(call: &config::CallConfig) -> CallSettingsDto {
    let provider = call_provider(&call.provider_id);
    CallSettingsDto {
        enabled: !call.disabled,
        agent_id: provider
            .as_ref()
            .and_then(|p| selected_agent(call, p))
            .unwrap_or_default(),
        provider_id: provider.map(|p| p.id).unwrap_or_default(),
    }
}

pub async fn get_settings() -> Json<CallSettingsDto> {
    Json(settings_dto(&config::load_config().call))
}

pub async fn save_settings(Json(req): Json<CallSettingsDto>) -> ApiResult<CallSettingsDto> {
    if !req.provider_id.is_empty()
        && !ai::get_provider(&req.provider_id).is_some_and(|p| is_elevenlabs(&p))
    {
        return Err(fail(
            StatusCode::BAD_REQUEST,
            "Calls need an ElevenLabs provider.",
        ));
    }
    if !req.agent_id.is_empty() && !is_agent_id(&req.agent_id) {
        return Err(fail(StatusCode::BAD_REQUEST, "Not an agent id."));
    }
    let provider = call_provider(&req.provider_id);
    let mut edit = config::edit_config()
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    edit.call.disabled = !req.enabled;
    edit.call.provider_id = req.provider_id;
    edit.call.agent_id = req.agent_id;
    edit.call.agent_provider_id = provider.map(|p| p.id).unwrap_or_default();
    let saved = edit
        .save()
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(settings_dto(&saved.call)))
}

/// ElevenLabs ids (agents, voices, tools) are letters, digits, `_` and `-`;
/// anything else never reaches a URL.
fn is_agent_id(id: &str) -> bool {
    is_conversation_id(id)
}

/// Runs a blocking ElevenLabs exchange off the async runtime.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, (StatusCode, Json<Value>)> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|message| fail(StatusCode::BAD_GATEWAY, message))
}

fn current_provider() -> Result<ProviderProfile, (StatusCode, Json<Value>)> {
    call_provider(&config::load_config().call.provider_id).ok_or_else(no_voice_service)
}

// ─── What ElevenLabs offers ─────────────────────────────────────────────────

#[derive(Debug, Serialize, PartialEq)]
pub struct CallLanguage {
    pub code: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
pub struct CallVoiceModel {
    pub model_id: String,
    pub name: String,
    pub languages: Vec<CallLanguage>,
}

#[derive(Debug, Serialize)]
pub struct CallModelsResponse {
    pub models: Vec<CallVoiceModel>,
}

/// The voice models an Agent can speak with, and each one's languages.
pub async fn models() -> ApiResult<CallModelsResponse> {
    let provider = current_provider()?;
    let models =
        blocking(move || request(&provider, "GET", "models", None).map_err(|e| e.message()))
            .await?;
    Ok(Json(CallModelsResponse {
        models: voice_models(&models),
    }))
}

fn voice_models(models: &Value) -> Vec<CallVoiceModel> {
    models
        .as_array()
        .into_iter()
        .flatten()
        .filter(|model| model.get("can_do_text_to_speech").and_then(Value::as_bool) == Some(true))
        .filter_map(|model| {
            let model_id = model.get("model_id")?.as_str()?.to_string();
            Some(CallVoiceModel {
                name: model
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or(&model_id)
                    .to_string(),
                languages: model_languages(model),
                model_id,
            })
        })
        .collect()
}

fn model_languages(model: &Value) -> Vec<CallLanguage> {
    model
        .get("languages")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|language| {
            let code = language
                .get("language_id")?
                .as_str()?
                .trim()
                .to_ascii_lowercase();
            if code.is_empty() {
                return None;
            }
            let name = language
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(&code)
                .to_string();
            Some(CallLanguage { code, name })
        })
        .collect()
}

#[derive(Debug, Serialize, PartialEq)]
pub struct CallLlm {
    pub id: String,
    pub deprecated: bool,
    /// What ElevenLabs moves a deprecated model to.
    pub replacement: String,
}

#[derive(Debug, Serialize)]
pub struct CallLlmsResponse {
    pub llms: Vec<CallLlm>,
}

/// The language models ElevenLabs runs an Agent on.
pub async fn llms() -> ApiResult<CallLlmsResponse> {
    let provider = current_provider()?;
    let list = blocking(move || {
        request(&provider, "GET", "convai/llm/list", None).map_err(|e| e.message())
    })
    .await?;
    Ok(Json(CallLlmsResponse {
        llms: llm_list(&list),
    }))
}

fn llm_list(list: &Value) -> Vec<CallLlm> {
    list.get("llms")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|llm| llm.get("is_checkpoint").and_then(Value::as_bool) != Some(true))
        .filter_map(|llm| {
            let id = llm.get("llm")?.as_str()?.to_string();
            // A model of the user's own needs its server set in ElevenLabs.
            if id == "custom-llm" {
                return None;
            }
            let deprecation = llm.get("deprecation_info");
            Some(CallLlm {
                deprecated: deprecation
                    .and_then(|d| d.get("is_deprecated"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                replacement: deprecation
                    .and_then(|d| d.get("replacement_model"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                id,
            })
        })
        .collect()
}

// ─── Voices: the account's own and the shared library ───────────────────────

#[derive(Debug, Serialize, Deserialize, Default, Clone, PartialEq)]
pub struct CallVoice {
    pub voice_id: String,
    #[serde(default)]
    pub name: String,
    /// Set for a library voice: whose it is, so it can be added to the account.
    #[serde(default)]
    pub owner_id: String,
    #[serde(default)]
    pub preview_url: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub locale: String,
    #[serde(default)]
    pub accent: String,
    #[serde(default)]
    pub gender: String,
    #[serde(default)]
    pub age: String,
    #[serde(default)]
    pub use_case: String,
    #[serde(default)]
    pub descriptive: String,
    #[serde(default)]
    pub category: String,
    /// Other languages the voice is verified to speak.
    #[serde(default)]
    pub languages: Vec<String>,
    /// How many people added it (library voices).
    #[serde(default)]
    pub users: Option<i64>,
    /// Each language the voice is verified in, with the voice model it was
    /// verified on.
    #[serde(default)]
    pub verified: Vec<VerifiedLanguage>,
    /// A library voice only paid ElevenLabs plans can use.
    #[serde(default)]
    pub paid_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VerifiedLanguage {
    pub language: String,
    #[serde(default)]
    pub model_id: String,
}

#[derive(Debug, Deserialize)]
pub struct CallVoicesQuery {
    /// `mine` (the account's voices) or `explore` (the shared library).
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub search: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub gender: String,
    #[serde(default)]
    pub age: String,
    #[serde(default)]
    pub use_case: String,
    /// The `next` of the previous page.
    #[serde(default)]
    pub next: String,
}

#[derive(Debug, Serialize)]
pub struct CallVoicesResponse {
    pub voices: Vec<CallVoice>,
    /// The ElevenLabs plan of the account (`free`, `starter`, ...); empty
    /// when it couldn't be read.
    pub tier: String,
    pub total: Option<i64>,
    /// Pass back as `next` for the following page; absent on the last.
    pub next: Option<String>,
}

pub async fn voices(
    axum::extract::Query(query): axum::extract::Query<CallVoicesQuery>,
) -> ApiResult<CallVoicesResponse> {
    let provider = current_provider()?;
    blocking(move || list_call_voices(&provider, &query))
        .await
        .map(Json)
}

fn query_string(pairs: &[(&str, &str)]) -> String {
    let mut out = url::form_urlencoded::Serializer::new(String::new());
    for (key, value) in pairs {
        if !value.trim().is_empty() {
            out.append_pair(key, value.trim());
        }
    }
    out.finish()
}

fn list_call_voices(
    provider: &ProviderProfile,
    query: &CallVoicesQuery,
) -> Result<CallVoicesResponse, String> {
    if query.source == "explore" {
        let page = query.next.parse::<u32>().unwrap_or(0).to_string();
        let path = format!(
            "shared-voices?{}",
            query_string(&[
                ("page_size", "30"),
                ("page", &page),
                ("search", &query.search),
                ("language", &query.language),
                ("gender", &query.gender),
                ("age", &query.age),
                ("use_cases", &query.use_case),
            ])
        );
        let value = request(provider, "GET", &path, None).map_err(|e| e.message())?;
        let more = value.get("has_more").and_then(Value::as_bool) == Some(true);
        return Ok(CallVoicesResponse {
            tier: account_tier(provider),
            voices: value
                .get("voices")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(library_voice)
                .collect(),
            total: value.get("total_count").and_then(Value::as_i64),
            next: more.then(|| (page.parse::<u32>().unwrap_or(0) + 1).to_string()),
        });
    }
    let path = format!(
        "v2/voices?{}",
        query_string(&[
            ("page_size", "50"),
            ("include_total_count", "true"),
            ("search", &query.search),
            ("next_page_token", &query.next),
        ])
    );
    let value = request(provider, "GET", &path, None).map_err(|e| e.message())?;
    let wanted = |voice: &CallVoice| {
        let matches = |want: &str, have: &str| want.is_empty() || want.eq_ignore_ascii_case(have);
        (query.language.is_empty()
            || voice.language.eq_ignore_ascii_case(&query.language)
            || voice
                .languages
                .iter()
                .any(|l| l.eq_ignore_ascii_case(&query.language)))
            && matches(&query.gender, &voice.gender)
            && matches(&query.age, &voice.age)
            && matches(&query.use_case, &voice.use_case)
    };
    Ok(CallVoicesResponse {
        tier: account_tier(provider),
        voices: value
            .get("voices")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(account_voice)
            .filter(wanted)
            .collect(),
        // ElevenLabs counts all of the account's voices, not the filtered ones.
        total: [&query.language, &query.gender, &query.age, &query.use_case]
            .iter()
            .all(|filter| filter.is_empty())
            .then(|| value.get("total_count").and_then(Value::as_i64))
            .flatten(),
        next: value
            .get("next_page_token")
            .and_then(Value::as_str)
            .filter(|token| !token.is_empty())
            .filter(|_| value.get("has_more").and_then(Value::as_bool) != Some(false))
            .map(str::to_string),
    })
}

fn text_at(value: &Value, pointer: &str) -> String {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string()
}

/// The account's ElevenLabs plan, e.g. `free`.
fn account_tier(provider: &ProviderProfile) -> String {
    request(provider, "GET", "user/subscription", None)
        .map(|value| text_at(&value, "/tier").to_ascii_lowercase())
        .unwrap_or_default()
}

fn verified(voice: &Value) -> Vec<VerifiedLanguage> {
    let mut out: Vec<VerifiedLanguage> = Vec::new();
    for item in voice
        .get("verified_languages")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let entry = VerifiedLanguage {
            language: text_at(item, "/language").to_ascii_lowercase(),
            model_id: text_at(item, "/model_id"),
        };
        if !entry.language.is_empty() && !out.contains(&entry) {
            out.push(entry);
        }
    }
    out
}

fn verified_languages(voice: &Value) -> Vec<String> {
    let mut languages: Vec<String> = Vec::new();
    for language in voice
        .get("verified_languages")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if let Some(code) = language.get("language").and_then(Value::as_str) {
            let code = code.to_ascii_lowercase();
            if !languages.contains(&code) {
                languages.push(code);
            }
        }
    }
    languages
}

fn library_voice(voice: &Value) -> Option<CallVoice> {
    Some(CallVoice {
        voice_id: voice.get("voice_id")?.as_str()?.to_string(),
        name: text_at(voice, "/name"),
        owner_id: text_at(voice, "/public_owner_id"),
        preview_url: text_at(voice, "/preview_url"),
        description: text_at(voice, "/description"),
        language: text_at(voice, "/language"),
        locale: text_at(voice, "/locale"),
        accent: text_at(voice, "/accent"),
        gender: text_at(voice, "/gender"),
        age: text_at(voice, "/age"),
        use_case: text_at(voice, "/use_case"),
        descriptive: text_at(voice, "/descriptive"),
        category: text_at(voice, "/category"),
        languages: verified_languages(voice),
        users: voice.get("cloned_by_count").and_then(Value::as_i64),
        verified: verified(voice),
        paid_only: voice.get("free_users_allowed").and_then(Value::as_bool) == Some(false),
    })
}

fn account_voice(voice: &Value) -> Option<CallVoice> {
    Some(CallVoice {
        voice_id: voice.get("voice_id")?.as_str()?.to_string(),
        name: text_at(voice, "/name"),
        owner_id: String::new(),
        preview_url: text_at(voice, "/preview_url"),
        description: text_at(voice, "/description"),
        language: text_at(voice, "/labels/language"),
        locale: text_at(voice, "/labels/locale"),
        accent: text_at(voice, "/labels/accent"),
        gender: text_at(voice, "/labels/gender"),
        age: text_at(voice, "/labels/age"),
        use_case: text_at(voice, "/labels/use_case"),
        descriptive: text_at(voice, "/labels/descriptive"),
        category: text_at(voice, "/category"),
        languages: verified_languages(voice),
        users: None,
        verified: verified(voice),
        paid_only: false,
    })
}

// ─── A finished call, kept in its Session ───────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct CallLogRequest {
    pub project_id: String,
    pub task_id: String,
    pub chat_id: String,
    pub started_at: i64,
    pub ended_at: i64,
    pub lines: Vec<crate::acp::CallLogLine>,
    #[serde(default)]
    pub requests: Vec<crate::acp::CallLogRequest>,
    #[serde(default)]
    pub conversation_id: String,
}

/// Puts the call's transcript into the Session's history at the point it
/// ended, for the user to read back.
pub async fn save_log(
    Json(req): Json<CallLogRequest>,
) -> Result<StatusCode, (StatusCode, Json<Value>)> {
    crate::storage::tasks::find_chat_session(&req.chat_id)
        .ok()
        .flatten()
        .filter(|(project, task, _)| project == &req.project_id && task == &req.task_id)
        .ok_or_else(|| fail(StatusCode::NOT_FOUND, "Session not found."))?;
    let lines: Vec<_> = req
        .lines
        .into_iter()
        .filter(|line| {
            (line.role == "user" || line.role == "agent") && !line.text.trim().is_empty()
        })
        .collect();
    if lines.is_empty() {
        return Ok(StatusCode::NO_CONTENT);
    }
    let requests = req
        .requests
        .into_iter()
        .filter(|r| !r.text.trim().is_empty())
        .collect();
    let conversation_id = if is_conversation_id(&req.conversation_id) {
        req.conversation_id
    } else {
        String::new()
    };
    let event = crate::acp::AcpUpdate::CallLog {
        started_at: req.started_at,
        ended_at: req.ended_at.max(req.started_at),
        lines,
        requests,
        conversation_id,
    };
    let key = format!("{}:{}:{}", req.project_id, req.task_id, req.chat_id);
    match crate::acp::get_session_handle(&key) {
        // Written and shown at once to everyone watching the Session.
        Some(handle) => handle.emit(event),
        None => {
            crate::storage::chat_history::append_event(
                &req.project_id,
                &req.task_id,
                &req.chat_id,
                &event,
            );
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

/// ElevenLabs conversation ids are letters, digits, `_` and `-`; anything else
/// never reaches a URL.
fn is_conversation_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn conversation_provider(id: &str) -> Result<ProviderProfile, (StatusCode, Json<Value>)> {
    if !is_conversation_id(id) {
        return Err(fail(StatusCode::BAD_REQUEST, "Not a call id."));
    }
    current_provider()
}

#[derive(Debug, Serialize, Default, PartialEq)]
pub struct CallSummary {
    /// The voice service is still working the call over.
    pub processing: bool,
    pub title: String,
    pub summary: String,
    pub has_audio: bool,
}

fn summary_from(conversation: &Value) -> CallSummary {
    let text = |pointer: &str| {
        conversation
            .pointer(pointer)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string()
    };
    let status = text("/status");
    CallSummary {
        processing: status == "processing" || status == "in-progress" || status == "initiated",
        title: text("/analysis/call_summary_title"),
        summary: text("/analysis/transcript_summary"),
        has_audio: conversation
            .get("has_audio")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }
}

/// What the voice service made of a finished call: its title and summary.
pub async fn conversation(
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult<CallSummary> {
    let provider = conversation_provider(&id)?;
    let path = format!("convai/conversations/{id}");
    let value = tokio::task::spawn_blocking(move || request(&provider, "GET", &path, None))
        .await
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|e| match e {
            Upstream::Status(404, _) => {
                fail(StatusCode::NOT_FOUND, "The call is gone from ElevenLabs.")
            }
            other => fail(StatusCode::BAD_GATEWAY, other.message()),
        })?;
    Ok(Json(summary_from(&value)))
}

/// The call's recording, fetched from the voice service with the user's key.
pub async fn conversation_audio(
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<axum::response::Response, (StatusCode, Json<Value>)> {
    let provider = conversation_provider(&id)?;
    let url = api_url(&provider, &format!("convai/conversations/{id}/audio"));
    let fetched = tokio::task::spawn_blocking(move || -> Result<(String, Vec<u8>), Upstream> {
        let response = ureq::get(&url)
            .set("xi-api-key", &provider.api_key)
            .timeout(std::time::Duration::from_secs(60))
            .call()
            .map_err(|error| match error {
                ureq::Error::Status(status, response) => {
                    Upstream::Status(status, response.into_string().unwrap_or_default())
                }
                other => Upstream::Other(format!("ElevenLabs request failed: {other}")),
            })?;
        let kind = response.content_type().to_string();
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(&mut response.into_reader(), &mut bytes)
            .map_err(|e| Upstream::Other(e.to_string()))?;
        Ok((kind, bytes))
    })
    .await
    .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| match e {
        Upstream::Status(404, _) => fail(StatusCode::NOT_FOUND, "No recording of this call."),
        other => fail(StatusCode::BAD_GATEWAY, other.message()),
    })?;
    let (kind, bytes) = fetched;
    let kind = if kind.starts_with("audio/") {
        kind
    } else {
        "audio/mpeg".to_string()
    };
    axum::response::Response::builder()
        .status(StatusCode::OK)
        .header(axum::http::header::CONTENT_TYPE, kind)
        .header(axum::http::header::CACHE_CONTROL, "private, max-age=3600")
        .body(axum::body::Body::from(bytes))
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

// ─── The call Agent, as it is in ElevenLabs ─────────────────────────────────

/// The settings of the Agent Grove reads and writes. Everything else on the
/// Agent is left as the user set it in ElevenLabs.
#[derive(Debug, Serialize, Deserialize, Default, Clone, PartialEq)]
pub struct CallAgentDto {
    #[serde(default)]
    pub agent_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub first_message: String,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub llm: String,
    #[serde(default)]
    pub temperature: f64,
    #[serde(default)]
    pub voice: CallVoice,
    #[serde(default)]
    pub tts_model: String,
    #[serde(default)]
    pub stability: f64,
    #[serde(default)]
    pub similarity_boost: f64,
    #[serde(default)]
    pub speed: f64,
    #[serde(default)]
    pub turn_timeout: f64,
    #[serde(default)]
    pub max_duration_seconds: i64,
    /// Grove's tools are not all on the Agent; a sync puts them back.
    #[serde(default)]
    pub missing_tools: bool,
    /// The Agent holds an earlier Grove version's stub prompt; `prompt` is
    /// the full one, written on the next sync.
    #[serde(default)]
    pub stub_prompt: bool,
}

#[derive(Debug, Serialize)]
pub struct CallAgentSummary {
    pub agent_id: String,
    pub name: String,
    /// Made by Grove.
    pub grove: bool,
    pub created_at: i64,
}

#[derive(Debug, Serialize)]
pub struct CallAgentsResponse {
    pub agents: Vec<CallAgentSummary>,
}

/// The Agents in the account, to pick the one calls use.
pub async fn agents() -> ApiResult<CallAgentsResponse> {
    let provider = current_provider()?;
    blocking(move || list_agents(&provider))
        .await
        .map(|agents| Json(CallAgentsResponse { agents }))
}

fn list_agents(provider: &ProviderProfile) -> Result<Vec<CallAgentSummary>, String> {
    let mut agents = Vec::new();
    let mut cursor = String::new();
    for _ in 0..10 {
        let path = format!(
            "convai/agents?{}",
            query_string(&[("page_size", "100"), ("cursor", &cursor)])
        );
        let page = request(provider, "GET", &path, None).map_err(|e| e.message())?;
        for agent in page
            .get("agents")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(agent_id) = agent.get("agent_id").and_then(Value::as_str) else {
                continue;
            };
            agents.push(CallAgentSummary {
                agent_id: agent_id.to_string(),
                name: text_at(agent, "/name"),
                grove: agent
                    .get("tags")
                    .and_then(Value::as_array)
                    .is_some_and(|tags| tags.iter().any(|t| t.as_str() == Some("grove"))),
                created_at: agent
                    .get("created_at_unix_secs")
                    .and_then(Value::as_i64)
                    .unwrap_or_default(),
            });
        }
        cursor = text_at(&page, "/next_cursor");
        if cursor.is_empty() || page.get("has_more").and_then(Value::as_bool) != Some(true) {
            break;
        }
    }
    Ok(agents)
}

fn agent_not_picked() -> (StatusCode, Json<Value>) {
    (
        StatusCode::NOT_FOUND,
        Json(json!({ "message": "No call agent yet.", "code": "no_call_agent" })),
    )
}

/// The picked Agent's settings, read from ElevenLabs as they are now.
pub async fn get_agent(
    axum::extract::Query(query): axum::extract::Query<CallAgentQuery>,
) -> ApiResult<CallAgentDto> {
    let call = config::load_config().call;
    let provider = call_provider(&call.provider_id).ok_or_else(no_voice_service)?;
    let agent_id = named_agent(&query.agent_id, &call, &provider).ok_or_else(agent_not_picked)?;
    let read = tokio::task::spawn_blocking(move || {
        if let Err(e) = upgrade_agent(&provider, &agent_id) {
            eprintln!("[call] Couldn't upgrade the call agent: {}", e.message());
        }
        read_agent(&provider, &agent_id)
    })
    .await
    .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    match read {
        Ok(agent) => Ok(Json(agent)),
        Err(Upstream::Status(404, _)) => Err(agent_gone()),
        Err(e) => Err(fail(StatusCode::BAD_GATEWAY, e.message())),
    }
}

fn agent_gone() -> (StatusCode, Json<Value>) {
    (
        StatusCode::NOT_FOUND,
        Json(json!({
            "message": "The call agent is gone from ElevenLabs.",
            "code": "call_agent_gone",
        })),
    )
}

/// Brings an Agent an earlier Grove version made up to date, once: off the
/// retired model, and onto the full prompt calls no longer send with them.
/// Anything the user set themselves is left alone.
fn upgrade_agent(provider: &ProviderProfile, agent_id: &str) -> Result<bool, Upstream> {
    let path = format!("convai/agents/{agent_id}");
    let agent = request(provider, "GET", &path, None)?;
    let Some(patch) = upgrade_patch(&agent) else {
        return Ok(false);
    };
    request(provider, "PATCH", &path, Some(&patch))?;
    Ok(true)
}

fn upgrade_patch(agent: &Value) -> Option<Value> {
    let made_by_grove = agent
        .get("tags")
        .and_then(Value::as_array)
        .is_some_and(|tags| tags.iter().any(|tag| tag == "grove"));
    if !made_by_grove {
        return None;
    }
    // Only an Agent still as an earlier version left it, with the stub
    // prompt: once upgraded, or edited by anyone, it is never touched again.
    if text_at(agent, "/conversation_config/agent/prompt/prompt") != OLD_STUB_PROMPT {
        return None;
    }
    let mut prompt = serde_json::Map::new();
    prompt.insert("prompt".into(), json!(DEFAULT_PROMPT));
    if text_at(agent, "/conversation_config/agent/prompt/llm") == OLD_LLM {
        prompt.insert("llm".into(), json!(UPGRADED_LLM));
    }
    if let Some(tool_ids) = agent.pointer("/conversation_config/agent/prompt/tool_ids") {
        prompt.insert("tool_ids".into(), tool_ids.clone());
    }
    Some(json!({ "conversation_config": { "agent": { "prompt": prompt } } }))
}

/// At startup, the picked Agent is upgraded in the background, so an
/// install that never opens Call settings stops using what Grove retired.
pub fn upgrade_at_startup() {
    let call = config::load_config().call;
    let Some(provider) = call_provider(&call.provider_id) else {
        return;
    };
    let Some(agent_id) = selected_agent(&call, &provider) else {
        return;
    };
    std::thread::spawn(move || {
        if let Err(e) = upgrade_agent(&provider, &agent_id) {
            eprintln!("[call] Couldn't upgrade the call agent: {}", e.message());
        }
    });
}

fn read_agent(provider: &ProviderProfile, agent_id: &str) -> Result<CallAgentDto, Upstream> {
    let agent = request(provider, "GET", &format!("convai/agents/{agent_id}"), None)?;
    let mut dto = agent_dto(&agent);
    if is_agent_id(&dto.voice.voice_id) {
        if let Ok(voice) = request(
            provider,
            "GET",
            &format!("voices/{}", dto.voice.voice_id),
            None,
        ) {
            if let Some(voice) = account_voice(&voice) {
                dto.voice = voice;
            }
        }
    }
    Ok(dto)
}

fn agent_dto(agent: &Value) -> CallAgentDto {
    let number = |pointer: &str| {
        agent
            .pointer(pointer)
            .and_then(Value::as_f64)
            .unwrap_or_default()
    };
    CallAgentDto {
        agent_id: text_at(agent, "/agent_id"),
        name: text_at(agent, "/name"),
        language: text_at(agent, "/conversation_config/agent/language"),
        first_message: text_at(agent, "/conversation_config/agent/first_message"),
        prompt: match text_at(agent, "/conversation_config/agent/prompt/prompt") {
            // Earlier Grove versions stored a stub and sent the real prompt
            // with each call; calls send nothing now, so offer the real one.
            prompt if prompt == OLD_STUB_PROMPT => DEFAULT_PROMPT.to_string(),
            prompt => prompt,
        },
        llm: text_at(agent, "/conversation_config/agent/prompt/llm"),
        temperature: number("/conversation_config/agent/prompt/temperature"),
        voice: CallVoice {
            voice_id: text_at(agent, "/conversation_config/tts/voice_id"),
            ..CallVoice::default()
        },
        tts_model: text_at(agent, "/conversation_config/tts/model_id"),
        stability: number("/conversation_config/tts/stability"),
        similarity_boost: number("/conversation_config/tts/similarity_boost"),
        speed: number("/conversation_config/tts/speed"),
        turn_timeout: number("/conversation_config/turn/turn_timeout"),
        max_duration_seconds: agent
            .pointer("/conversation_config/conversation/max_duration_seconds")
            .and_then(Value::as_i64)
            .unwrap_or_default(),
        missing_tools: !missing_tools(agent).is_empty(),
        stub_prompt: text_at(agent, "/conversation_config/agent/prompt/prompt") == OLD_STUB_PROMPT,
    }
}

/// Grove's tools that are not on the Agent.
fn missing_tools(agent: &Value) -> Vec<Value> {
    let present: Vec<&str> = agent
        .pointer("/conversation_config/agent/prompt/tools")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|tool| tool.get("type").and_then(Value::as_str) == Some("client"))
        .filter_map(|tool| tool.get("name").and_then(Value::as_str))
        .collect();
    client_tools()
        .into_iter()
        .filter(|tool| !present.contains(&tool["name"].as_str().unwrap_or_default()))
        .collect()
}

/// The Agent's tool ids with Grove's tools added where missing: the account's
/// own copies when it has them, else new ones.
fn tool_ids_with_grove_tools(
    provider: &ProviderProfile,
    agent: &Value,
) -> Result<Vec<String>, String> {
    let mut ids: Vec<String> = agent
        .pointer("/conversation_config/agent/prompt/tool_ids")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|id| id.as_str().map(str::to_string))
        .collect();
    let missing = missing_tools(agent);
    if missing.is_empty() {
        return Ok(ids);
    }
    let listed = request(provider, "GET", "convai/tools", None).map_err(|e| e.message())?;
    let existing = |name: &str| {
        listed
            .get("tools")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .find(|tool| {
                tool.pointer("/tool_config/type").and_then(Value::as_str) == Some("client")
                    && tool.pointer("/tool_config/name").and_then(Value::as_str) == Some(name)
            })
            .and_then(|tool| tool.get("id").and_then(Value::as_str))
            .map(str::to_string)
    };
    for tool in missing {
        let id = match existing(tool["name"].as_str().unwrap_or_default()) {
            Some(id) => id,
            None => create_tool(provider, &tool)?,
        };
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    Ok(ids)
}

fn create_tool(provider: &ProviderProfile, tool: &Value) -> Result<String, String> {
    let response = request(
        provider,
        "POST",
        "convai/tools",
        Some(&json!({ "tool_config": tool })),
    )
    .map_err(|e| e.message())?;
    response
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "ElevenLabs did not return a tool id.".to_string())
}

/// Writes the settings to the picked Agent and returns it as ElevenLabs then
/// has it.
pub async fn sync_agent(Json(req): Json<CallAgentDto>) -> ApiResult<CallAgentDto> {
    let call = config::load_config().call;
    let provider = call_provider(&call.provider_id).ok_or_else(no_voice_service)?;
    let agent_id = named_agent(&req.agent_id, &call, &provider).ok_or_else(agent_not_picked)?;
    let written = tokio::task::spawn_blocking(move || -> Result<CallAgentDto, Upstream> {
        let agent = request(&provider, "GET", &format!("convai/agents/{agent_id}"), None)?;
        let tool_ids = tool_ids_with_grove_tools(&provider, &agent).map_err(Upstream::Other)?;
        let voice_id = account_voice_id(&provider, &req.voice).map_err(Upstream::Other)?;
        let mut patch = agent_patch(&req, &voice_id, &tool_ids);
        follow_model_change(&agent, &mut patch);
        request(
            &provider,
            "PATCH",
            &format!("convai/agents/{agent_id}"),
            Some(&patch),
        )?;
        read_agent(&provider, &agent_id)
    })
    .await
    .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    match written {
        Ok(agent) => Ok(Json(agent)),
        Err(Upstream::Status(404, detail)) if detail.contains("agent") => Err(agent_gone()),
        Err(e) => Err(fail(StatusCode::BAD_GATEWAY, plain_error(&e.message()))),
    }
}

/// ElevenLabs' refusals in words a person can act on.
fn plain_error(message: &str) -> String {
    let lower = message.to_ascii_lowercase();
    if lower.contains("not available for free users") {
        return "This voice needs a paid ElevenLabs plan. Pick another voice.".into();
    }
    if lower.contains("must use turbo or flash") {
        return "This voice model can't speak this language. Pick another model.".into();
    }
    if lower.contains("quota") || lower.contains("credits") {
        return "Your ElevenLabs account is out of credits.".into();
    }
    if lower.contains("http 401") || lower.contains("invalid_api_key") {
        return "ElevenLabs didn't accept the API key. Check it in AI providers.".into();
    }
    // Otherwise ElevenLabs' own words, without the transport and the
    // validator's prefixes.
    let rest = message
        .split_once(": ")
        .filter(|(head, _)| head.starts_with("ElevenLabs returned HTTP"))
        .map_or(message, |(_, rest)| rest);
    let rest = rest
        .trim_start_matches("Invalid agent configuration: ")
        .trim_start_matches("Value error, ");
    format!("ElevenLabs didn't take it: {rest}")
}

/// A library voice is added to the account first: an Agent can only speak
/// with the account's own voices.
fn account_voice_id(provider: &ProviderProfile, voice: &CallVoice) -> Result<String, String> {
    if voice.owner_id.is_empty() || !is_agent_id(&voice.voice_id) {
        return Ok(voice.voice_id.clone());
    }
    if request(provider, "GET", &format!("voices/{}", voice.voice_id), None).is_ok() {
        return Ok(voice.voice_id.clone());
    }
    if !voice.owner_id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Not a library voice.".into());
    }
    let name = if voice.name.is_empty() {
        "Voice"
    } else {
        &voice.name
    };
    let added = request(
        provider,
        "POST",
        &format!("voices/add/{}/{}", voice.owner_id, voice.voice_id),
        Some(&json!({ "new_name": name })),
    )
    .map_err(|e| e.message())?;
    Ok(added
        .get("voice_id")
        .and_then(Value::as_str)
        .unwrap_or(&voice.voice_id)
        .to_string())
}

/// A new voice model brings its expressive mode; the same one keeps what the
/// Agent has.
fn follow_model_change(agent: &Value, patch: &mut Value) {
    let tts = &mut patch["conversation_config"]["tts"];
    if agent["conversation_config"]["tts"]["model_id"] != tts["model_id"] {
        tts["expressive_mode"] = json!(is_expressive(tts["model_id"].as_str().unwrap_or_default()));
    }
}

fn agent_patch(agent: &CallAgentDto, voice_id: &str, tool_ids: &[String]) -> Value {
    let mut prompt = json!({
        "prompt": agent.prompt,
        "temperature": agent.temperature,
        "tool_ids": tool_ids,
    });
    if !agent.llm.is_empty() {
        prompt["llm"] = json!(agent.llm);
    }
    let mut tts = json!({
        "stability": agent.stability,
        "similarity_boost": agent.similarity_boost,
        "speed": agent.speed,
    });
    tts["model_id"] = json!(agent_tts_model(&agent.language, &agent.tts_model));
    if !voice_id.is_empty() {
        tts["voice_id"] = json!(voice_id);
    }
    let mut body = json!({
        "conversation_config": {
            "agent": {
                "first_message": agent.first_message,
                "language": agent.language,
                "prompt": prompt,
            },
            "tts": tts,
            "turn": { "turn_timeout": agent.turn_timeout },
            "conversation": { "max_duration_seconds": agent.max_duration_seconds },
        }
    });
    if !agent.name.trim().is_empty() {
        body["name"] = json!(agent.name.trim());
    }
    body
}

#[derive(Debug, Deserialize)]
pub struct CreateAgentRequest {
    #[serde(default)]
    pub name: String,
    /// The language it speaks at first: the user's own.
    #[serde(default)]
    pub language: String,
}

/// Makes a new Agent with Grove's tools and picks it for calls.
pub async fn create_agent(Json(req): Json<CreateAgentRequest>) -> ApiResult<CallAgentDto> {
    let provider = current_provider()?;
    let agent = blocking(move || {
        let agent_id = make_agent(&provider, &req.name, &req.language)?;
        pick_agent(&provider, &agent_id)?;
        read_agent(&provider, &agent_id).map_err(|e| e.message())
    })
    .await?;
    Ok(Json(agent))
}

fn pick_agent(provider: &ProviderProfile, agent_id: &str) -> Result<(), String> {
    let mut edit = config::edit_config().map_err(|e| e.to_string())?;
    edit.call.provider_id = provider.id.clone();
    edit.call.agent_id = agent_id.to_string();
    edit.call.agent_provider_id = provider.id.clone();
    edit.save().map(|_| ()).map_err(|e| e.to_string())
}

fn make_agent(provider: &ProviderProfile, name: &str, language: &str) -> Result<String, String> {
    let language = language.trim().to_ascii_lowercase();
    let language = if language.is_empty()
        || language.len() > 5
        || !language
            .chars()
            .all(|c| c.is_ascii_alphabetic() || c == '-')
    {
        "en".to_string()
    } else {
        language
    };
    let tool_ids = tool_ids_with_grove_tools(provider, &json!({}))?;
    let name = if name.trim().is_empty() {
        AGENT_NAME
    } else {
        name.trim()
    };
    let response = request(
        provider,
        "POST",
        "convai/agents/create",
        Some(&new_agent_body(name, &language, &tool_ids)),
    )
    .map_err(|e| e.message())?;
    response
        .get("agent_id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "ElevenLabs did not return an agent id.".to_string())
}

/// A new Agent: Grove's prompt and tools, the user's language, and
/// ElevenLabs' own defaults for everything else (its language model included).
/// The Flash and Turbo an Agent may use: v2 for English and v2.5 for every
/// other language.
pub fn agent_tts_models(language: &str) -> [&'static str; 2] {
    if language.is_empty() || language.eq_ignore_ascii_case("en") {
        ["eleven_flash_v2", "eleven_turbo_v2"]
    } else {
        ["eleven_flash_v2_5", "eleven_turbo_v2_5"]
    }
}

/// The other voice models an Agent may use, whatever its language.
const AGENT_TTS_MODELS_ANY_LANGUAGE: [&str; 4] = [
    "eleven_v4_turbo",
    "eleven_v4",
    "eleven_v3_conversational",
    "eleven_multilingual_v2",
];

/// Models that act out audio tags. ElevenLabs' dashboard turns expressive mode
/// on when one is picked; through the API it stays off unless asked for.
fn is_expressive(model: &str) -> bool {
    matches!(model, "eleven_v4_turbo" | "eleven_v3_conversational")
}

/// `wanted` when the language allows it, else the same kind (Flash or Turbo)
/// in the version the language needs.
fn agent_tts_model(language: &str, wanted: &str) -> &'static str {
    let allowed = agent_tts_models(language);
    allowed
        .into_iter()
        .chain(AGENT_TTS_MODELS_ANY_LANGUAGE)
        .find(|model| *model == wanted)
        .unwrap_or(if wanted.contains("turbo") {
            allowed[1]
        } else {
            allowed[0]
        })
}

fn new_agent_body(name: &str, language: &str, tool_ids: &[String]) -> Value {
    let tts_model = agent_tts_model(language, "");
    json!({
        "name": name,
        "tags": ["grove"],
        "conversation_config": {
            "agent": {
                "first_message": "",
                "language": language,
                "prompt": { "prompt": DEFAULT_PROMPT, "tool_ids": tool_ids },
                "dynamic_variables": {
                    "dynamic_variable_placeholders": {
                        "assistant_name": "Grove",
                        "work_context": "",
                    }
                }
            },
            "tts": { "model_id": tts_model },
            "turn": { "turn_timeout": TURN_TIMEOUT_SECS }
        }
    })
}

// ─── Starting a call ────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct StartCallRequest {
    pub project_id: String,
    pub task_id: String,
    pub chat_id: String,
    /// The user's language, for an Agent made for this first call.
    #[serde(default)]
    pub language: String,
}

#[derive(Debug, Serialize)]
pub struct StartCallResponse {
    pub signed_url: String,
    /// Values for the `{{…}}` variables the Agent's prompt may use.
    pub dynamic_variables: serde_json::Map<String, Value>,
}

/// Signs a call in to the picked Agent, as it is. The call changes nothing on
/// it. When none is picked yet, or the picked one is gone, the newest Agent
/// Grove made in the account is picked, and a new one made only if there is
/// none.
pub async fn start(Json(req): Json<StartCallRequest>) -> ApiResult<StartCallResponse> {
    let call = config::load_config().call;
    let provider = call_provider(&call.provider_id).ok_or_else(no_voice_service)?;
    let session = crate::storage::tasks::find_chat_session(&req.chat_id)
        .ok()
        .flatten()
        .filter(|(project, task, _)| project == &req.project_id && task == &req.task_id)
        .ok_or_else(|| fail(StatusCode::NOT_FOUND, "Session not found."))?;
    // A Buddy's conversation: the voice speaks as that Buddy.
    let buddy = crate::storage::buddies::get_by_project(
        &crate::storage::database::connection(),
        &req.project_id,
    )
    .ok()
    .flatten();
    let variables = match buddy {
        Some(buddy) => {
            let persona = crate::storage::custom_agent::get(&buddy.custom_agent_id)
                .ok()
                .flatten();
            let name = persona.as_ref().map_or("", |p| p.name.as_str());
            let duty = persona.as_ref().and_then(|p| p.duty.as_deref());
            buddy_variables(name, duty.unwrap_or_default())
        }
        None => {
            let task_name = crate::storage::tasks::get_task(&req.project_id, &req.task_id)
                .ok()
                .flatten()
                .map(|task| task.name)
                .unwrap_or_default();
            task_variables(&task_name, &session.2.title)
        }
    };
    let picked = selected_agent(&call, &provider);
    // ElevenLabs may still list an Agent for a moment after deleting it.
    let gone = picked.clone();
    let language = req.language;
    let signed = tokio::task::spawn_blocking(move || -> Result<String, Upstream> {
        // The newest Agent Grove made in this account, else a new one.
        let fresh = |provider: &ProviderProfile| -> Result<String, Upstream> {
            let existing = list_agents(provider)
                .map_err(Upstream::Other)?
                .into_iter()
                .filter(|agent| agent.grove && Some(agent.agent_id.as_str()) != gone.as_deref())
                .max_by_key(|agent| agent.created_at)
                .map(|agent| agent.agent_id);
            let agent_id = match existing {
                Some(agent_id) => agent_id,
                None => make_agent(provider, AGENT_NAME, &language).map_err(Upstream::Other)?,
            };
            pick_agent(provider, &agent_id).map_err(Upstream::Other)?;
            Ok(agent_id)
        };
        match picked {
            Some(agent_id) => match get_signed_url(&provider, &agent_id) {
                // The picked Agent was deleted in ElevenLabs: make a new one
                // rather than leave calls failing.
                Err(Upstream::Status(404, _)) => get_signed_url(&provider, &fresh(&provider)?),
                other => other,
            },
            None => get_signed_url(&provider, &fresh(&provider)?),
        }
    })
    .await
    .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let signed_url = match signed {
        Ok(url) => url,
        Err(Upstream::Status(404, _)) => return Err(agent_gone()),
        Err(e) => return Err(fail(StatusCode::BAD_GATEWAY, e.message())),
    };
    Ok(Json(StartCallResponse {
        signed_url,
        dynamic_variables: variables,
    }))
}

fn get_signed_url(provider: &ProviderProfile, agent_id: &str) -> Result<String, Upstream> {
    let path = format!(
        "convai/conversation/get-signed-url?{}",
        query_string(&[("agent_id", agent_id)])
    );
    let response = request(provider, "GET", &path, None)?;
    response
        .get("signed_url")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| Upstream::Other("ElevenLabs did not return a signed URL.".into()))
}

// ─── Grove's part of the Agent ──────────────────────────────────────────────

fn client_tool(name: &str, description: &str, parameters: Value, expects_response: bool) -> Value {
    json!({
        "type": "client",
        "name": name,
        "description": description,
        "parameters": parameters,
        "expects_response": expects_response,
        "response_timeout_secs": 10,
    })
}

fn no_parameters() -> Value {
    json!({ "type": "object", "properties": {}, "required": [] })
}

/// The tools the browser answers during a call; their names are what it
/// handles, so they are never renamed.
fn client_tools() -> Vec<Value> {
    vec![
        client_tool(
            "do_work",
            "Do what the user asks: anything to be done, checked, changed, found out or answered.",
            json!({
                "type": "object",
                "properties": {
                    "text": { "type": "string", "description": "The user's request, in their own words, lightly cleaned up." }
                },
                "required": ["text"]
            }),
            true,
        ),
        client_tool(
            "stop_work",
            "Stop the work in progress when the user asks to stop or cancel it.",
            no_parameters(),
            true,
        ),
        client_tool(
            "answer_permission",
            "Answer the waiting permission request with the user's decision.",
            json!({
                "type": "object",
                "properties": {
                    "choice": {
                        "type": "string",
                        "enum": ["allow_once", "allow_always", "deny"],
                        "description": "allow_once for a plain yes, allow_always only when the user says always, deny for no."
                    }
                },
                "required": ["choice"]
            }),
            true,
        ),
        client_tool(
            "read_latest",
            "Read what is being worked on now and the latest written result, to answer questions about progress or findings.",
            no_parameters(),
            true,
        ),
    ]
}

/// The model earlier Grove versions put on every Agent; ElevenLabs retired it.
const OLD_LLM: &str = "gemini-2.5-flash";
/// What those Agents move to: the model ElevenLabs gives a new Agent.
const UPGRADED_LLM: &str = "deepseek-v41-flash";

/// What Agents made by earlier Grove versions hold as their prompt.
const OLD_STUB_PROMPT: &str =
    "You are the voice line for a coding session in Grove. Pass requests to the coding agent with do_work.";

/// The `{{…}}` variables each call fills in.
const ASSISTANT_NAME: &str = "assistant_name";
const WORK_CONTEXT: &str = "work_context";

/// The prompt a new Agent starts with. The user changes it in Settings or in
/// ElevenLabs; Grove never writes it again on its own.
const DEFAULT_PROMPT: &str = "You are {{assistant_name}}, talking with the user on a voice call. You get things done through your tools. {{work_context}}

Speak as {{assistant_name}}, in the first person: \"I'll look into it\", \"I found it\", \"I changed the test\". Never mention another agent, assistant, model or system, and never say you are passing anything on, relaying or waiting for someone.

Tools:
- do_work: for anything to be done, checked, changed, found out or answered. Give the user's request in their own words. Then say only a few words, like \"OK, on it.\" Don't guess at the answer.
- stop_work: when the user asks to stop or cancel.
- answer_permission: after the user decides on a permission request.
- read_latest: when the user asks how it's going or what you found.
Never make up results; they only come from your tools.

How to talk:
- This is a phone call. One or two short spoken sentences. No markdown, lists, code, file paths read character by character, or URLs.
- Reply in the language the user speaks.
- While work is running, stay quiet unless the user speaks.
- A message starting with [Grove] is not the user: it is your own work reporting back. Tell the user in your own words, as your work: when done, the outcome in a sentence or two; when permission is needed, what you want to do, then ask whether to go ahead.";

fn variables(name: &str, context: String) -> serde_json::Map<String, Value> {
    let mut map = serde_json::Map::new();
    map.insert(ASSISTANT_NAME.into(), json!(name));
    map.insert(WORK_CONTEXT.into(), json!(context));
    map
}

/// A call in a Task's Session.
pub(crate) fn task_variables(task: &str, session: &str) -> serde_json::Map<String, Value> {
    let context = match (task.trim(), session.trim()) {
        ("", "") => String::new(),
        (task, "") => format!("You are working on \"{task}\"."),
        ("", session) => format!("This conversation is \"{session}\"."),
        (task, session) => {
            format!("You are working on \"{task}\"; this conversation is \"{session}\".")
        }
    };
    variables("the user's coding assistant", context)
}

/// A call with a Buddy: the voice is the Buddy, under its own name.
pub(crate) fn buddy_variables(name: &str, duty: &str) -> serde_json::Map<String, Value> {
    let name = if name.trim().is_empty() {
        "Buddy"
    } else {
        name.trim()
    };
    let context = match duty.trim() {
        "" => String::new(),
        duty => format!("Your role: {duty}"),
    };
    variables(name, context)
}

// ─── HTTP ───────────────────────────────────────────────────────────────────

enum Upstream {
    Status(u16, String),
    Other(String),
}

impl Upstream {
    fn message(&self) -> String {
        match self {
            Upstream::Status(status, detail) => {
                let detail = serde_json::from_str::<Value>(detail)
                    .ok()
                    .and_then(|v| {
                        v.pointer("/detail/message")
                            .or_else(|| v.get("detail"))
                            .or_else(|| v.get("message"))
                            .map(|d| {
                                d.as_str()
                                    .map(str::to_string)
                                    .unwrap_or_else(|| d.to_string())
                            })
                    })
                    .unwrap_or_else(|| detail.clone());
                format!("ElevenLabs returned HTTP {status}: {detail}")
            }
            Upstream::Other(message) => message.clone(),
        }
    }
}

fn api_url(provider: &ProviderProfile, path: &str) -> String {
    let base = provider.base_url.trim().trim_end_matches('/');
    let base = if base.is_empty() {
        "https://api.elevenlabs.io"
    } else {
        base
    };
    let base = base.strip_suffix("/v1").unwrap_or(base);
    if path.starts_with("v2/") {
        return format!("{base}/{path}");
    }
    format!("{base}/v1/{path}")
}

fn request(
    provider: &ProviderProfile,
    method: &str,
    path: &str,
    body: Option<&Value>,
) -> Result<Value, Upstream> {
    let req = ureq::request(method, &api_url(provider, path))
        .set("xi-api-key", &provider.api_key)
        .timeout(std::time::Duration::from_secs(20));
    let result = match body {
        Some(body) => req.send_json(body.clone()),
        None => req.call(),
    };
    match result {
        Ok(response) => {
            let text = response.into_string().unwrap_or_default();
            Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
        }
        Err(ureq::Error::Status(status, response)) => Err(Upstream::Status(
            status,
            response.into_string().unwrap_or_default(),
        )),
        Err(error) => Err(Upstream::Other(format!(
            "ElevenLabs request failed: {error}"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_calls_name_the_work() {
        let vars = task_variables("Fix login", "Flaky test");
        assert_eq!(vars[ASSISTANT_NAME], "the user's coding assistant");
        let context = vars[WORK_CONTEXT].as_str().unwrap();
        assert!(context.contains("\"Fix login\"") && context.contains("\"Flaky test\""));
        assert_eq!(task_variables("", "")[WORK_CONTEXT], "");
    }

    #[test]
    fn a_buddy_call_speaks_as_the_buddy() {
        let vars = buddy_variables("Mira", "Keeps the release on track");
        assert_eq!(vars[ASSISTANT_NAME], "Mira");
        assert_eq!(vars[WORK_CONTEXT], "Your role: Keeps the release on track");
        assert_eq!(buddy_variables(" ", "")[ASSISTANT_NAME], "Buddy");
    }

    #[test]
    fn the_default_prompt_uses_only_the_variables_a_call_fills() {
        let filled = task_variables("", "");
        let mut rest = DEFAULT_PROMPT;
        while let Some(start) = rest.find("{{") {
            let end = rest[start..].find("}}").unwrap() + start;
            assert!(filled.contains_key(&rest[start + 2..end]));
            rest = &rest[end + 2..];
        }
    }

    #[test]
    fn a_new_agent_leaves_the_model_to_elevenlabs() {
        let body = new_agent_body("Grove Call", "zh", &["t1".into()]);
        let agent = &body["conversation_config"]["agent"];
        assert!(agent["prompt"].get("llm").is_none());
        assert_eq!(agent["prompt"]["tool_ids"][0], "t1");
        assert_eq!(agent["language"], "zh");
        assert_eq!(
            body["conversation_config"]["tts"]["model_id"],
            "eleven_flash_v2_5"
        );
        assert_eq!(
            new_agent_body("x", "en", &[])["conversation_config"]["tts"]["model_id"],
            "eleven_flash_v2"
        );
        // Nothing is overridable: a call changes nothing on it.
        assert!(body.get("platform_settings").is_none());
    }

    #[test]
    fn reading_and_syncing_the_same_settings_round_trips() {
        let agent = json!({
            "agent_id": "agent_1",
            "name": "Release voice",
            "conversation_config": {
                "agent": {
                    "first_message": "Hi",
                    "language": "zh",
                    "prompt": {
                        "prompt": "Be brief.",
                        "llm": "gemini-3.8-flash",
                        "temperature": 0.3,
                        "tool_ids": ["t1"],
                        "tools": [{ "type": "client", "name": "do_work" }]
                    }
                },
                "tts": { "model_id": "eleven_flash_v2_5", "voice_id": "v1", "stability": 0.5, "similarity_boost": 0.8, "speed": 1.1 },
                "turn": { "turn_timeout": 20.0 },
                "conversation": { "max_duration_seconds": 900 }
            }
        });
        let dto = agent_dto(&agent);
        assert_eq!(dto.name, "Release voice");
        assert_eq!(dto.llm, "gemini-3.8-flash");
        assert_eq!(dto.voice.voice_id, "v1");
        assert!(dto.missing_tools);
        let patch = agent_patch(&dto, "v1", &["t1".into(), "t2".into()]);
        let config = &patch["conversation_config"];
        assert_eq!(patch["name"], "Release voice");
        assert_eq!(config["agent"]["prompt"]["llm"], "gemini-3.8-flash");
        assert_eq!(config["agent"]["prompt"]["tool_ids"][1], "t2");
        assert_eq!(config["agent"]["first_message"], "Hi");
        assert_eq!(config["tts"]["voice_id"], "v1");
        assert_eq!(config["tts"]["speed"], 1.1);
        assert_eq!(config["conversation"]["max_duration_seconds"], 900);
    }

    #[test]
    fn an_agent_with_the_old_stub_prompt_reads_as_the_default_one() {
        let agent = json!({ "conversation_config": { "agent": { "prompt": { "prompt": OLD_STUB_PROMPT } } } });
        assert_eq!(agent_dto(&agent).prompt, DEFAULT_PROMPT);
        assert!(agent_dto(&agent).stub_prompt);
    }

    #[test]
    fn agents_from_earlier_versions_leave_the_retired_model_and_the_stub() {
        let old = json!({
            "tags": ["grove"],
            "conversation_config": { "agent": { "prompt": { "prompt": OLD_STUB_PROMPT, "llm": OLD_LLM, "tool_ids": ["t1"] } } }
        });
        let prompt = &upgrade_patch(&old).unwrap()["conversation_config"]["agent"]["prompt"];
        assert_eq!(prompt["llm"], UPGRADED_LLM);
        assert_eq!(prompt["prompt"], DEFAULT_PROMPT);
        assert_eq!(prompt["tool_ids"][0], "t1");

        // What the user set is theirs, and so is an Agent Grove didn't make:
        // the retired model picked later, with a prompt of their own, stays.
        let edited = json!({
            "tags": ["grove"],
            "conversation_config": { "agent": { "prompt": { "prompt": "Be brief.", "llm": OLD_LLM } } }
        });
        assert!(upgrade_patch(&edited).is_none());
        let theirs =
            json!({ "conversation_config": { "agent": { "prompt": { "llm": OLD_LLM } } } });
        assert!(upgrade_patch(&theirs).is_none());
    }

    #[test]
    fn a_changed_voice_model_sets_expressive_mode() {
        let tts = |model: &str| json!({ "conversation_config": { "tts": { "model_id": model } } });
        let after = |from: &str, to: &str| {
            let mut patch = tts(to);
            follow_model_change(&tts(from), &mut patch);
            patch["conversation_config"]["tts"]["expressive_mode"].clone()
        };
        assert_eq!(after("eleven_flash_v2", "eleven_v4_turbo"), true);
        assert_eq!(after("eleven_v4_turbo", "eleven_flash_v2"), false);
        assert!(after("eleven_v4_turbo", "eleven_v4_turbo").is_null());
    }

    #[test]
    fn agents_get_a_voice_model_elevenlabs_takes_for_their_language() {
        assert_eq!(agent_tts_model("en", "eleven_turbo_v2"), "eleven_turbo_v2");
        assert_eq!(
            agent_tts_model("en", "eleven_flash_v2_5"),
            "eleven_flash_v2"
        );
        assert_eq!(agent_tts_model("en", "eleven_v4"), "eleven_v4");
        assert_eq!(agent_tts_model("zh", "eleven_v4_turbo"), "eleven_v4_turbo");
        assert_eq!(agent_tts_model("en", "eleven_v3"), "eleven_flash_v2");
        assert_eq!(
            agent_tts_model("zh", "eleven_flash_v2"),
            "eleven_flash_v2_5"
        );
        assert_eq!(
            agent_tts_model("zh", "eleven_turbo_v2"),
            "eleven_turbo_v2_5"
        );
        assert_eq!(agent_tts_model("zh", ""), "eleven_flash_v2_5");
    }

    #[test]
    fn refusals_read_as_what_to_do() {
        assert!(plain_error(
            "ElevenLabs returned HTTP 400: This voice is not available for free users."
        )
        .contains("paid"));
        assert_eq!(
            plain_error("ElevenLabs returned HTTP 400: Invalid agent configuration: Value error, Something else."),
            "ElevenLabs didn't take it: Something else."
        );
    }

    #[test]
    fn missing_tools_are_the_grove_ones_not_on_the_agent() {
        let all = json!({ "conversation_config": { "agent": { "prompt": { "tools": [
            { "type": "client", "name": "do_work" },
            { "type": "client", "name": "stop_work" },
            { "type": "client", "name": "answer_permission" },
            { "type": "client", "name": "read_latest" }
        ] } } } });
        assert!(missing_tools(&all).is_empty());
        assert_eq!(missing_tools(&json!({})).len(), 4);
    }

    #[test]
    fn llms_keep_deprecation_and_drop_checkpoints() {
        let list = json!({ "llms": [
            { "llm": "gemini-2.5-flash", "is_checkpoint": false, "deprecation_info": { "is_deprecated": true, "replacement_model": "gemini-3.5-flash" } },
            { "llm": "gemini-3.8-flash", "is_checkpoint": false, "deprecation_info": null },
            { "llm": "gpt-5.1-2025-11-13", "is_checkpoint": true },
            { "llm": "custom-llm" }
        ] });
        assert_eq!(
            llm_list(&list),
            vec![
                CallLlm {
                    id: "gemini-2.5-flash".into(),
                    deprecated: true,
                    replacement: "gemini-3.5-flash".into()
                },
                CallLlm {
                    id: "gemini-3.8-flash".into(),
                    deprecated: false,
                    replacement: String::new()
                },
            ]
        );
    }

    #[test]
    fn voices_read_from_the_library_and_the_account() {
        let library = library_voice(&json!({
            "voice_id": "v1", "name": "Arthur", "public_owner_id": "abc", "language": "zh",
            "accent": "standard", "gender": "male", "cloned_by_count": 998,
            "verified_languages": [{ "language": "zh" }, { "language": "zh" }, { "language": "en" }]
        }))
        .unwrap();
        assert_eq!(library.owner_id, "abc");
        assert_eq!(library.users, Some(998));
        assert_eq!(library.languages, ["zh", "en"]);
        let mine = account_voice(&json!({
            "voice_id": "v2", "name": "Jade", "labels": { "language": "zh", "gender": "female" }
        }))
        .unwrap();
        assert_eq!(
            (mine.language.as_str(), mine.gender.as_str()),
            ("zh", "female")
        );
        assert!(mine.owner_id.is_empty());
    }

    #[test]
    fn voice_models_are_the_speaking_ones() {
        let models = json!([
            { "model_id": "eleven_flash_v2_5", "name": "Flash v2.5", "can_do_text_to_speech": true, "languages": [
                { "language_id": "en", "name": "English" },
                { "language_id": "ZH", "name": "Chinese" },
                { "language_id": "", "name": "?" }
            ] },
            { "model_id": "eleven_english_sts_v2", "can_do_text_to_speech": false, "languages": [] }
        ]);
        let models = voice_models(&models);
        assert_eq!(models.len(), 1);
        let codes: Vec<_> = models[0]
            .languages
            .iter()
            .map(|l| l.code.as_str())
            .collect();
        assert_eq!(codes, ["en", "zh"]);
    }

    #[test]
    fn call_ids_never_carry_a_path() {
        assert!(is_conversation_id("conv_01jx-AB"));
        assert!(!is_conversation_id(""));
        assert!(!is_conversation_id("../voices"));
        assert!(!is_conversation_id("a/b"));
        assert!(!is_conversation_id("a?b=1"));
    }

    #[test]
    fn summaries_read_the_title_and_whether_it_is_ready() {
        let done = summary_from(&json!({
            "status": "done",
            "has_audio": true,
            "analysis": { "call_summary_title": " Fixed the tests ", "transcript_summary": "Both waited." },
        }));
        assert_eq!(
            done,
            CallSummary {
                processing: false,
                title: "Fixed the tests".into(),
                summary: "Both waited.".into(),
                has_audio: true
            }
        );
        assert!(summary_from(&json!({ "status": "processing" })).processing);
    }

    #[test]
    fn tools_match_what_the_browser_handles() {
        let names: Vec<_> = client_tools()
            .iter()
            .map(|t| t["name"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(
            names,
            ["do_work", "stop_work", "answer_permission", "read_latest"]
        );
    }

    #[test]
    fn api_url_handles_base_forms() {
        let mut provider = ProviderProfile {
            id: "p".into(),
            name: "ElevenLabs".into(),
            provider_type: "ElevenLabs".into(),
            base_url: "https://api.elevenlabs.io".into(),
            api_key: "k".into(),
            model: String::new(),
            status: "verified".into(),
            check: None,
        };
        assert_eq!(
            api_url(&provider, "convai/tools"),
            "https://api.elevenlabs.io/v1/convai/tools"
        );
        assert_eq!(
            api_url(&provider, "v2/voices?page_size=1"),
            "https://api.elevenlabs.io/v2/voices?page_size=1"
        );
        provider.base_url = "https://api.elevenlabs.io/v1/".into();
        assert_eq!(
            api_url(&provider, "convai/tools"),
            "https://api.elevenlabs.io/v1/convai/tools"
        );
        provider.base_url = String::new();
        assert_eq!(api_url(&provider, "x"), "https://api.elevenlabs.io/v1/x");
    }
}
