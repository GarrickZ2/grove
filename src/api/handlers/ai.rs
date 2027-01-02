//! AI Settings API handlers (providers + audio + transcribe)

use crate::api::device_auth::RevocableWebSocketUpgrade as WebSocketUpgrade;
use axum::extract::ws::{Message, WebSocket};
use axum::extract::{Multipart, Path, Query};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures::StreamExt;
use serde::{Deserialize, Serialize};

use crate::storage::ai;
use crate::storage::workspace;

// ─── Provider DTOs ──────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct ProviderDto {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub provider_type: String,
    pub base_url: String,
    /// Masked API key for display (e.g. "sk-****abcd")
    pub api_key: String,
    pub status: String,
    pub supports_speaking: bool,
}

#[derive(Debug, Serialize)]
pub struct ProvidersListResponse {
    pub providers: Vec<ProviderDto>,
}

#[derive(Debug, Deserialize)]
pub struct CreateProviderRequest {
    pub name: String,
    #[serde(rename = "type")]
    pub provider_type: String,
    pub base_url: String,
    pub api_key: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateProviderRequest {
    pub name: Option<String>,
    #[serde(rename = "type")]
    pub provider_type: Option<String>,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub status: Option<String>,
}

/// Mask an API key for display: show first 3 and last 4 chars
fn mask_api_key(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() <= 8 {
        return "*".repeat(chars.len());
    }
    let prefix: String = chars[..3].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{}{}{}", prefix, "*".repeat(chars.len() - 7), suffix)
}

fn provider_to_dto(p: &ai::ProviderProfile) -> ProviderDto {
    ProviderDto {
        id: p.id.clone(),
        name: p.name.clone(),
        provider_type: p.provider_type.clone(),
        base_url: p.base_url.clone(),
        api_key: mask_api_key(&p.api_key),
        status: p.status.clone(),
        supports_speaking: crate::speech::supports_provider(p),
    }
}

// ─── Provider Handlers ──────────────────────────────────────────────────────

/// GET /api/v1/ai/providers
pub async fn list_providers() -> Json<ProvidersListResponse> {
    let data = ai::load_providers();
    let providers = data.providers.iter().map(provider_to_dto).collect();
    Json(ProvidersListResponse { providers })
}

/// POST /api/v1/ai/providers
pub async fn create_provider(
    Json(req): Json<CreateProviderRequest>,
) -> Result<Json<ProviderDto>, StatusCode> {
    let mut data = ai::load_providers();

    let profile = ai::ProviderProfile {
        id: ai::generate_provider_id(),
        name: req.name,
        provider_type: req.provider_type,
        base_url: req.base_url,
        api_key: req.api_key,
        model: String::new(),
        status: "draft".to_string(),
        check: None,
    };

    let dto = provider_to_dto(&profile);
    data.providers.push(profile);
    ai::save_providers(&data).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    Ok(Json(dto))
}

/// PUT /api/v1/ai/providers/{id}
pub async fn update_provider(
    Path(id): Path<String>,
    Json(req): Json<UpdateProviderRequest>,
) -> Result<Json<ProviderDto>, StatusCode> {
    let mut data = ai::load_providers();

    let profile = data
        .providers
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or(StatusCode::NOT_FOUND)?;

    let before = profile.clone();
    if let Some(name) = req.name {
        profile.name = name;
    }
    if let Some(provider_type) = req.provider_type {
        profile.provider_type = provider_type;
    }
    if let Some(base_url) = req.base_url {
        profile.base_url = base_url;
    }
    if let Some(api_key) = req.api_key {
        profile.api_key = api_key;
    }
    if let Some(status) = req.status {
        profile.status = status;
    }
    let changed = connection_changed(profile, &before);
    if changed {
        profile.status = "draft".to_string();
    }

    let dto = provider_to_dto(profile);
    ai::save_providers(&data).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    if changed {
        ai::clear_models(&id).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        ai::clear_provider_capability_schema(&id).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    }

    Ok(Json(dto))
}

/// DELETE /api/v1/ai/providers/{id}
pub async fn delete_provider(Path(id): Path<String>) -> Result<StatusCode, StatusCode> {
    let mut data = ai::load_providers();
    let len_before = data.providers.len();
    data.providers.retain(|p| p.id != id);

    if data.providers.len() == len_before {
        return Err(StatusCode::NOT_FOUND);
    }

    ai::save_providers(&data).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Serialize)]
pub struct VerifyResponse {
    pub status: String,
    pub message: String,
}

/// How many models are tested at once: a test speaks in real time, and
/// providers limit how much one key may do.
const TESTS_AT_ONCE: usize = 4;

/// POST /api/v1/ai/providers/{id}/verify
///
/// Test the key, read what the provider offers, and find out which of its
/// speech models work and how (`ai_check`).
pub async fn verify_provider(Path(id): Path<String>) -> Result<Json<VerifyResponse>, StatusCode> {
    let provider = ai::get_provider(&id).ok_or(StatusCode::NOT_FOUND)?;
    // On its own task, so leaving the page doesn't stop it halfway.
    tokio::spawn(verify(provider))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .map(Json)
}

