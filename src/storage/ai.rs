//! AI settings persistence (providers + audio)
//!
//! Uses SQLite tables: `ai_providers`, `audio_config`, `audio_config_project`,
//! `audio_terms`.

use rusqlite::params;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::Result;
pub use crate::storage::config::TranscribeMode;

// ─── Provider Profile ───────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderProfile {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub provider_type: String,
    pub base_url: String,
    pub api_key: String,
    /// The model a feature chose. As stored: the one from when a provider had only one.
    pub model: String,
    pub status: String, // "verified" | "draft" | "failed"
    /// What a test of `model` found. Only set once a feature chose a model.
    #[serde(skip)]
    pub check: Option<ModelCheck>,
}

/// What a model turned out to do when it was tested.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ModelCheck {
    /// Text arrives before the user stops.
    pub streaming: Option<StreamingCheck>,
    /// The model that takes a finished recording.
    pub one_shot: Option<String>,
    /// Why it transcribes neither way.
    pub speech_error: Option<String>,
    /// Answers text, so it can revise a transcript.
    pub text: bool,
    /// Why it doesn't.
    pub text_error: Option<String>,
}

impl ModelCheck {
    pub fn speech_tested(&self) -> bool {
        self.streaming.is_some() || self.one_shot.is_some() || self.speech_error.is_some()
    }
}

