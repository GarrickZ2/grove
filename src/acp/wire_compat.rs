//! The `usage` that Agents still send on the prompt response (v1) and the idle
//! update (v2). ACP schema 1.26 replaced it with `token_usage` updates and the
//! SDK drops it, so it moves into `_meta` first. Delete this once the Agents
//! send `token_usage`.
use super::{acp, TurnUsage};
use serde_json::{json, Value};

const USAGE: &str = "grove/usage";

fn set_meta(object: &mut Value, key: &str, value: Value) {
    if !object["_meta"].is_object() {
        object["_meta"] = json!({});
    }
    object["_meta"][key] = value;
}

fn move_usage(object: &mut Value) {
    let usage = object.as_object_mut().and_then(|o| o.remove("usage"));
    if let Some(usage) = usage.filter(Value::is_object) {
        set_meta(object, USAGE, usage);
    }
}

/// Rewrites one message; false when it is fine as it is.
fn adapt(message: &mut Value) -> bool {
    if message.pointer("/result/stopReason").is_some() {
        move_usage(&mut message["result"]);
        return true;
    }
    let Some(update) = message.pointer_mut("/params/update") else {
        return false;
    };
    match update["sessionUpdate"].as_str() {
        Some("state_update") if update["state"] == "idle" => move_usage(update),
        _ => return false,
    }
    true
}

pub(super) fn adapt_reader(
    reader: Box<dyn futures::AsyncRead + Send + Unpin>,
) -> Box<dyn futures::AsyncRead + Send + Unpin> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
    use tokio_util::compat::{FuturesAsyncReadCompatExt, TokioAsyncReadCompatExt};
    let (output, mut input) = tokio::io::duplex(64 * 1024);
    tokio::spawn(async move {
        let mut reader = tokio::io::BufReader::new(reader.compat());
        let mut line = Vec::new();
        loop {
            line.clear();
            match reader.read_until(b'\n', &mut line).await {
                Ok(0) | Err(_) => break,
                _ => {}
            }
            // Most messages have none and pass through unparsed.
            let candidate = std::str::from_utf8(&line).is_ok_and(|text| text.contains("\"usage\""));
            if candidate {
                if let Ok(mut value) = serde_json::from_slice::<Value>(&line) {
                    if adapt(&mut value) {
                        line = value.to_string().into_bytes();
                        line.push(b'\n');
                    }
                }
            }
            if input.write_all(&line).await.is_err() {
                break;
            }
        }
    });
    Box::new(output.compat())
}

