//! Soniox speech-to-text: its own WebSocket for live text, and an upload,
//! wait, read, delete round for a finished recording.

use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::ai::{append_multipart_file, language_to_iso};
use crate::storage::ai::ProviderProfile;

const API: &str = "https://api.soniox.com";
/// How long a finished recording may take to transcribe.
const ONE_SHOT_WAIT: Duration = Duration::from_secs(300);
/// For sending a whole recording, up to half an hour of it.
pub(super) const UPLOAD_WAIT: Duration = Duration::from_secs(300);
/// Soniox refuses a context over 8,000 tokens (about 10,000 characters).
const MAX_TERM_CHARS: usize = 6_000;

pub fn is_soniox(provider: &ProviderProfile) -> bool {
    provider.provider_type.eq_ignore_ascii_case("soniox")
}

fn api(provider: &ProviderProfile) -> &str {
    let base = provider.base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        API
    } else {
        base
    }
}

/// `https://api.soniox.com` → `wss://stt-rt.soniox.com/transcribe-websocket`.
pub fn live_url(provider: &ProviderProfile) -> String {
    let base = api(provider);
    let (scheme, rest) = match base.strip_prefix("http://") {
        Some(rest) => ("ws", rest),
        None => ("wss", base.strip_prefix("https://").unwrap_or(base)),
    };
    let host = rest.split('/').next().unwrap_or(rest);
    let host = match host.strip_prefix("api.") {
        Some(domain) => format!("stt-rt.{domain}"),
        None => host.to_string(),
    };
    format!("{scheme}://{host}/transcribe-websocket")
}

/// Language hints and vocabulary, in the fields both APIs share.
fn add_hints(config: &mut Value, languages: &[String], terms: &[String]) {
    let mut hints: Vec<String> = Vec::new();
    for language in languages {
        let code = language_to_iso(language);
        // Soniox refuses the whole request over a hint that is no language code.
        if code.len() == 2 && !hints.contains(&code) {
            hints.push(code);
        }
    }
    if !hints.is_empty() {
        config["language_hints"] = json!(hints);
    }
    let mut left = MAX_TERM_CHARS;
    let terms: Vec<&String> = terms
        .iter()
        .take_while(|term| {
            let size = term.chars().count();
            let fits = size <= left;
            left = left.saturating_sub(size);
            fits
        })
        .collect();
    if !terms.is_empty() {
        config["context"] = json!({ "terms": terms });
    }
}

/// The first message of a live session.
pub fn live_config(model: &str, rate: u32, languages: &[String], terms: &[String]) -> Value {
    let mut config = json!({
        "model": model,
        "audio_format": "pcm_s16le",
        "sample_rate": rate,
        "num_channels": 1,
    });
    add_hints(&mut config, languages, terms);
    config
}

/// Add a response's settled words to `heard`; returns the words still open to change.
pub fn read_tokens(value: &Value, heard: &mut String) -> String {
    let mut open = String::new();
    for token in value["tokens"].as_array().into_iter().flatten() {
        let text = token["text"].as_str().unwrap_or_default();
        // Markers, not speech.
        if matches!(text, "<fin>" | "<end>") {
            continue;
        }
        if token["is_final"].as_bool() == Some(true) {
            heard.push_str(text);
        } else {
            open.push_str(text);
        }
    }
    open
}

fn call(
    provider: &ProviderProfile,
    method: &str,
    path: &str,
    body: Option<(&str, &[u8])>,
) -> Result<Value, String> {
    let request = ureq::request(method, &format!("{}/v1/{path}", api(provider)))
        .set("Authorization", &format!("Bearer {}", provider.api_key))
        .timeout(UPLOAD_WAIT);
    let response = match body {
        Some((kind, bytes)) => request.set("Content-Type", kind).send_bytes(bytes),
        None => request.call(),
    };
    match response {
        Ok(response) if response.status() == 204 => Ok(Value::Null),
        Ok(response) => response
            .into_json()
            .map_err(|e| format!("Failed to read response: {e}")),
        Err(ureq::Error::Status(status, response)) => Err(format!(
            "HTTP {status}: body: {}",
            response.into_string().unwrap_or_default()
        )),
        Err(e) => Err(format!("HTTP error: {e}")),
    }
}

/// Soniox's models. Each version is one model that comes in two: live and for recordings.
pub fn list_models(provider: &ProviderProfile) -> Result<Vec<String>, String> {
    Ok(versions(&call(provider, "GET", "models", None)?))
}

