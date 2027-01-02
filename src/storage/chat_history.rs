//! ACP Chat 历史持久化（JSONL 格式，实时 append）
//!
//! 每个 chat 的历史存储在：
//! `~/.grove/projects/{project}/tasks/{task_id}/chats/{chat_id}/history.jsonl`
//!
//! A Subagent's own work is in `subagents/<id>.jsonl` next to it, and images are
//! files in `attachments/`: the main history holds what the conversation shows.
//! Histories written before that are converted when they are opened.
//!
//! 每条可持久化事件在 emit 时直接 append 到磁盘，避免 agent 中途断开丢失数据。
//! - `Busy`、`Error`、`SessionEnded`、`SessionReady`、`AvailableCommands`、`QueueUpdate` 不持久化

use std::borrow::Borrow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{BufRead, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use chrono::{DateTime, Utc};

use super::chat_records::{
    copy_images, has_embedded_image, merge_finished_tools, split_line, store_images, Record,
};
use crate::acp::{AcpUpdate, ContentBlockData, ToolCallContentData};

/// 单个 `ToolCallUpdate.content` 写入/读取时的最大字节数。超过的部分硬截断。
const MAX_TOOL_CONTENT_BYTES: usize = 32 * 1024;

/// What a process knows of one history while it holds it.
#[derive(Default)]
struct HistoryState {
    /// The highest number given so far, and the main file's size at that time.
    last: u64,
    len: Option<u64>,
    /// Subagents that wrote since the last compaction.
    written: HashSet<String>,
}

/// One lock per history: an append and a rewrite that reads the file and
/// replaces it never overlap, so no event is lost with the old file. Other
/// Chats are never held up.
static HISTORY_LOCKS: std::sync::LazyLock<Mutex<HashMap<PathBuf, Arc<Mutex<HistoryState>>>>> =
    std::sync::LazyLock::new(Default::default);

fn history_lock(path: &Path) -> Arc<Mutex<HistoryState>> {
    HISTORY_LOCKS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(path.to_path_buf())
        .or_default()
        .clone()
}

fn hold(lock: &Mutex<HistoryState>) -> MutexGuard<'_, HistoryState> {
    lock.lock().unwrap_or_else(|e| e.into_inner())
}

/// Keeps other Grove processes from writing this Chat's history meanwhile.
/// Released when dropped.
fn lock_between_processes(path: &Path) -> Option<fs::File> {
    let dir = chat_dir_of(path)?;
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(".history.lock"))
        .ok()?;
    file.lock().ok()?;
    Some(file)
}

/// The Chat directory a history belongs to. Run artifacts keep everything in
/// one file and have none.
fn chat_dir_of(path: &Path) -> Option<&Path> {
    let dir = path.parent()?;
    (dir.parent()?.file_name()? == "chats").then_some(dir)
}

fn images_dir(chat_dir: &Path) -> PathBuf {
    chat_dir.join("attachments")
}

fn subagents_dir(chat_dir: &Path) -> PathBuf {
    chat_dir.join("subagents")
}

/// The file with a Subagent's own work. Its id names it, unless the Agent uses
/// ids that are no file names.
fn subagent_file(chat_dir: &Path, session_id: &str) -> PathBuf {
    use sha2::{Digest, Sha256};
    let plain = (1..=120).contains(&session_id.len())
        && !session_id.starts_with('.')
        && session_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'));
    let name = if plain {
        session_id.to_owned()
    } else {
        format!("{:x}", Sha256::digest(session_id))
    };
    subagents_dir(chat_dir).join(format!("{name}.jsonl"))
}

/// Every Subagent file of a history.
pub(crate) fn subagent_files(path: &Path) -> Vec<PathBuf> {
    let Some(dir) = chat_dir_of(path) else {
        return Vec::new();
    };
    fs::read_dir(subagents_dir(dir))
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "jsonl"))
        .collect()
}

/// The number on the last complete line of `path`; 0 without one.
fn last_number(path: &Path) -> u64 {
    let Ok(mut file) = fs::File::open(path) else {
        return 0;
    };
    let mut end = file.metadata().map_or(0, |meta| meta.len());
    let mut tail = Vec::new();
    while end > 0 {
        let start = end.saturating_sub(64 * 1024);
        let mut part = vec![0; (end - start) as usize];
        if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut part).is_err() {
            return 0;
        }
        part.append(&mut tail);
        tail = part;
        end = start;
        let text = tail.strip_suffix(b"\n").unwrap_or(&tail);
        let line = match text.iter().rposition(|byte| *byte == b'\n') {
            Some(at) => &text[at + 1..],
            None if start == 0 => text,
            None => continue,
        };
        // The numbers are plain ASCII at the front of the line.
        let head = String::from_utf8_lossy(&line[..line.len().min(80)]);
        return split_line(&head).0.map_or(0, |(_, last)| last);
    }
    0
}

impl HistoryState {
    /// The number for the next event of the history at `path`.
    fn next(&mut self, path: &Path) -> u64 {
        let len = fs::metadata(path).map_or(0, |meta| meta.len());
        if self.len != Some(len) {
            self.last = self.last.max(last_number(path));
        }
        // Time keeps numbers growing across files and processes.
        let now = Utc::now().timestamp_micros().max(0) as u64;
        self.last = now.max(self.last + 1);
        self.last
    }

    fn wrote(&mut self, path: &Path) {
        self.len = fs::metadata(path).ok().map(|meta| meta.len());
    }
}

/// A persisted v2 terminal snapshot. Subagent copies are nested and start differently.
const V2_TERMINAL_LINE_PREFIX: &str = r#"{"type":"v2_terminal_output_update","#;

/// 截断标记，附加在被截断的 content 末尾。
const TRUNCATED_MARKER: &str = "\n...[truncated]";

/// 对 `ToolCallUpdate.content` 做硬截断：超过 `MAX_TOOL_CONTENT_BYTES` 的尾部
/// 直接砍掉，附加 `TRUNCATED_MARKER`。在 UTF-8 char 边界截断。
fn truncate_tool_content(content: &mut Option<String>) {
    if let Some(s) = content {
        if s.len() > MAX_TOOL_CONTENT_BYTES {
            let mut cut = MAX_TOOL_CONTENT_BYTES;
            while cut > 0 && !s.is_char_boundary(cut) {
                cut -= 1;
            }
            s.truncate(cut);
            s.push_str(TRUNCATED_MARKER);
        }
    }
}

fn truncate_string_to_budget(value: &mut String, budget: &mut usize) {
    if value.len() <= *budget {
        *budget -= value.len();
        return;
    }
    if *budget <= TRUNCATED_MARKER.len() {
        value.clear();
        *budget = 0;
        return;
    }
    let mut cut = *budget - TRUNCATED_MARKER.len();
    while cut > 0 && !value.is_char_boundary(cut) {
        cut -= 1;
    }
    value.truncate(cut);
    value.push_str(TRUNCATED_MARKER);
    *budget = 0;
}

fn truncate_terminal_snapshot(output: &mut String, truncated: &mut bool, limit: usize) {
    if output.len() <= limit {
        return;
    }
    let mut cut = output.len() - limit;
    while !output.is_char_boundary(cut) {
        cut += 1;
    }
    output.drain(..cut);
    *truncated = true;
}

fn truncate_tool_output(output: &mut [ToolCallContentData]) {
    let mut budget = MAX_TOOL_CONTENT_BYTES;
    for item in output {
        match item {
            ToolCallContentData::Content { content } => match content {
                ContentBlockData::Text { text } => truncate_string_to_budget(text, &mut budget),
                ContentBlockData::Image { data, .. } | ContentBlockData::Audio { data, .. } => {
                    if data.len() > budget {
                        *content = ContentBlockData::Text {
                            text:
                                "Binary tool output exceeded the history limit and was not stored."
                                    .to_string(),
                        };
                        if let ContentBlockData::Text { text } = content {
                            truncate_string_to_budget(text, &mut budget);
                        }
                    } else {
                        budget -= data.len();
                    }
                }
                ContentBlockData::Resource { text, blob, .. } => {
                    if let Some(text) = text {
                        truncate_string_to_budget(text, &mut budget);
                    }
                    if let Some(blob) = blob {
                        truncate_string_to_budget(blob, &mut budget);
                    }
                }
                ContentBlockData::ResourceLink { description, .. } => {
                    if let Some(description) = description {
                        truncate_string_to_budget(description, &mut budget);
                    }
                }
            },
            ToolCallContentData::Diff {
                old_text,
                new_text,
                display_text,
                ..
            } => {
                // History renders display_text. Preserve it before retaining
                // optional source snapshots within the remaining event budget.
                truncate_string_to_budget(display_text, &mut budget);
                truncate_string_to_budget(new_text, &mut budget);
                if let Some(old_text) = old_text {
                    truncate_string_to_budget(old_text, &mut budget);
                }
            }
            ToolCallContentData::Session { .. } => {}
            ToolCallContentData::Terminal {
                output, truncated, ..
            } => {
                if let Some(output) = output {
                    truncate_terminal_snapshot(output, truncated, budget);
                    budget = budget.saturating_sub(output.len());
                }
            }
        }
    }
}

/// Convert compatibility-only old v1 fields to Grove's processed Input/Output
/// before serialization, then apply the same history limit as legacy tools.
fn prepare_update_for_storage(update: &mut AcpUpdate) {
    match update {
        AcpUpdate::SubagentEvent { event, .. } => prepare_update_for_storage(event),
        AcpUpdate::ToolCallUpdate { content, .. } => truncate_tool_content(content),
        AcpUpdate::ToolCallV1 {
            content,
            input,
            legacy_raw_input,
            legacy_raw_output,
            output,
            ..
        } => {
            if input.is_empty() {
                *input = crate::acp::tool_input_to_data(legacy_raw_input.as_ref());
            }
            if output.is_empty() {
                if let Some(migrated) =
                    crate::acp::legacy_tool_output_to_data(None, legacy_raw_output.as_ref())
                {
                    *output = migrated;
                }
            }
            *legacy_raw_input = None;
            *legacy_raw_output = None;
            if output.is_empty() {
                truncate_tool_content(content);
            } else {
                // Avoid storing a second display copy of structured output.
                *content = None;
                truncate_tool_output(output);
            }
        }
        AcpUpdate::ToolCallUpdateV1 {
            output,
            display_content,
            input,
            legacy_raw_input,
            legacy_raw_output,
            legacy_content,
            ..
        } => {
            if input.is_none() {
                *input = legacy_raw_input
                    .as_ref()
                    .map(|value| crate::acp::tool_input_to_data(Some(value)));
            }
            if output.is_none() {
                *output = crate::acp::legacy_tool_output_to_data(
                    legacy_content.as_ref(),
                    legacy_raw_output.as_ref(),
                );
            }
            *legacy_raw_input = None;
            *legacy_raw_output = None;
            *legacy_content = None;
            if let Some(output) = output {
                if output.is_empty() {
                    truncate_tool_content(display_content);
                } else {
                    *display_content = None;
                    truncate_tool_output(output);
                }
            } else {
                truncate_tool_content(display_content);
            }
        }
        AcpUpdate::TerminalOutputUpdate {
            output, truncated, ..
        }
        | AcpUpdate::V2TerminalOutputUpdate {
            output, truncated, ..
        } => truncate_terminal_snapshot(output, truncated, MAX_TOOL_CONTENT_BYTES),
        _ => {}
    }
}

/// 获取 history.jsonl 路径
pub fn history_file_path(project: &str, task_id: &str, chat_id: &str) -> PathBuf {
    super::grove_dir()
        .join("projects")
        .join(project)
        .join("tasks")
        .join(task_id)
        .join("chats")
        .join(chat_id)
        .join("history.jsonl")
}