async fn verify(tested: ai::ProviderProfile) -> Result<VerifyResponse, StatusCode> {
    let broken = |_| StatusCode::INTERNAL_SERVER_ERROR;
    let snapshot = tested.clone();
    let connected = tokio::task::spawn_blocking(move || {
        let schema = if super::ai_stream::is_elevenlabs(&snapshot) {
            crate::speech::verify_provider(&snapshot)?;
            Some(crate::speech::discover_provider_schema(&snapshot)?)
        } else {
            None
        };
        Ok::<_, String>((schema, super::ai_check::list_models(&snapshot)?))
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    if !still_current(&tested) {
        return Ok(VerifyResponse {
            status: "draft".to_string(),
            message: "The provider changed during the test. Test it again.".to_string(),
        });
    }
    let (schema, models) = match connected {
        Ok(found) => found,
        Err(message) => {
            set_status(&tested.id, "failed").map_err(broken)?;
            return Ok(VerifyResponse {
                status: "failed".to_string(),
                message,
            });
        }
    };
    set_status(&tested.id, "verified").map_err(broken)?;
    ai::save_model_list(&tested.id, &models).map_err(broken)?;
    if let Some(schema) = schema {
        ai::save_provider_capability_schema(&tested.id, &schema).map_err(broken)?;
    }

    // Speech models are few and the test clip is short; text models are tested
    // when one is chosen.
    let tested = &tested;
    futures::stream::iter(models.into_iter().filter(|model| model.speech))
        .for_each_concurrent(TESTS_AT_ONCE, |model| async move {
            let _ = test_model(tested, &model.id, ModelUse::Speech).await;
        })
        .await;
    Ok(VerifyResponse {
        status: "verified".to_string(),
        message: "Connection successful".to_string(),
    })
}

fn set_status(id: &str, status: &str) -> crate::error::Result<()> {
    let mut data = ai::load_providers();
    if let Some(provider) = data.providers.iter_mut().find(|p| p.id == id) {
        provider.status = status.to_string();
    }
    ai::save_providers(&data)
}

/// Whether what a test found no longer describes this provider.
fn connection_changed(now: &ai::ProviderProfile, before: &ai::ProviderProfile) -> bool {
    now.provider_type != before.provider_type
        || now.base_url != before.base_url
        || now.api_key != before.api_key
}

fn still_current(tested: &ai::ProviderProfile) -> bool {
    ai::get_provider(&tested.id).is_some_and(|now| !connection_changed(&now, tested))
}

// ─── Models ─────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelUse {
    Speech,
    Text,
}

/// Test one model and record the result. The error is why it doesn't work.
async fn test_model(
    provider: &ai::ProviderProfile,
    model: &str,
    model_use: ModelUse,
) -> Result<(), String> {
    let speech = match model_use {
        ModelUse::Speech => Some(super::ai_check::test_speech(provider, model).await),
        ModelUse::Text => None,
    };
    let text = match model_use {
        ModelUse::Speech => None,
        ModelUse::Text => Some(super::ai_check::test_text(provider, model).await),
    };
    let error = match (&speech, &text) {
        (Some(Err(e)), _) | (_, Some(Err(e))) => Some(e.clone()),
        _ => None,
    };
    // Too many requests says nothing about the model.
    let busy = error.as_ref().is_some_and(|e| e.starts_with("HTTP 429"));
    if !busy && still_current(provider) {
        ai::update_model_check(&provider.id, model, |check| {
            if let Some(speech) = speech {
                check.speech_error = speech.as_ref().err().cloned();
                (check.streaming, check.one_shot) = speech.unwrap_or_default();
            }
            if let Some(text) = text {
                check.text = text.is_ok();
                check.text_error = text.err();
            }
        })
        .map_err(|e| e.to_string())?;
    }
    error.map_or(Ok(()), Err)
}

#[derive(Debug, Deserialize)]
pub struct ModelsQuery {
    /// Ask the providers again first. Lists cost nothing; no model is tested.
    #[serde(default)]
    pub refresh: bool,
}

#[derive(Debug, Serialize)]
pub struct ModelsResponse {
    pub models: Vec<ai::ProviderModel>,
}

/// GET /api/v1/ai/models — every provider's models and what is known of them.
pub async fn list_models(Query(query): Query<ModelsQuery>) -> Json<ModelsResponse> {
    if query.refresh {
        let lists = ai::load_providers().providers.into_iter().map(|provider| {
            tokio::task::spawn_blocking(move || {
                // One that can't be reached keeps the list it had.
                if let Ok(models) = super::ai_check::list_models(&provider) {
                    if !models.is_empty() && still_current(&provider) {
                        let _ = ai::save_model_list(&provider.id, &models);
                    }
                }
            })
        });
        futures::future::join_all(lists).await;
    }
    Json(ModelsResponse {
        models: ai::load_models(),
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestModelRequest {
    pub provider_id: String,
    pub model: String,
    #[serde(rename = "use")]
    pub model_use: ModelUse,
}

#[derive(Debug, Serialize)]
pub struct TestModelResponse {
    /// Why the model doesn't work; null when it does.
    pub error: Option<String>,
}

/// POST /api/v1/ai/models/test
pub async fn test_provider_model(
    Json(req): Json<TestModelRequest>,
) -> Result<Json<TestModelResponse>, StatusCode> {
    let model = req.model.trim();
    if model.is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let provider = ai::get_provider(&req.provider_id).ok_or(StatusCode::NOT_FOUND)?;
    let error = test_model(&provider, model, req.model_use).await.err();
    Ok(Json(TestModelResponse { error }))
}

/// A provider with the model a feature chose and what is known of that model.
fn chosen(provider: &str, model: &str) -> Option<ai::ProviderProfile> {
    let providers = ai::load_providers().providers;
    let mut found = providers
        .iter()
        .find(|p| p.id == provider)
        .or_else(|| providers.iter().find(|p| p.name == provider))?
        .clone();
    // Settings from when a provider had one model name none.
    if !model.trim().is_empty() {
        found.model = model.trim().to_string();
    }
    found.check = ai::load_models()
        .into_iter()
        .find(|known| known.provider_id == found.id && known.id == found.model)
        .and_then(|known| known.check);
    Some(found)
}

pub(crate) fn speech_choice(global: &ai::AudioSettingsGlobal) -> Option<ai::ProviderProfile> {
    let mut model = global.transcribe_model.as_str();
    if model.is_empty() && is_elevenlabs_provider(&global.transcribe_provider) {
        // Its stored model is a voice; speech always went to this one.
        model = "scribe_v2";
    }
    let mut found = chosen(&global.transcribe_provider, model)?;
    found.check = found.check.filter(ai::ModelCheck::speech_tested);
    Some(found)
}

fn is_elevenlabs_provider(key: &str) -> bool {
    chosen(key, "").is_some_and(|provider| super::ai_stream::is_elevenlabs(&provider))
}

pub(crate) fn revision_choice(global: &ai::AudioSettingsGlobal) -> Option<ai::ProviderProfile> {
    chosen(&global.revise_provider, &global.revise_model)
}

// ─── Agent Voice / Speaking Profile Handlers ───────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSpeakingProfileRequest {
    pub name: String,
    pub provider_id: String,
    #[serde(default)]
    pub config: serde_json::Value,
    pub max_characters: u32,
    pub max_duration_seconds: u32,
}

#[derive(Debug, Serialize)]
pub struct SpeakingProfilesResponse {
    pub profiles: Vec<ai::SpeakingProfile>,
}

pub async fn list_speaking_profiles() -> Json<SpeakingProfilesResponse> {
    Json(SpeakingProfilesResponse {
        profiles: ai::load_speaking_profiles(),
    })
}

fn checked_speaking_profile(
    id: String,
    req: SaveSpeakingProfileRequest,
) -> Result<ai::SpeakingProfile, StatusCode> {
    if req.name.trim().is_empty()
        || req.max_characters == 0
        || req.max_characters > 2_000
        || req.max_duration_seconds == 0
        || req.max_duration_seconds > 300
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let provider = ai::get_provider(&req.provider_id).ok_or(StatusCode::BAD_REQUEST)?;
    let profile = ai::SpeakingProfile {
        id,
        name: req.name.trim().to_string(),
        provider_id: req.provider_id,
        config: req.config,
        max_characters: req.max_characters,
        max_duration_seconds: req.max_duration_seconds,
    };
    crate::speech::validate_profile(&provider, &profile).map_err(|_| StatusCode::BAD_REQUEST)?;
    Ok(profile)
}

pub async fn create_speaking_profile(
    Json(req): Json<SaveSpeakingProfileRequest>,
) -> Result<Json<ai::SpeakingProfile>, StatusCode> {
    let profile = checked_speaking_profile(ai::generate_provider_id(), req)?;
    ai::save_speaking_profile(&profile).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(profile))
}

pub async fn update_speaking_profile(
    Path(id): Path<String>,
    Json(req): Json<SaveSpeakingProfileRequest>,
) -> Result<Json<ai::SpeakingProfile>, StatusCode> {
    if ai::get_speaking_profile(&id)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .is_none()
    {
        return Err(StatusCode::NOT_FOUND);
    }
    let profile = checked_speaking_profile(id, req)?;
    ai::save_speaking_profile(&profile).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(profile))
}

pub async fn delete_speaking_profile(Path(id): Path<String>) -> Result<StatusCode, StatusCode> {
    if ai::delete_speaking_profile(&id).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}

#[derive(Debug, Serialize)]
pub struct SpeakingVoicesResponse {
    pub voices: serde_json::Value,
}

#[derive(Debug, Default, Deserialize)]
pub struct SpeakingVoicesQuery {
    pub search: Option<String>,
    pub voice_type: Option<String>,
    pub language: Option<String>,
    pub voice_id: Option<String>,
    pub next_page_token: Option<String>,
    pub page_size: Option<u32>,
}

pub async fn list_speaking_voices(
    Path(provider_id): Path<String>,
    Query(query): Query<SpeakingVoicesQuery>,
) -> Result<Json<SpeakingVoicesResponse>, (StatusCode, String)> {
    let provider = ai::get_provider(&provider_id).ok_or((
        StatusCode::NOT_FOUND,
        "Speaking Provider not found".to_string(),
    ))?;
    let options = crate::speech::VoiceListOptions {
        search: query.search,
        voice_type: query.voice_type,
        language: query.language,
        voice_id: query.voice_id,
        next_page_token: query.next_page_token,
        page_size: query.page_size.unwrap_or(50),
    };
    let voices =
        tokio::task::spawn_blocking(move || crate::speech::list_voices(&provider, &options))
            .await
            .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
            .map_err(|error| (StatusCode::BAD_GATEWAY, error))?;
    Ok(Json(SpeakingVoicesResponse { voices }))
}

pub async fn get_speaking_provider_schema(
    Path(provider_id): Path<String>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let provider = ai::get_provider(&provider_id).ok_or((
        StatusCode::NOT_FOUND,
        "Speaking Provider not found".to_string(),
    ))?;
    tokio::task::spawn_blocking(move || crate::speech::provider_schema(&provider))
        .await
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .map(Json)
        .map_err(|error| (StatusCode::BAD_GATEWAY, error))
}

#[derive(Debug, Deserialize)]
pub struct SpeakingPreviewRequest {
    #[serde(default = "default_speaking_preview_text")]
    pub text: String,
}

fn default_speaking_preview_text() -> String {
    "This is how Agent Voice will sound.".to_string()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeakingPreviewResponse {
    pub mime_type: String,
    pub audio_base64: String,
}

pub async fn preview_speaking_profile(
    Path(id): Path<String>,
    Json(req): Json<SpeakingPreviewRequest>,
) -> Result<Json<SpeakingPreviewResponse>, (StatusCode, String)> {
    use base64::Engine;

    let profile = ai::get_speaking_profile(&id)
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or((
            StatusCode::NOT_FOUND,
            "Speaking Profile not found".to_string(),
        ))?;
    let provider = ai::get_provider(&profile.provider_id).ok_or((
        StatusCode::BAD_REQUEST,
        "Speaking Provider not found".to_string(),
    ))?;
    let text = req.text.trim().to_string();
    if text.is_empty() || text.chars().count() > profile.max_characters as usize {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("Preview must be 1 to {} characters", profile.max_characters),
        ));
    }
    let (bytes, mime_type) = tokio::task::spawn_blocking(move || {
        crate::speech::synthesize_preview(&provider, &profile, &text)
    })
    .await
    .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
    .map_err(|error| (StatusCode::BAD_GATEWAY, error))?;
    Ok(Json(SpeakingPreviewResponse {
        mime_type,
        audio_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum AgentVoiceRuntimeMessage {
    AgentVoiceState {
        chat_id: String,
        enabled: bool,
        #[serde(default)]
        profile_id: Option<String>,
    },
}

/// App-level Agent Voice channel. It is intentionally independent from any
/// TaskChat/ACP socket so navigation cannot interrupt playback or delivery.
pub async fn agent_voice_runtime_ws(ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(handle_agent_voice_runtime_ws)
}

async fn handle_agent_voice_runtime_ws(socket: WebSocket) {
    use futures::{SinkExt, StreamExt};

    let (mut ws_tx, mut ws_rx) = socket.split();
    let mut events = crate::speech::subscribe_events();
    loop {
        tokio::select! {
            event = events.recv() => match event {
                Ok(event) => {
                    let Ok(json) = serde_json::to_string(&event) else { continue };
                    if ws_tx.send(Message::Text(json.into())).await.is_err() {
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            },
            message = ws_rx.next() => match message {
                Some(Ok(Message::Text(text))) => {
                    if let Ok(AgentVoiceRuntimeMessage::AgentVoiceState { chat_id, enabled, profile_id }) =
                        serde_json::from_str::<AgentVoiceRuntimeMessage>(&text)
                    {
                        crate::speech::register_session(&chat_id, enabled, profile_id);
                    }
                }
                Some(Ok(Message::Close(_))) | None => break,
                _ => {}
            },
        }
    }
}

// ─── Audio DTOs ─────────────────────────────────────────────────────────────

/// Combined audio settings response (matching frontend AudioSettings type)
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSettingsResponse {
    pub enabled: bool,
    pub transcribe_provider: String,
    pub transcribe_model: String,
    pub transcribe_mode: ai::TranscribeMode,
    pub preferred_languages: Vec<String>,
    pub toggle_shortcut: String,
    pub push_to_talk_key: String,
    #[serde(default = "default_ptt_activation_delay_ms")]
    pub ptt_activation_delay_ms: u32,
    pub max_duration: u32,
    pub min_duration: u32,
    pub global_dictation: bool,
    pub mute_while_recording: bool,
    pub revise_enabled: bool,
    pub revise_provider: String,
    pub revise_model: String,
    pub revise_prompt_global: String,
    pub preferred_terms_global: Vec<String>,
    pub preferred_terms_project: Vec<String>,
    pub forbidden_terms_global: Vec<String>,
    pub forbidden_terms_project: Vec<String>,
    pub replacements_global: Vec<ReplacementRuleDto>,
    pub replacements_project: Vec<ReplacementRuleDto>,
    /// Whether voice input shows text before the user stops talking.
    pub live_transcription: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ReplacementRuleDto {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Deserialize)]
pub struct AudioQuery {
    pub project_id: Option<String>,
}

/// PUT /api/v1/ai/audio request (global settings)
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAudioGlobalRequest {
    pub enabled: bool,
    pub transcribe_provider: String,
    #[serde(default)]
    pub transcribe_model: String,
    #[serde(default)]
    pub transcribe_mode: ai::TranscribeMode,
    pub preferred_languages: Vec<String>,
    pub toggle_shortcut: String,
    pub push_to_talk_key: String,
    #[serde(default = "default_ptt_activation_delay_ms")]
    pub ptt_activation_delay_ms: u32,
    pub max_duration: u32,
    pub min_duration: u32,
    #[serde(default)]
    pub global_dictation: bool,
    #[serde(default)]
    pub mute_while_recording: bool,
    pub revise_enabled: bool,
    pub revise_provider: String,
    #[serde(default)]
    pub revise_model: String,
    pub revise_prompt_global: String,
    pub preferred_terms_global: Vec<String>,
    pub forbidden_terms_global: Vec<String>,
    pub replacements_global: Vec<ReplacementRuleDto>,
}

fn default_ptt_activation_delay_ms() -> u32 {
    500
}

/// PUT /api/v1/projects/{id}/ai/audio request (project settings)
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAudioProjectRequest {
    pub preferred_terms_project: Vec<String>,
    pub forbidden_terms_project: Vec<String>,
    pub replacements_project: Vec<ReplacementRuleDto>,
}

// ─── Audio Handlers ─────────────────────────────────────────────────────────

/// GET /api/v1/ai/audio?project_id=xxx
pub async fn get_audio(Query(query): Query<AudioQuery>) -> Json<AudioSettingsResponse> {
    let global = ai::load_audio_global();
    let speech = speech_choice(&global);
    let live_transcription = speech.as_ref().is_some_and(|p| {
        super::ai_stream::supports_live_transcription(p)
            && (global.transcribe_mode == ai::TranscribeMode::Streaming
                || one_shot_model(p).is_err())
    });
    let revision = revision_choice(&global);
    // By id and with its model, however old the settings are.
    let named = |choice: Option<ai::ProviderProfile>| {
        choice.map_or_else(Default::default, |p| (p.id, p.model))
    };
    let (transcribe_provider, transcribe_model) = named(speech);
    let (revise_provider, revise_model) = named(revision);

    let (project_preferred, project_forbidden, project_replacements) =
        if let Some(ref project_id) = query.project_id {
            let project = ai::load_audio_project(project_id);
            (
                project.preferred_terms,
                project.forbidden_terms,
                project.replacements,
            )
        } else {
            (Vec::new(), Vec::new(), Vec::new())
        };

    Json(AudioSettingsResponse {
        enabled: global.enabled,
        transcribe_provider,
        transcribe_model,
        transcribe_mode: global.transcribe_mode,
        preferred_languages: global.preferred_languages,
        toggle_shortcut: global.toggle_shortcut,
        push_to_talk_key: global.push_to_talk_key,
        ptt_activation_delay_ms: global.ptt_activation_delay_ms,
        max_duration: global.max_duration,
        min_duration: global.min_duration,
        global_dictation: global.global_dictation,
        mute_while_recording: global.mute_while_recording,
        revise_enabled: global.revise_enabled,
        revise_provider,
        revise_model,
        revise_prompt_global: global.revise_prompt,
        preferred_terms_global: global.preferred_terms,
        preferred_terms_project: project_preferred,
        forbidden_terms_global: global.forbidden_terms,
        forbidden_terms_project: project_forbidden,
        replacements_global: global
            .replacements
            .into_iter()
            .map(|r| ReplacementRuleDto {
                from: r.from,
                to: r.to,
            })
            .collect(),
        replacements_project: project_replacements
            .into_iter()
            .map(|r| ReplacementRuleDto {
                from: r.from,
                to: r.to,
            })
            .collect(),
        live_transcription,
    })
}

/// PUT /api/v1/ai/audio
pub async fn save_audio_global(
    Json(req): Json<SaveAudioGlobalRequest>,
) -> Result<StatusCode, StatusCode> {
    let data = ai::AudioSettingsGlobal {
        enabled: req.enabled,
        transcribe_provider: req.transcribe_provider,
        transcribe_model: req.transcribe_model,
        transcribe_mode: req.transcribe_mode,
        preferred_languages: req.preferred_languages,
        toggle_shortcut: req.toggle_shortcut,
        push_to_talk_key: req.push_to_talk_key,
        ptt_activation_delay_ms: req.ptt_activation_delay_ms,
        max_duration: req.max_duration,
        min_duration: req.min_duration,
        global_dictation: req.global_dictation,
        mute_while_recording: req.mute_while_recording,
        revise_enabled: req.revise_enabled,
        revise_provider: req.revise_provider,
        revise_model: req.revise_model,
        revise_prompt: req.revise_prompt_global,
        preferred_terms: req.preferred_terms_global,
        forbidden_terms: req.forbidden_terms_global,
        replacements: req
            .replacements_global
            .into_iter()
            .map(|r| ai::ReplacementRule {
                from: r.from,
                to: r.to,
            })
            .collect(),
    };
    ai::save_audio_global(&data).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(StatusCode::NO_CONTENT)
}

/// PUT /api/v1/projects/{id}/ai/audio
pub async fn save_audio_project(
    Path(id): Path<String>,
    Json(req): Json<SaveAudioProjectRequest>,
) -> Result<StatusCode, StatusCode> {
    // Verify project exists
    workspace::load_project_by_hash(&id)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .ok_or(StatusCode::NOT_FOUND)?;

    // The revision instruction is global only; a project keeps its vocabulary.
    let data = ai::AudioSettingsProject {
        revise_prompt: String::new(),
        preferred_terms: req.preferred_terms_project,
        forbidden_terms: req.forbidden_terms_project,
        replacements: req
            .replacements_project
            .into_iter()
            .map(|r| ai::ReplacementRule {
                from: r.from,
                to: r.to,
            })
            .collect(),
    };
    ai::save_audio_project(&id, &data).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(StatusCode::NO_CONTENT)
}

// ─── Transcribe API ─────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeResponse {
    /// Raw transcript from speech-to-text
    pub raw: String,
    /// Revised transcript (if revision was enabled)
    pub revised: Option<String>,
    /// Final text to use (revised if available, otherwise raw)
    pub r#final: String,
    /// The caller asked to revise in a second step (`/ai/revise`), and it is due.
    pub revision_due: bool,
}

#[derive(Debug, Deserialize)]
pub struct ReviseRequest {
    pub text: String,
    #[serde(default)]
    pub project_id: Option<String>,
}

/// POST /api/v1/ai/revise — the second step of a recording transcribed with
/// `revise=later`. A failed revision keeps the text as it was heard.
pub async fn revise_transcript(Json(req): Json<ReviseRequest>) -> Json<TranscribeResponse> {
    let global = ai::load_audio_global();
    let project = req.project_id.as_deref().map(ai::load_audio_project);
    let revised = super::ai_stream::revise(&global, project.as_ref(), &req.text).await;
    let r#final = apply_heard_as(
        &global,
        project.as_ref(),
        revised.as_deref().unwrap_or(&req.text),
    );
    Json(TranscribeResponse {
        raw: req.text,
        revised,
        r#final,
        revision_due: false,
    })
}

/// POST /api/v1/ai/transcribe
///
/// Accepts multipart form:
/// - `audio`: audio file (webm/wav/mp3)
/// - `project_id` (optional): project ID for project-scoped settings
/// - `revise` (optional): `later` returns what was heard at once
pub async fn transcribe(multipart: Multipart) -> Result<Json<TranscribeResponse>, Response> {
    transcribe_recording(multipart)
        .await
        .map_err(|(status, message)| match message {
            Some(message) => {
                (status, Json(serde_json::json!({ "error": message }))).into_response()
            }
            None => status.into_response(),
        })
}

/// Why a recording wasn't transcribed, in the provider's words where it gave any.
type TranscribeFailure = (StatusCode, Option<String>);

async fn transcribe_recording(
    mut multipart: Multipart,
) -> Result<Json<TranscribeResponse>, TranscribeFailure> {
    let bad_request = || (StatusCode::BAD_REQUEST, None);
    let broken = || (StatusCode::INTERNAL_SERVER_ERROR, None);
    let mut audio_data: Option<Vec<u8>> = None;
    let mut audio_ext = "webm".to_string();
    let mut project_id: Option<String> = None;
    let mut revise_later = false;

    // Parse multipart fields
    while let Some(field) = multipart.next_field().await.map_err(|_| bad_request())? {
        let name = field.name().unwrap_or("").to_string();
        match name.as_str() {
            "audio" => {
                if let Some(fname) = field.file_name() {
                    // Extract extension only — never use raw filename in headers
                    if let Some(ext) = fname.rsplit('.').next() {
                        let ext_clean: String =
                            ext.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
                        if !ext_clean.is_empty() {
                            audio_ext = ext_clean;
                        }
                    }
                }
                audio_data = Some(field.bytes().await.map_err(|_| bad_request())?.to_vec());
            }
            "project_id" => {
                project_id = Some(field.text().await.map_err(|_| bad_request())?);
            }
            "revise" => {
                revise_later = field.text().await.map_err(|_| bad_request())? == "later";
            }
            _ => {}
        }
    }

    let audio_data = audio_data.ok_or_else(bad_request)?;

    // #8: Reject audio files > 25 MB (matches OpenAI Whisper limit)
    const MAX_AUDIO_SIZE: usize = 25 * 1024 * 1024;
    if audio_data.len() > MAX_AUDIO_SIZE {
        return Err((StatusCode::PAYLOAD_TOO_LARGE, None));
    }

    // Load settings
    let global = ai::load_audio_global();
    let project_settings = project_id.as_deref().map(ai::load_audio_project);

    // ── Step 1: Transcribe ──────────────────────────────────────────────────

    let t_provider = speech_choice(&global).ok_or_else(|| {
        (
            StatusCode::BAD_REQUEST,
            Some("Choose a speech model in Settings.".to_string()),
        )
    })?;
    let t_model = one_shot_model(&t_provider).map_err(|e| (StatusCode::BAD_REQUEST, Some(e)))?;
    let t_hints = super::ai_stream::hints(&global, project_settings.as_ref());

    let raw_transcript = tokio::task::spawn_blocking(move || {
        let recording = Recording {
            audio: &audio_data,
            filename: &format!("recording.{}", audio_ext),
        };
        transcribe_with(&t_provider, &t_model, &recording, &t_hints)
    })
    .await
    .map_err(|_| broken())?
    .map_err(|e| {
        eprintln!("[transcribe] Transcription API error: {}", e);
        (
            StatusCode::BAD_GATEWAY,
            Some(super::ai_check::provider_message(&e)),
        )
    })?;

    // ── Step 2: Revise (optional) ───────────────────────────────────────────

    let revision_due = revise_later
        && global.revise_enabled
        && !raw_transcript.is_empty()
        && revision_choice(&global).is_some();
    let revised = if revision_due {
        None
    } else {
        super::ai_stream::revise(&global, project_settings.as_ref(), &raw_transcript).await
    };

    let final_text = apply_heard_as(
        &global,
        project_settings.as_ref(),
        revised.as_deref().unwrap_or(&raw_transcript),
    );

    Ok(Json(TranscribeResponse {
        raw: raw_transcript,
        revised,
        r#final: final_text,
        revision_due,
    }))
}

/// The model a finished recording goes to, or why there is none.
pub(crate) fn one_shot_model(provider: &ai::ProviderProfile) -> Result<String, String> {
    match &provider.check {
        Some(check) => check.one_shot.clone().ok_or_else(|| {
            let model = match &check.streaming {
                Some(streaming) => streaming.model.as_str(),
                None => provider.model.as_str(),
            };
            format!("{model} doesn't take recordings. Choose another speech model in Settings.")
        }),
        None if provider.model.trim().is_empty() => {
            Err("Choose a speech model in Settings.".to_string())
        }
        None => Ok(super::ai_check::pair(provider, provider.model.trim()).1),
    }
}

pub(crate) struct Recording<'a> {
    pub audio: &'a [u8],
    pub filename: &'a str,
}

/// Transcribe one recording with the provider's own API.
pub(crate) fn transcribe_with(
    provider: &ai::ProviderProfile,
    model: &str,
    recording: &Recording,
    hints: &super::ai_stream::Hints,
) -> Result<String, String> {
    let language = hints.languages.first().map(String::as_str);
    if super::ai_soniox::is_soniox(provider) {
        return super::ai_soniox::transcribe(
            provider,
            model,
            recording.audio,
            recording.filename,
            &hints.languages,
            &hints.terms,
        );
    }
    if super::ai_stream::is_elevenlabs(provider) {
        return call_elevenlabs_transcription(provider, model, recording, language, &hints.terms);
    }
    call_transcription_api(
        &provider.base_url,
        &provider.api_key,
        model,
        recording.audio,
        recording.filename,
        language,
        &hints.terms,
    )
}

/// How a model of OpenAI's API takes vocabulary.
pub(crate) enum OpenAiVocabulary {
    Keywords(Vec<String>),
    Prompt(String),
    None,
}

/// Whisper reads 224 tokens of prompt; the others are not far above.
const MAX_PROMPT_CHARS: usize = 400;
const MAX_KEYWORDS: usize = 200;

/// Only models documented to take it: another refuses the whole recording.
pub(crate) fn openai_vocabulary(model: &str, terms: &[String]) -> OpenAiVocabulary {
    let name = model.rsplit('/').next().unwrap_or(model);
    // One forbidden character makes the API refuse the request.
    let terms: Vec<&String> = terms
        .iter()
        .filter(|t| !t.contains(['<', '>', '\r', '\n']))
        .collect();
    if terms.is_empty() || name.contains("diarize") {
        return OpenAiVocabulary::None;
    }
    if name.starts_with("gpt-transcribe") || name.starts_with("gpt-live-transcribe") {
        return OpenAiVocabulary::Keywords(terms.into_iter().take(MAX_KEYWORDS).cloned().collect());
    }
    if !(name.starts_with("whisper")
        || name.starts_with("gpt-4o-transcribe")
        || name.starts_with("gpt-4o-mini-transcribe"))
    {
        return OpenAiVocabulary::None;
    }
    let mut prompt = String::new();
    for term in terms {
        if prompt.chars().count() + term.chars().count() + 2 > MAX_PROMPT_CHARS {
            break;
        }
        if !prompt.is_empty() {
            prompt.push_str(", ");
        }
        prompt.push_str(term);
    }
    if prompt.is_empty() {
        OpenAiVocabulary::None
    } else {
        OpenAiVocabulary::Prompt(prompt)
    }
}

/// The terms ElevenLabs accepts: up to 50 characters and 5 words, no brackets.
/// More than 100 would bill every recording as at least 20 seconds.
pub(crate) fn elevenlabs_keyterms(terms: &[String]) -> impl Iterator<Item = &String> {
    terms
        .iter()
        .filter(|t| {
            t.chars().count() <= 50
                && t.split_whitespace().count() <= 5
                && !t.contains(['<', '>', '{', '}', '[', ']', '\\'])
        })
        .take(100)
}

/// ElevenLabs Scribe: `POST /v1/speech-to-text`.
fn call_elevenlabs_transcription(
    provider: &ai::ProviderProfile,
    model: &str,
    recording: &Recording,
    language: Option<&str>,
    terms: &[String],
) -> Result<String, String> {
    let url = format!(
        "{}/v1/speech-to-text",
        provider.base_url.trim_end_matches('/')
    );
    let boundary = format!("----GroveBoundary{}", uuid::Uuid::new_v4().simple());
    let mut body = Vec::new();
    append_multipart_file(
        &mut body,
        &boundary,
        "file",
        recording.filename,
        recording.audio,
    );
    append_multipart_text(&mut body, &boundary, "model_id", model);
    for term in elevenlabs_keyterms(terms) {
        append_multipart_text(&mut body, &boundary, "keyterms", term);
    }
    if let Some(lang) = language {
        append_multipart_text(
            &mut body,
            &boundary,
            "language_code",
            &language_to_iso(lang),
        );
    }
    body.extend_from_slice(format!("--{}--\r\n", boundary).as_bytes());

    let response = ureq::post(&url)
        .set("xi-api-key", &provider.api_key)
        .set(
            "Content-Type",
            &format!("multipart/form-data; boundary={}", boundary),
        )
        .timeout(super::ai_soniox::UPLOAD_WAIT)
        .send_bytes(&body);
    match response {
        Ok(resp) => {
            let value: serde_json::Value = resp
                .into_json()
                .map_err(|e| format!("Failed to read response: {}", e))?;
            Ok(value["text"]
                .as_str()
                .unwrap_or_default()
                .trim()
                .to_string())
        }
        Err(ureq::Error::Status(status, resp)) => {
            let body_text = resp
                .into_string()
                .unwrap_or_else(|_| "(unreadable)".to_string());
            Err(format!("HTTP {}: {} — body: {}", status, url, body_text))
        }
        Err(e) => Err(format!("HTTP error: {}: {}", url, e)),
    }
}

/// Call an OpenAI-compatible /audio/transcriptions endpoint
fn call_transcription_api(
    base_url: &str,
    api_key: &str,
    model: &str,
    audio_data: &[u8],
    filename: &str,
    language: Option<&str>,
    terms: &[String],
) -> Result<String, String> {
    let url = format!("{}/audio/transcriptions", base_url.trim_end_matches('/'));

    // Build multipart body manually
    let boundary = format!("----GroveBoundary{}", uuid::Uuid::new_v4().simple());

    let mut body = Vec::new();

    // File part
    append_multipart_file(&mut body, &boundary, "file", filename, audio_data);

    // Model part
    append_multipart_text(&mut body, &boundary, "model", model);

    // Language part (ISO-639-1)
    if let Some(lang) = language {
        let iso = language_to_iso(lang);
        append_multipart_text(&mut body, &boundary, "language", &iso);
    }

    match openai_vocabulary(model, terms) {
        OpenAiVocabulary::Keywords(words) => {
            for word in &words {
                append_multipart_text(&mut body, &boundary, "keywords[]", word);
            }
        }
        OpenAiVocabulary::Prompt(prompt) => {
            append_multipart_text(&mut body, &boundary, "prompt", &prompt);
        }
        OpenAiVocabulary::None => {}
    }

    // Every provider of this API answers JSON; OpenRouter refuses plain text.
    append_multipart_text(&mut body, &boundary, "response_format", "json");

    // Closing boundary
    body.extend_from_slice(format!("--{}--\r\n", boundary).as_bytes());

    let response = ureq::post(&url)
        .set("Authorization", &format!("Bearer {}", api_key))
        .set(
            "Content-Type",
            &format!("multipart/form-data; boundary={}", boundary),
        )
        .timeout(super::ai_soniox::UPLOAD_WAIT)
        .send_bytes(&body);

    match response {
        Ok(resp) => resp
            .into_json::<serde_json::Value>()
            .map_err(|e| format!("Failed to read response: {}", e))?["text"]
            .as_str()
            .map(|text| text.trim().to_string())
            .ok_or_else(|| "The provider returned no text".to_string()),
        Err(ureq::Error::Status(status, resp)) => {
            let body_text = resp
                .into_string()
                .unwrap_or_else(|_| "(unreadable)".to_string());
            Err(format!("HTTP {}: {} — body: {}", status, url, body_text))
        }
        Err(e) => Err(format!("HTTP error: {}: {}", url, e)),
    }
}

/// Call an OpenAI-compatible /chat/completions endpoint for revision
pub(crate) fn call_revision_api(
    base_url: &str,
    api_key: &str,
    model: &str,
    system_prompt: &str,
    transcript: &str,
) -> Result<String, String> {
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));

    // Wrap transcript in explicit tags so the LLM cannot mistake it for a question
    let user_message = format!(
        "Below is the raw speech-to-text transcript. \
         Clean it up following the rules above. \
         Output ONLY the polished text, nothing else.\n\n\
         <transcript>\n{}\n</transcript>",
        transcript
    );

    let mut body = serde_json::json!({
        "model": model,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_message }
        ],
        "temperature": 0.3
    });
    let ask = |body: &serde_json::Value| {
        ureq::post(&url)
            .set("Authorization", &format!("Bearer {}", api_key))
            .set("Content-Type", "application/json")
            .timeout(std::time::Duration::from_secs(30))
            .send_string(&body.to_string())
            .map_err(|e| match e {
                ureq::Error::Status(status, response) => format!(
                    "HTTP {status}: {url} — body: {}",
                    response.into_string().unwrap_or_default()
                ),
                e => format!("HTTP error: {e}"),
            })
    };
    let response = match ask(&body) {
        // Reasoning models only take their own temperature.
        Err(e) if e.starts_with("HTTP 400") && e.contains("temperature") => {
            body.as_object_mut().map(|body| body.remove("temperature"));
            ask(&body)?
        }
        answer => answer?,
    };

    let resp_body: serde_json::Value = response
        .into_json()
        .map_err(|e| format!("Failed to parse response: {}", e))?;

    resp_body["choices"][0]["message"]["content"]
        .as_str()
        .map(|s| s.trim().to_string())
        .ok_or_else(|| "No content in response".to_string())
}

