//! Live speech-to-text over WebSocket.
//!
//! The browser captures PCM via an AudioWorklet, resamples to 16 kHz mono and
//! streams raw `f32` frames as binary WS messages. This handler relays them to
//! the provider's own realtime transcription socket and passes the text back as
//! it arrives:
//!
//! - **ElevenLabs** — Scribe Realtime (`/v1/speech-to-text/realtime`).
//! - **OpenAI's protocol** — Realtime transcription (`{base}/realtime?intent=transcription`).
//! - **Soniox** — its own socket (`ai_soniox`).
//!
//! Whether a provider's model can do this is what its test found (`ai_check`),
//! never a guess from its name; the others record and transcribe once instead
//! (`POST /ai/transcribe`). On `flush` (the user stopped talking) the last
//! segment is committed, the full text is assembled, revised once if revision
//! is on, and sent as `Done`.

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

use super::ai::{
    build_revision_prompt, call_revision_api, language_to_iso, revision_choice, speech_choice,
};
use super::ai_soniox;
use crate::api::device_auth::RevocableWebSocketUpgrade as WebSocketUpgrade;
use crate::storage::ai::{self, ProviderProfile};

/// The worklet resamples to this before sending.
pub(crate) const CLIENT_RATE: u32 = 16_000;
/// OpenAI's realtime transcription takes 24 kHz PCM16.
const OPENAI_RATE: u32 = 24_000;
/// Audio is forwarded upstream in ~100 ms pieces.
pub(crate) const SEND_CHUNK_SAMPLES: usize = (CLIENT_RATE as usize) / 10;
/// After `flush`, how long to wait for the provider's last segment.
pub(crate) const FLUSH_GRACE: Duration = Duration::from_secs(5);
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
    /// The recording is over and its full text is being revised.
    Revising {
        text: String,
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

pub(crate) enum Live {
    ElevenLabs { model: String },
    OpenAi { model: String, client_commit: bool },
    Soniox { model: String },
}

pub(crate) fn is_elevenlabs(provider: &ProviderProfile) -> bool {
    provider.provider_type.eq_ignore_ascii_case("elevenlabs")
}

impl Live {
    pub(crate) fn new(provider: &ProviderProfile, model: &str, client_commit: bool) -> Self {
        let model = model.to_string();
        if is_elevenlabs(provider) {
            Live::ElevenLabs { model }
        } else if ai_soniox::is_soniox(provider) {
            Live::Soniox { model }
        } else {
            Live::OpenAi {
                model,
                client_commit,
            }
        }
    }
}

fn live_kind(provider: &ProviderProfile) -> Option<Live> {
    match &provider.check {
        Some(check) => check
            .streaming
            .as_ref()
            .map(|found| Live::new(provider, &found.model, found.client_commit)),
        // These stream with every model they have; elsewhere only a test can tell.
        None if is_elevenlabs(provider) || ai_soniox::is_soniox(provider) => {
            let (live, _) = super::ai_check::pair(provider, &provider.model);
            Some(Live::new(provider, &live, false))
        }
        None => None,
    }
}

/// Whether text can appear before the user stops talking.
pub fn supports_live_transcription(provider: &ProviderProfile) -> bool {
    live_kind(provider).is_some()
}

/// What the user told Grove to expect.
#[derive(Default)]
pub(crate) struct Hints {
    pub languages: Vec<String>,
    pub terms: Vec<String>,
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

/// `https://host/path` → `wss://host/path` (`http` → `ws`, for a server on this machine).
fn ws_base(base_url: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    match base.strip_prefix("http://") {
        Some(rest) => format!("ws://{rest}"),
        None => format!("wss://{}", base.strip_prefix("https://").unwrap_or(base)),
    }
}

pub(crate) type Upstream =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

pub(crate) async fn connect(
    provider: &ProviderProfile,
    live: &Live,
    hints: &Hints,
) -> Result<Upstream, String> {
    let language = hints.languages.first();
    let (url, header, value) = match live {
        Live::ElevenLabs { model } => {
            let mut url = format!(
                "{}/v1/speech-to-text/realtime?model_id={model}&audio_format=pcm_16000&commit_strategy=vad",
                ws_base(&provider.base_url)
            );
            if let Some(lang) = language {
                url.push_str(&format!("&language_code={}", language_to_iso(lang)));
            }
            for term in super::ai::elevenlabs_keyterms(&hints.terms) {
                url.push_str("&keyterms=");
                url.extend(url::form_urlencoded::byte_serialize(term.as_bytes()));
            }
            (url, "xi-api-key", provider.api_key.clone())
        }
        Live::OpenAi { .. } => (
            format!(
                "{}/realtime?intent=transcription",
                ws_base(&provider.base_url)
            ),
            "Authorization",
            format!("Bearer {}", provider.api_key),
        ),
        Live::Soniox { .. } => (
            ai_soniox::live_url(provider),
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

    let start = match live {
        Live::ElevenLabs { .. } => None,
        Live::Soniox { model } => Some(ai_soniox::live_config(
            model,
            CLIENT_RATE,
            &hints.languages,
            &hints.terms,
        )),
        Live::OpenAi {
            model,
            client_commit,
        } => {
            let mut transcription = json!({ "model": model });
            if let Some(lang) = language {
                transcription["language"] = json!(language_to_iso(lang));
            }
            match super::ai::openai_vocabulary(model, &hints.terms) {
                super::ai::OpenAiVocabulary::Keywords(words) => {
                    transcription["keywords"] = json!(words);
                }
                super::ai::OpenAiVocabulary::Prompt(prompt) => {
                    transcription["prompt"] = json!(prompt);
                }
                super::ai::OpenAiVocabulary::None => {}
            }
            let turn_detection = if *client_commit {
                Value::Null
            } else {
                json!({ "type": "server_vad", "silence_duration_ms": 600 })
            };
            Some(json!({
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
            }))
        }
    };
    if let Some(start) = start {
        socket
            .send(UpMessage::Text(start.to_string().into()))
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
pub(crate) enum Event {
    Changed,
    /// The provider answered the final commit (with text or with nothing to commit).
    FlushSettled,
    Failed(String),
    Ignore,
}

/// One session's text so far, read from the provider's messages.
#[derive(Default)]
pub(crate) struct Listener {
    transcript: Transcript,
    segment: u64,
    /// Soniox: the words that will not change any more.
    heard: String,
    /// Why the provider gave a segment up, for when nothing else was heard.
    failure: Option<String>,
}

impl Listener {
    pub(crate) fn read(&mut self, live: &Live, value: &Value) -> Event {
        match live {
            Live::ElevenLabs { .. } => {
                read_elevenlabs(value, &mut self.transcript, &mut self.segment)
            }
            Live::OpenAi { .. } => {
                if value["type"] == "conversation.item.input_audio_transcription.failed" {
                    self.failure = Some(
                        value["error"]["message"]
                            .as_str()
                            .unwrap_or("The speech provider couldn't transcribe this")
                            .to_string(),
                    );
                }
                read_openai(value, &mut self.transcript)
            }
            Live::Soniox { .. } => self.read_soniox(value),
        }
    }

    fn read_soniox(&mut self, value: &Value) -> Event {
        if value.get("error_code").is_some() {
            return Event::Failed(
                value["error_message"]
                    .as_str()
                    .unwrap_or("The speech provider stopped")
                    .to_string(),
            );
        }
        let open = ai_soniox::read_tokens(value, &mut self.heard);
        let finished = value["finished"].as_bool() == Some(true);
        // One segment for the whole session: Soniox spaces its words itself.
        self.transcript
            .set("soniox", &format!("{}{open}", self.heard), finished);
        if finished {
            Event::FlushSettled
        } else {
            Event::Changed
        }
    }

    pub(crate) fn settled(&self) -> bool {
        self.transcript.all_settled()
    }

    pub(crate) fn text(&self) -> String {
        self.transcript.full()
    }

    pub(crate) fn failure(&self) -> Option<&str> {
        self.failure.as_deref()
    }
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
    let Some(provider) = speech_choice(&global) else {
        fail(&mut socket, "Choose a speech model in Settings.").await;
        return;
    };
    let Some(live) = live_kind(&provider) else {
        fail(
            &mut socket,
            "This model can't transcribe while you talk. Choose another one in Settings.",
        )
        .await;
        return;
    };
    let hints = hints(&global, project.as_ref());
    let upstream = match connect(&provider, &live, &hints).await {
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

    let mut listener = Listener::default();
    let mut outgoing: Vec<f32> = Vec::new();
    let mut flushing = false;
    let mut flush_settled = false;
    let mut failure: Option<String> = None;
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
                        let ok = send_end(&mut up_tx, &live, &chunk).await;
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
                let event = listener.read(&live, &value);
                match event {
                    Event::Changed => {
                        if socket.send(encode(&listener.transcript.update())).await.is_err() {
                            return;
                        }
                    }
                    Event::FlushSettled => {
                        if flushing {
                            flush_settled = true;
                        }
                        if socket.send(encode(&listener.transcript.update())).await.is_err() {
                            return;
                        }
                    }
                    Event::Failed(message) => {
                        if flushing {
                            failure = Some(message);
                            break;
                        }
                        fail(&mut socket, message).await;
                        return;
                    }
                    Event::Ignore => {}
                }
                if flushing && flush_settled && listener.settled() {
                    break;
                }
            },
            _ = &mut deadline => break,
        }
    }

    let _ = up_tx.send(UpMessage::Close(None)).await;
    let full = listener.text();
    if full.is_empty() {
        if let Some(message) = failure.or_else(|| listener.failure.take()) {
            fail(&mut socket, message).await;
            return;
        }
    }
    let spell = |text: &str| super::ai::apply_heard_as(&global, project.as_ref(), text);
    if global.revise_enabled && !full.is_empty() && revision_choice(&global).is_some() {
        let text = spell(&full);
        let _ = socket.send(encode(&ServerMsg::Revising { text })).await;
    }
    let revised = revise(&global, project.as_ref(), &full).await;
    let revised = revised.as_deref().map(spell);
    let full = spell(&full);
    let _ = socket
        .send(encode(&ServerMsg::Done { full, revised }))
        .await;
    // An explicit Close keeps the browser from reporting an abnormal 1006.
    let _ = socket.send(Message::Close(None)).await;
}

pub(crate) fn hints(
    global: &ai::AudioSettingsGlobal,
    project: Option<&ai::AudioSettingsProject>,
) -> Hints {
    // Every correct spelling, whether or not it has a "heard as" form.
    let mut terms: Vec<String> = Vec::new();
    let spelled = |r: &ai::ReplacementRule| r.to.clone();
    let all = (global.preferred_terms.iter().cloned())
        .chain(global.replacements.iter().map(spelled))
        .chain(project.into_iter().flat_map(|p| {
            (p.preferred_terms.iter().cloned()).chain(p.replacements.iter().map(spelled))
        }));
    for term in all {
        if !term.trim().is_empty() && !terms.contains(&term) {
            terms.push(term);
        }
    }
    Hints {
        languages: global.preferred_languages.clone(),
        terms,
    }
}

/// Run the revision pass once over the full text, if enabled & configured.
pub(crate) async fn revise(
    global: &ai::AudioSettingsGlobal,
    project: Option<&ai::AudioSettingsProject>,
    full: &str,
) -> Option<String> {
    if !global.revise_enabled || full.is_empty() {
        return None;
    }
    let provider = revision_choice(global)?;
    let system_prompt = build_revision_prompt(global, project, full);
    let base_url = provider.base_url.clone();
    let api_key = provider.api_key.clone();
    let model = provider.model.clone();
    let transcript = full.to_string();
    tokio::task::spawn_blocking(move || {
        call_revision_api(&base_url, &api_key, &model, &system_prompt, &transcript)
    })
    .await
    .ok()?
    .map_err(|e| eprintln!("[transcribe] Revision API error: {e}"))
    .ok()
}

// ─── Audio helpers ──────────────────────────────────────────────────────────

/// Send the last audio and tell the provider the user stopped.
pub(crate) async fn send_end<S>(up: &mut S, live: &Live, rest: &[f32]) -> bool
where
    S: futures::Sink<UpMessage> + Unpin,
{
    if matches!(live, Live::ElevenLabs { .. }) {
        return up.send(audio_message(live, rest, true)).await.is_ok();
    }
    if !rest.is_empty() && up.send(audio_message(live, rest, false)).await.is_err() {
        return false;
    }
    let end = match live {
        // An empty text frame ends a Soniox stream.
        Live::Soniox { .. } => String::new(),
        _ => json!({ "type": "input_audio_buffer.commit" }).to_string(),
    };
    up.send(UpMessage::Text(end.into())).await.is_ok()
}

pub(crate) fn audio_message(live: &Live, pcm: &[f32], commit: bool) -> UpMessage {
    let b64 = base64::engine::general_purpose::STANDARD;
    let text = match live {
        Live::Soniox { .. } => return UpMessage::Binary(pcm16_bytes(pcm).into()),
        Live::ElevenLabs { .. } => json!({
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

    fn provider(kind: &str, check: Option<ai::ModelCheck>) -> ProviderProfile {
        ProviderProfile {
            id: "p".into(),
            name: "p".into(),
            provider_type: kind.into(),
            base_url: "https://api.openai.com/v1".into(),
            api_key: "k".into(),
            model: "whisper-1".into(),
            status: "verified".into(),
            check,
        }
    }

    #[test]
    fn only_a_test_says_a_model_streams() {
        let found = ai::ModelCheck {
            streaming: Some(ai::StreamingCheck {
                model: "any-name".into(),
                style: ai::StreamingStyle::Live,
                client_commit: true,
            }),
            ..Default::default()
        };
        // The tested model is the one used, whatever it is called.
        assert!(matches!(
            live_kind(&provider("Custom Base URL", Some(found))),
            Some(Live::OpenAi { model, client_commit: true }) if model == "any-name"
        ));
        assert!(live_kind(&provider("OpenAI", None)).is_none());
        assert!(live_kind(&provider("OpenAI", Some(ai::ModelCheck::default()))).is_none());
        let mut eleven = provider("ElevenLabs", None);
        eleven.model = "scribe_v3".into();
        assert!(matches!(
            live_kind(&eleven),
            Some(Live::ElevenLabs { model }) if model == "scribe_v3_live"
        ));
        assert!(live_kind(&provider("ElevenLabs", Some(ai::ModelCheck::default()))).is_none());
    }

    #[test]
    fn soniox_text_keeps_its_own_spacing() {
        let live = Live::Soniox { model: "m".into() };
        let mut listener = Listener::default();
        listener.read(
            &live,
            &json!({"tokens":[{"text":"你好","is_final":true},{"text":"，世","is_final":false}]}),
        );
        assert_eq!(listener.text(), "你好，世");
        assert!(!listener.settled());
        listener.read(
            &live,
            &json!({"tokens":[{"text":"，世界","is_final":true}],"finished":true}),
        );
        assert_eq!(listener.text(), "你好，世界");
        assert!(listener.settled());
        assert!(matches!(
            listener.read(&live, &json!({"error_code":401,"error_message":"bad key"})),
            Event::Failed(message) if message == "bad key"
        ));
    }

    #[test]
    fn ws_base_keeps_the_path() {
        assert_eq!(
            ws_base("https://api.openai.com/v1/"),
            "wss://api.openai.com/v1"
        );
        assert_eq!(ws_base("http://127.0.0.1:9/v1"), "ws://127.0.0.1:9/v1");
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
