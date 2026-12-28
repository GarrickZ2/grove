//! ACP Chat 历史持久化（JSONL 格式，实时 append）
//!
//! 每个 chat 的历史存储在：
//! `~/.grove/projects/{project}/tasks/{task_id}/chats/{chat_id}/history.jsonl`
//!
//! 每条可持久化事件在 emit 时直接 append 到磁盘，避免 agent 中途断开丢失数据。
//! - `Busy`、`Error`、`SessionEnded`、`SessionReady`、`AvailableCommands`、`QueueUpdate` 不持久化

use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};

use crate::acp::{AcpUpdate, ContentBlockData, ToolCallContentData};

/// 单个 `ToolCallUpdate.content` 写入/读取时的最大字节数。超过的部分硬截断。
const MAX_TOOL_CONTENT_BYTES: usize = 32 * 1024;

/// `load_history` 最多保留这么多字节的最新内容，避免超大 history.jsonl 把内存打爆。
const MAX_HISTORY_READ_BYTES: u64 = 50 * 1024 * 1024;

/// One lock per history file. Appends hold it shared; a rewrite that reads
/// the file and replaces it holds it alone, so no event appended in between
/// is lost with the old file. Other Chats are never held up.
static HISTORY_LOCKS: std::sync::LazyLock<
    std::sync::Mutex<
        std::collections::HashMap<std::path::PathBuf, std::sync::Arc<std::sync::RwLock<()>>>,
    >,
> = std::sync::LazyLock::new(Default::default);

fn history_lock(path: &Path) -> std::sync::Arc<std::sync::RwLock<()>> {
    HISTORY_LOCKS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(path.to_path_buf())
        .or_default()
        .clone()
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
/// 两个事件挤同一行的情况（历史上 `writeln!` 会拆成 json+`\n` 两次
/// write，两次之间会被别的线程插入）。
pub fn append_event(project: &str, task_id: &str, chat_id: &str, event: &AcpUpdate) {
    let path = history_file_path(project, task_id, chat_id);
    append_event_to_path(&path, event);
}

pub fn append_event_to_path(path: &Path, event: &AcpUpdate) {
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
                return;
            }
        }
    }
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let lock = history_lock(path);
    let _appending = lock.read().unwrap_or_else(|e| e.into_inner());
    match fs::OpenOptions::new().create(true).append(true).open(path) {
        Ok(mut f) => {
            append_json_line(&mut f, event);
        }
        Err(e) => {
            eprintln!("[chat_history] Failed to open {}: {}", path.display(), e);
        }
    }
}

/// 原子 append 一条 JSONL 事件：先把 `json + \n` 拼成单个 buffer，再一次
/// `write_all` 落盘。`O_APPEND` 保证单次 write 原子写到文件尾部，并发 append
/// 不会让两条 JSON 撞在同一行。
fn append_json_line(f: &mut fs::File, event: &AcpUpdate) {
    let mut owned = event.clone();
    prepare_update_for_storage(&mut owned);
    if let Ok(mut json) = serde_json::to_string(&owned) {
        json.push('\n');
        let _ = f.write_all(json.as_bytes());
    }
}