/// 判断事件是否应该持久化
pub fn should_persist(update: &AcpUpdate) -> bool {
    // Reconnecting must not turn old child state into new timeline activity.
    if matches!(update, AcpUpdate::SubagentUpdate { update } if update.snapshot) {
        return false;
    }
    if let AcpUpdate::SubagentEvent { event, .. } = update {
        return should_persist(event);
    }
    // Grove deliberately retains SessionNotice as a local operational record
    // alongside the timeline. This does not make it model conversation content
    // or ask the Agent to replay these transient protocol notices.
    // Live terminal snapshots can arrive once per 4 KiB read. Keep them on the
    // WebSocket/broadcast path, but persist only the final cumulative snapshot
    // to avoid synchronous history writes for every output chunk. The initial
    // ToolCallV1 already stores the snapshot visible at embed time.
    if matches!(
        update,
        AcpUpdate::TerminalOutputUpdate {
            exit_status: None,
            ..
        }
    ) {
        return false;
    }
    if matches!(
        update,
        AcpUpdate::V2TerminalOutputUpdate {
            checkpoint: false,
            ..
        }
    ) {
        return false;
    }
    !matches!(
        update,
        AcpUpdate::Busy { .. }
            | AcpUpdate::BackgroundWork { .. }
            | AcpUpdate::PromptSuggestions { .. }
            | AcpUpdate::Error { .. }
            | AcpUpdate::PromptStarted { .. }
            | AcpUpdate::InputAccepted { .. }
            | AcpUpdate::InputRejected { .. }
            | AcpUpdate::PromptCompleted { .. }
            | AcpUpdate::PromptFailed { .. }
            | AcpUpdate::SessionEnded
            | AcpUpdate::SessionReady { .. }
            | AcpUpdate::AvailableCommands { .. }
            | AcpUpdate::QueueUpdate { .. }
            | AcpUpdate::ConnectPhase { .. }
            | AcpUpdate::AuthRequired { .. }
            | AcpUpdate::AuthSucceeded
            | AcpUpdate::AuthFailed { .. }
            | AcpUpdate::AuthLoggedOut
            // Forms are transient UI dispatched by the `ask_form` MCP tool.
            // The user's answers come back as a regular user prompt (persisted
            // as user content); the form definition itself should not write
            // to history — on refresh the FormPill cleanly disappears.
            | AcpUpdate::AskForm { .. }
            // A rewind rewrites the history file itself.
            | AcpUpdate::SessionRewound { .. }
            | AcpUpdate::ElicitationRequest { .. }
            | AcpUpdate::ElicitationResolved { .. }
            | AcpUpdate::ElicitationValidationError { .. }
            | AcpUpdate::ElicitationComplete { .. }
    )
}

/// 实时追加单条事件到 history.jsonl
///
/// 把 JSON 和换行拼成一个 buffer 后一次 `write_all` 写出，利用 `O_APPEND`
/// 单次 write 的原子落尾保证：并发 emit 时不会出现 `{a}{b}\n\n` 这种
/// 两个事件挤同一行的情况。
///
/// Returns the number the event was stored under.
pub fn append_event(project: &str, task_id: &str, chat_id: &str, event: &AcpUpdate) -> Option<u64> {
    let path = history_file_path(project, task_id, chat_id);
    append_event_to_path(&path, event)
}

pub fn append_event_to_path(path: &Path, event: &AcpUpdate) -> Option<u64> {
    // Artifact histories outside persisted chat directories have no Segment.
    let conn = path
        .starts_with(super::grove_dir().join("projects"))
        .then(super::database::connection);
    if let Some(conn) = conn.as_ref() {
        if let Some(chat_id) = path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
        {
            if super::buddies::ensure_session_writable_on(conn, chat_id).is_err() {
                return None;
            }
        }
    }
    drop(conn);
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let lock = history_lock(path);
    let mut state = hold(&lock);
    let _processes = lock_between_processes(path);
    append_held(path, event, &mut state)
}

/// [`append_event_to_path`] while the caller holds the history.
fn append_held(path: &Path, event: &AcpUpdate, state: &mut HistoryState) -> Option<u64> {
    let seq = state.next(path);
    let mut owned = event.clone();
    let chat_dir = chat_dir_of(path);
    if let Some(dir) = chat_dir {
        store_images(&mut owned, &images_dir(dir));
    }
    prepare_update_for_storage(&mut owned);
    if let (
        Some(dir),
        AcpUpdate::SubagentEvent {
            session_id, event, ..
        },
    ) = (chat_dir, &owned)
    {
        state.written.insert(session_id.clone());
        let file = subagent_file(dir, session_id);
        write_line(&file, &Record::new(seq, event.as_ref().clone()))?;
        if !is_request(event) {
            return Some(seq);
        }
    }
    if let AcpUpdate::SubagentEvent { seq, .. } = &mut owned {
        *seq = None;
    }
    let written = write_line(path, &Record::new(seq, owned));
    state.wrote(path);
    written.map(|()| seq)
}

/// What a Subagent asks of the user. The conversation shows it whether or not
/// the Subagent is open, so the main history has it too.
fn is_request(event: &AcpUpdate) -> bool {
    matches!(
        event,
        AcpUpdate::PermissionRequest { .. } | AcpUpdate::PermissionResponse { .. }
    )
}

/// Append one line in a single write. A line that a crash cut short is closed
/// first, so it can't take this one with it.
fn write_line(path: &Path, record: &Record) -> Option<()> {
    let mut line = record.to_line()?;
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let result = fs::OpenOptions::new()
        .create(true)
        .read(true)
        .append(true)
        .open(path)
        .and_then(|mut file| {
            let mut end = *b"\n";
            if file.metadata()?.len() > 0 {
                file.seek(SeekFrom::End(-1))?;
                file.read_exact(&mut end)?;
            }
            if end != *b"\n" {
                line.insert(0, '\n');
            }
            file.write_all(line.as_bytes())
        });
    match result {
        Ok(()) => Some(()),
        Err(e) => {
            eprintln!("[chat_history] Failed to append {}: {}", path.display(), e);
            None
        }
    }
}

/// The main history of a chat, as it is on disk.
///
/// 另外对每条事件的 `ToolCallUpdate.content` 做兜底截断，保护历史文件里
/// 已经写入的超大 content（在截断逻辑上线前生成的）。
pub fn load_history(project: &str, task_id: &str, chat_id: &str) -> Vec<AcpUpdate> {
    load_history_from_path(&history_file_path(project, task_id, chat_id))
}

/// Retry deduplication must search the whole history, not the bounded UI tail.
pub fn contains_client_message_id(project: &str, task_id: &str, chat_id: &str, id: &str) -> bool {
    let path = history_file_path(project, task_id, chat_id);
    contains_client_message_id_at_path(&path, id)
}

fn contains_client_message_id_at_path(path: &Path, id: &str) -> bool {
    let Ok(file) = fs::File::open(path) else {
        return false;
    };
    let reader = std::io::BufReader::new(file);
    for line in reader.lines().map_while(Result::ok) {
        if !line.contains("client_message_id") {
            continue;
        }
        if serde_json::Deserializer::from_str(&line)
            .into_iter::<AcpUpdate>()
            .any(|event| matches!(event, Ok(AcpUpdate::UserMessage { client_message_id: Some(existing), .. }) if existing == id))
        {
            return true;
        }
    }
    false
}

/// The terminal a persisted v2 terminal snapshot belongs to.
fn v2_terminal_snapshot_id(event: &str) -> Option<String> {
    #[derive(serde::Deserialize)]
    struct Snapshot {
        terminal_id: String,
    }
    if !event.starts_with(V2_TERMINAL_LINE_PREFIX) {
        return None;
    }
    let snapshot: Snapshot = serde_json::from_str(event).ok()?;
    Some(snapshot.terminal_id)
}

fn load_history_from_path(path: &Path) -> Vec<AcpUpdate> {
    read_records(path)
        .0
        .into_iter()
        .map(|record| record.event)
        .collect()
}

/// Read every record of a history file. The second value says that some had no
/// number yet; those get the number of their line, the same on every read.
///
/// v2 terminal snapshots are cumulative, so only each terminal's last one is
/// kept. Older versions stored one on every tool update. The last one also
/// keeps its place: replay applies a snapshot to tool rows that already exist,
/// and that is the copy that reaches them all.
fn read_records(path: &Path) -> (Vec<Record>, bool) {
    let Ok(file) = fs::File::open(path) else {
        return (Vec::new(), false);
    };
    let mut lines: Vec<Option<(usize, String)>> = Vec::new();
    let mut snapshots: HashMap<String, usize> = HashMap::new();
    for (number, line) in std::io::BufReader::new(file).split(b'\n').enumerate() {
        let Ok(line) = line else { break };
        let line = String::from_utf8_lossy(&line).into_owned();
        if line.trim().is_empty() {
            continue;
        }
        if line.contains("v2_terminal_output_update") {
            if let Some(terminal_id) = v2_terminal_snapshot_id(&split_line(&line).1) {
                if let Some(index) = snapshots.insert(terminal_id, lines.len()) {
                    lines[index] = None;
                }
            }
        }
        lines.push(Some((number + 1, line)));
    }

    let mut records: Vec<Record> = Vec::with_capacity(lines.len());
    let mut unnumbered = false;
    for (number, line) in lines.into_iter().flatten() {
        let (numbers, event) = split_line(&line);
        // 容错：旧版本存在并发 append 竞态，可能把多个 JSON 对象写到同一行
        // （`{a}{b}` 这种），用 StreamDeserializer 把一行里所有能解出的对象都拿到。
        let stream = serde_json::Deserializer::from_str(&event).into_iter::<AcpUpdate>();
        for item in stream {
            match item {
                Ok(mut event) => {
                    prepare_update_for_storage(&mut event);
                    unnumbered |= numbers.is_none();
                    let after = records.last().map_or(0, |record| record.seq) + 1;
                    let (seq, last) = numbers.unwrap_or((number as u64, number as u64));
                    let seq = seq.max(after);
                    records.push(Record {
                        seq,
                        last: last.max(seq),
                        event,
                    });
                }
                Err(e) => {
                    eprintln!("[chat_history] Failed to parse line: {} — {}", line, e);
                    break;
                }
            }
        }
    }
    (records, unnumbered)
}

// ─── Opening ────────────────────────────────────────────────────────────────

/// Whether opening a history may also bring its files up to date.
#[derive(Clone, Copy, PartialEq)]
pub enum Rewrite {
    /// Another Grove owns the Session: only convert what is read.
    Never,
    /// A turn is running: only when the file has the old layout.
    Layout,
    /// Also fold what an interrupted turn left behind.
    Full,
}

/// A history as the conversation shows it: without the Subagents' own work.
pub struct OpenHistory {
    pub records: Vec<Record>,
    /// Work of Subagents that is not in files of its own yet.
    unsplit: BTreeMap<String, Vec<Record>>,
    path: PathBuf,
}

impl OpenHistory {
    /// The number of the newest event, folded ones included.
    pub fn total(&self) -> u64 {
        self.records
            .iter()
            .map(|record| record.last)
            .max()
            .unwrap_or(0)
    }

    /// The latest thing a Subagent said or did, for its card.
    pub fn subagent_preview(&self, session_id: &str) -> Option<String> {
        if let Some(work) = self.unsplit.get(session_id) {
            return preview_of(work.iter().rev().map(|record| record.event.clone()));
        }
        let file = subagent_file(chat_dir_of(&self.path)?, session_id);
        // The newest lines are enough, unless one alone is longer than that.
        for size in [64 * 1024, 1024 * 1024] {
            let preview = preview_of(last_events(&file, size).into_iter().rev());
            if preview.is_some() {
                return preview;
            }
        }
        None
    }
}

fn last_events(path: &Path, size: u64) -> Vec<AcpUpdate> {
    let read = || {
        let mut file = fs::File::open(path)?;
        let start = file.metadata()?.len().saturating_sub(size);
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        std::io::Result::Ok((start, bytes))
    };
    let Ok((start, bytes)) = read() else {
        return Vec::new();
    };
    String::from_utf8_lossy(&bytes)
        .split('\n')
        .skip(usize::from(start > 0))
        .filter_map(|line| serde_json::from_str(&split_line(line).1).ok())
        .collect()
}

/// What an event adds to the line on a Subagent's card.
pub enum Activity {
    /// More of the reply that is being written.
    Text(String),
    /// A tool call; it takes the place of what was said before.
    Tool(String),
}

pub fn activity_of(event: &AcpUpdate) -> Option<Activity> {
    let named = |name: Option<&str>, title: &str| {
        Activity::Tool(name.filter(|name| !name.is_empty()).unwrap_or(title).into())
    };
    match event {
        AcpUpdate::MessageChunk { text, .. } => Some(Activity::Text(text.clone())),
        AcpUpdate::ToolCall { title, .. } => Some(named(None, title)),
        AcpUpdate::ToolCallV1 { name, title, .. } => Some(named(name.as_deref(), title)),
        AcpUpdate::V2MessageUpdate { update } => {
            let value = serde_json::to_value(update).ok()?;
            (value["sessionUpdate"] == "agent_message_chunk")
                .then(|| value["content"]["text"].as_str().map(str::to_owned))?
                .map(Activity::Text)
        }
        AcpUpdate::V2ToolUpdate { update } => {
            let value = serde_json::to_value(update).ok()?;
            value["title"].as_str().map(|title| named(None, title))
        }
        _ => None,
    }
}

