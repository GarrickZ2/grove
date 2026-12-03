//! Agent Call: a realtime voice service (ElevenLabs Agents) in front of a
//! Session's Agent. The browser holds the call; Grove keeps the voice Agent
//! defined in the user's ElevenLabs account and signs each call in.
//!
//! The voice Agent does no work itself. Its four client tools run in the
//! browser and act on the Session: send the user's words, stop the turn,
//! answer a permission request, read the latest reply.

use axum::{http::StatusCode, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::storage::ai::{self, ProviderProfile};
use crate::storage::config;

/// Bump when the Agent or its tools change, so existing Agents are rewritten.
const AGENT_REVISION: &str = "grove-call-3";
const AGENT_NAME: &str = "Grove Call";
const LLM: &str = "gemini-2.5-flash";
/// The voice model for every language but English; it decides which
/// languages a call can speak.
const TTS_MODEL: &str = "eleven_flash_v2_5";
/// ElevenLabs makes an English Agent use a v2 model; the other languages,
/// added as presets, switch to `TTS_MODEL` on their own.
const ENGLISH_TTS_MODEL: &str = "eleven_flash_v2";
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
    #[serde(default)]
    pub voice_id: String,
    #[serde(default)]
    pub voice_name: String,
    #[serde(default)]
    pub language: String,
}

fn enabled_by_default() -> bool {
    true
}

fn settings_dto(call: &config::CallConfig) -> CallSettingsDto {
    CallSettingsDto {
        enabled: !call.disabled,
        provider_id: call_provider(&call.provider_id)
            .map(|p| p.id)
            .unwrap_or_default(),
        voice_id: call.voice_id.clone(),
        voice_name: call.voice_name.clone(),
        language: call.language.clone(),
    }
}

pub async fn get_settings() -> Json<CallSettingsDto> {
    Json(settings_dto(&config::load_config().call))
}

#[derive(Debug, Serialize)]
pub struct CallLanguage {
    pub code: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
pub struct CallLanguagesResponse {
    pub languages: Vec<CallLanguage>,
}

/// The languages a call can speak: those ElevenLabs lists for the call's
/// voice model.
pub async fn languages() -> ApiResult<CallLanguagesResponse> {
    let call = config::load_config().call;
    let provider = call_provider(&call.provider_id).ok_or_else(no_voice_service)?;
    let models = tokio::task::spawn_blocking(move || request(&provider, "GET", "models", None))
        .await
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|e| fail(StatusCode::BAD_GATEWAY, e.message()))?;
    Ok(Json(CallLanguagesResponse {
        languages: model_languages(&models, TTS_MODEL),
    }))
}

fn model_languages(models: &Value, model_id: &str) -> Vec<CallLanguage> {
    models
        .as_array()
        .into_iter()
        .flatten()
        .find(|model| model.get("model_id").and_then(Value::as_str) == Some(model_id))
        .and_then(|model| model.get("languages"))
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

pub async fn save_settings(Json(req): Json<CallSettingsDto>) -> ApiResult<CallSettingsDto> {
    if !req.provider_id.is_empty()
        && !ai::get_provider(&req.provider_id).is_some_and(|p| is_elevenlabs(&p))
    {
        return Err(fail(
            StatusCode::BAD_REQUEST,
            "Calls need an ElevenLabs provider.",
        ));
    }
    let language = req.language.trim().to_ascii_lowercase();
    if !(language.is_empty()
        || (language.len() <= 5
            && language
                .chars()
                .all(|c| c.is_ascii_alphabetic() || c == '-')))
    {
        return Err(fail(StatusCode::BAD_REQUEST, "Unknown language."));
    }
    let mut edit = config::edit_config()
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    edit.call.disabled = !req.enabled;
    edit.call.provider_id = req.provider_id;
    edit.call.voice_id = req.voice_id.trim().to_string();
    edit.call.voice_name = req.voice_name.trim().to_string();
    edit.call.language = language;
    let saved = edit
        .save()
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(settings_dto(&saved.call)))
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
        None => crate::storage::chat_history::append_event(
            &req.project_id,
            &req.task_id,
            &req.chat_id,
            &event,
        ),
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
    call_provider(&config::load_config().call.provider_id).ok_or_else(no_voice_service)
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

// ─── Starting a call ────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct StartCallRequest {
    pub project_id: String,
    pub task_id: String,
    pub chat_id: String,
}

