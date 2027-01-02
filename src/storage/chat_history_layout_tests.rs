//! The layout of a history on disk: numbers, Subagent files, images, and how
//! older histories get there.

use super::*;
use serde_json::json;

struct Chat {
    _root: tempfile::TempDir,
    path: PathBuf,
}

impl Chat {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("chats/chat/history.jsonl");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        Self { _root: root, path }
    }

    /// A history as older versions wrote it.
    fn old(lines: &[serde_json::Value]) -> Self {
        let chat = Self::new();
        let text: String = lines.iter().map(|line| format!("{line}\n")).collect();
        fs::write(&chat.path, text).unwrap();
        chat
    }

    fn dir(&self) -> &Path {
        self.path.parent().unwrap()
    }

    fn add(&self, value: serde_json::Value) -> u64 {
        append_event_to_path(&self.path, &event(value)).unwrap()
    }

    fn compact(&self) {
        let lock = history_lock(&self.path);
        assert!(rewrite_history(&self.path, &mut hold(&lock), false));
    }

    fn open(&self, rewrite: Rewrite) -> OpenHistory {
        open_history_at(&self.path, rewrite)
    }

    fn files(&self) -> BTreeMap<PathBuf, Vec<u8>> {
        fn walk(dir: &Path, files: &mut BTreeMap<PathBuf, Vec<u8>>) {
            for entry in fs::read_dir(dir).unwrap().flatten() {
                if entry.path().is_dir() {
                    walk(&entry.path(), files);
                } else {
                    files.insert(entry.path(), fs::read(entry.path()).unwrap());
                }
            }
        }
        let mut files = BTreeMap::new();
        walk(self.dir(), &mut files);
        files.retain(|path, _| !path.ends_with(".history.lock"));
        files
    }
}

fn event(value: serde_json::Value) -> AcpUpdate {
    serde_json::from_value(value).unwrap()
}

fn show(records: &[Record]) -> Vec<serde_json::Value> {
    records
        .iter()
        .map(|record| serde_json::to_value(&record.event).unwrap())
        .collect()
}

fn types(records: &[Record]) -> Vec<String> {
    show(records)
        .iter()
        .map(|event| event["type"].as_str().unwrap().to_owned())
        .collect()
}

fn child(id: &str, event: serde_json::Value) -> serde_json::Value {
    json!({"type": "subagent_event", "session_id": id, "event": event})
}

fn started(id: &str) -> serde_json::Value {
    json!({"type": "subagent_update", "session_id": id, "parent_session_id": "main", "title": id})
}

fn user(text: &str) -> serde_json::Value {
    json!({"type": "user_message", "text": text})
}

fn says(text: &str) -> serde_json::Value {
    json!({"type": "message_chunk", "text": text})
}

/// The events of one tool call, in the order an Agent reports them.
fn tool_stages(id: &str) -> [serde_json::Value; 4] {
    [
        json!({"type": "tool_call_v1", "id": id, "title": "Read", "kind": "read", "status": "pending", "content": null, "input": [], "output": [], "locations": []}),
        json!({"type": "tool_call_update_v1", "id": id, "title": "Read a.rs", "input": [{"label": "Path", "value": "a.rs"}], "locations": [["a.rs", 3]]}),
        json!({"type": "tool_call_update_v1", "id": id}),
        json!({"type": "tool_call_update_v1", "id": id, "status": "completed", "output": [{"type": "content", "content": {"type": "text", "text": "contents"}}]}),
    ]
}

const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

fn picture(text: &str) -> serde_json::Value {
    json!({"type": "user_message", "text": text, "attachments": [{"type": "image", "data": PNG, "mime_type": "image/png"}]})
}

#[test]
fn a_tool_call_loses_nothing_at_whatever_stage_it_stops() {
    for stage in 1..=4 {
        let chat = Chat::new();
        chat.add(user("go"));
        for event in &tool_stages("t")[..stage] {
            chat.add(event.clone());
        }
        let written = show(&read_records(&chat.path).0);
        chat.compact();
        let kept = show(&read_records(&chat.path).0);
        if stage < 4 {
            assert_eq!(kept, written, "stage {stage}");
            continue;
        }
        assert_eq!(kept.len(), 2);
        let tool = &kept[1];
        assert_eq!(tool["type"], "tool_call_v1");
        assert_eq!(tool["title"], "Read a.rs");
        assert_eq!(tool["status"], "completed");
        assert_eq!(tool["input"][0]["value"], "a.rs");
        assert_eq!(tool["output"][0]["content"]["text"], "contents");
    }
}