/// Write every vocabulary term the way the user spells it, wherever the text
/// has one of its "heard as" forms. One pass, longest form first, so a
/// replacement is never replaced again; a project's rule beats a global one.
pub(crate) fn apply_heard_as(
    global: &ai::AudioSettingsGlobal,
    project: Option<&ai::AudioSettingsProject>,
    text: &str,
) -> String {
    let mut rules: Vec<(Vec<char>, &str)> = project
        .into_iter()
        .flat_map(|p| p.replacements.iter())
        .chain(global.replacements.iter())
        .map(|r| (r.from.trim().chars().collect::<Vec<char>>(), r.to.as_str()))
        .filter(|(from, _)| !from.is_empty())
        .collect();
    rules.sort_by_key(|(from, _)| std::cmp::Reverse(from.len()));

    let chars: Vec<char> = text.chars().collect();
    let same = |a: char, b: char| a == b || a.to_lowercase().eq(b.to_lowercase());
    // "Grow" is not in "Growth"; Chinese has no such boundary.
    let joined = |a: char, b: char| a.is_ascii_alphanumeric() && b.is_ascii_alphanumeric();
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while at < chars.len() {
        let hit = rules.iter().find(|(from, _)| {
            let end = at + from.len();
            end <= chars.len()
                && from.iter().zip(&chars[at..end]).all(|(a, b)| same(*a, *b))
                && !(at > 0 && joined(chars[at - 1], chars[at]))
                && !(end < chars.len() && joined(chars[end - 1], chars[end]))
        });
        match hit {
            Some((from, to)) => {
                out.push_str(to);
                at += from.len();
            }
            None => {
                out.push(chars[at]);
                at += 1;
            }
        }
    }
    out
}