/// A model as its provider lists it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ModelInfo {
    pub id: String,
    /// Worth testing for speech to text.
    pub speech: bool,
    /// Worth offering where text is written.
    pub text: bool,
    /// The day the provider shuts it down, where it says so.
    pub retires: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModel {
    pub provider_id: String,
    pub id: String,
    /// None for a model typed by hand.
    pub info: Option<ModelInfo>,
    pub check: Option<ModelCheck>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamingCheck {
    pub model: String,
    pub style: StreamingStyle,
    /// The provider leaves it to Grove to say where a turn ends.
    #[serde(default)]
    pub client_commit: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StreamingStyle {
    /// Words appear while they are spoken.
    Live,
    /// Each sentence appears after a pause.
    Sentence,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ProvidersData {
    #[serde(default)]
    pub providers: Vec<ProviderProfile>,
}

pub fn load_providers() -> ProvidersData {
    let conn = crate::storage::database::connection();
    let mut stmt = match conn.prepare(
        "SELECT id, name, provider_type, base_url, api_key, model, status FROM ai_providers",
    ) {
        Ok(s) => s,
        Err(_) => return ProvidersData::default(),
    };
    let rows = match stmt.query_map([], |row| {
        Ok(ProviderProfile {
            id: row.get(0)?,
            name: row.get(1)?,
            provider_type: row.get(2)?,
            base_url: row.get(3)?,
            api_key: row.get(4)?,
            model: row.get(5)?,
            status: row.get(6)?,
            check: None,
        })
    }) {
        Ok(r) => r,
        Err(_) => return ProvidersData::default(),
    };
    let providers: Vec<ProviderProfile> = rows.filter_map(|r| r.ok()).collect();
    ProvidersData { providers }
}

pub fn save_providers(data: &ProvidersData) -> Result<()> {
    let conn = crate::storage::database::connection();
    let tx = conn.unchecked_transaction()?;
    let existing_ids = {
        let mut stmt = tx.prepare("SELECT id FROM ai_providers")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.filter_map(|row| row.ok()).collect::<Vec<_>>()
    };
    let incoming_ids = data
        .providers
        .iter()
        .map(|provider| provider.id.as_str())
        .collect::<std::collections::HashSet<_>>();
    for p in &data.providers {
        tx.execute(
            "INSERT INTO ai_providers (id, name, provider_type, base_url, api_key, model, status)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               provider_type = excluded.provider_type,
               base_url = excluded.base_url,
               api_key = excluded.api_key,
               model = excluded.model,
               status = excluded.status",
            params![
                p.id,
                p.name,
                p.provider_type,
                p.base_url,
                p.api_key,
                p.model,
                p.status
            ],
        )?;
    }
    for id in existing_ids {
        if !incoming_ids.contains(id.as_str()) {
            tx.execute("DELETE FROM ai_providers WHERE id = ?1", params![id])?;
        }
    }
    tx.commit()?;
    Ok(())
}

pub fn generate_provider_id() -> String {
    Uuid::new_v4().to_string()
}

// ─── Speaking Profiles ─────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeakingProfile {
    pub id: String,
    pub name: String,
    pub provider_id: String,
    #[serde(default)]
    pub config: serde_json::Value,
    pub max_characters: u32,
    pub max_duration_seconds: u32,
}

pub fn load_speaking_profiles() -> Vec<SpeakingProfile> {
    let conn = crate::storage::database::connection();
    let mut stmt = match conn.prepare(
        "SELECT id, name, provider_id, config_json, max_characters, max_duration_seconds
         FROM speaking_profiles ORDER BY rowid",
    ) {
        Ok(statement) => statement,
        Err(_) => return Vec::new(),
    };
    let rows = match stmt.query_map([], |row| {
        let config_json: String = row.get(3)?;
        Ok(SpeakingProfile {
            id: row.get(0)?,
            name: row.get(1)?,
            provider_id: row.get(2)?,
            config: serde_json::from_str(&config_json)
                .unwrap_or_else(|_| serde_json::Value::Object(Default::default())),
            max_characters: row.get::<_, u32>(4)?,
            max_duration_seconds: row.get::<_, u32>(5)?,
        })
    }) {
        Ok(rows) => rows,
        Err(_) => return Vec::new(),
    };
    rows.filter_map(|row| row.ok()).collect()
}

pub fn get_speaking_profile(id: &str) -> Result<Option<SpeakingProfile>> {
    let conn = crate::storage::database::connection();
    let mut stmt = conn.prepare(
        "SELECT id, name, provider_id, config_json, max_characters, max_duration_seconds
         FROM speaking_profiles WHERE id = ?1",
    )?;
    let mut rows = stmt.query(params![id])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    let config_json: String = row.get(3)?;
    Ok(Some(SpeakingProfile {
        id: row.get(0)?,
        name: row.get(1)?,
        provider_id: row.get(2)?,
        config: serde_json::from_str(&config_json)
            .unwrap_or_else(|_| serde_json::Value::Object(Default::default())),
        max_characters: row.get(4)?,
        max_duration_seconds: row.get(5)?,
    }))
}

pub fn save_speaking_profile(profile: &SpeakingProfile) -> Result<()> {
    let conn = crate::storage::database::connection();
    conn.execute(
        "INSERT INTO speaking_profiles
         (id, name, provider_id, config_json, max_characters, max_duration_seconds)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           provider_id = excluded.provider_id,
           config_json = excluded.config_json,
           max_characters = excluded.max_characters,
           max_duration_seconds = excluded.max_duration_seconds",
        params![
            profile.id,
            profile.name,
            profile.provider_id,
            profile.config.to_string(),
            profile.max_characters,
            profile.max_duration_seconds,
        ],
    )?;
    Ok(())
}

pub fn delete_speaking_profile(id: &str) -> Result<bool> {
    let conn = crate::storage::database::connection();
    Ok(conn.execute("DELETE FROM speaking_profiles WHERE id = ?1", params![id])? > 0)
}

pub fn get_provider(id: &str) -> Option<ProviderProfile> {
    load_providers()
        .providers
        .into_iter()
        .find(|provider| provider.id == id)
}

pub fn load_provider_capability_schema(provider_id: &str) -> Option<serde_json::Value> {
    let conn = crate::storage::database::connection();
    let json = conn
        .query_row(
            "SELECT schema_json FROM ai_provider_capabilities WHERE provider_id = ?1",
            params![provider_id],
            |row| row.get::<_, String>(0),
        )
        .ok()?;
    serde_json::from_str(&json).ok()
}

pub fn save_provider_capability_schema(
    provider_id: &str,
    schema: &serde_json::Value,
) -> Result<()> {
    let conn = crate::storage::database::connection();
    conn.execute(
        "INSERT INTO ai_provider_capabilities (provider_id, schema_json, refreshed_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(provider_id) DO UPDATE SET
           schema_json = excluded.schema_json,
           refreshed_at = excluded.refreshed_at",
        params![
            provider_id,
            schema.to_string(),
            chrono::Utc::now().to_rfc3339()
        ],
    )?;
    Ok(())
}

pub fn clear_provider_capability_schema(provider_id: &str) -> Result<()> {
    let conn = crate::storage::database::connection();
    conn.execute(
        "DELETE FROM ai_provider_capabilities WHERE provider_id = ?1",
        params![provider_id],
    )?;
    Ok(())
}

// ─── Models ─────────────────────────────────────────────────────────────────

pub fn load_models() -> Vec<ProviderModel> {
    let conn = crate::storage::database::connection();
    let Ok(mut stmt) = conn.prepare(
        "SELECT provider_id, model_id, info, model_check FROM ai_models
         ORDER BY provider_id, model_id",
    ) else {
        return Vec::new();
    };
    let rows = stmt.query_map([], |row| {
        let read = |index| row.get::<_, Option<String>>(index);
        Ok(ProviderModel {
            provider_id: row.get(0)?,
            id: row.get(1)?,
            info: read(2)?.and_then(|json| serde_json::from_str(&json).ok()),
            check: read(3)?.and_then(|json| serde_json::from_str(&json).ok()),
        })
    });
    match rows {
        Ok(rows) => rows.filter_map(|row| row.ok()).collect(),
        Err(_) => Vec::new(),
    }
}

/// Replace what a provider offers. Tests are kept; models it no longer lists go.
pub fn save_model_list(provider_id: &str, models: &[ModelInfo]) -> Result<()> {
    let conn = crate::storage::database::connection();
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE ai_models SET info = '' WHERE provider_id = ?1 AND info IS NOT NULL",
        params![provider_id],
    )?;
    for model in models {
        tx.execute(
            "INSERT INTO ai_models (provider_id, model_id, info) VALUES (?1, ?2, ?3)
             ON CONFLICT(provider_id, model_id) DO UPDATE SET info = excluded.info",
            params![provider_id, model.id, serde_json::to_string(model)?],
        )?;
    }
    tx.execute(
        "DELETE FROM ai_models WHERE provider_id = ?1 AND info = ''",
        params![provider_id],
    )?;
    tx.commit()?;
    Ok(())
}

/// Record what a test found, on top of what earlier ones did.
pub fn update_model_check(
    provider_id: &str,
    model: &str,
    change: impl FnOnce(&mut ModelCheck),
) -> Result<()> {
    let conn = crate::storage::database::connection();
    let tx = conn.unchecked_transaction()?;
    let mut check: ModelCheck = tx
        .query_row(
            "SELECT model_check FROM ai_models WHERE provider_id = ?1 AND model_id = ?2",
            params![provider_id, model],
            |row| row.get::<_, Option<String>>(0),
        )
        .ok()
        .flatten()
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default();
    change(&mut check);
    tx.execute(
        "INSERT INTO ai_models (provider_id, model_id, model_check) VALUES (?1, ?2, ?3)
         ON CONFLICT(provider_id, model_id) DO UPDATE SET model_check = excluded.model_check",
        params![provider_id, model, serde_json::to_string(&check)?],
    )?;
    tx.commit()?;
    Ok(())
}

/// Another key or address: nothing known about its models holds any more.
pub fn clear_models(provider_id: &str) -> Result<()> {
    let conn = crate::storage::database::connection();
    conn.execute(
        "DELETE FROM ai_models WHERE provider_id = ?1",
        params![provider_id],
    )?;
    Ok(())
}

// ─── Audio Settings ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplacementRule {
    pub from: String,
    pub to: String,
}