#[test]
fn a_call_that_grove_closed_is_finished_where_it_started() {
    let chat = Chat::new();
    let stages = tool_stages("t");
    chat.add(stages[0].clone());
    chat.add(stages[1].clone());
    chat.add(says("then"));
    chat.add(json!({"type": "tool_call_update", "id": "t", "status": "cancelled", "content": null, "locations": []}));
    chat.compact();
    let records = read_records(&chat.path).0;
    assert_eq!(types(&records), ["tool_call_v1", "message_chunk"]);
    assert_eq!(show(&records)[0]["status"], "cancelled");
    assert_eq!(show(&records)[0]["title"], "Read a.rs");
}

#[test]
fn an_update_of_a_later_turn_joins_the_call_it_belongs_to() {
    let chat = Chat::new();
    let stages = tool_stages("t");
    chat.add(user("one"));
    chat.add(stages[0].clone());
    chat.add(user("two"));
    let end = chat.add(stages[3].clone());
    chat.compact();
    let records = read_records(&chat.path).0;
    assert_eq!(
        types(&records),
        ["user_message", "tool_call_v1", "user_message"]
    );
    assert_eq!(records[1].last, end);
    // Whoever read up to the second message sees that something before changed.
    assert!(records[1].seq < records[2].seq && records[2].last < records[1].last);
}

#[test]
fn v2_tool_updates_join_field_by_field() {
    let update = |fields: serde_json::Value| {
        let mut update = json!({"sessionUpdate": "tool_call_update", "toolCallId": "t"});
        update
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        json!({"type": "v2_tool_update", "update": update})
    };
    let chat = Chat::new();
    chat.add(update(json!({"title": "Run", "status": "in_progress"})));
    chat.add(update(json!({"rawInput": {"command": "ls"}})));
    chat.compact();
    assert_eq!(read_records(&chat.path).0.len(), 2);
    chat.add(update(json!({"status": "completed"})));
    chat.compact();
    let records = show(&read_records(&chat.path).0);
    assert_eq!(records.len(), 1);
    assert_eq!(records[0]["update"]["title"], "Run");
    assert_eq!(records[0]["update"]["status"], "completed");
    assert_eq!(records[0]["update"]["rawInput"]["command"], "ls");
}

#[test]
fn subagents_write_to_files_of_their_own() {
    let chat = Chat::new();
    chat.add(started("a"));
    chat.add(child("a", says("work")));
    let ask = chat.add(child(
        "a",
        json!({"type": "permission_request", "id": "p", "description": "Run?", "options": []}),
    ));
    chat.add(child("not/a file", says("odd")));
    let main = read_records(&chat.path).0;
    assert_eq!(types(&main), ["subagent_update", "subagent_event"]);
    let own = read_records(&subagent_file(chat.dir(), "a")).0;
    assert_eq!(types(&own), ["message_chunk", "permission_request"]);
    assert_eq!(own[1].seq, ask);
    assert_eq!(main[1].seq, ask);

    let (all, total) = load_subagent_at(&chat.path, "a");
    // The request is stored twice and shown once.
    assert_eq!(
        types(&all),
        ["subagent_update", "subagent_event", "subagent_event"]
    );
    assert_eq!(total, ask);
    let (odd, _) = load_subagent_at(&chat.path, "not/a file");
    assert_eq!(show(&odd)[0]["event"]["text"], "odd");
    assert!(subagent_file(chat.dir(), "../../x").starts_with(subagents_dir(chat.dir())));
    assert!(subagent_file(chat.dir(), "..").starts_with(subagents_dir(chat.dir())));
    assert_eq!(
        chat.open(Rewrite::Never).subagent_preview("a").as_deref(),
        Some("work")
    );

    // Answered after a restart: nobody knows whose request it was.
    chat.add(json!({"type": "permission_response", "id": "p", "option_id": "Cancelled"}));
    let (all, _) = load_subagent_at(&chat.path, "a");
    assert_eq!(show(&all)[3]["event"]["type"], "permission_response");
}

fn old_history() -> Vec<serde_json::Value> {
    let [first, second, third, fourth] = tool_stages("t");
    let [c1, _, _, c4] = tool_stages("inner");
    vec![
        picture("look"),
        first,
        second,
        started("a"),
        child("a", c1),
        third,
        fourth,
        child("a", says("half ")),
        says("mean"),
        child("a", says("done")),
        child("a", c4),
        says("while"),
        json!({"type": "complete", "stop_reason": "end_turn"}),
    ]
}

