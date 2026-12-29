//! Reading `<grove-meta>` envelopes out of a user message, for surfaces that
//! show it as plain text. The web chat has its own reader (`utils/groveMeta`).

use serde_json::Value;

const OPEN: &str = "<grove-meta>";
const CLOSE: &str = "</grove-meta>";

/// A file, folder, project, Task or Sketch the user mentioned. Unlike other
/// envelopes it stands for words of the message, which `system-prompt` holds.
const MENTION_FILE: &str = "mention_file";

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
}

fn kind(envelope: &Value) -> &str {
    // Buddy messages sent before the v1 envelope carry `kind` instead.
    text(envelope, "type")
        .or_else(|| text(envelope, "kind"))
        .unwrap_or_default()
}

/// Replace each envelope with what `read` makes of it; `None` leaves it as it
/// is. A malformed envelope stays as typed so user text never disappears.
fn replace(raw: &str, read: impl Fn(&Value) -> Option<String>) -> String {
    let mut out = String::new();
    let mut rest = raw;
    while let Some(start) = rest.find(OPEN) {
        let after = &rest[start + OPEN.len()..];
        let Some(end) = after.find(CLOSE) else { break };
        let Ok(envelope) = serde_json::from_str::<Value>(after[..end].trim()) else {
            out.push_str(&rest[..start + OPEN.len()]);
            rest = after;
            continue;
        };
        let stop = start + OPEN.len() + end + CLOSE.len();
        out.push_str(&rest[..start]);
        match read(&envelope) {
            Some(text) => out.push_str(&text),
            None => out.push_str(&rest[start..stop]),
        }
        rest = &rest[stop..];
    }
    out.push_str(rest);
    out
}

fn label(envelope: &Value) -> String {
    let data = &envelope["data"];
    if let Some(name) = ["name", "title", "label", "path", "agent", "sender_name"]
        .iter()
        .find_map(|key| text(data, key))
    {
        return name.to_string();
    }
    let kind = kind(envelope);
    let kind = match kind.strip_prefix("plugin:") {
        Some(rest) => rest.split_once('/').map_or(rest, |(_, name)| name),
        None => kind,
    };
    kind.replace(['_', '-'], " ")
}

/// Put mentioned files back as the words they stand for: `Name(path)` or the path.
pub fn expand_file_mentions(raw: &str) -> String {
    replace(raw, |envelope| {
        (kind(envelope) == MENTION_FILE).then(|| {
            text(envelope, "system-prompt")
                .unwrap_or_default()
                .to_string()
        })
    })
}

/// The words of a message for a title: file mentions by name, no other envelope.
pub fn title_text(raw: &str) -> String {
    replace(raw, |envelope| {
        Some(if kind(envelope) == MENTION_FILE {
            label(envelope)
        } else {
            String::new()
        })
    })
}

/// Any text for a list or a banner: file mentions by name and no other
/// envelope, not even part of one that was cut. Words about the tag stay.
pub fn plain(raw: &str) -> String {
    if !raw.contains("grove-meta") {
        return raw.to_string();
    }
    let text = title_text(raw);
    let mut out = String::new();
    let mut rest = text.as_str();
    while let Some(end) = rest.find(CLOSE) {
        let before = &rest[..end];
        // An envelope that lost its start ends as its JSON does.
        if !before.trim_end().ends_with('}') {
            out.push_str(before);
        }
        rest = &rest[end + CLOSE.len()..];
    }
    out.push_str(rest);
    // One that lost its end.
    if let Some(start) = out.rfind(OPEN) {
        if out[start + OPEN.len()..].trim_start().starts_with('{') {
            out.truncate(start);
        }
    }
    out.replace(OPEN, "").trim().to_string()
}

/// A title an Agent reports. Some take the first prompt as it is, or its first
/// characters, envelopes included: `None` when nothing else is left of it.
pub fn agent_title(raw: &str) -> Option<String> {
    if !raw.contains("<grove-meta") {
        return Some(raw.to_string());
    }
    let text = title_text(raw);
    // An envelope the Agent cut short has no end to find.
    let text = text.split("<grove-meta").next().unwrap_or_default();
    let title = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!title.is_empty()).then_some(title)
}

/// The conversation a Buddy group's wake-up delivers, without the words around
/// it that are for the Agent. `None` for any other message.
fn group_conversation(raw: &str) -> Option<&str> {
    const HISTORY: &str = "<group-history-";
    let envelope = raw.strip_prefix(OPEN)?.split_once(CLOSE)?.0;
    let envelope = serde_json::from_str::<Value>(envelope).ok()?;
    if kind(&envelope) != "group_message" {
        return None;
    }
    let said = raw.split_once(HISTORY).and_then(|(_, rest)| {
        let (nonce, rest) = rest.split_once(">\n")?;
        Some(rest.split_once(&format!("\n</group-history-{nonce}>"))?.0)
    });
    Some(said.unwrap_or_default())
}

