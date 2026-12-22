//! What a notification says, in words: the tool and its arguments of a
//! permission request, and an Agent's reply without its Markdown.
//!
//! Only for the banner and the bell. Whoever decides on a request elsewhere
//! (the chat, Feishu, a Buddy, Grove MCP) gets the full description.

use serde_json::{Map, Value};

const DETAIL_CHARS: usize = 240;
const VALUE_CHARS: usize = 80;

/// The one field that says what a call does, by its name without case and `_`.
const MAIN_FIELDS: [&str; 9] = [
    "command",
    "commandline",
    "filepath",
    "absolutepath",
    "targetfile",
    "path",
    "url",
    "query",
    "pattern",
];

/// A permission request in one line: `git push`, `Read notes.md · /work/notes.md`,
/// `app_create (grove_agent) · name: Trips`.
pub(super) fn permission(title: &str, name: Option<&str>, input: Option<&Value>) -> String {
    let title = one_line(title);
    let call = input.and_then(mcp_call);
    let (what, detail) = match call {
        Some((server, tool, arguments)) => (
            tool_label(server, tool),
            arguments.and_then(arguments_in_words),
        ),
        None => {
            let name = name.map(one_line).unwrap_or_default();
            let what = if title.is_empty() { name } else { title };
            let what = match what.strip_prefix("mcp__").and_then(|t| t.split_once("__")) {
                Some((server, tool)) => tool_label(server, tool),
                None => what,
            };
            (what, input.and_then(input_in_words))
        }
    };
    let detail = detail.unwrap_or_default();
    // Commands are often their own title.
    if detail.is_empty() || what.contains(&detail) {
        if what.is_empty() {
            return "An action needs your approval".to_owned();
        }
        return super::truncate_for_row(&what, DETAIL_CHARS);
    }
    let detail = super::truncate_for_row(&detail, DETAIL_CHARS);
    if what.is_empty() || detail.starts_with(&what) {
        return detail;
    }
    format!("{what} · {detail}")
}

fn tool_label(server: &str, tool: &str) -> String {
    if server.is_empty() {
        tool.to_owned()
    } else {
        format!("{tool} ({server})")
    }
}

/// An MCP call some Agents (Antigravity) wrap in a tool of their own.
fn mcp_call(input: &Value) -> Option<(&str, &str, Option<&Value>)> {
    let tool = input.get("ToolName")?.as_str()?;
    let server = input.get("ServerName")?.as_str()?;
    Some((server, tool, input.get("Arguments")))
}

fn input_in_words(input: &Value) -> Option<String> {
    if let Value::Object(fields) = input {
        let main = MAIN_FIELDS.iter().find_map(|wanted| {
            fields
                .iter()
                .find(|(key, _)| key.replace('_', "").eq_ignore_ascii_case(wanted))
                .and_then(|(_, value)| main_value(value))
        });
        if main.is_some() {
            return main;
        }
    }
    arguments_in_words(input)
}

/// Text, or a command given as its words.
fn main_value(value: &Value) -> Option<String> {
    let text = match value {
        Value::String(text) => one_line(text),
        Value::Array(words) => {
            let words: Option<Vec<&str>> = words.iter().map(Value::as_str).collect();
            one_line(&words?.join(" "))
        }
        _ => return None,
    };
    (!text.is_empty()).then_some(text)
}

fn arguments_in_words(arguments: &Value) -> Option<String> {
    match arguments {
        Value::Object(fields) => {
            let mut parts = fields_in_words(fields);
            // A long text would push the short ones, like a name, out of sight.
            parts.sort_by_key(|part| part.chars().count());
            (!parts.is_empty()).then(|| parts.join(", "))
        }
        Value::Null => None,
        value => value_in_words(value),
    }
}

fn fields_in_words(fields: &Map<String, Value>) -> Vec<String> {
    fields
        .iter()
        .filter_map(|(key, value)| Some(format!("{key}: {}", value_in_words(value)?)))
        .collect()
}

fn value_in_words(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::String(text) => {
            let text = one_line(text);
            (!text.is_empty()).then(|| super::truncate_for_row(&text, VALUE_CHARS))
        }
        Value::Bool(_) | Value::Number(_) => Some(value.to_string()),
        Value::Array(items) => match items.len() {
            0 => None,
            1 => Some("1 item".to_owned()),
            count => Some(format!("{count} items")),
        },
        Value::Object(fields) => match fields.len() {
            0 => None,
            1 => Some("1 field".to_owned()),
            count => Some(format!("{count} fields")),
        },
    }
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The start of a reply as plain text on one line, at most `limit` characters.
pub(super) fn reply(markdown: &str, limit: usize) -> String {
    let mut words = String::new();
    let mut in_code = false;
    for line in markdown.lines() {
        // Links and marks go, so read further than what will be kept.
        if words.chars().count() > limit {
            break;
        }
        let line = line.trim();
        if line.starts_with("```") || line.starts_with("~~~") {
            in_code = !in_code;
            continue;
        }
        let line = if in_code {
            line.to_owned()
        } else {
            plain_line(line)
        };
        if !line.is_empty() {
            words.push_str(&line);
            words.push(' ');
        }
    }
    super::truncate_chars(&words, limit)
}