/// Max entries per vocabulary category in the revision prompt
const VOCAB_TOP_K: usize = 30;

/// Build the revision system prompt from global + project settings.
///
/// Vocabulary entries are fuzzy-matched against the raw transcript and scored.
/// Each category (preferred, forbidden, replacements) independently picks
/// its top-K most relevant entries to keep the prompt concise.
pub(crate) fn build_revision_prompt(
    global: &ai::AudioSettingsGlobal,
    project: Option<&ai::AudioSettingsProject>,
    transcript: &str,
) -> String {
    let mut parts = vec![
        // Base system prompt — constrains the LLM to text polishing only
        "You are a speech-to-text post-processor. Your ONLY job is to clean up and polish \
         the raw transcript text provided by the user. Rules:\n\
         1. Output ONLY the cleaned-up version of the input text. Nothing else.\n\
         2. Do NOT answer questions, interpret content, add opinions, or generate new information.\n\
         3. Fix grammar, punctuation, filler words, repetitions, and false starts.\n\
         4. You may restructure or format the text (e.g. bullet points, paragraphs) \
            if it improves clarity, but only based on what the speaker actually said.\n\
         5. Preserve the speaker's original meaning, tone, and intent exactly.\n\
         6. Apply the vocabulary rules below if provided."
            .to_string(),
    ];

    // User's custom revision prompt (global)
    if !global.revise_prompt.is_empty() {
        parts.push(global.revise_prompt.clone());
    }

    let transcript_lower = transcript.to_lowercase();
    let transcript_words: Vec<&str> = transcript_lower.split_whitespace().collect();

    // Preferred terms — scored & top-K
    let mut preferred: Vec<&str> = global.preferred_terms.iter().map(|s| s.as_str()).collect();
    if let Some(proj) = project {
        preferred.extend(proj.preferred_terms.iter().map(|s| s.as_str()));
    }
    let preferred = top_k_by_relevance(&preferred, &transcript_lower, &transcript_words);
    if !preferred.is_empty() {
        parts.push(format!(
            "Preferred terms (use exactly as written): {}",
            preferred.join(", ")
        ));
    }

    // Forbidden terms — scored & top-K
    let mut forbidden: Vec<&str> = global.forbidden_terms.iter().map(|s| s.as_str()).collect();
    if let Some(proj) = project {
        forbidden.extend(proj.forbidden_terms.iter().map(|s| s.as_str()));
    }
    let forbidden = top_k_by_relevance(&forbidden, &transcript_lower, &transcript_words);
    if !forbidden.is_empty() {
        parts.push(format!(
            "Forbidden terms (avoid or rewrite): {}",
            forbidden.join(", ")
        ));
    }

    // Replacement rules — scored by `from` field & top-K
    let mut replacements: Vec<(&str, &str)> = global
        .replacements
        .iter()
        .map(|r| (r.from.as_str(), r.to.as_str()))
        .collect();
    if let Some(proj) = project {
        replacements.extend(
            proj.replacements
                .iter()
                .map(|r| (r.from.as_str(), r.to.as_str())),
        );
    }
    let mut scored: Vec<(f32, &str, &str)> = replacements
        .iter()
        .map(|(from, to)| {
            let score = term_relevance_score(from, &transcript_lower, &transcript_words);
            (score, *from, *to)
        })
        .filter(|(score, _, _)| *score > 0.0)
        .collect();
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    scored.truncate(VOCAB_TOP_K);
    if !scored.is_empty() {
        let rules: Vec<String> = scored
            .iter()
            .map(|(_, from, to)| format!("\"{}\" → \"{}\"", from, to))
            .collect();
        parts.push(format!(
            "Replacement rules (apply these substitutions): {}",
            rules.join(", ")
        ));
    }

    parts.join("\n\n")
}

