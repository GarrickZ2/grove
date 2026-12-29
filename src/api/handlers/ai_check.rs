//! What a provider offers and what its models can do.
//!
//! The model list comes from the provider. Names say little and lists seldom
//! say more, so a test finds out what works: a short built-in recording is
//! sent the way voice input would send it, live and as a file.

use std::time::{Duration, Instant};

use futures::{SinkExt, StreamExt};
use serde_json::Value;
use tokio_tungstenite::tungstenite::Message as UpMessage;

use super::ai::{call_revision_api, transcribe_with, Recording};
use super::ai_soniox;
use super::ai_stream::{self, Event, Hints, Listener, Live, CLIENT_RATE, SEND_CHUNK_SAMPLES};
use crate::storage::ai::{ModelInfo, ProviderProfile, StreamingCheck, StreamingStyle};

/// One spoken sentence: 16 kHz mono PCM16, made for this with Qwen3-TTS (Apache-2.0).
const SPEECH_WAV: &[u8] = include_bytes!("assets/speech-check.wav");
const WAV_HEADER: usize = 44;
const CHUNK: Duration = Duration::from_millis(100);
/// Text this soon after the last word still counts as arriving during speech.
const LIVE_SLACK: Duration = Duration::from_millis(300);
/// Silence sent after the sentence, for a provider that answers after a pause.
const PAUSE: Duration = Duration::from_secs(4);
/// ElevenLabs lists no speech-to-text models, so these are named here.
const ELEVENLABS: [&str; 2] = ["scribe_v3", "scribe_v2"];

// ─── Model list ─────────────────────────────────────────────────────────────

/// ElevenLabs and Soniox name a model twice, for live audio and for recordings.
/// Grove offers the two as one; everywhere else a model is just itself.
pub fn pair(provider: &ProviderProfile, model: &str) -> (String, String) {
    if ai_stream::is_elevenlabs(provider) {
        let live = match model {
            "scribe_v3" => "scribe_v3_live",
            "scribe_v2" => "scribe_v2_realtime",
            other => other,
        };
        return (live.to_string(), model.to_string());
    }
    if ai_soniox::is_soniox(provider) {
        return ai_soniox::pair(model);
    }
    (model.to_string(), model.to_string())
}

/// What to offer a model for. The provider's word counts first. Where it says
/// nothing the name only decides what gets offered; a test decides what works.
fn read_model(model: &Value) -> Option<ModelInfo> {
    let id = model["id"].as_str()?;
    let name = id.to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| name.contains(word));
    let kind = model["type"].as_str().filter(|kind| *kind != "model");
    let outputs = model["architecture"]["output_modalities"].as_array();
    let (speech, text) = if let Some(kind) = kind {
        (
            matches!(kind, "transcribe" | "transcription"),
            matches!(kind, "chat" | "language" | "code"),
        )
    } else if let Some(outputs) = outputs {
        let gives = |what: &str| outputs.iter().any(|output| output == what);
        (gives("transcription"), gives("text"))
    } else {
        let speech = has(&[
            "transcri", "whisper", "stt", "asr", "scribe", "voxtral", "parakeet",
        ]);
        let other = has(&[
            "embed",
            "tts",
            "image",
            "dall-e",
            "moderation",
            "sora",
            "rerank",
            "guard",
            "realtime",
            "audio",
            "video",
        ]);
        (speech, !speech && !other)
    };
    Some(ModelInfo {
        id: id.to_string(),
        speech,
        text,
        retires: ["shutdown_date", "expiration_date"]
            .into_iter()
            .find_map(|key| model[key].as_str())
            .map(str::to_string),
    })
}

fn read_models(list: &Value) -> Vec<ModelInfo> {
    list.as_array()
        .or_else(|| list["data"].as_array())
        .or_else(|| list["models"].as_array())
        .into_iter()
        .flatten()
        .filter(|model| model["active"].as_bool() != Some(false))
        .filter_map(read_model)
        .collect()
}