pub const PREVIEW_CHARS: usize = 180;

fn preview_of(newest_first: impl Iterator<Item = AcpUpdate>) -> Option<String> {
    let mut text = String::new();
    for event in newest_first {
        match activity_of(&event) {
            Some(Activity::Text(part)) => text.insert_str(0, &part),
            _ if !text.trim().is_empty() => break,
            Some(Activity::Tool(name)) => return Some(name),
            None => {}
        }
    }
    let text = text.trim();
    (!text.is_empty()).then(|| text.chars().take(PREVIEW_CHARS).collect())
}

/// Open a Chat's history, converting it to the current layout on disk when
/// `rewrite` allows it and in memory otherwise.
pub fn open_history(project: &str, task_id: &str, chat_id: &str, rewrite: Rewrite) -> OpenHistory {
    let path = history_file_path(project, task_id, chat_id);
    let writable = rewrite != Rewrite::Never && {
        let conn = super::database::connection();
        super::buddies::ensure_session_writable_on(&conn, chat_id).is_ok()
    };
    open_history_at(&path, if writable { rewrite } else { Rewrite::Never })
}

/// A Chat's history event by event, nothing joined: what a reader that already
/// has the earlier ones goes on from.
pub fn follow_history(project: &str, task_id: &str, chat_id: &str) -> OpenHistory {
    let path = history_file_path(project, task_id, chat_id);
    let (records, unsplit) = split_subagents(read_records(&path).0);
    OpenHistory {
        records,
        unsplit,
        path,
    }
}

pub(crate) fn open_history_at(path: &Path, rewrite: Rewrite) -> OpenHistory {
    let opened = |records, unsplit| OpenHistory {
        records,
        unsplit,
        path: path.to_path_buf(),
    };
    let (mut records, unnumbered) = read_records(path);
    let old_layout = unnumbered
        || records.iter().any(|record| {
            matches!(&record.event, AcpUpdate::SubagentEvent { event, .. } if !is_request(event))
                || has_embedded_image(&record.event)
        });
    if rewrite != Rewrite::Never {
        let outdated = old_layout
            || (rewrite == Rewrite::Full && {
                let before = records.len();
                records = compact_records(records);
                records.len() < before
            });
        if !outdated {
            return opened(records, BTreeMap::new());
        }
        let lock = history_lock(path);
        let mut state = hold(&lock);
        let _processes = lock_between_processes(path);
        // Opening a Chat is no activity: the file keeps its time.
        if rewrite_history(path, &mut state, true) {
            return opened(read_records(path).0, BTreeMap::new());
        }
        records = read_records(path).0;
    }
    let (records, unsplit) = split_subagents(records);
    opened(compact_records(records), unsplit)
}

/// Take the Subagents' own work out of the main history. What they ask of the
/// user is in both.
fn split_subagents(records: Vec<Record>) -> (Vec<Record>, BTreeMap<String, Vec<Record>>) {
    let mut main = Vec::with_capacity(records.len());
    let mut subagents: BTreeMap<String, Vec<Record>> = BTreeMap::new();
    for record in records {
        if let AcpUpdate::SubagentEvent {
            session_id, event, ..
        } = &record.event
        {
            let request = is_request(event);
            subagents
                .entry(session_id.clone())
                .or_default()
                .push(Record {
                    seq: record.seq,
                    last: record.last,
                    event: event.as_ref().clone(),
                });
            if !request {
                continue;
            }
        }
        main.push(record);
    }
    // Only a request: that one is a copy, its file has it already.
    subagents.retain(|_, work| work.iter().any(|record| !is_request(&record.event)));
    (main, subagents)
}

/// Bring the files of the history at `path` to the current layout and fold what
/// is finished. The caller holds the history. `opening`: nothing happened in
/// the Chat, so check every file before it replaces the old one and keep the
/// history's time. `false` when it is left as it was.
///
/// Images and Subagent files are written first and the main history last, so a
/// stop at any point leaves a history that reads the same and converts again.
fn rewrite_history(path: &Path, state: &mut HistoryState, opening: bool) -> bool {
    let (mut records, _) = read_records(path);
    if records.is_empty() {
        return false;
    }
    let modified = fs::metadata(path).and_then(|meta| meta.modified()).ok();
    let newest = records.iter().map(|record| record.last).max().unwrap_or(0);
    if let Some(dir) = chat_dir_of(path) {
        for record in &mut records {
            store_images(&mut record.event, &images_dir(dir));
        }
        let (main, mut subagents) = split_subagents(records);
        records = main;
        for session_id in state.written.drain() {
            subagents.entry(session_id).or_default();
        }
        for (session_id, moved) in subagents {
            let file = subagent_file(dir, &session_id);
            let work = compact_records(join_work(moved, read_records(&file).0));
            if !work.is_empty() && !replace_history_file(&file, &work, opening) {
                return false;
            }
        }
    }
    if !replace_history_file(path, &compact_records(records), opening) {
        return false;
    }
    if let (true, Some(modified)) = (opening, modified) {
        let _ = fs::OpenOptions::new()
            .write(true)
            .open(path)
            .and_then(|file| file.set_modified(modified));
    }
    state.last = state.last.max(newest);
    state.wrote(path);
    true
}

/// A Subagent's work, from the main history and from its own file. What the
/// file has already, folded or not, is not taken from the main history again.
fn join_work(main: Vec<Record>, own: Vec<Record>) -> Vec<Record> {
    let mut work: BTreeMap<u64, Record> = BTreeMap::new();
    for record in main {
        let before = own.partition_point(|other| other.seq <= record.seq);
        if !own[..before].iter().any(|other| record.seq <= other.last) {
            work.insert(record.seq, record);
        }
    }
    work.extend(own.into_iter().map(|record| (record.seq, record)));
    work.into_values().collect()
}

/// Everything there is to show for one Subagent, in order: its own work, its
/// own Subagents, and the messages it exchanged. The second value is the number
/// of the newest event read, folded ones included.
pub fn load_subagent(
    project: &str,
    task_id: &str,
    chat_id: &str,
    session_id: &str,
) -> (Vec<Record>, u64) {
    load_subagent_at(&history_file_path(project, task_id, chat_id), session_id)
}

fn load_subagent_at(path: &Path, session_id: &str) -> (Vec<Record>, u64) {
    let (main, _) = read_records(path);
    let mut work: Vec<Record> = Vec::new();
    let mut around: Vec<Record> = Vec::new();
    let mut messages: HashSet<String> = HashSet::new();
    let mut answers: Vec<Record> = Vec::new();
    let mut parent = None;
    for record in main {
        match &record.event {
            AcpUpdate::PermissionResponse { .. } => answers.push(record),
            AcpUpdate::SubagentEvent {
                session_id: id,
                event,
                ..
            } if id == session_id => {
                let event = event.as_ref().clone();
                work.push(Record { event, ..record });
            }
            AcpUpdate::SubagentUpdate { update }
                if !update.snapshot
                    && (update.session_id == session_id
                        || update.parent_session_id == session_id) =>
            {
                if update.session_id == session_id {
                    parent = Some(update.parent_session_id.clone());
                }
                around.push(record);
            }
            AcpUpdate::SessionMessage {
                id,
                sender,
                recipient,
                ..
            } if messages.contains(id)
                || [sender, recipient]
                    .iter()
                    .any(|party| party.as_deref() == Some(session_id)) =>
            {
                messages.insert(id.clone());
                around.push(record);
            }
            _ => {}
        }
    }
    if let Some(dir) = chat_dir_of(path) {
        work = join_work(work, read_records(&subagent_file(dir, session_id)).0);
    }
    let newest = work.iter().map(|record| record.last).max().unwrap_or(0);
    // Another Subagent's messages with this one are part of that one's work.
    let own: HashSet<String> = work
        .iter()
        .filter_map(|record| match &record.event {
            AcpUpdate::SessionMessage { id, .. } => Some(id.clone()),
            _ => None,
        })
        .collect();
    if let (Some(dir), Some(parent)) = (chat_dir_of(path), parent) {
        for record in read_records(&subagent_file(dir, &parent)).0 {
            let AcpUpdate::SessionMessage {
                id,
                sender,
                recipient,
                ..
            } = &record.event
            else {
                continue;
            };
            let named = [sender, recipient]
                .iter()
                .any(|party| party.as_deref() == Some(session_id));
            if !own.contains(id) && (named || messages.contains(id)) {
                messages.insert(id.clone());
                around.push(record);
            }
        }
    }
    // A request answered after a restart has its answer in the main history only.
    let asked: HashSet<String> = work
        .iter()
        .filter_map(|record| match &record.event {
            AcpUpdate::PermissionRequest { id, .. } => Some(id.clone()),
            _ => None,
        })
        .collect();
    for record in answers {
        if matches!(&record.event, AcpUpdate::PermissionResponse { id, .. } if asked.contains(id)) {
            work.push(record);
        }
    }
    work.sort_by_key(|record| record.seq);
    let mut records = around;
    records.extend(compact_records(work).into_iter().map(|record| Record {
        seq: record.seq,
        last: record.last,
        event: AcpUpdate::SubagentEvent {
            session_id: session_id.to_owned(),
            event: Box::new(record.event),
            seq: None,
        },
    }));
    records.sort_by_key(|record| record.seq);
    (records, newest)
}

/// On reconnect/history replay, unresolved tool calls and terminal executions are treated
/// as cancelled and synthetic cancellation events are appended so replayed history is
/// self-consistent. Unresolved permission requests are intentionally NOT cancelled here —
/// the WS handler owns that path through an id-keyed reconcile against the live
/// `pending_permission_id()` so a real live dialog isn't silently cancelled when its
/// PermissionRequest was already in history before WS reconnect.
pub fn cancel_unresolved_events(project: &str, task_id: &str, chat_id: &str) -> usize {
    let history = load_history(project, task_id, chat_id);
    if history.is_empty() {
        return 0;
    }

    let mut unresolved_tools: std::collections::HashMap<String, Vec<(String, Option<u32>)>> =
        std::collections::HashMap::new();
    let mut unresolved_terminals = 0usize;

    for event in &history {
        match event {
            AcpUpdate::ToolCall { id, locations, .. } => {
                unresolved_tools.insert(id.clone(), locations.clone());
            }
            AcpUpdate::ToolCallV1 {
                id,
                status,
                locations,
                ..
            } => {
                if matches!(status.as_str(), "completed" | "failed") {
                    unresolved_tools.remove(id);
                } else {
                    unresolved_tools.insert(id.clone(), locations.clone());
                }
            }
            AcpUpdate::ToolCallUpdate { id, status, .. }
                if matches!(
                    status.as_str(),
                    "completed" | "failed" | "error" | "cancelled"
                ) =>
            {
                unresolved_tools.remove(id);
            }
            AcpUpdate::ToolCallUpdateV1 {
                id,
                status,
                locations,
                ..
            } => {
                if let Some(locations) = locations {
                    if let Some(current) = unresolved_tools.get_mut(id) {
                        *current = locations.clone();
                    }
                }
                if status.as_deref().is_some_and(|value| {
                    matches!(value, "completed" | "failed" | "error" | "cancelled")
                }) {
                    unresolved_tools.remove(id);
                }
            }
            AcpUpdate::TerminalExecute { .. } => unresolved_terminals += 1,
            AcpUpdate::TerminalComplete { .. } if unresolved_terminals > 0 => {
                unresolved_terminals -= 1;
            }
            _ => {}
        }
    }

    let unresolved_total = unresolved_tools.len() + unresolved_terminals;
    if unresolved_total == 0 {
        return 0;
    }

    let path = history_file_path(project, task_id, chat_id);
    let lock = history_lock(&path);
    let mut state = hold(&lock);
    let _processes = lock_between_processes(&path);
    let cancelled = unresolved_tools
        .into_iter()
        .map(|(id, locations)| AcpUpdate::ToolCallUpdate {
            id,
            status: "cancelled".to_string(),
            content: None,
            locations,
            raw_input: None,
        })
        .chain(
            std::iter::repeat_with(|| AcpUpdate::TerminalComplete { exit_code: Some(1) })
                .take(unresolved_terminals),
        );
    for event in cancelled {
        if append_held(&path, &event, &mut state).is_none() {
            return 0;
        }
    }

    unresolved_total
}