/// Score & filter terms, return top-K by relevance to the transcript.
fn top_k_by_relevance<'a>(
    terms: &[&'a str],
    transcript_lower: &str,
    transcript_words: &[&str],
) -> Vec<&'a str> {
    let mut scored: Vec<(f32, &str)> = terms
        .iter()
        .map(|term| {
            let score = term_relevance_score(term, transcript_lower, transcript_words);
            (score, *term)
        })
        .filter(|(score, _)| *score > 0.0)
        .collect();
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    scored.truncate(VOCAB_TOP_K);
    scored.into_iter().map(|(_, t)| t).collect()
}

/// Compute a relevance score (0.0 = irrelevant) for a vocabulary term
/// against the transcript text. Higher = more relevant.
///
/// Scoring tiers:
///  - 100: exact case-insensitive substring match
///  -  80: exact word match (one of the transcript words)
///  -  60: any transcript word shares a prefix of 3+ chars with term
///  -  40–20: edit distance close enough (scaled by word length)
///  -   0: no match
fn term_relevance_score(term: &str, transcript_lower: &str, transcript_words: &[&str]) -> f32 {
    let term_lower = term.to_lowercase();

    // Tier 1: exact substring containment
    if transcript_lower.contains(&term_lower) {
        return 100.0;
    }

    // Split multi-word terms and score each sub-word, take the max
    let term_parts: Vec<&str> = term_lower.split_whitespace().collect();
    let mut best = 0.0_f32;

    for tp in &term_parts {
        // Tier 2: exact word match
        if transcript_words.contains(tp) {
            best = best.max(80.0);
            continue;
        }

        for tw in transcript_words {
            // Tier 3: shared prefix (min 3 chars)
            let prefix_len = common_prefix_len(tp, tw);
            let min_len = tp.len().min(tw.len());
            if prefix_len >= 3 && prefix_len as f32 / min_len as f32 >= 0.6 {
                best = best.max(60.0);
                continue;
            }

            // Tier 4: edit distance — only for words of similar length
            let len_diff = (tp.len() as i32 - tw.len() as i32).unsigned_abs() as usize;
            if len_diff <= 3 && tp.len() >= 3 {
                let max_dist = match tp.len() {
                    3..=4 => 1,
                    5..=7 => 2,
                    _ => 3,
                };
                let dist = levenshtein(tp, tw);
                if dist <= max_dist {
                    // Score inversely proportional to distance
                    let score = 40.0 - (dist as f32 * 10.0);
                    best = best.max(score.max(10.0));
                }
            }
        }
    }

    best
}

