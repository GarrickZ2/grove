//! Live speech-to-text over WebSocket.
//!
//! The browser captures PCM via an AudioWorklet, resamples to 16 kHz mono and
//! streams raw `f32` frames as binary WS messages. This handler relays them to
//! the provider's own realtime transcription socket and passes the text back as
//! it arrives:
//!
//! - **ElevenLabs** — Scribe Realtime (`/v1/speech-to-text/realtime`).
//! - **OpenAI** — Realtime transcription (`/v1/realtime?intent=transcription`).
//!
//! Other providers have no realtime API; the client records and transcribes
//! once instead (`POST /ai/transcribe`). On `flush` (the user stopped talking)
//! the last segment is committed, the full text is assembled, revised once if
//! revision is on, and sent as `Done`.

use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use axum::extract::Query;
use axum::response::Response;
use base64::Engine;
use futures::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message as UpMessage;

use super::ai::{build_revision_prompt, call_revision_api, language_to_iso};
use crate::api::device_auth::RevocableWebSocketUpgrade as WebSocketUpgrade;
use crate::storage::ai::{self, ProviderProfile};

/// The worklet resamples to this before sending.
const CLIENT_RATE: u32 = 16_000;
/// OpenAI's realtime transcription takes 24 kHz PCM16.
const OPENAI_RATE: u32 = 24_000;
/// Audio is forwarded upstream in ~100 ms pieces.
const SEND_CHUNK_SAMPLES: usize = (CLIENT_RATE as usize) / 10;
/// After `flush`, how long to wait for the provider's last segment.
const FLUSH_GRACE: Duration = Duration::from_secs(5);
/// OpenAI models that stream deltas only for turns the client commits.
const OPENAI_CLIENT_COMMIT_MODELS: &[&str] = &["gpt-live-transcribe", "gpt-realtime-whisper"];
const OPENAI_REALTIME_MODELS: &[&str] = &[
    "gpt-live-transcribe",
    "gpt-realtime-whisper",
    "gpt-4o-transcribe",
    "gpt-4o-mini-transcribe",
    "whisper-1",
];
const OPENAI_DEFAULT_MODEL: &str = "gpt-4o-mini-transcribe";

// ─── Wire messages (browser ⇄ Grove) ────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMsg {
    /// User released the shortcut — finish up and send `Done`.
    Flush,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ServerMsg {
    /// Sent once the provider is connected.
    Ready,
    /// Live transcript: settled segments + the one still being spoken.
    Update {
        finalized: Vec<String>,
        current: String,
    },
    /// Terminal message after flush: the assembled full text + optional revision.
    Done {
        full: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        revised: Option<String>,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Deserialize)]
pub struct StreamQuery {
    #[serde(default)]
    pub project_id: Option<String>,
}

// ─── Which providers can do it ──────────────────────────────────────────────

enum Live {
    ElevenLabs,
    OpenAi { model: String, client_commit: bool },
}

fn is_elevenlabs(provider: &ProviderProfile) -> bool {
    provider.provider_type.eq_ignore_ascii_case("elevenlabs")
}

fn is_openai(provider: &ProviderProfile) -> bool {
    provider.provider_type.eq_ignore_ascii_case("openai")
        && provider.base_url.contains("api.openai.com")
}

fn live_kind(provider: &ProviderProfile) -> Option<Live> {
    if is_elevenlabs(provider) {
        return Some(Live::ElevenLabs);
    }
    if is_openai(provider) {
        let model = if OPENAI_REALTIME_MODELS.contains(&provider.model.as_str()) {
            provider.model.clone()
        } else {
            OPENAI_DEFAULT_MODEL.to_string()
        };
        let client_commit = OPENAI_CLIENT_COMMIT_MODELS.contains(&model.as_str());
        return Some(Live::OpenAi {
            model,
            client_commit,
        });
    }
    None
}

/// Whether text can appear while the user is still talking.
pub fn supports_live_transcription(provider: &ProviderProfile) -> bool {
    live_kind(provider).is_some()
}

// ─── Upgrade handler ────────────────────────────────────────────────────────

/// GET /api/v1/ai/transcribe-stream
pub async fn transcribe_stream_ws_handler(
    Query(params): Query<StreamQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    ws.on_upgrade(move |socket| handle_stream(socket, params))
}

fn encode(msg: &ServerMsg) -> Message {
    Message::Text(serde_json::to_string(msg).unwrap_or_default().into())
}

