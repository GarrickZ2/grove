//! One line of a chat's history: an event, numbered.
//!
//! `seq` only grows and is shared by a chat's main history and the files of its
//! Subagents, so it orders them against each other and stays valid when finished
//! events are folded together. `last` is the number of the newest event folded in.

use std::borrow::{Borrow, Cow};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::Path;

use agent_client_protocol::schema::MaybeUndefined;
use base64::Engine;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::acp::{AcpUpdate, ContentBlockData, ToolCallContentData};

#[derive(Debug, Clone)]
pub struct Record {
    pub seq: u64,
    pub last: u64,
    pub event: AcpUpdate,
}

impl Borrow<AcpUpdate> for Record {
    fn borrow(&self) -> &AcpUpdate {
        &self.event
    }
}

impl Record {
    pub fn new(seq: u64, event: AcpUpdate) -> Self {
        Self {
            seq,
            last: seq,
            event,
        }
    }

    /// The line this record is stored as, newline included.
    pub(super) fn to_line(&self) -> Option<String> {
        let json = serde_json::to_string(&self.event).ok()?;
        let fields = json.strip_prefix('{')?;
        Some(if self.last == self.seq {
            format!("{{\"seq\":{},{fields}\n", self.seq)
        } else {
            format!("{{\"seq\":{},\"last\":{},{fields}\n", self.seq, self.last)
        })
    }
}

/// The numbers in front of a stored line, and the event's own JSON. Lines
/// written before events were numbered have none.
pub(super) fn split_line(line: &str) -> (Option<(u64, u64)>, Cow<'_, str>) {
    fn number(text: &str) -> Option<(u64, &str)> {
        let end = text.find(|c: char| !c.is_ascii_digit())?;
        Some((text[..end].parse().ok()?, &text[end..]))
    }
    let numbered = || {
        let (seq, rest) = number(line.strip_prefix("{\"seq\":")?)?;
        let (last, rest) = match rest.strip_prefix(",\"last\":") {
            Some(rest) => number(rest)?,
            None => (seq, rest),
        };
        Some((seq, last, rest.strip_prefix(',')?))
    };
    match numbered() {
        Some((seq, last, fields)) => (Some((seq, last)), Cow::Owned(format!("{{{fields}"))),
        None => (None, Cow::Borrowed(line)),
    }
}

// ─── Images ─────────────────────────────────────────────────────────────────

const IMAGE_TYPES: [(&str, &str); 9] = [
    ("image/png", "png"),
    ("image/jpeg", "jpg"),
    ("image/jpg", "jpg"),
    ("image/gif", "gif"),
    ("image/webp", "webp"),
    ("image/svg+xml", "svg"),
    ("image/avif", "avif"),
    ("image/heic", "heic"),
    ("image/bmp", "bmp"),
];

/// The MIME type of a stored image; `None` when `name` is not one Grove gives.
pub fn stored_image_type(name: &str) -> Option<&'static str> {
    let (hash, extension) = name.split_once('.')?;
    if hash.len() != 32 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    IMAGE_TYPES
        .iter()
        .find(|(_, known)| *known == extension)
        .map(|(mime, _)| *mime)
}

/// The file name of the stored image that `uri` points at.
pub fn stored_image_name(uri: &str) -> Option<&str> {
    let name = uri.strip_prefix("file://")?.rsplit('/').next()?;
    stored_image_type(name).map(|_| name)
}

type OnImage<'a> = dyn FnMut(&mut String, &str, &mut Option<String>) + 'a;