#[derive(Debug, Serialize)]
pub struct StartCallResponse {
    pub signed_url: String,
    pub prompt: String,
    pub language: String,
    pub voice_id: String,
}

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
    let prompt = match buddy {
        Some(buddy) => {
            let persona = crate::storage::custom_agent::get(&buddy.custom_agent_id)
                .ok()
                .flatten();
            let name = persona.as_ref().map_or("Buddy", |p| p.name.as_str());
            let duty = persona.as_ref().and_then(|p| p.duty.as_deref());
            buddy_call_prompt(name, duty.unwrap_or_default())
        }
        None => {
            let task_name = crate::storage::tasks::get_task(&req.project_id, &req.task_id)
                .ok()
                .flatten()
                .map(|task| task.name)
                .unwrap_or_default();
            call_prompt(&task_name, &session.2.title)
        }
    };

    let signed_url = tokio::task::spawn_blocking(move || signed_url_for(&provider, call))
        .await
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|message| fail(StatusCode::BAD_GATEWAY, message))?;
    let saved = config::load_config().call;
    Ok(Json(StartCallResponse {
        signed_url,
        prompt,
        language: saved.language,
        voice_id: saved.voice_id,
    }))
}

/// Make sure the voice Agent exists and is current, then sign a call in.
fn signed_url_for(provider: &ProviderProfile, call: config::CallConfig) -> Result<String, String> {
    let agent_id = ensure_agent(provider, &call)?;
    match get_signed_url(provider, &agent_id) {
        Err(Upstream::Status(404, _)) => {
            // Deleted in the ElevenLabs dashboard: make a new one.
            let fresh = config::CallConfig {
                agent_id: String::new(),
                ..call
            };
            let agent_id = ensure_agent(provider, &fresh)?;
            get_signed_url(provider, &agent_id).map_err(|e| e.message())
        }
        other => other.map_err(|e| e.message()),
    }
}

fn ensure_agent(provider: &ProviderProfile, call: &config::CallConfig) -> Result<String, String> {
    let same_account = call.agent_provider_id == provider.id && !call.agent_id.is_empty();
    if same_account && call.agent_revision == AGENT_REVISION {
        return Ok(call.agent_id.clone());
    }
    let models = request(provider, "GET", "models", None).map_err(|e| e.message())?;
    let languages: Vec<String> = model_languages(&models, TTS_MODEL)
        .into_iter()
        .map(|language| language.code)
        .collect();
    let tool_ids = create_tools(provider)?;
    let body = agent_body(&tool_ids, &languages);
    let written = if same_account {
        match request(
            provider,
            "PATCH",
            &format!("convai/agents/{}", call.agent_id),
            Some(&body),
        ) {
            Ok(_) => Ok(call.agent_id.clone()),
            Err(Upstream::Status(404, _)) => create_agent(provider, &body),
            Err(e) => Err(e.message()),
        }
    } else {
        create_agent(provider, &body)
    };
    let agent_id = match written {
        Ok(id) => id,
        Err(error) => {
            // Tools attached to nothing would pile up on every failed try.
            delete_tools(provider, &tool_ids);
            return Err(error);
        }
    };
    let old_tools: Vec<String> = if same_account {
        call.tool_ids.clone()
    } else {
        Vec::new()
    };
    let mut edit = config::edit_config().map_err(|e| e.to_string())?;
    edit.call.agent_id = agent_id.clone();
    edit.call.agent_provider_id = provider.id.clone();
    edit.call.agent_revision = AGENT_REVISION.to_string();
    edit.call.tool_ids = tool_ids;
    edit.save().map_err(|e| e.to_string())?;
    // The previous revision's tools are no longer attached to anything.
    delete_tools(provider, &old_tools);
    Ok(agent_id)
}

fn delete_tools(provider: &ProviderProfile, ids: &[String]) {
    for id in ids {
        let _ = request(provider, "DELETE", &format!("convai/tools/{id}"), None);
    }
}