fn versions(list: &Value) -> Vec<String> {
    let mut found: Vec<String> = list["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|model| {
            matches!(
                model["transcription_mode"].as_str(),
                Some("real_time" | "async")
            )
        })
        .filter_map(|model| model["id"].as_str())
        .map(|id| id.replacen("-rt-", "-", 1).replacen("-async-", "-", 1))
        .collect();
    found.sort();
    found.dedup();
    found
}

/// The live model and the one for recordings of a version.
pub fn pair(version: &str) -> (String, String) {
    (
        version.replacen("stt-", "stt-rt-", 1),
        version.replacen("stt-", "stt-async-", 1),
    )
}

/// Transcribe one finished recording. Nothing of it is left on Soniox after.
pub fn transcribe(
    provider: &ProviderProfile,
    model: &str,
    audio: &[u8],
    filename: &str,
    languages: &[String],
    terms: &[String],
) -> Result<String, String> {
    let boundary = format!("----GroveBoundary{}", uuid::Uuid::new_v4().simple());
    let mut body = Vec::new();
    append_multipart_file(&mut body, &boundary, "file", filename, audio);
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    let kind = format!("multipart/form-data; boundary={boundary}");
    let file = call(provider, "POST", "files", Some((&kind, &body)))?;
    let file_id = file["id"]
        .as_str()
        .ok_or("Soniox returned no file")?
        .to_string();

    let result = transcribe_file(provider, model, &file_id, languages, terms);
    let _ = call(provider, "DELETE", &format!("files/{file_id}"), None);
    result
}

fn transcribe_file(
    provider: &ProviderProfile,
    model: &str,
    file_id: &str,
    languages: &[String],
    terms: &[String],
) -> Result<String, String> {
    let mut config = json!({ "model": model, "file_id": file_id });
    add_hints(&mut config, languages, terms);
    let body = config.to_string();
    let mut job = call(
        provider,
        "POST",
        "transcriptions",
        Some(("application/json", body.as_bytes())),
    )?;
    let path = format!(
        "transcriptions/{}",
        job["id"]
            .as_str()
            .ok_or("Soniox returned no transcription")?
    );
    let started = Instant::now();
    let result = loop {
        match job["status"].as_str() {
            Some("completed") => {
                break call(provider, "GET", &format!("{path}/transcript"), None)
                    .map(|done| done["text"].as_str().unwrap_or_default().trim().to_string());
            }
            Some("error") => {
                break Err(job["error_message"]
                    .as_str()
                    .unwrap_or("Soniox couldn't transcribe this recording")
                    .to_string());
            }
            _ if started.elapsed() > ONE_SHOT_WAIT => {
                break Err("Soniox took too long to transcribe this recording".to_string());
            }
            _ => {}
        }
        std::thread::sleep(Duration::from_millis(300));
        match call(provider, "GET", &path, None) {
            Ok(next) => job = next,
            Err(e) => break Err(e),
        }
    };
    let _ = call(provider, "DELETE", &path, None);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_version_is_one_model_with_two_ids() {
        let list = json!({ "models": [
            { "id": "stt-rt-v5", "transcription_mode": "real_time" },
            { "id": "stt-async-v5", "transcription_mode": "async" },
            { "id": "stt-rt-v6", "transcription_mode": "real_time" },
            { "id": "tts-v1" },
        ]});
        assert_eq!(versions(&list), ["stt-v5", "stt-v6"]);
        assert_eq!(
            pair("stt-v5"),
            ("stt-rt-v5".to_string(), "stt-async-v5".to_string())
        );
        assert!(versions(&json!({})).is_empty());
    }

    #[test]
    fn hints_keep_every_language_once_and_drop_names_soniox_refuses() {
        let languages = ["Chinese", "English", "Mandarin", "Klingon"].map(String::from);
        let config = live_config("m", 16_000, &languages, &["Grove".to_string()]);
        assert_eq!(config["language_hints"], json!(["zh", "en"]));
        assert_eq!(config["context"]["terms"], json!(["Grove"]));
        assert!(live_config("m", 16_000, &[], &[]).get("context").is_none());
    }

    #[test]
    fn settled_words_add_up_and_open_ones_are_replaced() {
        let mut heard = String::new();
        let open = read_tokens(
            &json!({"tokens":[{"text":"打开","is_final":true},{"text":" Grov","is_final":false}]}),
            &mut heard,
        );
        assert_eq!((heard.as_str(), open.as_str()), ("打开", " Grov"));
        let open = read_tokens(
            &json!({"tokens":[{"text":" Grove","is_final":true},{"text":"<fin>","is_final":true}]}),
            &mut heard,
        );
        assert_eq!((heard.as_str(), open.as_str()), ("打开 Grove", ""));
    }
}