/// Global audio settings
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioSettingsGlobal {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub transcribe_provider: String,
    #[serde(default)]
    pub transcribe_model: String,
    #[serde(default)]
    pub transcribe_mode: TranscribeMode,
    #[serde(default)]
    pub preferred_languages: Vec<String>,
    /// Combo key shortcut for toggle mode (e.g. "Cmd+Shift+.")
    #[serde(default)]
    pub toggle_shortcut: String,
    /// Single key for push-to-talk mode (e.g. "F5")
    #[serde(default)]
    pub push_to_talk_key: String,
    /// How long the PTT key must be held before recording starts (ms)
    #[serde(default = "default_ptt_activation_delay_ms")]
    pub ptt_activation_delay_ms: u32,
    /// Max recording duration in seconds
    #[serde(default = "default_max_duration")]
    pub max_duration: u32,
    /// Min recording duration in seconds (below = discard)
    #[serde(default = "default_min_duration")]
    pub min_duration: u32,
    /// Dictate into any app (macOS desktop).
    #[serde(default)]
    pub global_dictation: bool,
    /// Silence the Mac's sound while recording.
    #[serde(default)]
    pub mute_while_recording: bool,
    #[serde(default)]
    pub revise_enabled: bool,
    #[serde(default)]
    pub revise_provider: String,
    #[serde(default)]
    pub revise_model: String,
    #[serde(default)]
    pub revise_prompt: String,
    #[serde(default)]
    pub preferred_terms: Vec<String>,
    #[serde(default)]
    pub forbidden_terms: Vec<String>,
    #[serde(default)]
    pub replacements: Vec<ReplacementRule>,
}