async fn fail(socket: &mut WebSocket, message: impl Into<String>) {
    let _ = socket
        .send(encode(&ServerMsg::Error {
            message: message.into(),
        }))
        .await;
    let _ = socket.send(Message::Close(None)).await;
}

/// Turn an `https://host/...` base URL into `wss://host`.
fn ws_origin(base_url: &str, fallback: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(fallback);
    let host = rest
        .split('/')
        .next()
        .filter(|h| !h.is_empty())
        .unwrap_or(fallback);
    format!("wss://{host}")
}

type Upstream =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn connect(
    provider: &ProviderProfile,
    live: &Live,
    language: Option<&str>,
) -> Result<Upstream, String> {
    let (url, header, value) = match live {
        Live::ElevenLabs => {
            let mut url = format!(
                "{}/v1/speech-to-text/realtime?model_id=scribe_v2_realtime&audio_format=pcm_16000&commit_strategy=vad",
                ws_origin(&provider.base_url, "api.elevenlabs.io")
            );
            if let Some(lang) = language {
                url.push_str(&format!("&language_code={}", language_to_iso(lang)));
            }
            (url, "xi-api-key", provider.api_key.clone())
        }
        Live::OpenAi { .. } => (
            format!(
                "{}/v1/realtime?intent=transcription",
                ws_origin(&provider.base_url, "api.openai.com")
            ),
            "Authorization",
            format!("Bearer {}", provider.api_key),
        ),
    };
    let mut request = url
        .into_client_request()
        .map_err(|e| format!("Bad provider address: {e}"))?;
    request.headers_mut().insert(
        header,
        value
            .parse()
            .map_err(|_| "The provider's API key can't be sent".to_string())?,
    );
    let (mut socket, _) = tokio::time::timeout(
        Duration::from_secs(10),
        tokio_tungstenite::connect_async(request),
    )
    .await
    .map_err(|_| "The speech provider didn't answer".to_string())?
    .map_err(|e| format!("Couldn't reach the speech provider: {e}"))?;

    if let Live::OpenAi {
        model,
        client_commit,
    } = live
    {
        let mut transcription = json!({ "model": model });
        if let Some(lang) = language {
            transcription["language"] = json!(language_to_iso(lang));
        }
        let turn_detection = if *client_commit {
            Value::Null
        } else {
            json!({ "type": "server_vad", "silence_duration_ms": 600 })
        };
        let update = json!({
            "type": "session.update",
            "session": {
                "type": "transcription",
                "audio": { "input": {
                    "format": { "type": "audio/pcm", "rate": OPENAI_RATE },
                    "noise_reduction": { "type": "near_field" },
                    "transcription": transcription,
                    "turn_detection": turn_detection,
                }},
            },
        });
        socket
            .send(UpMessage::Text(update.to_string().into()))
            .await
            .map_err(|e| format!("Couldn't start transcription: {e}"))?;
    }
    Ok(socket)
}

// ─── Transcript state ───────────────────────────────────────────────────────

/// Segments in spoken order. A segment is settled once the provider commits it.
#[derive(Default)]
struct Transcript {
    finalized: Vec<String>,
    /// Unsettled segments: (provider item id, text so far, settled).
    pending: Vec<(String, String, bool)>,
}

impl Transcript {
    fn entry(&mut self, id: &str) -> &mut (String, String, bool) {
        if let Some(index) = self.pending.iter().position(|(item, _, _)| item == id) {
            return &mut self.pending[index];
        }
        self.pending.push((id.to_string(), String::new(), false));
        self.pending.last_mut().expect("just pushed")
    }

    fn set(&mut self, id: &str, text: &str, settled: bool) {
        let entry = self.entry(id);
        entry.1 = text.trim().to_string();
        entry.2 = settled;
        self.settle();
    }

    fn append(&mut self, id: &str, delta: &str) {
        self.entry(id).1.push_str(delta);
    }

    /// Move settled segments at the front into `finalized`.
    fn settle(&mut self) {
        while self.pending.first().is_some_and(|(_, _, settled)| *settled) {
            let (_, text, _) = self.pending.remove(0);
            if !text.trim().is_empty() {
                self.finalized.push(text.trim().to_string());
            }
        }
    }

    fn all_settled(&self) -> bool {
        self.pending.iter().all(|(_, _, settled)| *settled)
    }

    fn current(&self) -> String {
        self.pending
            .iter()
            .map(|(_, text, _)| text.trim())
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    }

    fn update(&self) -> ServerMsg {
        ServerMsg::Update {
            finalized: self.finalized.clone(),
            current: self.current(),
        }
    }