#[test]
fn an_old_history_is_converted_when_it_is_opened() {
    let chat = Chat::old(&old_history());
    let long_ago = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000);
    fs::File::options()
        .write(true)
        .open(&chat.path)
        .unwrap()
        .set_modified(long_ago)
        .unwrap();
    // Without the right to write: the same content, and nothing touched.
    let before = chat.files();
    let looked = chat.open(Rewrite::Never);
    let (looked_child, _) = load_subagent_at(&chat.path, "a");
    let looked_preview = looked.subagent_preview("a");
    assert_eq!(chat.files(), before);

    let opened = chat.open(Rewrite::Layout);
    assert_eq!(
        types(&opened.records),
        [
            "user_message",
            "tool_call_v1",
            "subagent_update",
            "message_chunk",
            "complete"
        ]
    );
    assert_eq!(show(&opened.records)[3]["text"], "meanwhile");
    assert_eq!(opened.total(), looked.total());
    assert_eq!(
        show(&opened.records)[1..],
        show(&looked.records)[1..],
        "only the image differs"
    );
    let image = &show(&opened.records)[0]["attachments"][0];
    assert_eq!(image["data"], "");
    let file = url::Url::parse(image["uri"].as_str().unwrap())
        .unwrap()
        .to_file_path()
        .unwrap();
    assert_eq!(file.parent().unwrap(), images_dir(chat.dir()));
    use base64::Engine;
    assert_eq!(
        base64::engine::general_purpose::STANDARD.encode(fs::read(&file).unwrap()),
        PNG
    );
    let (moved, _) = load_subagent_at(&chat.path, "a");
    assert_eq!(show(&moved), show(&looked_child));
    assert_eq!(opened.subagent_preview("a"), looked_preview);
    assert_eq!(
        fs::metadata(&chat.path).unwrap().modified().unwrap(),
        long_ago
    );

    // Opened again, there is nothing left to do.
    let after = chat.files();
    chat.open(Rewrite::Full);
    assert_eq!(chat.files(), after);
    // New events go on after the converted ones.
    assert!(chat.add(user("next")) > opened.total());
}

#[test]
fn a_conversion_that_was_cut_short_starts_over() {
    let whole = Chat::old(&old_history());
    whole.open(Rewrite::Full);
    let expected = show(&load_subagent_at(&whole.path, "a").0);

    // Stopped after the Subagent files were written, before the main file.
    let chat = Chat::old(&old_history());
    let original = fs::read(&chat.path).unwrap();
    chat.open(Rewrite::Full);
    fs::write(&chat.path, original).unwrap();
    fs::write(chat.path.with_extension("jsonl.tmp"), "{\"seq\":1,\"ty").unwrap();
    let opened = chat.open(Rewrite::Full);
    assert_eq!(opened.records.len(), 5);
    assert_eq!(show(&load_subagent_at(&chat.path, "a").0), expected);
    assert!(!chat.path.with_extension("jsonl.tmp").exists());
}

#[test]
fn a_line_cut_short_by_a_crash_costs_only_itself() {
    let chat = Chat::new();
    chat.add(user("one"));
    let mut text = fs::read_to_string(&chat.path).unwrap();
    text.push_str("{\"seq\":99,\"type\":\"message_ch");
    fs::write(&chat.path, text).unwrap();
    chat.add(says("two"));
    assert_eq!(
        types(&read_records(&chat.path).0),
        ["user_message", "message_chunk"]
    );
}

#[test]
fn an_image_that_cannot_be_stored_stays_in_the_history() {
    let chat = Chat::new();
    fs::write(images_dir(chat.dir()), "in the way").unwrap();
    chat.add(picture("look"));
    assert_eq!(
        show(&read_records(&chat.path).0)[0]["attachments"][0]["data"],
        PNG
    );
}

#[test]
fn a_rewind_takes_the_subagents_along() {
    let chat = Chat::new();
    chat.add(user("one"));
    chat.add(child("a", says("early")));
    chat.add(user("two"));
    chat.add(json!({"type": "fork_point", "cursor_id": "c", "available": true, "rewind": true}));
    chat.add(child("a", says("late")));
    chat.add(child("b", says("late")));
    assert!(rewind_history_at(&chat.path, "c"));
    assert_eq!(types(&read_records(&chat.path).0), ["user_message"]);
    let early = read_records(&subagent_file(chat.dir(), "a")).0;
    assert_eq!(
        show(&early),
        [json!({"type": "message_chunk", "text": "early"})]
    );
    assert!(!subagent_file(chat.dir(), "b").exists());
}

