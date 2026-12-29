//! What a notification says, in words: the tool and its arguments of a
//! permission request, and an Agent's reply without its Markdown.
//!
//! For the banner, the bell and the lists of what waits on the user (the tray,
//! Blitz, the Dashboard), and for the heading and details of an MCP call
//! in the chat. Whoever decides on a request elsewhere (Feishu, a Buddy, Grove
//! MCP) gets the full description.

use serde_json::{Map, Value};

use crate::radio::PermissionSummary;

/// Of a reply, for the inbox; a banner shows less.
pub(super) const REPLY_CHARS: usize = 300;
const DETAIL_CHARS: usize = 240;
const VALUE_CHARS: usize = 80;
/// Of what the chat shows of a call; a file's worth of arguments is no help.
const CARD_CHARS: usize = 4000;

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

/// A permission request in a few words: `git push`, `Read notes.md` with
/// `/work/notes.md`, `app_create (grove_agent)` with `name: Trips`.
pub(super) fn permission(
    title: &str,
    name: Option<&str>,
    input: Option<&Value>,
) -> PermissionSummary {
    summary(title, name, input, app_name)
}

fn summary(
    title: &str,
    name: Option<&str>,
    input: Option<&Value>,
    name_of: impl Fn(&str) -> Option<String>,
) -> PermissionSummary {
    let title = one_line(title);
    let (what, detail) = match mcp_request(&title, input) {
        Some((server, tool, arguments)) => {
            let (label, rest) = labelled(server, tool, arguments, name_of);
            (label, rest.as_ref().and_then(arguments_in_words))
        }
        None => {
            let name = name.map(one_line).unwrap_or_default();
            let what = if title.is_empty() { name } else { title };
            (what, input.and_then(input_in_words))
        }
    };
    let short = |text: &str| super::truncate_for_row(text, DETAIL_CHARS);
    // Commands are often their own title.
    let detail = detail.filter(|detail| !what.contains(detail.as_str()));
    match detail {
        Some(detail) if what.is_empty() || detail.starts_with(&what) => PermissionSummary {
            title: short(&detail),
            detail: None,
        },
        Some(detail) => PermissionSummary {
            title: short(&what),
            detail: Some(short(&detail)),
        },
        None if what.is_empty() => PermissionSummary {
            title: "An action needs your approval".to_owned(),
            detail: None,
        },
        None => PermissionSummary {
            title: short(&what),
            detail: None,
        },
    }
}

/// An MCP call as the chat's card shows it: which tool, and everything it is
/// given, a line each. None for any other request.
pub(super) fn mcp_card(title: &str, input: Option<&Value>) -> Option<(String, Option<String>)> {
    let (server, tool, arguments) = mcp_request(title.trim(), input)?;
    let (label, arguments) = labelled(server, tool, arguments, app_name);
    let lines = arguments.map(|value| argument_lines(&value));
    let detail = lines
        .filter(|text| !text.is_empty())
        .map(|text| super::truncate_for_row(&text, CARD_CHARS));
    Some((label, detail))
}

/// The server, tool and arguments of an MCP call, however the Agent says it.
fn mcp_request<'a>(
    title: &'a str,
    input: Option<&'a Value>,
) -> Option<(&'a str, &'a str, Option<&'a Value>)> {
    input.and_then(mcp_call).or_else(|| {
        let (server, tool) = title.strip_prefix("mcp__")?.split_once("__")?;
        Some((server, tool, input))
    })
}

fn app_name(id: &str) -> Option<String> {
    crate::apps::store::get(id)
        .ok()
        .flatten()
        .map(|app| app.name)
}

/// What an MCP call is called, and the arguments that does not say.
fn labelled(
    server: &str,
    tool: &str,
    arguments: Option<&Value>,
    name_of: impl Fn(&str) -> Option<String>,
) -> (String, Option<Value>) {
    match app_call(server, tool, arguments, name_of) {
        Some((label, rest)) => (label, Some(rest)),
        None => (tool_label(server, tool), arguments.cloned()),
    }
}