/// Visit the data, MIME type and URI of every image in `event`.
fn each_image(event: &mut AcpUpdate, visit: &mut OnImage) {
    fn block(block: &mut ContentBlockData, visit: &mut OnImage) {
        if let ContentBlockData::Image {
            data,
            mime_type,
            uri,
            ..
        } = block
        {
            visit(data, mime_type, uri);
        }
    }
    fn output(items: &mut [ToolCallContentData], visit: &mut OnImage) {
        for item in items {
            if let ToolCallContentData::Content { content } = item {
                block(content, visit);
            }
        }
    }
    fn protocol<T: serde::Serialize + serde::de::DeserializeOwned>(
        update: &mut T,
        visit: &mut OnImage,
    ) {
        fn walk(value: &mut Value, visit: &mut OnImage, changed: &mut bool) {
            match value {
                Value::Object(object) => {
                    let mime = object
                        .get("mimeType")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    let is_image = object.get("type").and_then(Value::as_str) == Some("image");
                    if let (true, Some(mime), Some(data)) = (
                        is_image,
                        mime,
                        object
                            .get("data")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                    ) {
                        let uri = object.get("uri").and_then(Value::as_str).map(str::to_owned);
                        let (mut new_data, mut new_uri) = (data.clone(), uri.clone());
                        visit(&mut new_data, &mime, &mut new_uri);
                        if new_data != data || new_uri != uri {
                            *changed = true;
                            object.insert("data".into(), new_data.into());
                            object.insert("uri".into(), new_uri.into());
                        }
                        return;
                    }
                    for child in object.values_mut() {
                        walk(child, visit, changed);
                    }
                }
                Value::Array(items) => {
                    for child in items {
                        walk(child, visit, changed);
                    }
                }
                _ => {}
            }
        }
        if !serde_json::to_string(update).is_ok_and(|json| json.contains("\"type\":\"image\"")) {
            return;
        }
        let Ok(mut value) = serde_json::to_value(&*update) else {
            return;
        };
        let mut changed = false;
        walk(&mut value, visit, &mut changed);
        if changed {
            if let Ok(updated) = serde_json::from_value(value) {
                *update = updated;
            }
        }
    }
    match event {
        AcpUpdate::SubagentEvent { event, .. } => each_image(event, visit),
        AcpUpdate::UserMessage { attachments, .. } => {
            for attachment in attachments {
                block(attachment, visit);
            }
        }
        AcpUpdate::MessageContentChunk { content, .. }
        | AcpUpdate::CompactionSummaryChunk { content, .. } => block(content, visit),
        AcpUpdate::SessionMessage {
            content: MaybeUndefined::Value(blocks),
            ..
        } => {
            for item in blocks {
                block(item, visit);
            }
        }
        AcpUpdate::ToolCallV1 { output: items, .. } => output(items, visit),
        AcpUpdate::ToolCallUpdateV1 {
            output: Some(items),
            ..
        } => output(items, visit),
        AcpUpdate::V2MessageUpdate { update } | AcpUpdate::V2ToolUpdate { update } => {
            protocol(update, visit)
        }
        _ => {}
    }
}

/// Move the images embedded in `event` to files in `dir`; the event keeps their
/// path. An image that can't be stored stays in the event.
pub(super) fn store_images(event: &mut AcpUpdate, dir: &Path) {
    each_image(event, &mut |data, mime, uri| {
        if let Some(stored) = store_image(data, mime, dir) {
            data.clear();
            *uri = Some(stored);
        }
    });
}

pub(super) fn has_embedded_image(event: &AcpUpdate) -> bool {
    // Only these events can carry one; the rest need no copy to look at.
    if !matches!(
        event,
        AcpUpdate::SubagentEvent { .. }
            | AcpUpdate::UserMessage { .. }
            | AcpUpdate::MessageContentChunk { .. }
            | AcpUpdate::CompactionSummaryChunk { .. }
            | AcpUpdate::SessionMessage { .. }
            | AcpUpdate::ToolCallV1 { .. }
            | AcpUpdate::ToolCallUpdateV1 { .. }
            | AcpUpdate::V2MessageUpdate { .. }
            | AcpUpdate::V2ToolUpdate { .. }
    ) || !serde_json::to_string(event).is_ok_and(|json| json.contains("\"type\":\"image\""))
    {
        return false;
    }
    let mut found = false;
    each_image(&mut event.clone(), &mut |data, mime, _| {
        found |= IMAGE_TYPES.iter().any(|(known, _)| *known == mime) && decode(data).is_some();
    });
    found
}

fn decode(data: &str) -> Option<Vec<u8>> {
    if data.is_empty() {
        return None;
    }
    base64::engine::general_purpose::STANDARD.decode(data).ok()
}

fn store_image(data: &str, mime: &str, dir: &Path) -> Option<String> {
    let (_, extension) = IMAGE_TYPES.iter().find(|(known, _)| *known == mime)?;
    let bytes = decode(data)?;
    // Named by content: the same picture sent twice is one file.
    let hash = format!("{:x}", Sha256::digest(&bytes));
    let path = dir.join(format!("{}.{extension}", &hash[..32]));
    if fs::metadata(&path).map_or(true, |file| file.len() != bytes.len() as u64) {
        fs::create_dir_all(dir).ok()?;
        let mut file = tempfile::NamedTempFile::new_in(dir).ok()?;
        file.write_all(&bytes).ok()?;
        file.as_file().sync_all().ok()?;
        file.persist(&path).ok()?;
    }
    Some(url::Url::from_file_path(&path).ok()?.to_string())
}