/// Length of the common prefix between two strings
fn common_prefix_len(a: &str, b: &str) -> usize {
    a.chars().zip(b.chars()).take_while(|(x, y)| x == y).count()
}

/// Levenshtein edit distance
fn levenshtein(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let (m, n) = (a.len(), b.len());

    let mut prev = (0..=n).collect::<Vec<_>>();
    let mut curr = vec![0; n + 1];

    for i in 1..=m {
        curr[0] = i;
        for j in 1..=n {
            let cost = if a[i - 1] == b[j - 1] { 0 } else { 1 };
            curr[j] = (prev[j] + 1).min(curr[j - 1] + 1).min(prev[j - 1] + cost);
        }
        std::mem::swap(&mut prev, &mut curr);
    }

    prev[n]
}

// ─── Multipart helpers ──────────────────────────────────────────────────────

fn append_multipart_text(body: &mut Vec<u8>, boundary: &str, name: &str, value: &str) {
    body.extend_from_slice(format!("--{}\r\n", boundary).as_bytes());
    body.extend_from_slice(
        format!("Content-Disposition: form-data; name=\"{}\"\r\n\r\n", name).as_bytes(),
    );
    body.extend_from_slice(value.as_bytes());
    body.extend_from_slice(b"\r\n");
}

pub(crate) fn append_multipart_file(
    body: &mut Vec<u8>,
    boundary: &str,
    name: &str,
    filename: &str,
    data: &[u8],
) {
    body.extend_from_slice(format!("--{}\r\n", boundary).as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"{}\"; filename=\"{}\"\r\n",
            name, filename
        )
        .as_bytes(),
    );
    body.extend_from_slice(b"Content-Type: application/octet-stream\r\n\r\n");
    body.extend_from_slice(data);
    body.extend_from_slice(b"\r\n");
}