    fn full(&self) -> String {
        let mut parts = self.finalized.clone();
        let current = self.current();
        if !current.is_empty() {
            parts.push(current);
        }
        parts.join(" ").trim().to_string()
    }
}

/// What a provider message means for the session.
enum Event {
    Changed,
    /// The provider answered the final commit (with text or with nothing to commit).
    FlushSettled,
    Failed(String),
    Ignore,
}

fn read_elevenlabs(value: &Value, transcript: &mut Transcript, segment: &mut u64) -> Event {
    let kind = value["message_type"].as_str().unwrap_or_default();
    let text = value["text"].as_str().unwrap_or_default();
    let id = segment.to_string();
    match kind {
        "partial_transcript" => {
            transcript.set(&id, text, false);
            Event::Changed
        }
        "committed_transcript" => {
            transcript.set(&id, text, true);
            *segment += 1;
            Event::FlushSettled
        }
        // Nothing left to commit when the user stopped — not a failure.
        "commit_throttled" | "insufficient_audio_activity" => Event::FlushSettled,
        "session_started" | "warning" | "committed_transcript_with_timestamps" => Event::Ignore,
        other if value.get("error").is_some() || other.contains("error") => Event::Failed(
            value["error"]
                .as_str()
                .unwrap_or("The speech provider stopped")
                .to_string(),
        ),
        _ => Event::Ignore,
    }
}

fn read_openai(value: &Value, transcript: &mut Transcript) -> Event {
    let kind = value["type"].as_str().unwrap_or_default();
    let item = value["item_id"].as_str().unwrap_or_default();
    match kind {
        "input_audio_buffer.committed" => {
            transcript.entry(item);
            Event::FlushSettled
        }
        "conversation.item.input_audio_transcription.delta" => {
            transcript.append(item, value["delta"].as_str().unwrap_or_default());
            Event::Changed
        }
        "conversation.item.input_audio_transcription.completed" => {
            transcript.set(item, value["transcript"].as_str().unwrap_or_default(), true);
            Event::Changed
        }
        "conversation.item.input_audio_transcription.failed" => {
            transcript.set(item, "", true);
            Event::Changed
        }
        "error" => {
            let code = value["error"]["code"].as_str().unwrap_or_default();
            // Committing an empty buffer at the end just means nothing was left.
            if code.contains("buffer") {
                Event::FlushSettled
            } else {
                Event::Failed(
                    value["error"]["message"]
                        .as_str()
                        .unwrap_or("The speech provider stopped")
                        .to_string(),
                )
            }
        }
        _ => Event::Ignore,
    }
}

// ─── Session ────────────────────────────────────────────────────────────────