/// 从磁盘加载 chat 历史。
///
/// 为了防止超大 history.jsonl 把内存打爆，只保留最新的
/// `MAX_HISTORY_READ_BYTES` 字节（按整行计，重复的终端快照不占额度）。
///
/// 另外对每条事件的 `ToolCallUpdate.content` 做兜底截断，保护历史文件里
/// 已经写入的超大 content（在截断逻辑上线前生成的）。
pub fn load_history(project: &str, task_id: &str, chat_id: &str) -> Vec<AcpUpdate> {
    let path = history_file_path(project, task_id, chat_id);
    load_history_from_path(&path, Some(MAX_HISTORY_READ_BYTES))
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
fn v2_terminal_snapshot_id(line: &str) -> Option<String> {
    #[derive(serde::Deserialize)]
    struct Snapshot {
        terminal_id: String,
    }
    if !line.starts_with(V2_TERMINAL_LINE_PREFIX) {
        return None;
    }
    let snapshot: Snapshot = serde_json::from_str(line).ok()?;
    Some(snapshot.terminal_id)
}

/// Read history lines, keeping the newest `max_read_bytes` of them.
///
/// v2 terminal snapshots are cumulative, so only each terminal's last one is
/// kept. Older versions stored one on every tool update; those copies must not
/// count against the limit or they push the conversation out of it. The last
/// one also keeps its place: replay applies a snapshot to tool rows that already
/// exist, and that is the copy that reaches them all.
fn read_history_lines(path: &Path, max_read_bytes: Option<u64>) -> Vec<String> {
    let Ok(file) = fs::File::open(path) else {
        return Vec::new();
    };
    let mut lines: Vec<Option<String>> = Vec::new();
    let mut oldest = 0;
    let mut retained_bytes = 0u64;
    let mut snapshots: HashMap<String, usize> = HashMap::new();
    for line in std::io::BufReader::new(file).lines() {
        let Ok(line) = line else { continue };
        if line.trim().is_empty() {
            continue;
        }
        if let Some(terminal_id) = v2_terminal_snapshot_id(&line) {
            if let Some(index) = snapshots.insert(terminal_id, lines.len()) {
                if let Some(older) = lines[index].take() {
                    retained_bytes -= older.len() as u64;
                }
            }
        }
        retained_bytes += line.len() as u64;
        lines.push(Some(line));
        if let Some(max_read_bytes) = max_read_bytes {
            while retained_bytes > max_read_bytes {
                if let Some(evicted) = lines[oldest].take() {
                    retained_bytes -= evicted.len() as u64;
                }
                oldest += 1;
            }
        }
    }
    lines.into_iter().flatten().collect()
}

fn load_history_from_path(path: &Path, max_read_bytes: Option<u64>) -> Vec<AcpUpdate> {
    let mut history = Vec::new();

    for line in read_history_lines(path, max_read_bytes) {
        // 容错：旧版本存在并发 append 竞态，可能把多个 JSON 对象写到同一行
        // （`{a}{b}` 这种），用 StreamDeserializer 把一行里所有能解出的对象都拿到。
        let stream = serde_json::Deserializer::from_str(&line).into_iter::<AcpUpdate>();
        let mut parsed_any = false;
        let mut last_err: Option<serde_json::Error> = None;
        for item in stream {
            match item {
                Ok(mut update) => {
                    prepare_update_for_storage(&mut update);
                    history.push(update);
                    parsed_any = true;
                }
                Err(e) => {
                    last_err = Some(e);
                    break;
                }
            }
        }
        if !parsed_any {
            if let Some(e) = last_err {
                eprintln!("[chat_history] Failed to parse line: {} — {}", line, e);
            }
        }
    }

    history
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
    // An append like any other: a rewind or compaction rewriting the file
    // must not drop it.
    let lock = history_lock(&path);
    let _appending = lock.read().unwrap_or_else(|e| e.into_inner());
    let file = fs::OpenOptions::new().create(true).append(true).open(&path);
    match file {
        Ok(mut f) => {
            for (id, locations) in unresolved_tools {
                append_json_line(
                    &mut f,
                    &AcpUpdate::ToolCallUpdate {
                        id,
                        status: "cancelled".to_string(),
                        content: None,
                        locations,
                        raw_input: None,
                    },
                );
            }
            for _ in 0..unresolved_terminals {
                append_json_line(&mut f, &AcpUpdate::TerminalComplete { exit_code: Some(1) });
            }
        }
        Err(e) => {
            eprintln!(
                "[chat_history] Failed to append cancelled replay events to {}: {}",
                path.display(),
                e
            );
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
) -> Option<(Vec<AcpUpdate>, Option<String>)> {
    let path = history_file_path(project, task_id, chat_id);
    cut_for_fork(load_history_from_path(&path, None), session_id, cursor_id)
}

fn cut_for_fork(
    mut events: Vec<AcpUpdate>,
    own_session: Option<&str>,
    cursor_id: Option<&str>,
) -> Option<(Vec<AcpUpdate>, Option<String>)> {
    let mut source = None;
    if let Some(cursor) = cursor_id {
        let cut = fork_position(&events, cursor, CursorUse::Fork)?;
        source = events.iter().find_map(|event| match event {
            AcpUpdate::ForkPoint {
                cursor_id,
                session_id,
                ..
            } if cursor_id == cursor => session_id.clone(),
            _ => None,
        });
        events.truncate(cut);
        // The message the cursor lay before is gone: from here on the cursor
        // is where the last inherited turn ends.
        let kept = events.iter().any(
            |event| matches!(event, AcpUpdate::ForkPoint { cursor_id, .. } if cursor_id == cursor),
        );
        if !kept {
            events.push(AcpUpdate::ForkPoint {
                cursor_id: cursor.to_owned(),
                available: true,
                rewind: false,
                end: true,
                session_id: source.clone(),
            });
        }
    }
    events.retain_mut(|event| match event {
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
    Some((events, source))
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
    let _rewriting = lock.write().unwrap_or_else(|e| e.into_inner());
    let mut events = load_history_from_path(path, None);
    let Some(cut) = fork_position(&events, cursor_id, CursorUse::Rewound) else {
        return false;
    };
    events.truncate(cut);
    replace_history_file(path, &events);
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
fn fork_position(events: &[AcpUpdate], cursor: &str, purpose: CursorUse) -> Option<usize> {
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
        } = event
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
        let next = events[point..].iter().position(continues_conversation);
        return Some(next.map_or(events.len(), |next| point + next));
    }
    let user = events[..point]
        .iter()
        .rposition(|event| user_message_id(event).is_some())?;
    // One message can span several events: the prompt as Grove sent it, the
    // Agent's report of it, and one event per replayed content block.
    let (id, agent_id) = user_message_id(&events[user])?;
    let client = id.or_else(|| {
        events.iter().find_map(|event| match event {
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
            user_message_id(event).is_some_and(|(other_client, other_agent)| {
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
}

/// Turn 结束后 compact history.jsonl：合并碎片化的 chunk 事件
pub fn compact_history(project: &str, task_id: &str, chat_id: &str) {
    // Compaction rewrites the source file, so it must never use the bounded
    // tail reader intended for UI replay. Doing so permanently discarded the
    // oldest events once history.jsonl exceeded MAX_HISTORY_READ_BYTES.
    let conn = super::database::connection();
    if super::buddies::ensure_session_writable_on(&conn, chat_id).is_err() {
        return;
    }
    drop(conn);
    let path = history_file_path(project, task_id, chat_id);
    let lock = history_lock(&path);
    let _rewriting = lock.write().unwrap_or_else(|e| e.into_inner());
    let events = load_history_from_path(&path, None);
    if events.is_empty() {
        return;
    }

    let compacted = compact_events(events);
    replace_history_file(&path, &compacted);
}

/// 原子性重写 history.jsonl
pub fn write_history(project: &str, task_id: &str, chat_id: &str, events: &[AcpUpdate]) {
    let conn = super::database::connection();
    if super::buddies::ensure_session_writable_on(&conn, chat_id).is_err() {
        return;
    }
    drop(conn);

    let path = history_file_path(project, task_id, chat_id);
    let lock = history_lock(&path);
    let _rewriting = lock.write().unwrap_or_else(|e| e.into_inner());
    replace_history_file(&path, events);
}

/// Replace the history file at `path` with `events` in one step. The caller
/// holds the file's `history_lock` alone.
fn replace_history_file(path: &Path, events: &[AcpUpdate]) {
    let tmp = path.with_extension("jsonl.tmp");

    if let Some(parent) = tmp.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let file = match fs::File::create(&tmp) {
        Ok(f) => f,
        Err(e) => {
            eprintln!("[chat_history] compact: failed to create tmp: {}", e);
            return;
        }
    };

    let mut writer = std::io::BufWriter::new(file);
    for event in events {
        let mut owned = event.clone();
        prepare_update_for_storage(&mut owned);
        if let Ok(json) = serde_json::to_string(&owned) {
            let _ = writeln!(writer, "{}", json);
        }
    }
    drop(writer);

    // 原子替换；L8: rename 跨设备失败时退化为 copy + remove。
    if let Err(e) = fs::rename(&tmp, path) {
        match fs::copy(&tmp, path) {
            Ok(_) => {
                let _ = fs::remove_file(&tmp);
            }
            Err(copy_err) => {
                eprintln!(
                    "[chat_history] compact: rename failed ({}) and copy fallback failed ({})",
                    e, copy_err
                );
                let _ = fs::remove_file(&tmp);
            }
        }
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
pub fn compact_events(events: Vec<AcpUpdate>) -> Vec<AcpUpdate> {
    let mut result: Vec<AcpUpdate> = Vec::new();
    let mut msg_buf = String::new();
    let mut msg_id: Option<String> = None;
    let mut thought_buf = String::new();
    let mut thought_id: Option<String> = None;
    let mut terminal_buf = String::new();
    // tool_call 合并：按 id 跟踪，保持插入顺序
    let mut tool_order: Vec<String> = Vec::new();
    let mut tool_map: std::collections::HashMap<String, ToolCompactState> =
        std::collections::HashMap::new();

    /// Flush accumulated message chunks
    fn flush_messages(buf: &mut String, id: &mut Option<String>, result: &mut Vec<AcpUpdate>) {
        if !buf.is_empty() || id.is_some() {
            result.push(AcpUpdate::MessageChunk {
                text: std::mem::take(buf),
                message_id: id.take(),
            });
        }
    }

    /// Flush accumulated thought chunks
    fn flush_thoughts(buf: &mut String, id: &mut Option<String>, result: &mut Vec<AcpUpdate>) {
        if !buf.is_empty() || id.is_some() {
            result.push(AcpUpdate::ThoughtChunk {
                text: std::mem::take(buf),
                message_id: id.take(),
            });
        }
    }

    /// Flush accumulated terminal output chunks
    fn flush_terminal(buf: &mut String, result: &mut Vec<AcpUpdate>) {
        if !buf.is_empty() {
            result.push(AcpUpdate::TerminalChunk {
                output: std::mem::take(buf),
            });
        }
    }

    /// Flush accumulated tool states as ToolCall + ToolCallUpdate pairs
    fn flush_tools(
        order: &mut Vec<String>,
        map: &mut std::collections::HashMap<String, ToolCompactState>,
        result: &mut Vec<AcpUpdate>,
    ) {
        for id in order.drain(..) {
            if let Some(state) = map.remove(&id) {
                result.push(AcpUpdate::ToolCall {
                    id: id.clone(),
                    title: state.title,
                    locations: state.locations.clone(),
                    timestamp: state.timestamp,
                    raw_input: state.raw_input.clone(),
                });
                result.push(AcpUpdate::ToolCallUpdate {
                    id,
                    status: state.status,
                    content: state.content,
                    locations: state.locations,
                    raw_input: state.raw_input,
                });
            }
        }
    }

    for event in events {
        match &event {
            AcpUpdate::MessageChunk { text, message_id } => {
                if &msg_id != message_id {
                    flush_messages(&mut msg_buf, &mut msg_id, &mut result);
                }
                msg_id = message_id.clone();
                flush_thoughts(&mut thought_buf, &mut thought_id, &mut result);
                flush_tools(&mut tool_order, &mut tool_map, &mut result);
                flush_terminal(&mut terminal_buf, &mut result);
                msg_buf.push_str(text);
            }
            AcpUpdate::ThoughtChunk { text, message_id } => {
                if &thought_id != message_id {
                    flush_thoughts(&mut thought_buf, &mut thought_id, &mut result);
                }
                thought_id = message_id.clone();
                flush_messages(&mut msg_buf, &mut msg_id, &mut result);
                flush_tools(&mut tool_order, &mut tool_map, &mut result);
                flush_terminal(&mut terminal_buf, &mut result);
                thought_buf.push_str(text);
            }
            AcpUpdate::TerminalChunk { output } => {
                flush_messages(&mut msg_buf, &mut msg_id, &mut result);
                flush_thoughts(&mut thought_buf, &mut thought_id, &mut result);
                flush_tools(&mut tool_order, &mut tool_map, &mut result);
                terminal_buf.push_str(output);
            }
            AcpUpdate::ToolCall {
                id,
                title,
                locations,
                timestamp,
                raw_input,
            } => {
                flush_messages(&mut msg_buf, &mut msg_id, &mut result);
                flush_thoughts(&mut thought_buf, &mut thought_id, &mut result);
                flush_terminal(&mut terminal_buf, &mut result);
                if let Some(state) = tool_map.get_mut(id) {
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
                    tool_order.push(id.clone());
                    tool_map.insert(
                        id.clone(),
                        ToolCompactState {
                            title: title.clone(),
                            status: String::new(),
                            content: None,
                            locations: locations.clone(),
                            timestamp: *timestamp,
                            raw_input: raw_input.clone(),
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
                if let Some(state) = tool_map.get_mut(id) {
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
                } else {
                    // Orphan ToolCallUpdate（没有对应的 ToolCall），直接保留
                    flush_messages(&mut msg_buf, &mut msg_id, &mut result);
                    flush_thoughts(&mut thought_buf, &mut thought_id, &mut result);
                    flush_tools(&mut tool_order, &mut tool_map, &mut result);
                    flush_terminal(&mut terminal_buf, &mut result);
                    result.push(event);
                }
            }
            _ => {
                // 其他事件：flush 所有 buffer，原样保留
                flush_messages(&mut msg_buf, &mut msg_id, &mut result);
                flush_thoughts(&mut thought_buf, &mut thought_id, &mut result);
                flush_tools(&mut tool_order, &mut tool_map, &mut result);
                flush_terminal(&mut terminal_buf, &mut result);
                result.push(event);
            }
        }
    }

    // Flush 尾部
    flush_messages(&mut msg_buf, &mut msg_id, &mut result);
    flush_thoughts(&mut thought_buf, &mut thought_id, &mut result);
    flush_tools(&mut tool_order, &mut tool_map, &mut result);
    flush_terminal(&mut terminal_buf, &mut result);

    result
}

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
            matches!(&load_history_from_path(&path, None)[0], AcpUpdate::V2TerminalOutputUpdate { command: Some(command), cwd: Some(cwd), .. } if command == "ls" && cwd == "/tmp")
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

        let events = load_history_from_path(&path, None);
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

        let events = load_history_from_path(&path, Some(4 * 1024));
        assert_eq!(events.len(), 2);
        assert!(matches!(
            &events[0],
            AcpUpdate::UserMessage { text, .. } if text == "first prompt"
        ));
    }

    fn history(values: serde_json::Value) -> Vec<AcpUpdate> {
        serde_json::from_value(values).unwrap()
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
        let fork = |cursor| cut_for_fork(events(), Some("source"), cursor);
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
        let (mut fork, session) = cut_for_fork(source, Some("source"), Some("c3")).unwrap();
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
            |cursor| cut_for_fork(fork.clone(), Some("fork"), Some(cursor)).expect("a fork point");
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
        assert_eq!(load_history_from_path(&path, None).len(), 2);
        // An append waits for a rewrite in progress instead of writing to the
        // file it is about to replace.
        let lock = history_lock(&path);
        let rewriting = lock.write().unwrap();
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
        assert_eq!(load_history_from_path(&path, None).len(), 2);
        drop(rewriting);
        appending.join().unwrap();
        let kept = load_history_from_path(&path, None);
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
            let (cut, _) = cut_for_fork(events, Some("s"), Some("c")).unwrap();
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
        let events = load_history_from_path(&path, None);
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
        let restored = load_history_from_path(&path, None);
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
        let restored = compact_events(load_history_from_path(&path, None));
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
    fn full_history_reader_keeps_events_before_the_bounded_tail() {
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

        let tail = load_history_from_path(&path, Some(128));
        assert!(!tail.iter().any(|event| matches!(
            event,
            AcpUpdate::UserMessage { text, .. } if text == "first prompt"
        )));

        let full = load_history_from_path(&path, None);
        assert!(matches!(
            full.first(),
            Some(AcpUpdate::UserMessage { text, .. }) if text == "first prompt"
        ));
        assert!(matches!(full.last(), Some(AcpUpdate::Complete { .. })));
    }

    #[test]
    fn compact_preserves_v1_tool_replacement_events() {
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
        assert_eq!(compacted.len(), 2);
        assert_eq!(
            serde_json::to_value(&compacted[0]).unwrap()["name"],
            "read_file"
        );
        assert_eq!(
            serde_json::to_value(&compacted[1]).unwrap()["name"],
            "read_many_files"
        );
        let restored: Vec<AcpUpdate> =
            serde_json::from_value(serde_json::to_value(&compacted).unwrap()).unwrap();
        assert_eq!(
            serde_json::to_value(&restored[1]).unwrap()["name"],
            "read_many_files"
        );
        assert!(matches!(
            &compacted[1],
            AcpUpdate::ToolCallUpdateV1 {
                status: Some(status),
                output: Some(content),
                locations: Some(locations),
                ..
            } if status == "completed" && content.is_empty() && locations.is_empty()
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