/// Convert a language name to ISO-639-1 code for the Whisper API
pub(crate) fn language_to_iso(lang: &str) -> String {
    match lang.to_lowercase().as_str() {
        "chinese" | "mandarin" => "zh".to_string(),
        "english" => "en".to_string(),
        "japanese" => "ja".to_string(),
        "korean" => "ko".to_string(),
        "german" => "de".to_string(),
        "french" => "fr".to_string(),
        "spanish" => "es".to_string(),
        "italian" => "it".to_string(),
        "portuguese" => "pt".to_string(),
        "russian" => "ru".to_string(),
        other => other.to_string(), // Pass through if already ISO code
    }
}

#[cfg(test)]
mod vocabulary_tests {
    use super::*;

    fn settings(rules: &[(&str, &str)]) -> ai::AudioSettingsGlobal {
        ai::AudioSettingsGlobal {
            replacements: rules
                .iter()
                .map(|(from, to)| ai::ReplacementRule {
                    from: from.to_string(),
                    to: to.to_string(),
                })
                .collect(),
            ..Default::default()
        }
    }

    #[test]
    fn heard_as_forms_become_the_term() {
        let global = settings(&[("索尼克斯", "Soniox"), ("grow", "Grove"), ("Grove", "Loop")]);
        let write = |text: &str| apply_heard_as(&global, None, text);
        assert_eq!(write("用索尼克斯转写"), "用Soniox转写");
        // Any case, whole words, and never replaced twice.
        assert_eq!(write("Open Grow, growth"), "Open Grove, growth");
        assert_eq!(write("打开Grow吧"), "打开Grove吧");
        assert_eq!(write(""), "");
    }