fn default_max_duration() -> u32 {
    300
}

fn default_min_duration() -> u32 {
    2
}

fn default_ptt_activation_delay_ms() -> u32 {
    500
}

impl Default for AudioSettingsGlobal {
    fn default() -> Self {
        Self {
            enabled: false,
            transcribe_provider: String::new(),
            transcribe_model: String::new(),
            transcribe_mode: TranscribeMode::default(),
            preferred_languages: Vec::new(),
            toggle_shortcut: String::new(),
            push_to_talk_key: String::new(),
            ptt_activation_delay_ms: default_ptt_activation_delay_ms(),
            max_duration: default_max_duration(),
            min_duration: default_min_duration(),
            global_dictation: false,
            mute_while_recording: false,
            revise_enabled: false,
            revise_provider: String::new(),
            revise_model: String::new(),
            revise_prompt: String::new(),
            preferred_terms: Vec::new(),
            forbidden_terms: Vec::new(),
            replacements: Vec::new(),
        }
    }
}

/// Project-level audio settings
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AudioSettingsProject {
    #[serde(default)]
    pub revise_prompt: String,
    #[serde(default)]
    pub preferred_terms: Vec<String>,
    #[serde(default)]
    pub forbidden_terms: Vec<String>,
    #[serde(default)]
    pub replacements: Vec<ReplacementRule>,
}

// ─── Audio Global ───────────────────────────────────────────────────────────

pub fn load_audio_global() -> AudioSettingsGlobal {
    let conn = crate::storage::database::connection();
    let config = crate::storage::config::load_config();

    // Load global terms (project_hash IS NULL)
    let mut preferred_terms = Vec::new();
    let mut forbidden_terms = Vec::new();
    let mut replacements = Vec::new();

    if let Ok(mut stmt) = conn
        .prepare("SELECT type, from_term, target_term FROM audio_terms WHERE project_hash IS NULL")
    {
        if let Ok(rows) = stmt.query_map([], |row| {
            let term_type: String = row.get(0)?;
            let from_term: Option<String> = row.get(1)?;
            let target_term: String = row.get(2)?;
            Ok((term_type, from_term, target_term))
        }) {
            for row in rows.flatten() {
                match row.0.as_str() {
                    "prefer" => preferred_terms.push(row.2),
                    "forbidden" => forbidden_terms.push(row.2),
                    "replace" => replacements.push(ReplacementRule {
                        from: row.1.unwrap_or_default(),
                        to: row.2,
                    }),
                    _ => {}
                }
            }
        }
    }

    AudioSettingsGlobal {
        enabled: config.audio.enabled,
        transcribe_provider: config.audio.transcribe_provider.clone(),
        transcribe_model: config.audio.transcribe_model.clone(),
        transcribe_mode: config.audio.transcribe_mode,
        preferred_languages: config.audio.preferred_languages.clone(),
        toggle_shortcut: config.audio.toggle_shortcut.clone(),
        push_to_talk_key: config.audio.push_to_talk_key.clone(),
        ptt_activation_delay_ms: config.audio.ptt_activation_delay_ms,
        max_duration: config.audio.max_duration,
        min_duration: config.audio.min_duration,
        global_dictation: config.audio.global_dictation,
        mute_while_recording: config.audio.mute_while_recording,
        revise_enabled: config.audio.revise_enabled,
        revise_provider: config.audio.revise_provider.clone(),
        revise_model: config.audio.revise_model.clone(),
        revise_prompt: config.audio.revise_prompt_global.clone(),
        preferred_terms,
        forbidden_terms,
        replacements,
    }
}