/// Compute the set of unresolved permission request ids in `history`. ids are
/// returned in original insertion order so callers can deterministically pick
/// which one to keep / cancel. Legacy entries (empty `id`) collapse against
/// each other in FIFO order, mirroring `cancel_unresolved_events`.
pub fn unresolved_permission_ids(history: &[AcpUpdate]) -> Vec<String> {
    let mut unresolved: Vec<String> = Vec::new();
    for event in history {
        let event = match event {
            AcpUpdate::SubagentEvent { event, .. } => event.as_ref(),
            _ => event,
        };
        match event {
            AcpUpdate::PermissionRequest { id, .. } => unresolved.push(id.clone()),
            AcpUpdate::PermissionResponse { id, .. } => {
                if !id.is_empty() {
                    if let Some(pos) = unresolved.iter().rposition(|qid| qid == id) {
                        unresolved.remove(pos);
                    }
                } else if !unresolved.is_empty() {
                    unresolved.pop();
                }
            }
            _ => {}
        }
    }
    unresolved
}

/// The history a fork of the chat starts with: everything, or what precedes
/// `cursor_id`. `None` when the chat cannot be forked at that cursor.
///
/// The fork keeps the cursors of what it inherits, each with the session that
/// the Agent knows it in: `session_id`, the chat's own, or the one the chat
/// itself inherited it from. The second value is that session for `cursor_id`
/// when it is not the chat's own.
pub fn history_for_fork(
    project: &str,
    task_id: &str,
    chat_id: &str,
    session_id: Option<&str>,
    cursor_id: Option<&str>,
) -> Option<(ForkedHistory, Option<String>)> {
    let path = history_file_path(project, task_id, chat_id);
    let (records, before, source) = cut_for_fork(read_records(&path).0, session_id, cursor_id)?;
    let forked = ForkedHistory {
        source: path,
        records,
        before,
    };
    Some((forked, source))
}

/// What a fork takes over from the Chat at `source`.
pub struct ForkedHistory {
    source: PathBuf,
    records: Vec<Record>,
    /// Where the source was cut: nothing from this number on is inherited.
    before: Option<u64>,
}

type ForkCut = (Vec<Record>, Option<u64>, Option<String>);

fn cut_for_fork(
    mut records: Vec<Record>,
    own_session: Option<&str>,
    cursor_id: Option<&str>,
) -> Option<ForkCut> {
    let mut source = None;
    let mut before = None;
    if let Some(cursor) = cursor_id {
        let cut = fork_position(&records, cursor, CursorUse::Fork)?;
        source = records.iter().find_map(|record| match &record.event {
            AcpUpdate::ForkPoint {
                cursor_id,
                session_id,
                ..
            } if cursor_id == cursor => session_id.clone(),
            _ => None,
        });
        before = records.get(cut).map(|record| record.seq);
        records.truncate(cut);
        // The message the cursor lay before is gone: from here on the cursor
        // is where the last inherited turn ends.
        let kept = records.iter().any(|record| {
            matches!(&record.event, AcpUpdate::ForkPoint { cursor_id, .. } if cursor_id == cursor)
        });
        if !kept {
            let seq = before.unwrap_or_else(|| records.last().map_or(1, |record| record.seq + 1));
            records.push(Record::new(
                seq,
                AcpUpdate::ForkPoint {
                    cursor_id: cursor.to_owned(),
                    available: true,
                    rewind: false,
                    end: true,
                    session_id: source.clone(),
                },
            ));
        }
    }
    records.retain_mut(|record| match &mut record.event {
        AcpUpdate::ForkPoint {
            rewind, session_id, ..
        } => {
            // Only the source session can be rewound there.
            *rewind = false;
            if session_id.is_none() {
                *session_id = own_session.map(str::to_owned);
            }
            session_id.is_some()
        }
        _ => true,
    });
    Some((records, before, source))
}

/// Start a Chat with what it inherits, Subagents and images included.
pub fn write_fork(project: &str, task_id: &str, chat_id: &str, fork: ForkedHistory) {
    let path = history_file_path(project, task_id, chat_id);
    write_fork_at(&path, fork);
}

fn write_fork_at(path: &Path, fork: ForkedHistory) {
    let lock = history_lock(path);
    let mut state = hold(&lock);
    let mut records = fork.records;
    if let (Some(from), Some(to)) = (chat_dir_of(&fork.source), chat_dir_of(path)) {
        let (from_images, to_images) = (images_dir(from), images_dir(to));
        for record in &mut records {
            copy_images(&mut record.event, &from_images, &to_images);
        }
        for file in subagent_files(&fork.source) {
            let mut work = read_records(&file).0;
            work.retain(|record| fork.before.is_none_or(|before| record.seq < before));
            for record in &mut work {
                copy_images(&mut record.event, &from_images, &to_images);
            }
            if let (false, Some(name)) = (work.is_empty(), file.file_name()) {
                replace_history_file(&subagents_dir(to).join(name), &work, false);
            }
        }
    }
    replace_history_file(path, &records, false);
    state.wrote(path);
}

/// Cut the Chat's history where the Agent rewound its session: right before
/// the user message that `cursor_id` lies before. `false` when Grove never
/// placed that cursor, and the history is left as it is.
pub fn rewind_history(project: &str, task_id: &str, chat_id: &str, cursor_id: &str) -> bool {
    let conn = super::database::connection();
    if super::buddies::ensure_session_writable_on(&conn, chat_id).is_err() {
        return false;
    }
    drop(conn);
    rewind_history_at(&history_file_path(project, task_id, chat_id), cursor_id)
}

/// [`rewind_history`] for the history file at `path`.
pub fn rewind_history_at(path: &Path, cursor_id: &str) -> bool {
    let lock = history_lock(path);
    let mut state = hold(&lock);
    let _processes = lock_between_processes(path);
    let (mut records, _) = read_records(path);
    let Some(cut) = fork_position(&records, cursor_id, CursorUse::Rewound) else {
        return false;
    };
    let newest = records.iter().map(|record| record.last).max().unwrap_or(0);
    state.last = state.last.max(newest);
    if let Some(from) = records.get(cut).map(|record| record.seq) {
        for file in subagent_files(path) {
            let mut work = read_records(&file).0;
            let before = work.len();
            work.retain(|record| record.seq < from);
            if work.is_empty() {
                let _ = fs::remove_file(&file);
            } else if work.len() < before {
                replace_history_file(&file, &work, false);
            }
        }
    }
    records.truncate(cut);
    replace_history_file(path, &records, false);
    state.wrote(path);
    true
}

/// What a cursor is looked up for.
#[derive(Clone, Copy, PartialEq)]
enum CursorUse {
    /// A fork, which the cursor must still offer.
    Fork,
    /// A rewind the Agent made: where the cursor was placed is enough.
    Rewound,
}

/// Index of the first event after the cursor: the user message it lies before,
/// or for a cursor at the end of a turn, what follows that turn.
fn fork_position<E: Borrow<AcpUpdate>>(
    events: &[E],
    cursor: &str,
    purpose: CursorUse,
) -> Option<usize> {
    // Where it was placed first; later events only change what it offers.
    let mut point = None;
    let mut offered = false;
    for (index, event) in events.iter().enumerate() {
        if let AcpUpdate::ForkPoint {
            cursor_id,
            available,
            rewind,
            end,
            ..
        } = event.borrow()
        {
            if cursor_id == cursor {
                offered = *available;
                // A withdrawal names no place of its own.
                point = point.or((*available || *rewind).then_some((index, *end)));
            }
        }
    }
    if purpose == CursorUse::Fork && !offered {
        return None;
    }
    let (point, end) = point?;
    if end {
        // The turn's closing records follow its cursor; more conversation does not belong.
        let next = events[point..]
            .iter()
            .position(|event| continues_conversation(event.borrow()));
        return Some(next.map_or(events.len(), |next| point + next));
    }
    let user = events[..point]
        .iter()
        .rposition(|event| user_message_id(event.borrow()).is_some())?;
    // One message can span several events: the prompt as Grove sent it, the
    // Agent's report of it, and one event per replayed content block.
    let (id, agent_id) = user_message_id(events[user].borrow())?;
    let client = id.or_else(|| {
        events.iter().find_map(|event| match event.borrow() {
            AcpUpdate::V2MessageBind {
                client_message_id,
                message_id,
            } if Some(message_id.as_str()) == agent_id => Some(client_message_id.as_str()),
            _ => None,
        })
    });
    events[..=user]
        .iter()
        .position(|event| {
            user_message_id(event.borrow()).is_some_and(|(other_client, other_agent)| {
                (client.is_some() && other_client == client)
                    || (agent_id.is_some() && other_agent == agent_id)
            })
        })
        .or(Some(user))
}

/// Whether `event` adds a message or a tool call to the conversation.
fn continues_conversation(event: &AcpUpdate) -> bool {
    user_message_id(event).is_some()
        || matches!(
            event,
            AcpUpdate::MessageChunk { .. }
                | AcpUpdate::ThoughtChunk { .. }
                | AcpUpdate::ToolCall { .. }
                | AcpUpdate::ToolCallV1 { .. }
                | AcpUpdate::V2MessageUpdate { .. }
                | AcpUpdate::V2ToolUpdate { .. }
        )
}

/// Client and Agent IDs of a user message event; `None` for other events.
fn user_message_id(event: &AcpUpdate) -> Option<(Option<&str>, Option<&str>)> {
    use agent_client_protocol::v2::schema::SessionUpdate;
    match event {
        AcpUpdate::UserMessage {
            client_message_id,
            message_id,
            ..
        } => Some((client_message_id.as_deref(), message_id.as_deref())),
        AcpUpdate::V2MessageUpdate {
            update: SessionUpdate::UserMessage(message),
        } => Some((None, Some(&message.message_id.0))),
        AcpUpdate::V2MessageUpdate {
            update: SessionUpdate::UserMessageChunk(chunk),
        } => Some((None, Some(&chunk.message_id.0))),
        _ => None,
    }
}

/// 清空 chat 历史文件（新 session 时调用）
pub fn clear_history(project: &str, task_id: &str, chat_id: &str) {
    let conn = super::database::connection();
    if super::buddies::ensure_session_writable_on(&conn, chat_id).is_err() {
        return;
    }

    let path = history_file_path(project, task_id, chat_id);
    if path.exists() {
        let _ = fs::remove_file(&path);
    }
    if let Some(dir) = chat_dir_of(&path) {
        let _ = fs::remove_dir_all(subagents_dir(dir));
    }
}

/// Turn 结束后 compact history.jsonl：合并碎片化的 chunk 事件和已结束的 tool 事件
pub fn compact_history(project: &str, task_id: &str, chat_id: &str) {
    let conn = super::database::connection();
    if super::buddies::ensure_session_writable_on(&conn, chat_id).is_err() {
        return;
    }
    drop(conn);
    let path = history_file_path(project, task_id, chat_id);
    let lock = history_lock(&path);
    let mut state = hold(&lock);
    let _processes = lock_between_processes(&path);
    rewrite_history(&path, &mut state, false);
}

/// 原子性重写 history.jsonl
#[cfg(test)]
pub fn write_history(project: &str, task_id: &str, chat_id: &str, events: &[AcpUpdate]) {
    let path = history_file_path(project, task_id, chat_id);
    let lock = history_lock(&path);
    let mut state = hold(&lock);
    replace_history_file(&path, &numbered(events.to_vec()), false);
    state.wrote(&path);
}

#[cfg(test)]
fn numbered(events: Vec<AcpUpdate>) -> Vec<Record> {
    events
        .into_iter()
        .zip(1..)
        .map(|(event, seq)| Record::new(seq, event))
        .collect()
}

/// Replace the history file at `path` with `records` in one step. With `check`,
/// only once the new file reads back as exactly these records. The caller holds
/// the history. `false` leaves the old file.
fn replace_history_file(path: &Path, records: &[Record], check: bool) -> bool {
    let tmp = path.with_extension("jsonl.tmp");
    let write = || -> std::io::Result<Vec<String>> {
        if let Some(parent) = tmp.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut lines = Vec::new();
        let mut writer = std::io::BufWriter::new(fs::File::create(&tmp)?);
        for record in records {
            let mut owned = record.clone();
            prepare_update_for_storage(&mut owned.event);
            let line = owned
                .to_line()
                .ok_or_else(|| std::io::Error::other("an event can't be written"))?;
            writer.write_all(line.as_bytes())?;
            if check {
                lines.push(line);
            }
        }
        writer.flush()?;
        writer.get_ref().sync_all()?;
        Ok(lines)
    };
    let fail = |error: &dyn std::fmt::Display| {
        eprintln!("[chat_history] {} not rewritten: {error}", path.display());
        let _ = fs::remove_file(&tmp);
        false
    };
    let lines = match write() {
        Ok(lines) => lines,
        Err(error) => return fail(&error),
    };
    if check {
        let (written, _) = read_records(&tmp);
        let same = written.len() == lines.len()
            && written
                .iter()
                .zip(&lines)
                .all(|(record, line)| record.to_line().as_ref() == Some(line));
        if !same {
            return fail(&"the new file does not read back the same");
        }
    }
    match fs::rename(&tmp, path) {
        Ok(()) => true,
        Err(error) => fail(&error),
    }
}