async fn handle_stream(mut socket: WebSocket, params: StreamQuery) {
    let global = ai::load_audio_global();
    let project = params.project_id.as_deref().map(ai::load_audio_project);
    let providers = ai::load_providers();
    let Some(provider) = providers
        .providers
        .iter()
        .find(|p| p.id == global.transcribe_provider)
        .or_else(|| {
            providers
                .providers
                .iter()
                .find(|p| p.name == global.transcribe_provider)
        })
        .cloned()
    else {
        fail(&mut socket, "Transcription provider not configured").await;
        return;
    };
    let Some(live) = live_kind(&provider) else {
        fail(&mut socket, "This provider can't transcribe while you talk").await;
        return;
    };
    let language = global.preferred_languages.first().cloned();
    let upstream = match connect(&provider, &live, language.as_deref()).await {
        Ok(upstream) => upstream,
        Err(message) => {
            fail(&mut socket, message).await;
            return;
        }
    };
    let (mut up_tx, mut up_rx) = upstream.split();

    if socket.send(encode(&ServerMsg::Ready)).await.is_err() {
        return;
    }

    let mut transcript = Transcript::default();
    let mut segment = 0u64;
    let mut outgoing: Vec<f32> = Vec::new();
    let mut flushing = false;
    let mut flush_settled = false;
    let deadline = tokio::time::sleep(Duration::from_secs(60 * 60));
    tokio::pin!(deadline);

    loop {
        tokio::select! {
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Binary(bytes))) if !flushing => {
                    outgoing.extend(bytes_to_pcm(&bytes));
                    if outgoing.len() >= SEND_CHUNK_SAMPLES {
                        let chunk = std::mem::take(&mut outgoing);
                        if up_tx.send(audio_message(&live, &chunk, false)).await.is_err() {
                            break;
                        }
                    }
                }
                Some(Ok(Message::Text(text))) => {
                    if let Ok(ClientMsg::Flush) = serde_json::from_str::<ClientMsg>(&text) {
                        if flushing {
                            continue;
                        }
                        flushing = true;
                        let chunk = std::mem::take(&mut outgoing);
                        let mut ok = true;
                        match &live {
                            Live::ElevenLabs => {
                                ok = up_tx.send(audio_message(&live, &chunk, true)).await.is_ok();
                            }
                            Live::OpenAi { .. } => {
                                if !chunk.is_empty() {
                                    ok = up_tx.send(audio_message(&live, &chunk, false)).await.is_ok();
                                }
                                let commit = json!({ "type": "input_audio_buffer.commit" });
                                ok = ok && up_tx.send(UpMessage::Text(commit.to_string().into())).await.is_ok();
                            }
                        }
                        if !ok {
                            flush_settled = true;
                        }
                        deadline.as_mut().reset(tokio::time::Instant::now() + FLUSH_GRACE);
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return,
                _ => {}
            },
            message = up_rx.next() => {
                let value: Value = match message {
                    Some(Ok(UpMessage::Text(text))) => serde_json::from_str(&text).unwrap_or(Value::Null),
                    Some(Ok(_)) => continue,
                    Some(Err(_)) | None => {
                        if flushing {
                            break;
                        }
                        fail(&mut socket, "The speech provider closed the connection").await;
                        return;
                    }
                };
                let event = match live {
                    Live::ElevenLabs => read_elevenlabs(&value, &mut transcript, &mut segment),
                    Live::OpenAi { .. } => read_openai(&value, &mut transcript),
                };
                match event {
                    Event::Changed => {
                        if socket.send(encode(&transcript.update())).await.is_err() {
                            return;
                        }
                    }
                    Event::FlushSettled => {
                        if flushing {
                            flush_settled = true;
                        }
                        if socket.send(encode(&transcript.update())).await.is_err() {
                            return;
                        }
                    }
                    Event::Failed(message) => {
                        if flushing {
                            break;
                        }
                        fail(&mut socket, message).await;
                        return;
                    }
                    Event::Ignore => {}
                }
                if flushing && flush_settled && transcript.all_settled() {
                    break;
                }
            },
            _ = &mut deadline => break,
        }
    }

    let _ = up_tx.send(UpMessage::Close(None)).await;
    let full = transcript.full();
    let revised = revise(&global, project.as_ref(), &full).await;
    let _ = socket
        .send(encode(&ServerMsg::Done { full, revised }))
        .await;
    // An explicit Close keeps the browser from reporting an abnormal 1006.
    let _ = socket.send(Message::Close(None)).await;
}

/// Run the revision pass once over the full text, if enabled & configured.
async fn revise(
    global: &ai::AudioSettingsGlobal,
    project: Option<&ai::AudioSettingsProject>,
    full: &str,
) -> Option<String> {
    if !global.revise_enabled || full.is_empty() {
        return None;
    }
    let providers = ai::load_providers();
    let provider = providers
        .providers
        .iter()
        .find(|p| p.id == global.revise_provider)
        .or_else(|| {
            providers
                .providers
                .iter()
                .find(|p| p.name == global.revise_provider)
        })?;
    let system_prompt = build_revision_prompt(global, project, full);
    let base_url = provider.base_url.clone();
    let api_key = provider.api_key.clone();
    let model = provider.model.clone();
    let transcript = full.to_string();
    tokio::task::spawn_blocking(move || {
        call_revision_api(&base_url, &api_key, &model, &system_prompt, &transcript)
    })
    .await
    .ok()
    .and_then(|r| r.ok())
}

// ─── Audio helpers ──────────────────────────────────────────────────────────

fn audio_message(live: &Live, pcm: &[f32], commit: bool) -> UpMessage {
    let b64 = base64::engine::general_purpose::STANDARD;
    let text = match live {
        Live::ElevenLabs => json!({
            "message_type": "input_audio_chunk",
            "audio_base_64": b64.encode(pcm16_bytes(pcm)),
            "commit": commit,
            "sample_rate": CLIENT_RATE,
        }),
        Live::OpenAi { .. } => json!({
            "type": "input_audio_buffer.append",
            "audio": b64.encode(pcm16_bytes(&resample(pcm, CLIENT_RATE, OPENAI_RATE))),
        }),
    };
    UpMessage::Text(text.to_string().into())
}