fn get(provider: &ProviderProfile, path: &str) -> Result<Value, String> {
    let base = provider.base_url.trim().trim_end_matches('/');
    let response = ureq::get(&format!("{base}/{path}"))
        .set("Authorization", &format!("Bearer {}", provider.api_key))
        .timeout(Duration::from_secs(10))
        .call();
    match response {
        Ok(response) => response
            .into_json()
            .map_err(|e| format!("Failed to read the model list: {e}")),
        Err(ureq::Error::Status(status, response)) => Err(provider_message(&format!(
            "HTTP {status}: body: {}",
            response.into_string().unwrap_or_default()
        ))),
        Err(e) => Err(format!("Connection failed: {e}")),
    }
}

/// What the provider offers now.
pub fn list_models(provider: &ProviderProfile) -> Result<Vec<ModelInfo>, String> {
    let speech = |id: String| ModelInfo {
        id,
        speech: true,
        ..Default::default()
    };
    if ai_stream::is_elevenlabs(provider) {
        return Ok(ELEVENLABS.map(|id| speech(id.to_string())).to_vec());
    }
    if ai_soniox::is_soniox(provider) {
        return ai_soniox::list_models(provider)
            .map(|ids| ids.into_iter().map(speech).collect())
            .map_err(|e| provider_message(&e));
    }
    let mut models = read_models(&get(provider, "models")?);
    if provider.base_url.contains("openrouter.ai") {
        // Its model list is open to anyone, so it says nothing about the key.
        get(provider, "key")?;
        // Transcription models are left out unless asked for.
        models.extend(read_models(&get(
            provider,
            "models?output_modalities=transcription",
        )?));
    }
    Ok(models)
}

// ─── Test ───────────────────────────────────────────────────────────────────

/// Pull the provider's own words out of an error that carries its JSON body.
pub fn provider_message(error: &str) -> String {
    let Some((head, body)) = error.split_once("body: ") else {
        return error.to_string();
    };
    let said = serde_json::from_str::<Value>(body).ok().and_then(|json| {
        [
            &json["error"]["message"],
            &json["detail"]["message"],
            &json["error_message"],
            &json["message"],
            &json["error"],
            &json["detail"],
        ]
        .into_iter()
        .find_map(|value| value.as_str().map(str::to_string))
    });
    let status = head
        .split(':')
        .next()
        .filter(|status| status.starts_with("HTTP "))
        .unwrap_or("HTTP error");
    match said {
        Some(message) => format!("{status}: {message}"),
        None => status.to_string(),
    }
}

/// Try both ways of transcribing with a model. Fails when neither works.
pub async fn test_speech(
    provider: &ProviderProfile,
    model: &str,
) -> Result<(Option<StreamingCheck>, Option<String>), String> {
    let (live, file) = pair(provider, model);
    match tokio::join!(try_streaming(provider, &live), try_one_shot(provider, file)) {
        // The plain endpoint says best what is wrong (the key, the model's name).
        (Err(_), Err(reason)) => Err(provider_message(&reason)),
        (streaming, one_shot) => Ok((streaming.ok(), one_shot.ok())),
    }
}