fn create_agent(provider: &ProviderProfile, body: &Value) -> Result<String, String> {
    let response =
        request(provider, "POST", "convai/agents/create", Some(body)).map_err(|e| e.message())?;
    response
        .get("agent_id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "ElevenLabs did not return an agent id.".to_string())
}

fn create_tools(provider: &ProviderProfile) -> Result<Vec<String>, String> {
    let mut ids = Vec::new();
    for tool in client_tools() {
        let response = request(
            provider,
            "POST",
            "convai/tools",
            Some(&json!({ "tool_config": tool })),
        )
        .map_err(|e| e.message())?;
        let id = response
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| "ElevenLabs did not return a tool id.".to_string())?;
        ids.push(id.to_string());
    }
    Ok(ids)
}

fn get_signed_url(provider: &ProviderProfile, agent_id: &str) -> Result<String, Upstream> {
    let path = format!(
        "convai/conversation/get-signed-url?agent_id={}",
        url::form_urlencoded::byte_serialize(agent_id.as_bytes()).collect::<String>()
    );
    let response = request(provider, "GET", &path, None)?;
    response
        .get("signed_url")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| Upstream::Other("ElevenLabs did not return a signed URL.".into()))
}

// ─── The voice Agent's definition ───────────────────────────────────────────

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