/// A call on a Grove App by the App's name instead of its id, with what the
/// label does not say.
fn app_call(
    server: &str,
    tool: &str,
    arguments: Option<&Value>,
    name_of: impl Fn(&str) -> Option<String>,
) -> Option<(String, Value)> {
    if !server.starts_with("grove") || !crate::apps::tools::is_tool(tool) {
        return None;
    }
    let mut rest = arguments?.as_object()?.clone();
    let name = name_of(rest.get("app")?.as_str()?)?;
    rest.remove("app");
    let mut label = format!("{tool} · {}", one_line(&name));
    for key in ["function", "op"] {
        if let Some(Value::String(what)) = rest.get(key) {
            label = format!("{label} · {}", one_line(what));
            rest.remove(key);
        }
    }
    // A function's own arguments are all that is left to say.
    let rest = match rest.get("args") {
        Some(args) if rest.len() == 1 => args.clone(),
        _ => Value::Object(rest),
    };
    Some((label, rest))
}

fn argument_lines(arguments: &Value) -> String {
    match arguments {
        Value::Null => String::new(),
        Value::Object(fields) => fields
            .iter()
            .filter(|(_, value)| !value.is_null())
            .map(|(key, value)| match value {
                Value::String(text) => format!("{key}: {text}"),
                value => format!("{key}: {value}"),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Value::String(text) => text.clone(),
        value => value.to_string(),
    }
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
        summary(title, name, Some(&input), |_| None).to_string()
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
    fn a_card_shows_all_of_an_mcp_call() {
        let wrapped = json!({"ServerName": "docs", "ToolName": "write", "Arguments": {"path": "a.md", "tags": ["x"], "none": null}});
        assert_eq!(
            mcp_card("MCP Tool write", Some(&wrapped)),
            Some((
                "write (docs)".into(),
                Some("path: a.md\ntags: [\"x\"]".into())
            ))
        );
        assert_eq!(
            mcp_card("mcp__grove__read_notes", None),
            Some(("read_notes (grove)".into(), None))
        );
        assert_eq!(
            mcp_card("git push", Some(&json!({"command": "git push"}))),
            None
        );
    }

    #[test]
    fn a_summary_names_the_app_too() {
        let name_of = |id: &str| (id == "5b88").then(|| "Desk".to_owned());
        let wrapped = |tool: &str, arguments: Value| {
            let input =
                json!({"ServerName": "grove_agent", "ToolName": tool, "Arguments": arguments});
            summary(
                &format!("MCP Tool {tool}"),
                Some("call_mcp_tool"),
                Some(&input),
                name_of,
            )
        };
        let status = wrapped("app_status", json!({"app": "5b88"}));
        assert_eq!(
            (status.title.as_str(), status.detail),
            ("app_status · Desk", None)
        );
        let run = wrapped(
            "app_run",
            json!({"app": "5b88", "function": "load", "args": {"name": "trades"}}),
        );
        assert_eq!(run.title, "app_run · Desk · load");
        assert_eq!(run.detail.as_deref(), Some("name: trades"));
        let named = summary(
            "mcp__grove__app_status",
            None,
            Some(&json!({"app": "5b88"})),
            name_of,
        );
        assert_eq!(named.to_string(), "app_status · Desk");
    }

    #[test]
    fn a_call_on_an_app_names_the_app() {
        let named = |arguments: Value, tool: &str, server: &str| {
            app_call(server, tool, Some(&arguments), |id| {
                (id == "5b88").then(|| "Desk".to_owned())
            })
        };
        assert_eq!(
            named(
                json!({"app": "5b88", "function": "load", "args": {"name": "trades"}}),
                "app_run",
                "grove_agent"
            ),
            Some(("app_run · Desk · load".into(), json!({"name": "trades"})))
        );
        assert_eq!(
            named(
                json!({"app": "5b88", "op": "remove", "table": "trades", "id": 3}),
                "app_data",
                "grove_agent"
            ),
            Some((
                "app_data · Desk · remove".into(),
                json!({"table": "trades", "id": 3})
            ))
        );
        // Not an app there is, or not Grove's tool: said as it came.
        assert_eq!(named(json!({"app": "x"}), "app_run", "grove_agent"), None);
        assert_eq!(named(json!({"app": "5b88"}), "app_run", "other"), None);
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
            permission("mcp__grove__read_notes", None, None).to_string(),
            "read_notes (grove)"
        );
        assert_eq!(permission("", Some("Write"), None).to_string(), "Write");
        assert_eq!(
            permission("", None, None).to_string(),
            "An action needs your approval"
        );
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