fn plain_line(line: &str) -> String {
    // A rule, or the line under a table's header.
    if !line.is_empty() && line.chars().all(|c| "-*_=|: ".contains(c)) {
        return String::new();
    }
    let mut line = line;
    while let Some(rest) = line.strip_prefix('>') {
        line = rest.trim_start();
    }
    let heading = line.trim_start_matches('#');
    if heading.len() < line.len() && heading.starts_with(' ') {
        line = heading.trim_start();
    }
    for bullet in ["- ", "* ", "+ "] {
        if let Some(rest) = line.strip_prefix(bullet) {
            line = rest.trim_start();
            break;
        }
    }
    let line = if line.starts_with('|') {
        let cells = line.trim_matches('|').split('|').map(str::trim);
        cells
            .filter(|cell| !cell.is_empty())
            .collect::<Vec<_>>()
            .join(", ")
    } else {
        line.to_owned()
    };
    one_line(&link_texts(&line).replace("**", "").replace('`', ""))
}

/// `[text](target)` and `![text](target)` as `text`.
fn link_texts(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some(open) = rest.find('[') {
        let after = &rest[open + 1..];
        let link = after.find("](").and_then(|close| {
            let target = &after[close + 2..];
            let text = &after[..close];
            (!text.contains('[')).then_some(())?;
            target.find(')').map(|end| (text, &target[end + 1..]))
        });
        match link {
            Some((text, next)) => {
                out.push_str(rest[..open].strip_suffix('!').unwrap_or(&rest[..open]));
                out.push_str(text);
                rest = next;
            }
            None => {
                out.push_str(&rest[..=open]);
                rest = after;
            }
        }
    }
    out + rest
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn said(title: &str, name: Option<&str>, input: Value) -> String {
        permission(title, name, Some(&input))
    }

    #[test]
    fn a_wrapped_mcp_call_names_the_tool_and_its_arguments() {
        let call = |tool: &str, arguments: Value| {
            said(
                &format!("MCP Tool {tool}"),
                Some("call_mcp_tool"),
                json!({"Arguments": arguments, "ServerName": "grove_agent", "ToolName": tool}),
            )
        };
        assert_eq!(
            call("app_status", json!({"app": "5b88dfa0f7a3"})),
            "app_status (grove_agent) · app: 5b88dfa0f7a3"
        );
        assert_eq!(call("app_read_me", json!({})), "app_read_me (grove_agent)");
        assert_eq!(
            call(
                "app_create",
                json!({"description": "持仓、估值卡片、订单计划、待审阅", "name": "投资工作台"})
            ),
            "app_create (grove_agent) · name: 投资工作台, description: 持仓、估值卡片、订单计划、待审阅"
        );
    }

    #[test]
    fn a_command_is_said_once() {
        let command = "ls -la && ls resource/ | head";
        for input in [
            json!({"command": command, "description": "List files"}),
            json!({"CommandLine": command, "Cwd": "/work"}),
            json!({"command": ["ls", "-la", "&&", "ls", "resource/", "|", "head"]}),
            json!(command),
        ] {
            assert_eq!(said(command, Some("Bash"), input), command);
        }
        assert_eq!(
            said("Bash", None, json!({"command": "git\n  push"})),
            "Bash · git push"
        );
    }

    #[test]
    fn other_tools_keep_their_title() {
        assert_eq!(
            said(
                "Read notes.md",
                Some("Read"),
                json!({"file_path": "/work/notes.md"})
            ),
            "Read notes.md · /work/notes.md"
        );
        assert_eq!(
            permission("mcp__grove__read_notes", None, None),
            "read_notes (grove)"
        );
        assert_eq!(permission("", Some("Write"), None), "Write");
        assert_eq!(permission("", None, None), "An action needs your approval");
    }

    #[test]
    fn nothing_reads_as_json() {
        let text = said(
            "Update",
            None,
            json!({"items": [1, 2], "one": [{}], "options": {"a": 1}, "none": null, "dry": true, "empty": ""}),
        );
        assert_eq!(
            text,
            "Update · dry: true, one: 1 item, items: 2 items, options: 1 field"
        );
        let long = said("Update", None, json!({"text": "字".repeat(500)}));
        assert_eq!(long.chars().filter(|c| *c == '字').count(), VALUE_CHARS);
    }

    #[test]
    fn a_reply_loses_its_markdown() {
        assert_eq!(
            reply(
                "**可以做到**，而且核心体验会更好（不用再启停 `127.0.0.1:8787` 服务）",
                80
            ),
            "可以做到，而且核心体验会更好（不用再启停 127.0.0.1:8787 服务）"
        );
        assert_eq!(
            reply(
                "## Done\n\n- Fixed [the test](src/a.rs:3)\n> see ![shot](x.png)\n\n---\n| File | Lines |\n|---|---|\n| a_b.rs | 3 |\n```bash\nmake ci\n```",
                200
            ),
            "Done Fixed the test see shot File, Lines a_b.rs, 3 make ci"
        );
        assert_eq!(
            reply("Use a[0] * 2 and #3, snake_case_name", 80),
            "Use a[0] * 2 and #3, snake_case_name"
        );
        assert_eq!(reply("**abcdef**", 3), "abc…");
        assert_eq!(reply("---", 80), "");
    }
}