/// The turn's token counts from an Agent that does not send `token_usage`.
/// Its `inputTokens` leaves cached input out, like Grove's own counts.
pub(super) fn legacy_usage(meta: Option<&acp::Meta>) -> Option<TurnUsage> {
    let usage = meta?.get(USAGE)?;
    let count = |key: &str| usage.get(key).and_then(Value::as_u64);
    Some(TurnUsage {
        input_tokens: count("inputTokens")?,
        output_tokens: count("outputTokens")?,
        total_tokens: count("totalTokens")?,
        cached_read_tokens: count("cachedReadTokens"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn update(value: Value) -> Value {
        json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":value}})
    }

    #[test]
    fn a_prompt_response_keeps_its_usage() {
        let mut message = json!({"jsonrpc":"2.0","id":1,"result":{"stopReason":"end_turn",
            "usage":{"inputTokens":2,"outputTokens":3,"cachedReadTokens":10,"totalTokens":15}}});
        assert!(adapt(&mut message));
        let response: acp::PromptResponse =
            serde_json::from_value(message["result"].clone()).unwrap();
        let usage = legacy_usage(response.meta.as_ref()).unwrap();
        assert_eq!((usage.input_tokens, usage.total_tokens), (2, 15));
        assert_eq!(usage.cached_read_tokens, Some(10));
    }

    #[test]
    fn the_new_usage_updates_are_left_alone() {
        for value in [
            json!({"sessionUpdate":"token_usage","usage":{"totalTokens":5}}),
            json!({"sessionUpdate":"usage_update","used":1,"size":2}),
        ] {
            let mut message = update(value);
            let before = message.clone();
            assert!(!adapt(&mut message));
            assert_eq!(message, before);
        }
    }

    const PYTHON: &str = if cfg!(windows) {
        "python"
    } else {
        "/usr/bin/python3"
    };

    /// A v1 Agent as released today: `usage` on the prompt response.
    /// Its second turn reports `token_usage` as well, for itself and a child.
    const AGENT: &str = r#"
import json, sys
def send(msg): print(json.dumps(dict(msg, jsonrpc='2.0')), flush=True)
def update(value, session='s'): send({'method':'session/update','params':{'sessionId':session,'update':value}})
turn = 0
for line in sys.stdin:
    req = json.loads(line); method = req.get('method'); ident = req.get('id')
    if ident is None or method is None: continue
    result = {}
    if method == 'initialize':
        assert 'rewind' not in req['params']['clientCapabilities']['session']
        assert req['params']['clientCapabilities']['session']['tokenUsage'] == {}
        result = {'protocolVersion':1,'agentInfo':{'name':'fixture','version':'1'},'authMethods':[],'agentCapabilities':{}}
    elif method == 'session/new':
        result = {'sessionId':'s'}
    elif method == 'session/prompt':
        turn += 1
        if turn == 2:
            update({'sessionUpdate':'subagent_update','sessionId':'child','title':'child','state':{'state':'running'}})
            update({'sessionUpdate':'token_usage','model':'m','usage':{'totalTokens':100,'inputTokens':90,'outputTokens':10,'cachedReadTokens':60,'cachedWriteTokens':20}})
            update({'sessionUpdate':'token_usage','usage':{'totalTokens':7,'inputTokens':5,'outputTokens':2}}, 'child')
        update({'sessionUpdate':'agent_message_chunk','messageId':'a%d' % turn,'content':{'type':'text','text':'hi'}})
        result = {'stopReason':'end_turn','usage':{'inputTokens':2,'outputTokens':3,'cachedReadTokens':10,'totalTokens':15}}
    send({'id':ident,'result':result})
"#;

    #[tokio::test]
    async fn a_released_v1_agent_still_reports_tokens() {
        use crate::acp::{AcpStartConfig, AcpUpdate, McpServerPolicy};
        let _lock = crate::storage::database::test_lock().lock().await;
        let dir = tempfile::tempdir().unwrap();
        crate::storage::set_grove_dir_override(Some(dir.path().to_path_buf()));
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                crate::storage::set_grove_dir_override(None);
            }
        }
        let _reset = Reset;
        let script = dir.path().join("agent.py");
        std::fs::write(&script, AGENT).unwrap();
        let name = "wire-compat-fixture";
        crate::storage::installed_agents::patch_or_create(name, None, None, None, None).unwrap();
        crate::storage::installed_agents::set_acp_protocol_version(name, 1).unwrap();
        let key = format!("wire-compat-{}", uuid::Uuid::new_v4());
        crate::storage::tasks::add_chat_session(
            &key,
            "task",
            crate::storage::tasks::ChatSession {
                id: "chat".into(),
                title: "chat".into(),
                agent: name.into(),
                acp_session_id: None,
                created_at: chrono::Utc::now(),
                duty: None,
            },
        )
        .unwrap();
        let config = AcpStartConfig {
            agent_command: PYTHON.into(),
            agent_name: name.into(),
            agent_args: vec![script.to_string_lossy().into_owned()],
            working_dir: dir.path().into(),
            env_vars: std::collections::HashMap::from([("GROVE_AGENT_ID".into(), name.into())]),
            project_key: key.clone(),
            task_id: "task".into(),
            chat_id: Some("chat".into()),
            artifact_dir: None,
            additional_mcp_servers: Vec::new(),
            mcp_server_policy: McpServerPolicy::ExplicitOnly,
            agent_type: "local".into(),
            remote_url: None,
            remote_auth: None,
            suppress_initial_connecting: false,
            import_session: false,
            persona_injection: None,
        };
        let (handle, mut events) =
            crate::acp::get_or_start_session(format!("{key}:task:chat"), config)
                .await
                .unwrap();
        let mut turns = Vec::new();
        tokio::time::timeout(std::time::Duration::from_secs(20), async {
            loop {
                match events.recv().await.unwrap() {
                    AcpUpdate::SessionReady { .. } => {
                        let prompt = "one".to_string();
                        handle
                            .send_tracked_prompt(prompt, vec![], None, false, None)
                            .await
                            .unwrap();
                    }
                    AcpUpdate::Complete { usage, .. } => turns.push(usage.unwrap()),
                    AcpUpdate::PromptCompleted { .. } if turns.len() == 1 => {
                        let prompt = "two".to_string();
                        handle
                            .send_tracked_prompt(prompt, vec![], None, false, None)
                            .await
                            .unwrap();
                    }
                    AcpUpdate::PromptCompleted { .. } => break,
                    AcpUpdate::Error { message } => panic!("{message}"),
                    _ => {}
                }
            }
        })
        .await
        .unwrap();
        handle.request_shutdown();
        let counts = |turn: &TurnUsage| {
            (
                turn.input_tokens,
                turn.cached_read_tokens,
                turn.output_tokens,
                turn.total_tokens,
            )
        };
        assert_eq!(counts(&turns[0]), (2, Some(10), 3, 15));
        // `token_usage` wins over the old field: 90 - 60 - 20 + 5 fresh input.
        assert_eq!(counts(&turns[1]), (15, Some(60), 12, 107));
        assert_eq!(
            crate::storage::token_usage::total_tokens(0, i64::MAX).unwrap(),
            122
        );
    }
}