pub fn save_audio_global(data: &AudioSettingsGlobal) -> Result<()> {
    let conn = crate::storage::database::connection();

    // 1. Save settings to config.toml
    let mut config = crate::storage::config::edit_config()?;
    config.audio.enabled = data.enabled;
    config.audio.transcribe_provider = data.transcribe_provider.clone();
    config.audio.transcribe_model = data.transcribe_model.clone();
    config.audio.transcribe_mode = data.transcribe_mode;
    config.audio.toggle_shortcut = data.toggle_shortcut.clone();
    config.audio.push_to_talk_key = data.push_to_talk_key.clone();
    config.audio.max_duration = data.max_duration;
    config.audio.min_duration = data.min_duration;
    config.audio.global_dictation = data.global_dictation;
    config.audio.mute_while_recording = data.mute_while_recording;
    config.audio.revise_enabled = data.revise_enabled;
    config.audio.revise_provider = data.revise_provider.clone();
    config.audio.revise_model = data.revise_model.clone();
    config.audio.revise_prompt_global = data.revise_prompt.clone();
    config.audio.preferred_languages = data.preferred_languages.clone();
    config.audio.ptt_activation_delay_ms = data.ptt_activation_delay_ms;
    config.save()?;

    // 2. Save terms to SQLite
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM audio_terms WHERE project_hash IS NULL", [])?;

    for term in &data.preferred_terms {
        tx.execute(
            "INSERT INTO audio_terms (project_hash, type, from_term, target_term) VALUES (NULL, 'prefer', NULL, ?1)",
            params![term],
        )?;
    }

    for term in &data.forbidden_terms {
        tx.execute(
            "INSERT INTO audio_terms (project_hash, type, from_term, target_term) VALUES (NULL, 'forbidden', NULL, ?1)",
            params![term],
        )?;
    }

    for rule in &data.replacements {
        tx.execute(
            "INSERT INTO audio_terms (project_hash, type, from_term, target_term) VALUES (NULL, 'replace', ?1, ?2)",
            params![rule.from, rule.to],
        )?;
    }

    tx.commit()?;
    Ok(())
}

// ─── Audio Project ──────────────────────────────────────────────────────────

pub fn load_audio_project(project_hash: &str) -> AudioSettingsProject {
    let conn = crate::storage::database::connection();

    let revise_prompt: String = conn
        .query_row(
            "SELECT revise_prompt FROM audio_config_project WHERE project_hash = ?1",
            params![project_hash],
            |row| row.get(0),
        )
        .unwrap_or_default();

    // Load project terms
    let mut preferred_terms = Vec::new();
    let mut forbidden_terms = Vec::new();
    let mut replacements = Vec::new();

    if let Ok(mut stmt) =
        conn.prepare("SELECT type, from_term, target_term FROM audio_terms WHERE project_hash = ?1")
    {
        if let Ok(rows) = stmt.query_map(params![project_hash], |row| {
            let term_type: String = row.get(0)?;
            let from_term: Option<String> = row.get(1)?;
            let target_term: String = row.get(2)?;
            Ok((term_type, from_term, target_term))
        }) {
            for row in rows.flatten() {
                match row.0.as_str() {
                    "prefer" => preferred_terms.push(row.2),
                    "forbidden" => forbidden_terms.push(row.2),
                    "replace" => replacements.push(ReplacementRule {
                        from: row.1.unwrap_or_default(),
                        to: row.2,
                    }),
                    _ => {}
                }
            }
        }
    }

    AudioSettingsProject {
        revise_prompt,
        preferred_terms,
        forbidden_terms,
        replacements,
    }
}