    #[test]
    fn the_longest_form_and_the_project_win() {
        let global = settings(&[("cube", "Cube"), ("cube control", "kubectl")]);
        assert_eq!(
            apply_heard_as(&global, None, "run cube control on the cube"),
            "run kubectl on the Cube"
        );
        let project = ai::AudioSettingsProject {
            replacements: settings(&[("cube", "QUBE")]).replacements,
            ..Default::default()
        };
        assert_eq!(apply_heard_as(&global, Some(&project), "cube"), "QUBE");
    }

    #[test]
    fn each_model_gets_vocabulary_the_way_it_takes_it() {
        let terms = vec!["Grove".to_string(), "a<b".to_string(), "Soniox".to_string()];
        assert!(matches!(
            openai_vocabulary("gpt-transcribe", &terms),
            OpenAiVocabulary::Keywords(words) if words == ["Grove", "Soniox"]
        ));
        assert!(matches!(
            openai_vocabulary("openai/whisper-1", &terms),
            OpenAiVocabulary::Prompt(prompt) if prompt == "Grove, Soniox"
        ));
        for model in ["gpt-4o-transcribe-diarize", "voxtral-mini"] {
            assert!(matches!(
                openai_vocabulary(model, &terms),
                OpenAiVocabulary::None
            ));
        }
        assert_eq!(elevenlabs_keyterms(&terms).count(), 2);
    }
}