/// Decode a binary WS frame of little-endian `f32` samples into PCM.
fn bytes_to_pcm(bytes: &[u8]) -> Vec<f32> {
    bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|chunk| f32::from_le_bytes(*chunk))
        .collect()
}

/// `f32` samples → 16-bit little-endian PCM.
fn pcm16_bytes(pcm: &[f32]) -> Vec<u8> {
    pcm.iter()
        .flat_map(|sample| {
            let value = (sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
            value.to_le_bytes()
        })
        .collect()
}

/// Linear-interpolation resampler (speech only, so this is plenty).
fn resample(pcm: &[f32], from: u32, to: u32) -> Vec<f32> {
    if pcm.is_empty() || from == to {
        return pcm.to_vec();
    }
    let out_len = (pcm.len() as u64 * to as u64 / from as u64) as usize;
    let step = from as f64 / to as f64;
    (0..out_len)
        .map(|i| {
            let position = i as f64 * step;
            let index = position as usize;
            let frac = (position - index as f64) as f32;
            let a = pcm[index.min(pcm.len() - 1)];
            let b = pcm[(index + 1).min(pcm.len() - 1)];
            a + (b - a) * frac
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn provider(kind: &str, base_url: &str, model: &str) -> ProviderProfile {
        ProviderProfile {
            id: "p".into(),
            name: "p".into(),
            provider_type: kind.into(),
            base_url: base_url.into(),
            api_key: "k".into(),
            model: model.into(),
            status: "verified".into(),
        }
    }

    #[test]
    fn only_providers_with_a_realtime_api_stream() {
        assert!(supports_live_transcription(&provider(
            "ElevenLabs",
            "https://api.elevenlabs.io",
            ""
        )));
        assert!(supports_live_transcription(&provider(
            "OpenAI",
            "https://api.openai.com/v1",
            "whisper-1"
        )));
        assert!(!supports_live_transcription(&provider(
            "Groq",
            "https://api.groq.com/openai/v1",
            "whisper-large-v3"
        )));
        assert!(!supports_live_transcription(&provider(
            "OpenAI",
            "https://proxy.example.com/v1",
            "whisper-1"
        )));
    }

    #[test]
    fn openai_picks_a_realtime_model() {
        let Some(Live::OpenAi {
            model,
            client_commit,
        }) = live_kind(&provider("OpenAI", "https://api.openai.com/v1", "gpt-4o"))
        else {
            panic!("expected OpenAI");
        };
        assert_eq!(model, OPENAI_DEFAULT_MODEL);
        assert!(!client_commit);
    }

    #[test]
    fn ws_origin_keeps_the_host_only() {
        assert_eq!(
            ws_origin("https://api.openai.com/v1", "x"),
            "wss://api.openai.com"
        );
        assert_eq!(
            ws_origin("https://api.eu.residency.elevenlabs.io/", "x"),
            "wss://api.eu.residency.elevenlabs.io"
        );
    }

    #[test]
    fn transcript_settles_in_spoken_order() {
        let mut t = Transcript::default();
        t.append("a", "Hello ");
        t.append("b", "world");
        t.set("b", "world", true);
        assert!(t.finalized.is_empty());
        assert_eq!(t.current(), "Hello world");
        t.set("a", "Hello,", true);
        assert_eq!(t.finalized, vec!["Hello,", "world"]);
        assert!(t.all_settled());
        assert_eq!(t.full(), "Hello, world");
    }

    #[test]
    fn elevenlabs_commits_close_a_segment() {
        let mut t = Transcript::default();
        let mut segment = 0;
        read_elevenlabs(
            &json!({"message_type":"partial_transcript","text":"hi the"}),
            &mut t,
            &mut segment,
        );
        assert_eq!(t.current(), "hi the");
        read_elevenlabs(
            &json!({"message_type":"committed_transcript","text":"Hi there."}),
            &mut t,
            &mut segment,
        );
        assert_eq!(t.finalized, vec!["Hi there."]);
        assert_eq!(segment, 1);
    }

    #[test]
    fn pcm16_clamps_and_is_little_endian() {
        assert_eq!(pcm16_bytes(&[1.5, -2.0]), vec![0xff, 0x7f, 0x01, 0x80]);
    }

    #[test]
    fn resample_scales_length() {
        assert_eq!(resample(&vec![0.0; 1600], 16_000, 24_000).len(), 2400);
    }

    #[test]
    fn bytes_roundtrip_to_pcm() {
        let samples = [0.0f32, 0.5, -0.25];
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        assert_eq!(bytes_to_pcm(&bytes), samples);
    }
}