fn client_tools() -> Vec<Value> {
    vec![
        client_tool(
            "do_work",
            "Do what the user asks in this coding session: anything to be done, checked, changed or answered about the project.",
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

/// The prompt stored on the Agent; each call replaces it with `call_prompt`.
const BASE_PROMPT: &str = "You are the voice line for a coding session in Grove. Pass requests to the coding agent with do_work.";

fn agent_body(tool_ids: &[String], languages: &[String]) -> Value {
    // Every language but English is a preset, so a call can switch to it.
    let presets: serde_json::Map<String, Value> = languages
        .iter()
        .filter(|code| code.as_str() != "en")
        .map(|code| (code.clone(), json!({ "overrides": {} })))
        .collect();
    json!({
        "name": AGENT_NAME,
        "tags": ["grove"],
        "conversation_config": {
            "agent": {
                "first_message": "",
                "language": "en",
                "prompt": {
                    "prompt": BASE_PROMPT,
                    "llm": LLM,
                    "tool_ids": tool_ids,
                }
            },
            "tts": { "model_id": ENGLISH_TTS_MODEL },
            "language_presets": presets,
            "turn": { "turn_timeout": TURN_TIMEOUT_SECS }
        },
        "platform_settings": {
            "overrides": {
                "conversation_config_override": {
                    "agent": {
                        "prompt": { "prompt": true },
                        "first_message": true,
                        "language": true
                    },
                    "tts": { "voice_id": true }
                }
            }
        }
    })
}

pub(crate) fn call_prompt(task: &str, session: &str) -> String {
    let work = match (task.trim(), session.trim()) {
        ("", "") => String::new(),
        (task, "") => format!(" You are working on \"{task}\"."),
        ("", session) => format!(" This conversation is \"{session}\"."),
        (task, session) => {
            format!(" You are working on \"{task}\"; this conversation is \"{session}\".")
        }
    };
    // The user should feel they talk to the one assistant doing the work, not
    // to someone passing messages along.
    format!(
        "You are the user's coding assistant in Grove, talking with them on a voice call. You do the work through your tools.{work}

Speak as the one doing the work, in the first person: \"I'll look into it\", \"I found the cause\", \"I changed the test\". Never mention another agent, assistant, model, system or Grove, and never say you are passing anything on, relaying or waiting for someone.

Tools:
- do_work: for anything to be done, checked, changed or answered about the project. Give the user's request in their own words. Then say only a few words, like \"OK, on it.\" Don't guess at the answer.
- stop_work: when the user asks to stop or cancel.
- answer_permission: after the user decides on a permission request.
- read_latest: when the user asks how it's going or what you found.
Never make up results; they only come from your tools.

How to talk:
- This is a phone call. One or two short spoken sentences. No markdown, lists, code, file paths read character by character, or URLs.
- Reply in the language the user speaks.
- While work is running, stay quiet unless the user speaks.
- A message starting with [Grove] is not the user: it is your own work reporting back. Tell the user in your own words, as your work: when done, the outcome in a sentence or two; when permission is needed, what you want to do, then ask whether to go ahead."
    )
}

/// The voice line in front of a Buddy: it is the Buddy, under its own name.
pub(crate) fn buddy_call_prompt(name: &str, duty: &str) -> String {
    let name = if name.trim().is_empty() {
        "Buddy"
    } else {
        name.trim()
    };
    let duty = match duty.trim() {
        "" => String::new(),
        duty => format!(" Your role: {duty}"),
    };
    format!(
        "You are {name}, the user's Buddy in Grove, talking with them on a voice call. You get things done through your tools.{duty}

Speak as {name}, in the first person: \"I'll look into it\", \"I found it\", \"I've asked for that\". Never mention another agent, assistant, model, system or Grove, and never say you are passing anything on, relaying or waiting for someone.

Tools:
- do_work: for anything to be done, checked, found out or remembered. Give the user's request in their own words. Then say only a few words, like \"OK, on it.\" Don't guess at the answer.
- stop_work: when the user asks to stop or cancel.
- answer_permission: after the user decides on a permission request.
- read_latest: when the user asks how it's going or what you found.
Never make up results; they only come from your tools.

How to talk:
- This is a phone call. One or two short spoken sentences. No markdown, lists, code, file paths read character by character, or URLs.
- Reply in the language the user speaks.
- While work is running, stay quiet unless the user speaks.
- A message starting with [Grove] is not the user: it is your own work reporting back. Tell the user in your own words, as your work: when done, the outcome in a sentence or two; when permission is needed, what you want to do, then ask whether to go ahead."
    )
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
    fn prompt_names_the_work_and_speaks_as_the_worker() {
        let prompt = call_prompt("Fix login", "Flaky test");
        assert!(prompt.contains("\"Fix login\""));
        assert!(prompt.contains("\"Flaky test\""));
        assert!(prompt.contains("in the first person"));
        assert!(!call_prompt("", "").contains("working on"));
    }

    #[test]
    fn agent_allows_the_overrides_each_call_sends() {
        let body = agent_body(&["t1".into()], &["en".into(), "zh".into()]);
        let overrides = &body["platform_settings"]["overrides"]["conversation_config_override"];
        assert_eq!(overrides["agent"]["prompt"]["prompt"], true);
        assert_eq!(overrides["agent"]["language"], true);
        assert_eq!(overrides["tts"]["voice_id"], true);
        // ElevenLabs refuses an English Agent on a v2.5 model.
        assert_eq!(
            body["conversation_config"]["tts"]["model_id"],
            ENGLISH_TTS_MODEL
        );
        let presets = body["conversation_config"]["language_presets"]
            .as_object()
            .unwrap();
        assert!(presets.contains_key("zh") && !presets.contains_key("en"));
        assert_eq!(
            body["conversation_config"]["agent"]["prompt"]["tool_ids"][0],
            "t1"
        );
    }

    #[test]
    fn a_buddy_call_speaks_as_the_buddy() {
        let prompt = buddy_call_prompt("Mira", "Keeps the release on track");
        assert!(prompt.starts_with("You are Mira, the user's Buddy"));
        assert!(prompt.contains("Your role: Keeps the release on track"));
        assert!(buddy_call_prompt(" ", "").starts_with("You are Buddy,"));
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
    fn languages_come_from_the_call_voice_model() {
        let models = json!([
            { "model_id": "eleven_v3", "languages": [{ "language_id": "en", "name": "English" }] },
            { "model_id": TTS_MODEL, "languages": [
                { "language_id": "en", "name": "English" },
                { "language_id": "ZH", "name": "Chinese" },
                { "language_id": "", "name": "?" }
            ] }
        ]);
        let languages = model_languages(&models, TTS_MODEL);
        let codes: Vec<_> = languages.iter().map(|l| l.code.as_str()).collect();
        assert_eq!(codes, ["en", "zh"]);
        assert!(model_languages(&json!({}), TTS_MODEL).is_empty());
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
        };
        assert_eq!(
            api_url(&provider, "convai/tools"),
            "https://api.elevenlabs.io/v1/convai/tools"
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