/// Copy the stored images of `event` from one chat's `from` to another's `to`,
/// and point the event at the copies.
pub(super) fn copy_images(event: &mut AcpUpdate, from: &Path, to: &Path) {
    each_image(event, &mut |data, _, uri| {
        let Some(name) = uri.as_deref().and_then(stored_image_name) else {
            return;
        };
        if !data.is_empty() || fs::create_dir_all(to).is_err() {
            return;
        }
        let copy = to.join(name);
        if copy.exists() || fs::copy(from.join(name), &copy).is_ok() {
            if let Ok(url) = url::Url::from_file_path(&copy) {
                *uri = Some(url.to_string());
            }
        }
    });
}

// ─── Tool calls ─────────────────────────────────────────────────────────────

fn is_finished(status: &str) -> bool {
    matches!(status, "completed" | "failed" | "error" | "cancelled")
}

fn v2_field<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// The tool call an event belongs to, and whether it can start one.
fn tool_of(event: &AcpUpdate) -> Option<(String, bool)> {
    match event {
        AcpUpdate::ToolCallV1 { id, .. } => Some((format!("v1:{id}"), true)),
        AcpUpdate::ToolCallUpdateV1 { id, .. } | AcpUpdate::ToolCallUpdate { id, .. } => {
            Some((format!("v1:{id}"), false))
        }
        AcpUpdate::V2ToolUpdate { update } => {
            let value = serde_json::to_value(update).ok()?;
            let id = value.get("toolCallId")?.as_str()?;
            let starts = v2_field(&value, "sessionUpdate") == "tool_call_update";
            Some((format!("v2:{id}"), starts))
        }
        _ => None,
    }
}

fn tool_finished(event: &AcpUpdate) -> bool {
    match event {
        AcpUpdate::ToolCallV1 { status, .. } => is_finished(status),
        AcpUpdate::V2ToolUpdate { update } => {
            serde_json::to_value(update).is_ok_and(|value| is_finished(v2_field(&value, "status")))
        }
        _ => false,
    }
}

/// A terminal named again without its output still shows what it had.
fn keep_terminal_output(new: &mut [ToolCallContentData], old: &[ToolCallContentData]) {
    for item in new {
        let ToolCallContentData::Terminal {
            terminal_id,
            output: output @ None,
            truncated,
            exit_status,
        } = item
        else {
            continue;
        };
        let before = old.iter().find_map(|item| match item {
            ToolCallContentData::Terminal {
                terminal_id: id,
                output: Some(output),
                truncated,
                exit_status,
            } if id == terminal_id => Some((output, truncated, exit_status)),
            _ => None,
        });
        if let Some((old_output, old_truncated, old_exit)) = before {
            *output = Some(old_output.clone());
            *truncated |= *old_truncated;
            if exit_status.is_none() {
                *exit_status = old_exit.clone();
            }
        }
    }
}