/// A message as a person reads it in a terminal: mentions as short chips,
/// comments in words, and nothing written only for the Agent.
pub fn readable(raw: &str) -> String {
    replace(group_conversation(raw).unwrap_or(raw), |envelope| {
        let data = &envelope["data"];
        let chip = |verb: &str| Some(format!("⟨{verb}{}⟩", label(envelope)));
        let comment = |body: &str| {
            let name = text(data, "fileName")
                .or_else(|| text(data, "filePath").and_then(|path| path.rsplit('/').next()));
            let body = text(data, body).unwrap_or_default();
            Some(match name {
                Some(name) => format!("⟨{name}⟩ {body}").trim_end().to_string(),
                None => format!("⟨{}⟩ {body}", label(envelope))
                    .trim_end()
                    .to_string(),
            })
        };
        match kind(envelope) {
            // Mentioned Buddies are already named in the text.
            "grove_session_init" | "buddy_mentions" => Some(String::new()),
            _ if sender_of(envelope).is_some() => Some(String::new()),
            "mention_spawn" => chip("Spawn "),
            "mention_send" => chip("Send To "),
            "mention_reply" => chip("Reply To "),
            "mention_chat_history" => chip("Share History "),
            "preview_comment" => comment("comment"),
            "review_comment" => comment("content"),
            _ => chip(""),
        }
    })
    .trim()
    .to_string()
}

fn named(name: Option<&str>, kind: &str) -> String {
    name.map_or_else(|| kind.to_string(), |name| format!("{name} · {kind}"))
}

fn sender_of(envelope: &Value) -> Option<String> {
    let data = &envelope["data"];
    let name = text(data, "name");
    Some(match kind(envelope) {
        "agent_inject_send" => named(name, "Session"),
        "agent_inject_reply" => named(name, "Reply"),
        "user_remind" => named(name, "Reminder"),
        "buddy_message" => named(name.or_else(|| text(envelope, "name")), "Buddy"),
        "group_message" => named(name, "Buddy Group"),
        "mcp_message" => named(text(data, "app"), "MCP"),
        "plugin_inject" => named(text(data, "plugin_name"), "Plugin"),
        _ => return None,
    })
}

/// Who sent a user message, as "Name · Kind"; `None` when the user did. The
/// `sender` id itself is never shown. `sender_name` is Grove's name for it.
pub fn sender_label(raw: &str, sender: Option<&str>, sender_name: Option<&str>) -> Option<String> {
    let mut rest = raw;
    while let Some(start) = rest.find(OPEN) {
        let after = &rest[start + OPEN.len()..];
        let Some(end) = after.find(CLOSE) else { break };
        let envelope = serde_json::from_str::<Value>(after[..end].trim()).unwrap_or_default();
        match sender_of(&envelope) {
            // The older envelope has no name; the id's may be known.
            Some(found) if found.contains(" · ") || sender_name.is_none() => return Some(found),
            _ => rest = &after[end + CLOSE.len()..],
        }
    }
    let sender = sender.filter(|sender| !sender.is_empty() && *sender != "user")?;
    let kind = match sender.split(':').next().unwrap_or_default() {
        "agent" => "Session",
        "user" => "Reminder",
        "buddy" => "Buddy",
        "group" => "Buddy Group",
        "mcp" => "MCP",
        "automation" => "Automation",
        "plugin" => "Plugin",
        "connect" => "IM Connect",
        _ => "Unknown Sender",
    };
    Some(named(sender_name, kind))
}

/// Whether the message is one another Session sent and waits on an answer to:
/// its envelope comes first, or right after the Session's own instructions.
pub fn is_session_message(raw: &str) -> bool {
    let mut rest = raw;
    while let Some((envelope, after)) = rest
        .trim_start()
        .strip_prefix(OPEN)
        .and_then(|rest| rest.split_once(CLOSE))
    {
        let envelope = serde_json::from_str::<Value>(envelope).unwrap_or_default();
        match kind(&envelope) {
            "agent_inject_send" => return true,
            "grove_session_init" => rest = after,
            _ => return false,
        }
    }
    false
}