/// 合并后的 tool 状态
struct ToolCompactState {
    title: String,
    status: String,
    content: Option<String>,
    locations: Vec<(String, Option<u32>)>,
    timestamp: Option<DateTime<Utc>>,
    /// 最后一次见到的 raw_input(优先以非 None 覆盖,避免被 None 抹掉)。
    raw_input: Option<serde_json::Value>,
    /// Whether anything followed the event that started the call.
    updated: bool,
}

/// 把 new_locs 合并进 existing（按 (path,line) 去重、保序）。
fn merge_locations(existing: &mut Vec<(String, Option<u32>)>, new_locs: &[(String, Option<u32>)]) {
    for loc in new_locs {
        if !existing.iter().any(|e| e == loc) {
            existing.push(loc.clone());
        }
    }
}

/// Compact 事件列表：合并连续 chunk，合并同 id 的 tool 事件
#[cfg(test)]
pub fn compact_events(events: Vec<AcpUpdate>) -> Vec<AcpUpdate> {
    compact_records(numbered(events))
        .into_iter()
        .map(|record| record.event)
        .collect()
}

/// Consecutive chunks being joined, and the numbers they came with.
#[derive(Default)]
struct ChunkBuffer {
    text: String,
    id: Option<String>,
    span: Option<(u64, u64)>,
}

impl ChunkBuffer {
    fn push(&mut self, text: &str, id: &Option<String>, record: &Record) {
        self.text.push_str(text);
        self.id.clone_from(id);
        let (first, last) = self.span.unwrap_or((record.seq, record.last));
        self.span = Some((first, last.max(record.last)));
    }

    fn flush(
        &mut self,
        result: &mut Vec<Record>,
        event: impl FnOnce(String, Option<String>) -> AcpUpdate,
    ) {
        let buffer = std::mem::take(self);
        let Some((seq, last)) = buffer.span else {
            return;
        };
        if !buffer.text.is_empty() || buffer.id.is_some() {
            let event = event(buffer.text, buffer.id);
            result.push(Record { seq, last, event });
        }
    }
}

/// Adjacent tool calls in the format of old histories, joined by id.
#[derive(Default)]
struct ToolBuffer {
    order: Vec<String>,
    map: HashMap<String, ToolCompactState>,
    numbers: Vec<u64>,
    last: u64,
}

impl ToolBuffer {
    fn number(&mut self, record: &Record) {
        self.numbers.push(record.seq);
        self.last = self.last.max(record.last);
    }

    /// Every call becomes one ToolCall and, once it had an update, one
    /// ToolCallUpdate: never more events than came in, so their numbers do.
    /// Each reaches to the last of the group, for the calls were interleaved.
    fn flush(&mut self, result: &mut Vec<Record>) {
        let buffer = std::mem::take(self);
        let ToolBuffer {
            order,
            mut map,
            numbers,
            last,
        } = buffer;
        let mut numbers = numbers.into_iter();
        let mut push = |event| {
            if let Some(seq) = numbers.next() {
                result.push(Record { seq, last, event });
            }
        };
        for id in order {
            let Some(state) = map.remove(&id) else {
                continue;
            };
            push(AcpUpdate::ToolCall {
                id: id.clone(),
                title: state.title,
                locations: state.locations.clone(),
                timestamp: state.timestamp,
                raw_input: state.raw_input.clone(),
            });
            if state.updated {
                push(AcpUpdate::ToolCallUpdate {
                    id,
                    status: state.status,
                    content: state.content,
                    locations: state.locations,
                    raw_input: state.raw_input,
                });
            }
        }
    }
}

#[derive(Default)]
struct Buffers {
    messages: ChunkBuffer,
    thoughts: ChunkBuffer,
    terminal: ChunkBuffer,
    tools: ToolBuffer,
}

impl Buffers {
    fn flush_messages(&mut self, result: &mut Vec<Record>) {
        self.messages
            .flush(result, |text, message_id| AcpUpdate::MessageChunk {
                text,
                message_id,
            });
    }

    fn flush_thoughts(&mut self, result: &mut Vec<Record>) {
        self.thoughts
            .flush(result, |text, message_id| AcpUpdate::ThoughtChunk {
                text,
                message_id,
            });
    }

    fn flush_terminal(&mut self, result: &mut Vec<Record>) {
        self.terminal
            .flush(result, |output, _| AcpUpdate::TerminalChunk { output });
    }

    fn flush_all(&mut self, result: &mut Vec<Record>) {
        self.flush_messages(result);
        self.flush_thoughts(result);
        self.tools.flush(result);
        self.flush_terminal(result);
    }
}

/// v2 terminal snapshots are cumulative: only each terminal's last one counts.
fn last_terminal_snapshots(mut records: Vec<Record>) -> Vec<Record> {
    let mut seen = HashSet::new();
    let mut keep: Vec<bool> = records
        .iter()
        .rev()
        .map(|record| match &record.event {
            AcpUpdate::V2TerminalOutputUpdate { terminal_id, .. } => {
                seen.insert(terminal_id.clone())
            }
            _ => true,
        })
        .collect();
    records.retain(|_| keep.pop().unwrap_or(true));
    records
}

/// Join what the Agent sent in pieces: chunks that follow each other, and the
/// events of each finished tool call.
fn compact_records(records: Vec<Record>) -> Vec<Record> {
    let records = last_terminal_snapshots(records);
    let mut result: Vec<Record> = Vec::new();
    let mut buffers = Buffers::default();

    for record in merge_finished_tools(records) {
        match &record.event {
            AcpUpdate::MessageChunk { text, message_id } => {
                if &buffers.messages.id != message_id {
                    buffers.flush_messages(&mut result);
                }
                buffers.flush_thoughts(&mut result);
                buffers.tools.flush(&mut result);
                buffers.flush_terminal(&mut result);
                buffers.messages.push(text, message_id, &record);
            }
            AcpUpdate::ThoughtChunk { text, message_id } => {
                if &buffers.thoughts.id != message_id {
                    buffers.flush_thoughts(&mut result);
                }
                buffers.flush_messages(&mut result);
                buffers.tools.flush(&mut result);
                buffers.flush_terminal(&mut result);
                buffers.thoughts.push(text, message_id, &record);
            }
            AcpUpdate::TerminalChunk { output } => {
                buffers.flush_messages(&mut result);
                buffers.flush_thoughts(&mut result);
                buffers.tools.flush(&mut result);
                buffers.terminal.push(output, &None, &record);
            }
            AcpUpdate::ToolCall {
                id,
                title,
                locations,
                timestamp,
                raw_input,
            } => {
                buffers.flush_messages(&mut result);
                buffers.flush_thoughts(&mut result);
                buffers.flush_terminal(&mut result);
                buffers.tools.number(&record);
                if let Some(state) = buffers.tools.map.get_mut(id) {
                    // 后续 ToolCall（同 id）更新 title/locations，timestamp 保留第一次的值
                    if !title.is_empty() {
                        state.title = title.clone();
                    }
                    // locations 也按增量合并而不是覆盖
                    merge_locations(&mut state.locations, locations);
                    if raw_input.is_some() {
                        state.raw_input = raw_input.clone();
                    }
                } else {
                    buffers.tools.order.push(id.clone());
                    buffers.tools.map.insert(
                        id.clone(),
                        ToolCompactState {
                            title: title.clone(),
                            status: String::new(),
                            content: None,
                            locations: locations.clone(),
                            timestamp: *timestamp,
                            raw_input: raw_input.clone(),
                            updated: false,
                        },
                    );
                }
            }
            AcpUpdate::ToolCallUpdate {
                id,
                status,
                content,
                locations,
                raw_input,
            } => {
                if let Some(state) = buffers.tools.map.get_mut(id) {
                    state.updated = true;
                    if !status.is_empty() {
                        state.status = status.clone();
                    }
                    // Legacy Grove history flattened tool content into strings and
                    // treated those strings as deltas. Preserve that historical
                    // behavior here only. New ACP v1 events use ToolCallUpdateV1,
                    // whose structured collections are replacement snapshots.
                    //
                    // 但要处理三种 agent 行为：
                    //   1. 纯增量（每次只发 delta）→ 直接拼接
                    //   2. 累积快照（每次发全量历史，new 包含 old 作为前缀）
                    //      → 用 new 替换 existing，避免 O(n²) 自拼接
                    //   3. 重复广播（new 已整段在 existing 里）→ 跳过
                    if let Some(new_chunk) = content {
                        if !new_chunk.is_empty() {
                            match state.content.as_mut() {
                                Some(existing) if !existing.is_empty() => {
                                    if existing.contains(new_chunk.as_str()) {
                                        // case 3：已包含，跳过
                                    } else if new_chunk.starts_with(existing.as_str()) {
                                        // case 2：new 是 existing 的扩展，替换
                                        *existing = new_chunk.clone();
                                    } else {
                                        // case 1：纯增量，拼接
                                        if !existing.ends_with('\n') {
                                            existing.push('\n');
                                        }
                                        existing.push_str(new_chunk);
                                    }
                                }
                                _ => state.content = Some(new_chunk.clone()),
                            }
                        }
                    }
                    merge_locations(&mut state.locations, locations);
                    if raw_input.is_some() {
                        state.raw_input = raw_input.clone();
                    }
                    buffers.tools.number(&record);
                } else {
                    // Orphan ToolCallUpdate（没有对应的 ToolCall），直接保留
                    buffers.flush_all(&mut result);
                    result.push(record);
                }
            }
            _ => {
                // 其他事件：flush 所有 buffer，原样保留
                buffers.flush_all(&mut result);
                result.push(record);
            }
        }
    }

    // Flush 尾部
    buffers.flush_all(&mut result);

    result
}