/// Apply a later event of the same tool call to `tool`, as the timeline does.
/// `false` when it has to stay an event of its own.
fn fold_tool(tool: &mut AcpUpdate, event: &AcpUpdate) -> bool {
    if let (AcpUpdate::V2ToolUpdate { update: tool }, AcpUpdate::V2ToolUpdate { update }) =
        (&mut *tool, event)
    {
        let merged = (|| {
            let mut state = serde_json::to_value(&*tool).ok()?;
            let update = serde_json::to_value(update).ok()?;
            merge_v2_tool(state.as_object_mut()?, update.as_object()?)?;
            serde_json::from_value(state).ok()
        })();
        return match merged {
            Some(merged) => {
                *tool = merged;
                true
            }
            None => false,
        };
    }
    let AcpUpdate::ToolCallV1 {
        name,
        title,
        kind,
        status,
        content,
        input,
        output,
        locations,
        ..
    } = tool
    else {
        return false;
    };
    match event {
        AcpUpdate::ToolCallV1 {
            name: new_name,
            title: new_title,
            kind: new_kind,
            status: new_status,
            content: new_content,
            input: new_input,
            output: new_output,
            locations: new_locations,
            ..
        } => {
            if new_name.is_some() {
                *name = new_name.clone();
            }
            *title = new_title.clone();
            *kind = new_kind.clone();
            if !new_status.is_empty() {
                *status = new_status.clone();
            }
            *content = new_content.clone();
            *input = new_input.clone();
            let mut next = new_output.clone();
            keep_terminal_output(&mut next, output);
            *output = next;
            *locations = new_locations.clone();
        }
        AcpUpdate::ToolCallUpdateV1 {
            name: new_name,
            title: new_title,
            kind: new_kind,
            status: new_status,
            output: new_output,
            display_content,
            locations: new_locations,
            input: new_input,
            ..
        } => {
            if new_name.is_some() {
                *name = new_name.clone();
            }
            if let Some(new) = new_title {
                *title = new.clone();
            }
            if let Some(new) = new_kind {
                *kind = new.clone();
            }
            if let Some(new) = new_status.as_ref().filter(|status| !status.is_empty()) {
                *status = new.clone();
            }
            if let Some(new) = new_output {
                let mut next = new.clone();
                keep_terminal_output(&mut next, output);
                *output = next;
                *content = display_content.clone();
            }
            if let Some(new) = new_locations {
                *locations = new.clone();
            }
            if let Some(new) = new_input {
                *input = new.clone();
            }
        }
        // How Grove closes a call that its Agent never finished.
        AcpUpdate::ToolCallUpdate {
            status: new_status,
            content: None,
            raw_input: None,
            locations: new_locations,
            ..
        } => {
            if !new_status.is_empty() {
                *status = new_status.clone();
            }
            for location in new_locations {
                if !locations.contains(location) {
                    locations.push(location.clone());
                }
            }
        }
        _ => return false,
    }
    true
}

type Object = serde_json::Map<String, Value>;

fn merge_v2_tool(state: &mut Object, update: &Object) -> Option<()> {
    if update.get("sessionUpdate")?.as_str()? == "tool_call_content_chunk" {
        let chunk = update.get("content")?.clone();
        match state.get_mut("content") {
            Some(Value::Array(items)) => items.push(chunk),
            _ => {
                state.insert("content".into(), Value::Array(vec![chunk]));
            }
        }
        return Some(());
    }
    for (key, value) in update {
        match (key.as_str(), value) {
            ("sessionUpdate" | "toolCallId", _) => {}
            ("_meta", Value::Object(new)) => {
                let meta = state
                    .entry("_meta")
                    .or_insert_with(|| Value::Object(Object::new()));
                if !meta.is_object() {
                    *meta = Value::Object(Object::new());
                }
                let meta = meta.as_object_mut()?;
                for (key, value) in new {
                    if value.is_null() {
                        meta.remove(key);
                    } else {
                        meta.insert(key.clone(), value.clone());
                    }
                }
            }
            _ => {
                state.insert(key.clone(), value.clone());
            }
        }
    }
    Some(())
}

/// Fold the events of every finished tool call into the one that started it.
/// A call still running keeps all of its events: whenever the Agent or Grove
/// stops, what was written so far is there.
pub(super) fn merge_finished_tools(records: Vec<Record>) -> Vec<Record> {
    struct Tool {
        at: usize,
        folded: Option<Record>,
        absorbed: Vec<usize>,
    }
    let mut records: Vec<Option<Record>> = records.into_iter().map(Some).collect();
    let mut tools: HashMap<String, Tool> = HashMap::new();
    for index in 0..records.len() {
        let Some((id, starts)) = records[index]
            .as_ref()
            .and_then(|record| tool_of(&record.event))
        else {
            continue;
        };
        let Some(tool) = tools.get_mut(&id) else {
            if starts {
                let tool = Tool {
                    at: index,
                    folded: None,
                    absorbed: Vec::new(),
                };
                tools.insert(id, tool);
            }
            continue;
        };
        if tool.folded.is_none() {
            tool.folded = records[tool.at].clone();
        }
        let (Some(folded), Some(record)) = (tool.folded.as_mut(), records[index].as_ref()) else {
            continue;
        };
        if !fold_tool(&mut folded.event, &record.event) {
            continue;
        }
        folded.last = folded.last.max(record.last);
        tool.absorbed.push(index);
        if tool_finished(&folded.event) {
            for absorbed in tool.absorbed.drain(..) {
                records[absorbed] = None;
            }
            records[tool.at] = tool.folded.take();
        }
    }
    records.into_iter().flatten().collect()
}