/// Ask a model for a line of text.
pub async fn test_text(provider: &ProviderProfile, model: &str) -> Result<(), String> {
    let (provider, model) = (provider.clone(), model.to_string());
    blocking(move || {
        call_revision_api(
            &provider.base_url,
            &provider.api_key,
            &model,
            "Reply with the word OK.",
            "OK",
        )
    })
    .await
    .map(|_| ())
    .map_err(|e| provider_message(&e))
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

async fn try_one_shot(provider: &ProviderProfile, model: String) -> Result<String, String> {
    let provider = provider.clone();
    blocking(move || {
        let recording = Recording {
            audio: SPEECH_WAV,
            filename: "check.wav",
        };
        let text = transcribe_with(&provider, &model, &recording, &Hints::default())?;
        if text.trim().is_empty() {
            return Err(format!("{model} returned no text"));
        }
        Ok(model)
    })
    .await
}

async fn try_streaming(provider: &ProviderProfile, model: &str) -> Result<StreamingCheck, String> {
    let speaks_openai = !ai_stream::is_elevenlabs(provider) && !ai_soniox::is_soniox(provider);
    let mut last = Err("No live model".to_string());
    // Some models of OpenAI's protocol find the pauses themselves, others refuse to.
    for client_commit in [false, true] {
        if client_commit && !speaks_openai {
            break;
        }
        let live = Live::new(provider, model, client_commit);
        // Without a socket the other way of taking turns won't open one either.
        let upstream = ai_stream::connect(provider, &live, &Hints::default()).await?;
        match listen(upstream, &live).await {
            Ok(style) => {
                return Ok(StreamingCheck {
                    model: model.to_string(),
                    style,
                    client_commit,
                })
            }
            Err(e) => last = Err(e),
        }
    }
    last
}

/// Speak the sentence at its own pace and see when text comes back.
async fn listen(upstream: ai_stream::Upstream, live: &Live) -> Result<StreamingStyle, String> {
    let pcm: Vec<f32> = SPEECH_WAV[WAV_HEADER..]
        .as_chunks::<2>()
        .0
        .iter()
        .map(|sample| f32::from(i16::from_le_bytes(*sample)) / 32_768.0)
        .collect();
    let spoken = Duration::from_secs_f64(pcm.len() as f64 / f64::from(CLIENT_RATE));
    let mut speech = pcm.chunks(SEND_CHUNK_SAMPLES);
    let silence = vec![0.0; SEND_CHUNK_SAMPLES];

    let (mut up_tx, mut up_rx) = upstream.split();
    let mut listener = Listener::default();
    let mut ticks = tokio::time::interval(CHUNK);
    let started = Instant::now();
    let style = loop {
        tokio::select! {
            _ = ticks.tick() => {
                if started.elapsed() > spoken + PAUSE {
                    break Err(listener
                        .failure()
                        .unwrap_or("No text came back before the end")
                        .to_string());
                }
                let chunk = speech.next().unwrap_or(&silence);
                let message = ai_stream::audio_message(live, chunk, false);
                if up_tx.send(message).await.is_err() {
                    break Err("The speech provider closed the connection".to_string());
                }
            }
            message = up_rx.next() => {
                let value: Value = match message {
                    Some(Ok(UpMessage::Text(text))) => {
                        serde_json::from_str(&text).unwrap_or(Value::Null)
                    }
                    Some(Ok(UpMessage::Close(_)) | Err(_)) | None => {
                        break Err("The speech provider closed the connection".to_string());
                    }
                    Some(Ok(_)) => continue,
                };
                if let Event::Failed(message) = listener.read(live, &value) {
                    break Err(message);
                }
                if !listener.text().is_empty() {
                    break Ok(if started.elapsed() < spoken + LIVE_SLACK {
                        StreamingStyle::Live
                    } else {
                        StreamingStyle::Sentence
                    });
                }
            }
        }
    };
    // The answer is known; end the session so nothing more is billed.
    let _ = up_tx.send(UpMessage::Close(None)).await;
    style
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::ws::{Message, WebSocketUpgrade};
    use axum::extract::Multipart;
    use axum::http::StatusCode;
    use axum::routing::{get, post};
    use axum::{Json, Router};
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    /// How a stand-in provider answers on its live socket.
    #[derive(Clone, Copy)]
    enum Voice {
        /// Words during speech, only when turns are left to the client.
        WordsClientTurns,
        /// A sentence once it has heard silence.
        AfterPause,
        /// Text only for a committed turn.
        OnlyWhenAsked,
        None,
    }

    fn openai_socket(ws: WebSocketUpgrade, voice: Voice) -> axum::response::Response {
        ws.on_upgrade(move |mut socket| async move {
            let mut heard = 0;
            while let Some(Ok(Message::Text(text))) = socket.recv().await {
                let value: Value = serde_json::from_str(&text).unwrap();
                let reply = match value["type"].as_str().unwrap() {
                    "session.update" => {
                        let vad = !value["session"]["audio"]["input"]["turn_detection"].is_null();
                        (vad && matches!(voice, Voice::WordsClientTurns)).then(
                            || json!({"type":"error","error":{"message":"server_vad unsupported"}}),
                        )
                    }
                    "input_audio_buffer.append" => {
                        heard += 1;
                        match (voice, heard) {
                            (Voice::WordsClientTurns, 5) => Some(json!({
                                "type":"conversation.item.input_audio_transcription.delta",
                                "item_id":"a","delta":"The quick"})),
                            (Voice::AfterPause, 48) => Some(json!({
                                "type":"conversation.item.input_audio_transcription.completed",
                                "item_id":"a","transcript":"The quick brown fox."})),
                            _ => None,
                        }
                    }
                    _ => None,
                };
                if let Some(reply) = reply {
                    if socket
                        .send(Message::Text(reply.to_string().into()))
                        .await
                        .is_err()
                    {
                        return;
                    }
                }
            }
        })
    }

    async fn serve(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}")
    }

    fn provider(kind: &str, base_url: String) -> ProviderProfile {
        ProviderProfile {
            id: "p".into(),
            name: "p".into(),
            provider_type: kind.into(),
            base_url,
            api_key: "k".into(),
            model: String::new(),
            status: "draft".into(),
            check: None,
        }
    }

    async fn openai_like(
        voice: Voice,
        file: bool,
    ) -> Result<(Option<StreamingCheck>, Option<String>), String> {
        let mut app = Router::new().route(
            "/v1/audio/transcriptions",
            post(move |body: axum::body::Bytes| async move {
                // OpenRouter refuses any other format.
                let body = String::from_utf8_lossy(&body);
                assert!(body.contains("name=\"response_format\"\r\n\r\njson\r\n"));
                if file {
                    (
                        StatusCode::OK,
                        json!({"text":"The quick brown fox.","usage":{"seconds":4}}).to_string(),
                    )
                } else {
                    (
                        StatusCode::NOT_FOUND,
                        json!({"error":{"message":"No model m"}}).to_string(),
                    )
                }
            }),
        );
        if !matches!(voice, Voice::None) {
            app = app.route(
                "/v1/realtime",
                get(move |ws: WebSocketUpgrade| async move { openai_socket(ws, voice) }),
            );
        }
        let base = serve(app).await;
        test_speech(&provider("Custom Base URL", format!("{base}/v1")), "m").await
    }

    #[tokio::test]
    async fn words_during_speech_are_live_and_the_turn_taking_is_remembered() {
        let (streaming, one_shot) = openai_like(Voice::WordsClientTurns, false).await.unwrap();
        assert_eq!(
            streaming,
            Some(StreamingCheck {
                model: "m".into(),
                style: StreamingStyle::Live,
                client_commit: true,
            })
        );
        assert_eq!(one_shot, None);
    }

    #[tokio::test]
    async fn text_after_a_pause_is_by_sentence() {
        let (streaming, one_shot) = openai_like(Voice::AfterPause, true).await.unwrap();
        assert_eq!(streaming.unwrap().style, StreamingStyle::Sentence);
        assert_eq!(one_shot.as_deref(), Some("m"));
    }

    #[tokio::test]
    async fn text_only_after_the_end_is_not_streaming() {
        assert_eq!(
            openai_like(Voice::OnlyWhenAsked, true).await,
            Ok((None, Some("m".to_string())))
        );
    }

    #[tokio::test]
    async fn a_wrong_model_fails_with_the_providers_words() {
        assert_eq!(
            openai_like(Voice::None, false).await,
            Err("HTTP 404: No model m".to_string())
        );
    }

    #[tokio::test]
    async fn a_soniox_version_works_both_ways_and_leaves_nothing_behind() {
        let deleted = Arc::new(AtomicUsize::new(0));
        let (file_gone, job_gone) = (deleted.clone(), deleted.clone());
        let app = Router::new()
            .route(
                "/v1/models",
                get(|| async {
                    Json(json!({"models":[
                        {"id":"stt-rt-v5","transcription_mode":"real_time"},
                        {"id":"stt-rt-v6","transcription_mode":"real_time"},
                        {"id":"stt-async-v6","transcription_mode":"async"}]}))
                }),
            )
            .route(
                "/v1/files",
                post(|mut form: Multipart| async move {
                    let field = form.next_field().await.unwrap().unwrap();
                    assert_eq!(field.name(), Some("file"));
                    assert_eq!(field.bytes().await.unwrap().len(), SPEECH_WAV.len());
                    (StatusCode::CREATED, Json(json!({"id":"f1"})))
                }),
            )
            .route(
                "/v1/files/f1",
                axum::routing::delete(move || async move {
                    file_gone.fetch_add(1, Ordering::SeqCst);
                    StatusCode::NO_CONTENT
                }),
            )
            .route(
                "/v1/transcriptions",
                post(|Json(body): Json<Value>| async move {
                    assert_eq!(body, json!({"model":"stt-async-v6","file_id":"f1"}));
                    (
                        StatusCode::CREATED,
                        Json(json!({"id":"t1","status":"queued"})),
                    )
                }),
            )
            .route(
                "/v1/transcriptions/t1",
                get(|| async { Json(json!({"id":"t1","status":"completed"})) }).delete(
                    move || async move {
                        job_gone.fetch_add(1, Ordering::SeqCst);
                        StatusCode::NO_CONTENT
                    },
                ),
            )
            .route(
                "/v1/transcriptions/t1/transcript",
                get(|| async { Json(json!({"id":"t1","text":"The quick brown fox."})) }),
            )
            .route(
                "/transcribe-websocket",
                get(|ws: WebSocketUpgrade| async move {
                    ws.on_upgrade(|mut socket| async move {
                        let Some(Ok(Message::Text(start))) = socket.recv().await else {
                            panic!("no start message");
                        };
                        let start: Value = serde_json::from_str(&start).unwrap();
                        assert_eq!(start["model"], "stt-rt-v6");
                        assert_eq!(start["audio_format"], "pcm_s16le");
                        // Audio must be binary, 100 ms of 16-bit samples at a time.
                        let Some(Ok(Message::Binary(audio))) = socket.recv().await else {
                            panic!("no audio");
                        };
                        assert_eq!(audio.len(), SEND_CHUNK_SAMPLES * 2);
                        let words = json!({"tokens":[{"text":"The","is_final":false}]});
                        let _ = socket.send(Message::Text(words.to_string().into())).await;
                        while let Some(Ok(_)) = socket.recv().await {}
                    })
                }),
            );
        let provider = provider("Soniox", serve(app).await);
        let listed = provider.clone();
        let models = blocking(move || list_models(&listed)).await.unwrap();
        assert_eq!(
            models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["stt-v5", "stt-v6"]
        );
        let (streaming, one_shot) = test_speech(&provider, "stt-v6").await.unwrap();
        let streaming = streaming.unwrap();
        assert_eq!(streaming.model, "stt-rt-v6");
        assert_eq!(streaming.style, StreamingStyle::Live);
        assert_eq!(one_shot.as_deref(), Some("stt-async-v6"));
        assert_eq!(deleted.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn model_lists_come_in_several_shapes() {
        let kinds = |list: Value| {
            read_models(&list)
                .into_iter()
                .map(|m| (m.id, m.speech, m.text))
                .collect::<Vec<_>>()
        };
        let model = |id: &str, speech, text| (id.to_string(), speech, text);
        // Together: a bare array that says what each model is for.
        assert_eq!(
            kinds(
                json!([{"id":"a","type":"transcribe"},{"id":"b","type":"chat"},{"id":"c","type":"image"}])
            ),
            [
                model("a", true, false),
                model("b", false, true),
                model("c", false, false)
            ]
        );
        // OpenRouter: says what comes out, whatever the name.
        assert_eq!(
            kinds(json!({"data":[
                {"id":"x","architecture":{"output_modalities":["transcription"]}},
                {"id":"whisperer","architecture":{"output_modalities":["text"]}}]})),
            [model("x", true, false), model("whisperer", false, true)]
        );
        // OpenAI and Groq: nothing but names.
        assert_eq!(
            kinds(json!({"data":[
                {"id":"whisper-1"},{"id":"gpt-5"},{"id":"tts-1"},{"id":"gone","active":false}]})),
            [
                model("whisper-1", true, false),
                model("gpt-5", false, true),
                model("tts-1", false, false)
            ]
        );
        let list = json!({"data":[{"id":"whisper-1","shutdown_date":"2027-02-26"}]});
        assert_eq!(read_models(&list)[0].retires.as_deref(), Some("2027-02-26"));
    }

    #[test]
    fn provider_errors_keep_only_what_was_said() {
        assert_eq!(
            provider_message(r#"HTTP 401: https://x — body: {"detail":{"message":"Bad key"}}"#),
            "HTTP 401: Bad key"
        );
        assert_eq!(
            provider_message("HTTP 502: https://x — body: <html>"),
            "HTTP 502"
        );
        assert_eq!(provider_message("Connection failed"), "Connection failed");
    }
}