#[cfg(test)]
#[path = "chat_history_layout_tests.rs"]
mod layout_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v2_terminal_history_persists_checkpoints_without_each_live_chunk() {
        let event = |checkpoint| AcpUpdate::V2TerminalOutputUpdate {
            terminal_id: "terminal".into(),
            output: "tail".into(),
            truncated: false,
            exit_status: None,
            command: Some("ls".into()),
            cwd: Some("/tmp".into()),
            checkpoint,
            meta: Default::default(),
        };
        assert!(!should_persist(&event(false)));
        assert!(should_persist(&event(true)));
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.jsonl");
        append_event_to_path(&path, &event(true));
        assert!(
            matches!(&load_history_from_path(&path)[0], AcpUpdate::V2TerminalOutputUpdate { command: Some(command), cwd: Some(cwd), .. } if command == "ls" && cwd == "/tmp")
        );
    }

    fn exited_terminal(id: &str, output: &str, checkpoint: bool) -> AcpUpdate {
        AcpUpdate::V2TerminalOutputUpdate {
            terminal_id: id.into(),
            output: output.into(),
            truncated: false,
            exit_status: Some(crate::acp::TerminalExitStatusData {
                exit_code: Some(0),
                signal: None,
            }),
            command: None,
            cwd: None,
            checkpoint,
            meta: Default::default(),
        }
    }

    fn user_message(text: &str) -> AcpUpdate {
        serde_json::from_value(serde_json::json!({"type": "user_message", "text": text})).unwrap()
    }

    fn terminal_outputs(events: &[AcpUpdate]) -> Vec<(usize, String)> {
        events
            .iter()
            .enumerate()
            .filter_map(|(index, event)| match event {
                AcpUpdate::V2TerminalOutputUpdate { output, .. } => Some((index, output.clone())),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn only_v2_terminal_checkpoints_are_persisted() {
        assert!(!should_persist(&exited_terminal("terminal", "done", false)));
        assert!(should_persist(&exited_terminal("terminal", "done", true)));
    }

    #[test]
    fn each_v2_terminal_keeps_only_its_last_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.jsonl");
        for event in [
            exited_terminal("one", "first", false),
            user_message("between"),
            exited_terminal("two", "other", false),
            exited_terminal("one", "first and more", true),
            exited_terminal("one", "final", false),
        ] {
            append_event_to_path(&path, &event);
        }

        let events = load_history_from_path(&path);
        assert_eq!(
            terminal_outputs(&events),
            [(1, "other".to_string()), (2, "final".to_string()),]
        );
    }

    #[test]
    fn repeated_v2_terminal_snapshots_do_not_push_out_the_conversation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.jsonl");
        append_event_to_path(&path, &user_message("first prompt"));
        let snapshot = exited_terminal("terminal", &"x".repeat(1024), false);
        for _ in 0..50 {
            append_event_to_path(&path, &snapshot);
        }

        let events = load_history_from_path(&path);
        assert_eq!(events.len(), 2);
        assert!(matches!(
            &events[0],
            AcpUpdate::UserMessage { text, .. } if text == "first prompt"
        ));
    }

    fn history(values: serde_json::Value) -> Vec<AcpUpdate> {
        serde_json::from_value(values).unwrap()
    }

    /// [`cut_for_fork`] on bare events.
    fn fork_events(
        events: Vec<AcpUpdate>,
        session: Option<&str>,
        cursor: Option<&str>,
    ) -> Option<(Vec<AcpUpdate>, Option<String>)> {
        let (records, _, source) = cut_for_fork(numbered(events), session, cursor)?;
        let events = records.into_iter().map(|record| record.event).collect();
        Some((events, source))
    }

    fn reply_texts(events: &[AcpUpdate]) -> Vec<&str> {
        events
            .iter()
            .filter_map(|event| match event {
                AcpUpdate::MessageChunk { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_fork_keeps_what_precedes_the_user_message_of_its_cursor() {
        let events = || {
            history(serde_json::json!([
                {"type": "user_message", "text": "one"},
                {"type": "message_chunk", "text": "first"},
                {"type": "user_message", "text": "two"},
                {"type": "fork_point", "cursor_id": "c2", "available": true},
                {"type": "message_chunk", "text": "second"},
                {"type": "user_message", "text": "three"},
                {"type": "fork_point", "cursor_id": "c3", "available": true},
                {"type": "message_chunk", "text": "third"},
                {"type": "fork_point", "cursor_id": "c3", "available": false},
            ]))
        };
        let fork = |cursor| fork_events(events(), Some("source"), cursor);
        let (cut, session) = fork(Some("c2")).unwrap();
        assert_eq!(session, None);
        assert_eq!(cut.len(), 3);
        assert_eq!(reply_texts(&cut), ["first"]);
        // Withdrawn and unknown cursors fork nothing.
        assert!(fork(Some("c3")).is_none());
        assert!(fork(Some("other")).is_none());
        let (whole, _) = fork(None).unwrap();
        assert_eq!(reply_texts(&whole), ["first", "second", "third"]);
    }

    #[test]
    fn a_fork_can_be_forked_again_at_every_inherited_reply() {
        let source = history(serde_json::json!([
            {"type": "user_message", "text": "one"},
            {"type": "message_chunk", "text": "first"},
            {"type": "fork_point", "cursor_id": "e1", "available": true, "end": true},
            {"type": "complete", "stop_reason": "end_turn"},
            {"type": "user_message", "text": "two"},
            {"type": "fork_point", "cursor_id": "c2", "available": true, "rewind": true},
            {"type": "message_chunk", "text": "second"},
            {"type": "complete", "stop_reason": "end_turn"},
            {"type": "user_message", "text": "three"},
            {"type": "fork_point", "cursor_id": "c3", "available": true},
            {"type": "message_chunk", "text": "third"},
        ]));
        let (mut fork, session) = fork_events(source, Some("source"), Some("c3")).unwrap();
        assert_eq!(session, None);
        assert_eq!(reply_texts(&fork), ["first", "second"]);
        fork.extend(history(serde_json::json!([
            {"type": "user_message", "text": "mine"},
            {"type": "message_chunk", "text": "own"},
            {"type": "fork_point", "cursor_id": "e9", "available": true, "end": true},
            {"type": "complete", "stop_reason": "end_turn"},
            {"type": "user_message", "text": "more"},
        ])));
        let again =
            |cursor| fork_events(fork.clone(), Some("fork"), Some(cursor)).expect("a fork point");
        // Inherited cursors are the source session's, wherever they lie.
        for (cursor, replies) in [
            ("e1", vec!["first"]),
            ("c2", vec!["first"]),
            ("c3", vec!["first", "second"]),
        ] {
            let (cut, session) = again(cursor);
            assert_eq!(session.as_deref(), Some("source"), "{cursor}");
            assert_eq!(reply_texts(&cut), replies, "{cursor}");
        }
        // The fork's own cursor is its own session's, and keeps the end of the turn.
        let (own, session) = again("e9");
        assert_eq!(session, None);
        assert_eq!(reply_texts(&own), ["first", "second", "own"]);
        assert!(own
            .iter()
            .rev()
            .take(2)
            .any(|event| matches!(event, AcpUpdate::Complete { .. })));
        // Through a second fork each cursor still names the session it came from.
        let sessions: Vec<_> = own
            .iter()
            .filter_map(|event| match event {
                AcpUpdate::ForkPoint {
                    cursor_id,
                    rewind,
                    session_id,
                    ..
                } => {
                    assert!(!rewind);
                    Some((cursor_id.as_str(), session_id.as_deref().unwrap()))
                }
                _ => None,
            })
            .collect();
        assert_eq!(
            sessions,
            [
                ("e1", "source"),
                ("c2", "source"),
                ("c3", "source"),
                ("e9", "fork"),
            ]
        );
    }

    #[test]
    fn a_rewind_cuts_the_file_and_appends_wait_for_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.jsonl");
        let events = history(serde_json::json!([
            {"type": "user_message", "text": "one"},
            {"type": "message_chunk", "text": "first"},
            {"type": "user_message", "text": "two"},
            {"type": "fork_point", "cursor_id": "c2", "available": false, "rewind": true},
            {"type": "message_chunk", "text": "second"},
        ]));
        for event in &events {
            append_event_to_path(&path, event);
        }
        assert!(rewind_history_at(&path, "c2"));
        assert_eq!(load_history_from_path(&path).len(), 2);
        // An append waits for a rewrite in progress instead of writing to the
        // file it is about to replace.
        let lock = history_lock(&path);
        let rewriting = hold(&lock);
        let appending = {
            let path = path.clone();
            std::thread::spawn(move || {
                append_event_to_path(
                    &path,
                    &AcpUpdate::MessageChunk {
                        text: "late".into(),
                        message_id: None,
                    },
                )
            })
        };
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert_eq!(load_history_from_path(&path).len(), 2);
        drop(rewriting);
        appending.join().unwrap();
        let kept = load_history_from_path(&path);
        assert_eq!(reply_texts(&kept), ["first", "late"]);
        assert!(!rewind_history_at(&path, "missing"));
    }

    #[test]
    fn a_rewind_cuts_at_where_its_cursor_was_placed() {
        let events = || {
            history(serde_json::json!([
                {"type": "user_message", "text": "one"},
                {"type": "message_chunk", "text": "first"},
                {"type": "user_message", "text": "two"},
                {"type": "fork_point", "cursor_id": "c2", "available": false, "rewind": true},
                {"type": "message_chunk", "text": "second"},
                {"type": "fork_point", "cursor_id": "c2", "available": false, "rewind": false},
            ]))
        };
        // Withdrawn later, but the Agent may still rewind there on its own.
        assert_eq!(fork_position(&events(), "c2", CursorUse::Rewound), Some(2));
        assert_eq!(fork_position(&events(), "c2", CursorUse::Fork), None);
        assert_eq!(fork_position(&events(), "other", CursorUse::Rewound), None);
        // A withdrawal of a cursor that was never placed is no place to cut.
        let withdrawn_only = history(serde_json::json!([
            {"type": "user_message", "text": "one"},
            {"type": "fork_point", "cursor_id": "w", "available": false, "rewind": false},
            {"type": "user_message", "text": "two"},
            {"type": "fork_point", "cursor_id": "w", "available": false, "rewind": true},
        ]));
        assert_eq!(
            fork_position(&withdrawn_only, "w", CursorUse::Rewound),
            Some(2)
        );
        // Histories written before rewind points existed still read.
        assert!(matches!(
            history(
                serde_json::json!([{"type": "fork_point", "cursor_id": "c", "available": true}])
            )[0],
            AcpUpdate::ForkPoint { rewind: false, .. }
        ));
    }

    #[test]
    fn a_fork_cuts_before_every_event_of_its_user_message() {
        // v2: the prompt Grove sent, then the Agent's report of it.
        let v2 = history(serde_json::json!([
            {"type": "user_message", "text": "one", "client_message_id": "l1"},
            {"type": "message_chunk", "text": "first"},
            {"type": "user_message", "text": "two", "client_message_id": "l2"},
            {"type": "v2_message_bind", "client_message_id": "l2", "message_id": "u2"},
            {"type": "v2_message_update", "update": {"sessionUpdate": "user_message", "messageId": "u2", "content": []}},
            {"type": "fork_point", "cursor_id": "c", "available": true},
        ]));
        let messages = |events| {
            let (cut, _) = fork_events(events, Some("s"), Some("c")).unwrap();
            cut.len() - 1
        };
        assert_eq!(messages(v2), 2);
        // Import: one event per content block of the message.
        let replay = history(serde_json::json!([
            {"type": "message_chunk", "text": "first"},
            {"type": "user_message", "text": "a", "message_id": "u2"},
            {"type": "user_message", "text": "b", "message_id": "u2"},
            {"type": "fork_point", "cursor_id": "c", "available": true},
        ]));
        assert_eq!(messages(replay), 1);
    }

    #[test]
    fn v1_and_v2_message_updates_round_trip_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.jsonl");
        append_event_to_path(
            &path,
            &AcpUpdate::MessageChunk {
                text: "older".into(),
                message_id: Some("v1".into()),
            },
        );
        for value in [
            serde_json::json!({"sessionUpdate":"agent_message_chunk", "messageId":"v2", "content":{"type":"text", "text":"before"}}),
            serde_json::json!({"sessionUpdate":"agent_message", "messageId":"v2", "content":null, "_meta":{"key":"value"}}),
        ] {
            let update = serde_json::from_value(value).unwrap();
            append_event_to_path(&path, &AcpUpdate::V2MessageUpdate { update });
        }
        let events = load_history_from_path(&path);
        assert!(matches!(&events[0], AcpUpdate::MessageChunk { text, .. } if text == "older"));
        let mut projection = crate::acp::v2_messages::Messages::default();
        for event in &events[1..] {
            if let AcpUpdate::V2MessageUpdate { update } = event {
                assert!(projection.apply(update));
            } else {
                panic!("expected v2 message update");
            }
        }
        assert!(projection.entries()[0].content.is_empty());
        assert_eq!(
            projection.entries()[0].meta,
            agent_client_protocol::schema::MaybeUndefined::Value(
                serde_json::from_value(serde_json::json!({"key":"value"})).unwrap()
            )
        );
    }

    #[test]
    fn client_message_id_survives_history_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.jsonl");
        let event = AcpUpdate::UserMessage {
            message_id: None,
            text: "retry me".into(),
            client_message_id: Some("browser-message-1".into()),
            attachments: vec![],
            sender: None,
            terminal: false,
        };
        append_event_to_path(&path, &event);
        let restored = load_history_from_path(&path);
        assert!(
            matches!(restored.as_slice(), [AcpUpdate::UserMessage { client_message_id: Some(id), .. }] if id == "browser-message-1")
        );
        assert!(contains_client_message_id_at_path(
            &path,
            "browser-message-1"
        ));
        assert!(!contains_client_message_id_at_path(
            &path,
            "browser-message-2"
        ));
    }

    #[test]
    fn message_and_interruption_times_survive_history_compaction() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.jsonl");
        let events = vec![
            AcpUpdate::UserMessage {
                message_id: None,
                text: "hello".into(),
                client_message_id: Some("input-1".into()),
                attachments: vec![],
                sender: None,
                terminal: false,
            },
            AcpUpdate::UserMessageTime {
                sent_at: 1_700_000_000_123,
                client_message_id: Some("input-1".into()),
            },
            AcpUpdate::MessageChunk {
                message_id: None,
                text: "partial".into(),
            },
            AcpUpdate::TurnInterrupted {
                start_ts: 1_700_000_001,
                end_ts: 1_700_000_010,
                usage: None,
            },
        ];
        for event in &events {
            assert!(should_persist(event));
            append_event_to_path(&path, event);
        }
        let restored = compact_events(load_history_from_path(&path));
        assert!(
            matches!(&restored[1], AcpUpdate::UserMessageTime { sent_at: 1_700_000_000_123, client_message_id: Some(id) } if id == "input-1")
        );
        assert!(matches!(
            restored.last(),
            Some(AcpUpdate::TurnInterrupted {
                start_ts: 1_700_000_001,
                end_ts: 1_700_000_010,
                ..
            })
        ));
    }

    #[test]
    fn a_history_without_numbers_reads_whole() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.jsonl");
        let first = AcpUpdate::UserMessage {
            message_id: None,
            text: "first prompt".to_string(),
            client_message_id: None,
            attachments: Vec::new(),
            sender: None,
            terminal: false,
        };
        let second = AcpUpdate::MessageChunk {
            message_id: None,
            text: "x".repeat(256),
        };
        let third = AcpUpdate::Complete {
            stop_reason: "end_turn".to_string(),
            usage: None,
            start_ts: None,
            end_ts: None,
            cost: None,
        };
        let contents = [first.clone(), second, third.clone()]
            .iter()
            .map(|event| serde_json::to_string(event).unwrap())
            .collect::<Vec<_>>()
            .join("\n")
            + "\n";
        fs::write(&path, contents).unwrap();

        let full = load_history_from_path(&path);
        assert!(matches!(
            full.first(),
            Some(AcpUpdate::UserMessage { text, .. }) if text == "first prompt"
        ));
        assert!(matches!(full.last(), Some(AcpUpdate::Complete { .. })));
    }

    #[test]
    fn compact_folds_v1_replacements_and_empty_ones_clear() {
        let events = vec![
            AcpUpdate::ToolCallV1 {
                id: "tool-v1".to_string(),
                name: Some("read_file".into()),
                title: "Read".to_string(),
                kind: "read".to_string(),
                status: "in_progress".to_string(),
                content: Some("first".to_string()),
                input: Vec::new(),
                legacy_raw_input: None,
                legacy_raw_output: None,
                output: vec![crate::acp::ToolCallContentData::Content {
                    content: crate::acp::ContentBlockData::Text {
                        text: "first".to_string(),
                    },
                }],
                locations: vec![("/repo/a.ts".to_string(), Some(2))],
                timestamp: None,
            },
            AcpUpdate::ToolCallUpdateV1 {
                id: "tool-v1".to_string(),
                name: Some("read_many_files".into()),
                title: None,
                kind: None,
                status: Some("completed".to_string()),
                output: Some(Vec::new()),
                display_content: None,
                locations: Some(Vec::new()),
                input: None,
                legacy_raw_input: None,
                legacy_raw_output: None,
                legacy_content: None,
            },
        ];

        let compacted = compact_events(events);
        assert_eq!(compacted.len(), 1);
        assert!(matches!(
            &compacted[0],
            AcpUpdate::ToolCallV1 {
                name: Some(name),
                title,
                status,
                content: None,
                output,
                locations,
                ..
            } if name == "read_many_files" && title == "Read" && status == "completed"
                && output.is_empty() && locations.is_empty()
        ));
    }

    #[test]
    fn authentication_state_is_transient() {
        let methods = vec![crate::acp::AuthMethodInfo {
            kind: crate::acp::AuthMethodKind::Agent,
            terminal: None,
            id: "agent-login".to_string(),
            name: "Agent login".to_string(),
            description: None,
        }];

        assert!(!should_persist(&AcpUpdate::AuthRequired {
            methods,
            agent_name: Some("agent".to_string()),
        }));
        assert!(!should_persist(&AcpUpdate::AuthSucceeded));
        assert!(!should_persist(&AcpUpdate::AuthFailed {
            message: "failed".to_string(),
        }));
        assert!(!should_persist(&AcpUpdate::AuthLoggedOut));
    }

    fn perm_req(id: &str) -> AcpUpdate {
        AcpUpdate::PermissionRequest {
            id: id.into(),
            title: None,
            detail: None,
            summary: None,
            description: format!("desc-{}", id),
            options: Vec::new(),
        }
    }

    fn perm_resp(id: &str, option: &str) -> AcpUpdate {
        AcpUpdate::PermissionResponse {
            id: id.into(),
            option_id: option.into(),
        }
    }

    #[test]
    fn unresolved_ids_pairs_by_id() {
        // X resolved, Y not — only Y stays unresolved.
        let history = vec![perm_req("X"), perm_req("Y"), perm_resp("X", "allow_once")];
        assert_eq!(unresolved_permission_ids(&history), vec!["Y".to_string()]);
    }

    #[test]
    fn unresolved_ids_legacy_empty_id_drains_fifo() {
        // Pre-id history (legacy): empty-id response cancels the oldest unresolved.
        let history = vec![perm_req(""), perm_req(""), perm_resp("", "Cancelled")];
        assert_eq!(unresolved_permission_ids(&history).len(), 1);
    }

    #[test]
    fn unresolved_ids_response_for_unknown_id_is_noop() {
        // Late-arriving response carrying an id that doesn't match any
        // outstanding request — leave history alone.
        let history = vec![perm_req("A"), perm_resp("B", "Cancelled")];
        assert_eq!(unresolved_permission_ids(&history), vec!["A".to_string()]);
    }

    #[test]
    fn unresolved_ids_keeps_insertion_order() {
        let history = vec![perm_req("X"), perm_req("Y"), perm_req("Z")];
        assert_eq!(
            unresolved_permission_ids(&history),
            vec!["X".to_string(), "Y".to_string(), "Z".to_string()],
        );
    }

    /// Simulates the `handle_acp_ws` reconcile loop: for each unresolved id,
    /// emit Cancelled unless it matches the live backend pending. Mirrors the
    /// real WS code so behaviour stays in lockstep with this test fixture.
    fn reconcile_orphans(history: &[AcpUpdate], live_id: Option<&str>) -> Vec<String> {
        unresolved_permission_ids(history)
            .into_iter()
            .filter(|id| Some(id.as_str()) != live_id)
            .collect()
    }

    #[test]
    fn case_1_mcp_bootstrap_then_open_keeps_live_dialog() {
        // history has the same id as backend live pending → reconcile cancels nothing.
        let history = vec![perm_req("X")];
        assert!(reconcile_orphans(&history, Some("X")).is_empty());
    }

    #[test]
    fn case_2_orphan_no_live_gets_cancelled() {
        // history has unresolved id, backend has nothing → cancel as orphan.
        let history = vec![perm_req("X")];
        assert_eq!(reconcile_orphans(&history, None), vec!["X".to_string()]);
    }

    #[test]
    fn case_3_orphan_different_live_keeps_live_only() {
        // Old orphan Y in history, live pending X (no history entry yet).
        // Y should be cancelled; X remains live.
        let history = vec![perm_req("Y")];
        assert_eq!(
            reconcile_orphans(&history, Some("X")),
            vec!["Y".to_string()]
        );
    }

    #[test]
    fn case_4_legacy_empty_id_orphan_cancelled() {
        let history = vec![perm_req("")];
        assert_eq!(reconcile_orphans(&history, None), vec!["".to_string()]);
    }

    #[test]
    fn case_5_already_resolved_is_noop() {
        let history = vec![perm_req("X"), perm_resp("X", "allow_once")];
        assert!(reconcile_orphans(&history, None).is_empty());
        assert!(reconcile_orphans(&history, Some("X")).is_empty());
    }

    #[test]
    fn unresolved_ids_all_resolved_returns_empty() {
        let history = vec![
            perm_req("X"),
            perm_req("Y"),
            perm_resp("Y", "allow_once"),
            perm_resp("X", "Cancelled"),
        ];
        assert!(unresolved_permission_ids(&history).is_empty());
    }

    #[test]
    fn test_compact_merges_message_chunks() {
        let events = vec![
            AcpUpdate::MessageChunk {
                message_id: None,
                text: "Hello ".into(),
            },
            AcpUpdate::MessageChunk {
                message_id: None,
                text: "World".into(),
            },
            AcpUpdate::Complete {
                usage: None,
                start_ts: None,
                end_ts: None,
                stop_reason: "end".into(),
                cost: None,
            },
        ];
        let result = compact_events(events);
        assert_eq!(result.len(), 2);
        match &result[0] {
            AcpUpdate::MessageChunk {
                message_id: _,
                text,
            } => assert_eq!(text, "Hello World"),
            _ => panic!("Expected MessageChunk"),
        }
    }

    #[test]
    fn test_compact_preserves_structured_message_order() {
        let events = vec![
            AcpUpdate::MessageChunk {
                message_id: None,
                text: "before".into(),
            },
            AcpUpdate::MessageContentChunk {
                message_id: None,
                content: crate::acp::ContentBlockData::Image {
                    data: "image-data".into(),
                    mime_type: "image/png".into(),
                    uri: None,
                    label: None,
                },
            },
            AcpUpdate::MessageChunk {
                message_id: None,
                text: "after".into(),
            },
        ];

        let result = compact_events(events);
        assert_eq!(result.len(), 3);
        assert!(matches!(
            &result[0],
            AcpUpdate::MessageChunk { text, .. } if text == "before"
        ));
        assert!(matches!(
            &result[1],
            AcpUpdate::MessageContentChunk {
                message_id: _,
                content: crate::acp::ContentBlockData::Image { .. }
            }
        ));
        assert!(matches!(
            &result[2],
            AcpUpdate::MessageChunk { text, .. } if text == "after"
        ));
    }

    #[test]
    fn test_compact_merges_thought_chunks() {
        let events = vec![
            AcpUpdate::ThoughtChunk {
                message_id: None,
                text: "Think ".into(),
            },
            AcpUpdate::ThoughtChunk {
                message_id: None,
                text: "deep".into(),
            },
            AcpUpdate::Complete {
                usage: None,
                start_ts: None,
                end_ts: None,
                stop_reason: "end".into(),
                cost: None,
            },
        ];
        let result = compact_events(events);
        assert_eq!(result.len(), 2);
        match &result[0] {
            AcpUpdate::ThoughtChunk {
                message_id: _,
                text,
            } => assert_eq!(text, "Think deep"),
            _ => panic!("Expected ThoughtChunk"),
        }
    }

    #[test]
    fn test_compact_merges_tool_events() {
        let events = vec![
            AcpUpdate::ToolCall {
                id: "t1".into(),
                title: "Read foo.rs".into(),
                locations: vec![],
                timestamp: None,
                raw_input: None,
            },
            AcpUpdate::ToolCall {
                id: "t1".into(),
                title: "Read foo.rs".into(),
                locations: vec![("foo.rs".into(), Some(1))],
                timestamp: None,
                raw_input: None,
            },
            AcpUpdate::ToolCallUpdate {
                id: "t1".into(),
                status: "completed".into(),
                content: Some("file content".into()),
                locations: vec![("foo.rs".into(), Some(1))],
                raw_input: None,
            },
            AcpUpdate::Complete {
                usage: None,
                start_ts: None,
                end_ts: None,
                stop_reason: "end".into(),
                cost: None,
            },
        ];
        let result = compact_events(events);
        // ToolCall + ToolCallUpdate + Complete = 3
        assert_eq!(result.len(), 3);
        match &result[0] {
            AcpUpdate::ToolCall { id, locations, .. } => {
                assert_eq!(id, "t1");
                assert_eq!(locations.len(), 1);
            }
            _ => panic!("Expected ToolCall"),
        }
        match &result[1] {
            AcpUpdate::ToolCallUpdate {
                id,
                status,
                content,
                ..
            } => {
                assert_eq!(id, "t1");
                assert_eq!(status, "completed");
                assert_eq!(content.as_deref(), Some("file content"));
            }
            _ => panic!("Expected ToolCallUpdate"),
        }
    }

    #[test]
    fn test_compact_mixed_sequence() {
        let events = vec![
            AcpUpdate::ThoughtChunk {
                message_id: None,
                text: "t1".into(),
            },
            AcpUpdate::ThoughtChunk {
                message_id: None,
                text: "t2".into(),
            },
            AcpUpdate::MessageChunk {
                message_id: None,
                text: "m1".into(),
            },
            AcpUpdate::MessageChunk {
                message_id: None,
                text: "m2".into(),
            },
            AcpUpdate::ToolCall {
                id: "tool1".into(),
                title: "Write x".into(),
                locations: vec![],
                timestamp: None,
                raw_input: None,
            },
            AcpUpdate::ToolCallUpdate {
                id: "tool1".into(),
                status: "completed".into(),
                content: None,
                locations: vec![],
                raw_input: None,
            },
            AcpUpdate::MessageChunk {
                message_id: None,
                text: "m3".into(),
            },
            AcpUpdate::Complete {
                usage: None,
                start_ts: None,
                end_ts: None,
                stop_reason: "end".into(),
                cost: None,
            },
        ];
        let result = compact_events(events);
        // ThoughtChunk("t1t2") + MessageChunk("m1m2") + ToolCall + ToolCallUpdate + MessageChunk("m3") + Complete
        assert_eq!(result.len(), 6);
        match &result[0] {
            AcpUpdate::ThoughtChunk {
                message_id: _,
                text,
            } => assert_eq!(text, "t1t2"),
            _ => panic!("Expected ThoughtChunk"),
        }
        match &result[1] {
            AcpUpdate::MessageChunk {
                message_id: _,
                text,
            } => assert_eq!(text, "m1m2"),
            _ => panic!("Expected MessageChunk"),
        }
        match &result[4] {
            AcpUpdate::MessageChunk {
                message_id: _,
                text,
            } => assert_eq!(text, "m3"),
            _ => panic!("Expected MessageChunk"),
        }
    }

    #[test]
    fn test_compact_preserves_user_message() {
        let events = vec![
            AcpUpdate::UserMessage {
                message_id: None,
                text: "hello".into(),
                client_message_id: None,
                attachments: vec![],
                sender: None,
                terminal: false,
            },
            AcpUpdate::MessageChunk {
                message_id: None,
                text: "hi".into(),
            },
            AcpUpdate::Complete {
                usage: None,
                start_ts: None,
                end_ts: None,
                stop_reason: "end".into(),
                cost: None,
            },
        ];
        let result = compact_events(events);
        assert_eq!(result.len(), 3);
        assert!(matches!(&result[0], AcpUpdate::UserMessage { .. }));
    }

    #[test]
    fn test_compact_empty_input() {
        let result = compact_events(vec![]);
        assert!(result.is_empty());
    }

    /// 基本增量：两次 ToolCallUpdate 的 content 应拼接，不被覆盖。
    #[test]
    fn test_compact_merges_tool_content_incrementally() {
        let events = vec![
            AcpUpdate::ToolCall {
                id: "t1".into(),
                title: "bash".into(),
                locations: vec![],
                timestamp: None,
                raw_input: None,
            },
            AcpUpdate::ToolCallUpdate {
                id: "t1".into(),
                status: "running".into(),
                content: Some("$ echo hi".into()),
                locations: vec![],
                raw_input: None,
            },
            AcpUpdate::ToolCallUpdate {
                id: "t1".into(),
                status: "completed".into(),
                content: Some("hi".into()),
                locations: vec![],
                raw_input: None,
            },
            AcpUpdate::Complete {
                usage: None,
                start_ts: None,
                end_ts: None,
                stop_reason: "end".into(),
                cost: None,
            },
        ];
        let result = compact_events(events);
        let update = result
            .iter()
            .find_map(|e| match e {
                AcpUpdate::ToolCallUpdate { content, .. } => content.clone(),
                _ => None,
            })
            .expect("should have a compacted ToolCallUpdate");
        assert!(
            update.contains("$ echo hi") && update.contains("hi"),
            "expected both the command and output to be preserved, got: {}",
            update
        );
    }

    /// 重复广播：同一个 chunk 再次到达不应被重复拼接。
    #[test]
    fn test_compact_dedups_duplicate_tool_content() {
        let events = vec![
            AcpUpdate::ToolCall {
                id: "t1".into(),
                title: "bash".into(),
                locations: vec![],
                timestamp: None,
                raw_input: None,
            },
            AcpUpdate::ToolCallUpdate {
                id: "t1".into(),
                status: "".into(),
                content: Some("payload-A".into()),
                locations: vec![],
                raw_input: None,
            },
            AcpUpdate::ToolCallUpdate {
                id: "t1".into(),
                status: "completed".into(),
                content: Some("payload-A".into()),
                locations: vec![],
                raw_input: None,
            },
            AcpUpdate::Complete {
                usage: None,
                start_ts: None,
                end_ts: None,
                stop_reason: "end".into(),
                cost: None,
            },
        ];
        let result = compact_events(events);
        let update = result
            .iter()
            .find_map(|e| match e {
                AcpUpdate::ToolCallUpdate { content, .. } => content.clone(),
                _ => None,
            })
            .unwrap();
        assert_eq!(
            update.matches("payload-A").count(),
            1,
            "duplicate broadcasts should dedup, got: {}",
            update
        );
    }

    /// 累积快照：每次下发的是"到目前为止的全量"（新 chunk 以旧 chunk 为前缀），
    /// 必须用新值替换而不是把自己拼在自己后面。
    #[test]
    fn test_compact_handles_cumulative_snapshot_tool_content() {
        let events = vec![
            AcpUpdate::ToolCall {
                id: "t1".into(),
                title: "bash".into(),
                locations: vec![],
                timestamp: None,
                raw_input: None,
            },
            AcpUpdate::ToolCallUpdate {
                id: "t1".into(),
                status: "running".into(),
                content: Some("line1".into()),
                locations: vec![],
                raw_input: None,
            },
            AcpUpdate::ToolCallUpdate {
                id: "t1".into(),
                status: "running".into(),
                content: Some("line1\nline2".into()),
                locations: vec![],
                raw_input: None,
            },
            AcpUpdate::ToolCallUpdate {
                id: "t1".into(),
                status: "completed".into(),
                content: Some("line1\nline2\nline3".into()),
                locations: vec![],
                raw_input: None,
            },
            AcpUpdate::Complete {
                usage: None,
                start_ts: None,
                end_ts: None,
                stop_reason: "end".into(),
                cost: None,
            },
        ];
        let result = compact_events(events);
        let update = result
            .iter()
            .find_map(|e| match e {
                AcpUpdate::ToolCallUpdate { content, .. } => content.clone(),
                _ => None,
            })
            .unwrap();
        assert_eq!(
            update, "line1\nline2\nline3",
            "cumulative snapshots should not self-concatenate"
        );
    }

    /// `truncate_tool_content` 对超过 `MAX_TOOL_CONTENT_BYTES` 的内容硬截断，
    /// 并附上 truncated 标记；小于阈值的不动。
    #[test]
    fn test_truncate_tool_content_hard_cuts_oversize() {
        // 未超阈值：不动
        let mut small = Some("hello".to_string());
        truncate_tool_content(&mut small);
        assert_eq!(small.as_deref(), Some("hello"));

        // 超阈值：截断到 MAX_TOOL_CONTENT_BYTES + marker
        let big = "a".repeat(MAX_TOOL_CONTENT_BYTES + 5_000);
        let mut content = Some(big);
        truncate_tool_content(&mut content);
        let truncated = content.unwrap();
        assert_eq!(
            truncated.len(),
            MAX_TOOL_CONTENT_BYTES + TRUNCATED_MARKER.len()
        );
        assert!(truncated.ends_with(TRUNCATED_MARKER));
    }

    /// 超大 content 在 char 边界截断，不会产生非法 UTF-8。
    #[test]
    fn test_truncate_tool_content_respects_utf8_boundary() {
        // 用 3 字节字符填充，使阈值附近正好落在字符中间
        let ch = "世"; // 3 bytes in UTF-8
        let count = MAX_TOOL_CONTENT_BYTES / 3 + 100;
        let s: String = ch.repeat(count);
        let mut content = Some(s);
        truncate_tool_content(&mut content);
        let truncated = content.unwrap();
        // 验证仍然是合法 UTF-8（is_char_boundary 已保证，这里主要是类型上 String）
        assert!(truncated.ends_with(TRUNCATED_MARKER));
        // 截断后的前缀也应是合法 UTF-8 字符的整数倍
        let prefix = &truncated[..truncated.len() - TRUNCATED_MARKER.len()];
        assert!(prefix.chars().all(|c| c == '世'));
    }

    #[test]
    fn prepare_storage_migrates_legacy_v1_fields_before_serialization() {
        let mut update = AcpUpdate::ToolCallV1 {
            id: "t1".into(),
            name: None,
            title: "Set title".into(),
            kind: "mcp".into(),
            status: "completed".into(),
            content: None,
            input: vec![],
            legacy_raw_input: Some(serde_json::json!({
                "session_id": "internal",
                "title": "Readable title"
            })),
            legacy_raw_output: Some(serde_json::json!({
                "session_id": "internal",
                "old_title": "Old title",
                "new_title": "Readable title"
            })),
            output: vec![],
            locations: vec![],
            timestamp: None,
        };
        prepare_update_for_storage(&mut update);

        let json = serde_json::to_value(update).unwrap();
        assert!(json.get("raw_input").is_none());
        assert!(json.get("raw_output").is_none());
        assert_eq!(json["input"][0]["label"], "Title");
        assert!(json["output"][0]["content"]["text"]
            .as_str()
            .unwrap()
            .contains("Readable title"));
    }

    #[test]
    fn prepare_storage_truncates_structured_v1_output() {
        let mut update = AcpUpdate::ToolCallUpdateV1 {
            id: "t1".into(),
            name: None,
            title: None,
            kind: None,
            status: Some("completed".into()),
            output: Some(vec![ToolCallContentData::Content {
                content: ContentBlockData::Text {
                    text: "世".repeat(MAX_TOOL_CONTENT_BYTES),
                },
            }]),
            display_content: None,
            locations: None,
            input: None,
            legacy_raw_input: None,
            legacy_raw_output: None,
            legacy_content: None,
        };
        prepare_update_for_storage(&mut update);

        let AcpUpdate::ToolCallUpdateV1 {
            output: Some(output),
            ..
        } = update
        else {
            panic!("expected structured v1 output");
        };
        let ToolCallContentData::Content {
            content: ContentBlockData::Text { text },
        } = &output[0]
        else {
            panic!("expected text output");
        };
        assert!(text.len() <= MAX_TOOL_CONTENT_BYTES);
        assert!(text.ends_with(TRUNCATED_MARKER));
    }

    #[test]
    fn terminal_history_persists_only_the_bounded_final_snapshot() {
        let live = AcpUpdate::TerminalOutputUpdate {
            terminal_id: "terminal-1".into(),
            output: "live".into(),
            truncated: false,
            exit_status: None,
        };
        assert!(!should_persist(&live));

        let mut completed = AcpUpdate::TerminalOutputUpdate {
            terminal_id: "terminal-1".into(),
            output: "世".repeat(MAX_TOOL_CONTENT_BYTES),
            truncated: false,
            exit_status: Some(crate::acp::TerminalExitStatusData {
                exit_code: Some(0),
                signal: None,
            }),
        };
        assert!(should_persist(&completed));
        prepare_update_for_storage(&mut completed);

        let AcpUpdate::TerminalOutputUpdate {
            output, truncated, ..
        } = completed
        else {
            unreachable!();
        };
        assert!(output.len() <= MAX_TOOL_CONTENT_BYTES);
        assert!(truncated);
        assert!(output.chars().all(|character| character == '世'));
    }

    /// locations 合并：同 (path,line) 去重，不同的累加并保持插入顺序。
    #[test]
    fn test_compact_merges_tool_locations() {
        let events = vec![
            AcpUpdate::ToolCall {
                id: "t1".into(),
                title: "edit".into(),
                locations: vec![("a.rs".into(), Some(1))],
                timestamp: None,
                raw_input: None,
            },
            AcpUpdate::ToolCallUpdate {
                id: "t1".into(),
                status: "".into(),
                content: None,
                locations: vec![("a.rs".into(), Some(1)), ("b.rs".into(), Some(2))],
                raw_input: None,
            },
            AcpUpdate::ToolCallUpdate {
                id: "t1".into(),
                status: "completed".into(),
                content: None,
                locations: vec![("b.rs".into(), Some(2)), ("c.rs".into(), None)],
                raw_input: None,
            },
            AcpUpdate::Complete {
                usage: None,
                start_ts: None,
                end_ts: None,
                stop_reason: "end".into(),
                cost: None,
            },
        ];
        let result = compact_events(events);
        let locs_from_update = match &result[1] {
            AcpUpdate::ToolCallUpdate { locations, .. } => locations.clone(),
            _ => panic!("expected ToolCallUpdate second"),
        };
        assert_eq!(
            locs_from_update,
            vec![
                ("a.rs".into(), Some(1)),
                ("b.rs".into(), Some(2)),
                ("c.rs".into(), None),
            ],
            "ToolCallUpdate flush should accumulate deduped locations in insertion order"
        );
    }
}