/// Grove's name for a `sender` id whose message doesn't carry one.
pub fn sender_name(sender: &str) -> Option<String> {
    let (scheme, id) = sender.split_once(':')?;
    match scheme {
        "automation" => crate::storage::automations::name_of_run(id).ok().flatten(),
        "buddy" => crate::buddy::get(id)
            .ok()
            .map(|buddy| crate::buddy::tools::buddy_name(&buddy)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tag(kind: &str, data: Value) -> String {
        format!(
            "{OPEN}{}{CLOSE}",
            json!({"v": 1, "type": kind, "data": data, "system-prompt": "for the agent"})
        )
    }

    fn file(path: &str, label: &str) -> String {
        format!(
            "{OPEN}{}{CLOSE}",
            json!({"v": 1, "type": "mention_file", "data": {"path": path, "label": label}, "system-prompt": format!("{label}({path})")})
        )
    }

    #[test]
    fn mentions_read_as_chips_and_agent_text_never_shows() {
        assert_eq!(
            readable(&format!(
                "{}\n\nhello",
                tag("grove_session_init", json!({}))
            )),
            "hello"
        );
        assert_eq!(
            readable(&format!("see {}", file("src/a.rs", "a.rs"))),
            "see ⟨a.rs⟩"
        );
        assert_eq!(
            readable(&tag("mention_chat_history", json!({"name": "Old chat"}))),
            "⟨Share History Old chat⟩"
        );
        assert_eq!(
            readable(&format!(
                "{}\nhi",
                tag("mcp_message", json!({"app": "Raycast"}))
            )),
            "hi"
        );
        assert_eq!(
            readable(&tag(
                "review_comment",
                json!({"filePath": "src/a.rs", "content": "rename"})
            )),
            "⟨a.rs⟩ rename"
        );
        let group = tag("group_message", json!({"name": "Launch"}));
        assert_eq!(
            readable(&format!("{group}\nNew in the group:\n<group-history-a1>\n[User] hi\n</group-history-a1>\nReply only if needed.")),
            "[User] hi"
        );
        assert_eq!(readable(&format!("{group}\nNothing new was said.")), "");
        assert_eq!(readable(&tag("later_type", json!({}))), "⟨later type⟩");
        let malformed = "<grove-meta>not json</grove-meta>";
        assert_eq!(readable(malformed), malformed);
    }

    #[test]
    fn file_mentions_stay_in_plain_text_and_titles() {
        let text = format!(
            "{}{} fix",
            tag("mention_send", json!({"name": "B"})),
            file("src/a.rs", "a.rs")
        );
        assert!(expand_file_mentions(&text).ends_with("a.rs(src/a.rs) fix"));
        assert!(expand_file_mentions(&text).contains("mention_send"));
        assert_eq!(title_text(&text), "a.rs fix");
    }

    #[test]
    fn an_agents_title_never_holds_an_envelope() {
        assert_eq!(agent_title("Fix  it").as_deref(), Some("Fix  it"));
        let prompt = format!(
            "look at {} and {}",
            file("src/a.rs", "a.rs"),
            file("b", "b")
        );
        let cut: String = prompt.chars().take(prompt.len() - 20).collect();
        assert_eq!(
            agent_title(&format!("{cut}…")).as_deref(),
            Some("look at a.rs and")
        );
        assert_eq!(
            agent_title("<grove-meta>{\"v\":1,\"type\":\"grove_s…"),
            None
        );
    }

    #[test]
    fn senders_have_a_name_and_a_kind_but_never_an_id() {
        let reply = tag("agent_inject_reply", json!({"name": "Backend"}));
        assert_eq!(
            sender_label(&reply, Some("agent:chat-1"), None).as_deref(),
            Some("Backend · Reply")
        );
        assert_eq!(
            sender_label("go", Some("automation:arun-1"), Some("Nightly")).as_deref(),
            Some("Nightly · Automation")
        );
        assert_eq!(
            sender_label("go", Some("automation:arun-1"), None).as_deref(),
            Some("Automation")
        );
        let legacy = r#"<grove-meta>{"kind":"buddy_message","buddy_id":"b"}</grove-meta> hi"#;
        assert_eq!(
            sender_label(legacy, Some("buddy:b"), Some("Jack")).as_deref(),
            Some("Jack · Buddy")
        );
        assert_eq!(
            sender_label("x", Some("whatever-1"), None).as_deref(),
            Some("Unknown Sender")
        );
        assert_eq!(sender_label("hi", None, None), None);
    }

    #[test]
    fn plain_text_has_no_part_of_an_envelope() {
        assert_eq!(plain("All tests pass"), "All tests pass");
        assert_eq!(
            plain("<grove-meta>{\"v\":1,\"type\":\"grove_session\"}</grove-meta>\n\nFixed it"),
            "Fixed it"
        );
        assert_eq!(
            plain("instructions>\"}</grove-meta> please ask"),
            "please ask"
        );
        assert_eq!(plain("Sent <grove-meta>{\"v\":1,\"ty…"), "Sent");
        assert_eq!(
            plain("The <grove-meta> tag closes with </grove-meta> now"),
            "The  tag closes with  now"
        );
    }
}