#[test]
fn a_fork_has_its_own_copy_of_subagents_and_images() {
    let source = Chat::new();
    source.add(picture("one"));
    source.add(child("a", picture("early")));
    source.add(user("two"));
    source.add(json!({"type": "fork_point", "cursor_id": "c", "available": true}));
    source.add(child("a", says("late")));
    source.add(child("b", says("late")));
    let (records, before, _) =
        cut_for_fork(read_records(&source.path).0, Some("s"), Some("c")).unwrap();
    let fork = Chat::new();
    write_fork_at(
        &fork.path,
        ForkedHistory {
            source: source.path.clone(),
            records,
            before,
        },
    );
    fs::remove_dir_all(source.dir()).unwrap();
    let main = show(&read_records(&fork.path).0);
    assert_eq!(main.len(), 2);
    let (work, _) = load_subagent_at(&fork.path, "a");
    let work = show(&work);
    assert_eq!(work.len(), 1);
    assert!(!subagent_file(fork.dir(), "b").exists());
    for event in [&main[0], &work[0]["event"]] {
        let uri = event["attachments"][0]["uri"].as_str().unwrap();
        let file = url::Url::parse(uri).unwrap().to_file_path().unwrap();
        assert!(file.starts_with(fork.dir()) && file.exists());
    }
}

#[test]
fn numbers_follow_the_order_of_writing_with_writers_and_rewrites_at_once() {
    let chat = Chat::new();
    std::thread::scope(|scope| {
        for writer in 0..4 {
            let chat = &chat;
            scope.spawn(move || {
                for n in 0..40 {
                    if writer % 2 == 0 {
                        chat.add(user(&format!("{writer}-{n}")));
                    } else {
                        chat.add(child(&format!("s{writer}"), user(&format!("{n}"))));
                    }
                }
            });
        }
        scope.spawn(|| {
            for _ in 0..10 {
                let lock = history_lock(&chat.path);
                rewrite_history(&chat.path, &mut hold(&lock), false);
            }
        });
    });
    let main = read_records(&chat.path).0;
    assert_eq!(main.len(), 80);
    assert!(main.windows(2).all(|pair| pair[0].last < pair[1].seq));
    for id in ["s1", "s3"] {
        let work = read_records(&subagent_file(chat.dir(), id)).0;
        assert_eq!(work.len(), 40);
        assert!(work.windows(2).all(|pair| pair[0].last < pair[1].seq));
    }
}

#[test]
fn another_process_holding_the_history_is_waited_for() {
    let chat = Chat::new();
    chat.add(user("one"));
    // A lock of another open file is what another process's lock looks like.
    let other = lock_between_processes(&chat.path).unwrap();
    std::thread::scope(|scope| {
        let writer = scope.spawn(|| chat.add(user("two")));
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert_eq!(read_records(&chat.path).0.len(), 1);
        // What it wrote meanwhile counts too.
        write_line(&chat.path, &Record::new(u64::MAX / 2, event(says("x"))));
        drop(other);
        assert!(writer.join().unwrap() > u64::MAX / 2);
    });
}

#[test]
fn joined_events_keep_numbers_that_read_back_the_same() {
    let legacy = |id: &str| json!({"type": "tool_call", "id": id, "title": id, "locations": []});
    let update = |id: &str| json!({"type": "tool_call_update", "id": id, "status": "completed", "content": "x", "locations": []});
    let chat = Chat::old(&[
        legacy("a"),
        legacy("b"),
        legacy("c"),
        update("a"),
        update("b"),
        says("end"),
    ]);
    let looked = chat.open(Rewrite::Never);
    let opened = chat.open(Rewrite::Full);
    let numbers = |history: &OpenHistory| -> Vec<(u64, u64)> {
        history.records.iter().map(|r| (r.seq, r.last)).collect()
    };
    assert_eq!(numbers(&looked), numbers(&opened));
    assert_eq!(opened.records.len(), 6);
    let bytes = fs::read(&chat.path).unwrap();
    chat.compact();
    assert_eq!(fs::read(&chat.path).unwrap(), bytes);
}

#[test]
fn a_nested_subagent_shows_its_parents_messages_to_it() {
    let message = |id: &str, from: &str, to: &str| {
        json!({"type": "session_message", "id": id, "sender": from, "recipient": to,
            "append": false, "content": [{"type": "text", "text": id}]})
    };
    let mut nested = started("inner");
    nested["parent_session_id"] = json!("outer");
    let chat = Chat::old(&[
        user("go"),
        started("outer"),
        nested,
        child("outer", message("task", "outer", "inner")),
        child("inner", json!({"type": "message_chunk", "text": "Working"})),
        child("outer", message("reply", "inner", "outer")),
    ]);
    chat.compact();
    let (records, _) = load_subagent_at(&chat.path, "inner");
    let ids: Vec<_> = show(&records)
        .iter()
        .filter(|event| event["type"] == "session_message")
        .map(|event| event["id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(ids, ["task", "reply"]);
}