pub fn save_audio_project(project_hash: &str, data: &AudioSettingsProject) -> Result<()> {
    let conn = crate::storage::database::connection();
    let tx = conn.unchecked_transaction()?;

    tx.execute(
        "INSERT OR REPLACE INTO audio_config_project (project_hash, revise_prompt) VALUES (?1, ?2)",
        params![project_hash, data.revise_prompt],
    )?;

    tx.execute(
        "DELETE FROM audio_terms WHERE project_hash = ?1",
        params![project_hash],
    )?;

    for term in &data.preferred_terms {
        tx.execute(
            "INSERT INTO audio_terms (project_hash, type, from_term, target_term) VALUES (?1, 'prefer', NULL, ?2)",
            params![project_hash, term],
        )?;
    }

    for term in &data.forbidden_terms {
        tx.execute(
            "INSERT INTO audio_terms (project_hash, type, from_term, target_term) VALUES (?1, 'forbidden', NULL, ?2)",
            params![project_hash, term],
        )?;
    }

    for rule in &data.replacements {
        tx.execute(
            "INSERT INTO audio_terms (project_hash, type, from_term, target_term) VALUES (?1, 'replace', ?2, ?3)",
            params![project_hash, rule.from, rule.to],
        )?;
    }

    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_updates_preserve_profiles_and_delete_cascades() {
        let _lock = crate::storage::database::test_lock().blocking_lock();
        let temp = tempfile::tempdir().expect("tempdir");
        crate::storage::set_grove_dir_override(Some(temp.path().to_path_buf()));

        let mut provider = ProviderProfile {
            id: "eleven".to_string(),
            name: "ElevenLabs".to_string(),
            provider_type: "ElevenLabs".to_string(),
            base_url: "https://api.elevenlabs.io".to_string(),
            api_key: "secret".to_string(),
            model: "eleven_multilingual_v2".to_string(),
            status: "verified".to_string(),
            check: None,
        };
        save_providers(&ProvidersData {
            providers: vec![provider.clone()],
        })
        .expect("save provider");
        let capability_schema = serde_json::json!({
            "providerType": "elevenlabs",
            "fields": [{ "key": "modelId", "options": [{ "value": "eleven_flash_v2_5" }] }]
        });
        save_provider_capability_schema(&provider.id, &capability_schema)
            .expect("save provider capabilities");
        let listed = |id: &str| ModelInfo {
            id: id.to_string(),
            speech: true,
            ..Default::default()
        };
        save_model_list("eleven", &[listed("old"), listed("new")]).expect("save list");
        update_model_check("eleven", "new", |check| check.text = true).expect("save check");
        update_model_check("eleven", "typed", |check| {
            check.one_shot = Some("typed".to_string())
        })
        .expect("save typed model");
        // A new list drops what is gone, and keeps tests and models typed by hand.
        save_model_list("eleven", &[listed("new")]).expect("save list");
        let models = load_models();
        assert_eq!(
            models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["new", "typed"]
        );
        assert!(models[0].check.as_ref().is_some_and(|check| check.text));
        let profile = SpeakingProfile {
            id: "profile".to_string(),
            name: "Narrator".to_string(),
            provider_id: provider.id.clone(),
            config: serde_json::json!({ "voiceId": "voice" }),
            max_characters: 280,
            max_duration_seconds: 30,
        };
        save_speaking_profile(&profile).expect("save profile");

        provider.name = "Updated ElevenLabs".to_string();
        save_providers(&ProvidersData {
            providers: vec![provider],
        })
        .expect("update provider");
        assert_eq!(
            get_speaking_profile("profile")
                .expect("load profile")
                .expect("profile remains")
                .name,
            "Narrator"
        );
        assert_eq!(
            load_provider_capability_schema("eleven"),
            Some(capability_schema)
        );

        save_providers(&ProvidersData { providers: vec![] }).expect("delete provider");
        assert!(get_speaking_profile("profile")
            .expect("load deleted profile")
            .is_none());
        assert!(load_provider_capability_schema("eleven").is_none());
        assert!(load_models().is_empty());

        crate::storage::set_grove_dir_override(None);
    }
}
