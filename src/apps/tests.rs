//! End to end: real runner processes, with the test binary as the runner.

use super::*;
use serde_json::json;
use std::time::{Duration, Instant};

/// Not a test: what `host::spawn` starts under `cargo test`.
#[test]
#[ignore]
fn runner_process() {
    runner::main();
}

/// What native code could do after taking over the runner, already locked down.
pub fn native(probe: &str) -> ! {
    use std::io::Write;
    let (kind, arg) = probe.split_once(' ').unwrap_or((probe, ""));
    let chat = || {
        let mut out = std::io::stdout().lock();
        let _ = out.write_all(b"{\"op\":\"count\",\"table\":\"items\"}\n");
        let _ = out.flush();
    };
    match kind {
        "flood" => loop {
            chat();
        },
        "hang" => std::thread::sleep(Duration::from_secs(30)),
        "garbage" => println!("{{not json"),
        "endless" => {
            let mut out = std::io::stdout().lock();
            let _ = out.write_all(b"{");
            while out.write_all(&[b'x'; 65536]).is_ok() {}
        }
        // Keeps talking while it takes memory.
        "memory" => {
            let mut held: Vec<Vec<u8>> = Vec::new();
            loop {
                held.push(vec![1; 8 << 20]);
                chat();
                let mut line = String::new();
                let _ = std::io::stdin().read_line(&mut line);
            }
        }
        _ => {
            let result = attempt(kind, arg);
            println!("{}", json!({ "done": result }));
        }
    }
    std::process::exit(0)
}

fn attempt(kind: &str, arg: &str) -> bool {
    match kind {
        "read" => std::fs::read(arg).is_ok(),
        "list" => std::fs::read_dir(arg).is_ok(),
        "write" => std::fs::write(arg, "x").is_ok(),
        "tcp" => std::net::TcpStream::connect(arg).is_ok(),
        "listen" => std::net::TcpListener::bind("127.0.0.1:0").is_ok(),
        "exec" => std::process::Command::new("/bin/echo").output().is_ok(),
        #[cfg(unix)]
        "signal" => unsafe { libc::kill(arg.parse().unwrap(), 0) == 0 },
        _ => panic!("{kind}"),
    }
}

struct Fixture {
    manifest: Manifest,
    db: Mutex<Connection>,
    temp: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let manifest = manifest::parse(
            r#"{"name":"t","tables":{"items":{"fields":{"name":"string"}}},"access":{"folders":{"docs":"~/x"},"network":["example.com"]}}"#,
        )
        .unwrap();
        let temp = tempfile::tempdir().unwrap();
        let conn = data::open(&temp.path().join("data.sqlite")).unwrap();
        data::migrate(&conn, &manifest).unwrap();
        Self {
            manifest,
            db: Mutex::new(conn),
            temp,
        }
    }

    fn run(&self, source: &str, function: &str, args: Value) -> host::Outcome {
        self.run_with(source, function, args, &[])
    }

    fn run_with(
        &self,
        source: &str,
        function: &str,
        args: Value,
        folders: &[(String, PathBuf)],
    ) -> host::Outcome {
        let scope = host::Scope {
            manifest: &self.manifest,
            source,
            db: &self.db,
            files: &self.temp.path().join("files"),
            folders,
            hosts: &[],
        };
        host::call(&scope, function, &args)
    }

    /// The body of one function `t(ctx, a)`.
    fn body(&self, body: &str) -> host::Outcome {
        self.run(
            &format!("export default {{ async t(ctx, a) {{ {body} }} }}"),
            "t",
            json!({}),
        )
    }

    fn rows(&self) -> i64 {
        self.db
            .lock()
            .unwrap()
            .query_row("SELECT count(*) FROM items", [], |row| row.get(0))
            .unwrap()
    }
}

#[test]
fn a_function_reads_writes_and_answers() {
    let app = Fixture::new();
    let outcome = app.body(
        "const id = ctx.db.table('items').insert({ name: 'a' }); ctx.log('made', id);
         ctx.db.table('items').update(id, { name: 'b' });
         return { row: ctx.db.table('items').get(id).name, user: ctx.user.role, n: ctx.db.table('items').count() };",
    );
    assert_eq!(outcome.error, None);
    assert_eq!(
        outcome.result,
        Some(json!({ "row": "b", "user": "owner", "n": 1 }))
    );
    assert_eq!(outcome.logs, ["made 1"]);
    assert!(outcome.changed);
    assert!(!app.body("return ctx.db.table('items').all()").changed);
}

#[test]
fn an_error_undoes_the_whole_call() {
    let app = Fixture::new();
    let outcome = app.body(
        "ctx.db.table('items').insert({ name: 'half' }); throw new ctx.UserError('Try again');",
    );
    assert_eq!(outcome.error.as_deref(), Some("Try again"));
    assert!(!outcome.changed);
    assert_eq!(app.rows(), 0);
    let error = app.body("null.x").error.unwrap();
    assert!(error.contains("server/index.js:1"), "{error}");
}

#[test]
fn runaway_code_is_stopped() {
    let app = Fixture::new();
    std::thread::scope(|scope| {
        for body in [
            "for (;;) {}",
            "for (;;) { try { for (;;) {} } catch {} }",
            "const f = () => Promise.resolve().then(f); return f()",
            "const f = () => f() + 1; return f()",
            "const x = []; for (;;) x.push(new Array(1e5).fill(1))",
            "return /^(a+)+$/.test('a'.repeat(40) + 'b')",
            "const b = new Uint32Array(1.2e7); for (;;) { for (let i = 0; i < 9; i++) b[i] = i * 7919 % 13; b.sort(); b.reverse() }",
            "return new Promise(() => {})",
            "return 'x'.repeat(2e7)",
        ] {
            let app = &app;
            scope.spawn(move || {
                let started = Instant::now();
                let outcome = app.body(body);
                assert!(outcome.error.is_some(), "{body}: {outcome:?}");
                assert!(started.elapsed() < Duration::from_secs(8), "{body}: {:?}", started.elapsed());
            });
        }
    });
}

#[test]
fn holding_the_database_is_stopped_sooner() {
    let app = Fixture::new();
    let error = app
        .body("ctx.db.table('items').insert({ name: 'a' }); for (;;) {}")
        .error
        .unwrap();
    assert!(error.contains("database"), "{error}");
    assert_eq!(app.rows(), 0);
}

#[test]
fn code_has_nothing_but_ctx() {
    let app = Fixture::new();
    let names = "['require','process','fetch','XMLHttpRequest','WebSocket','std','os','Deno','setTimeout','host'].filter((k) => typeof globalThis[k] !== 'undefined')";
    assert_eq!(app.body(&format!("return {names}")).result, Some(json!([])));
    for module in ["node:fs", "std", "os", "/etc/passwd", "./x.js"] {
        assert!(
            app.body(&format!("return import('{module}')"))
                .error
                .is_some(),
            "{module}"
        );
    }
    for function in ["constructor", "__proto__", "toString", "missing"] {
        let error = app
            .run("export default { t() {} }", function, json!({}))
            .error;
        assert!(
            error.is_some_and(|error| error.contains("no function")),
            "{function}"
        );
    }
}

#[test]
fn folders_and_hosts_need_the_user() {
    let app = Fixture::new();
    let read = "export default { t(ctx) { return ctx.folders.docs.read('a.txt') } }";
    let error = app.run(read, "t", json!({})).error.unwrap();
    assert!(error.contains("has not allowed"), "{error}");
    let docs = app.temp.path().join("docs");
    std::fs::create_dir(&docs).unwrap();
    std::fs::write(docs.join("a.txt"), "hello").unwrap();
    let folders = [("docs".to_string(), docs)];
    assert_eq!(
        app.run_with(read, "t", json!({}), &folders).result,
        Some(json!("hello"))
    );

    for (url, why) in [
        ("https://example.com/", "has not allowed"),
        ("https://other.com/", "access.network"),
        ("http://example.com/", "https"),
    ] {
        let app = &app;
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let _in = runtime.enter();
        let error = app
            .body(&format!("return ctx.fetch('{url}').status"))
            .error
            .unwrap();
        assert!(error.contains(why), "{url}: {error}");
    }
    let error = app
        .body("ctx.db.table('items').insert({ name: 'a' }); return ctx.files.list()")
        .error
        .unwrap();
    assert!(error.contains("before writing"), "{error}");
}

/// Assume the JavaScript engine is broken into: the process itself must not
/// be able to do anything. The same attempts work from here.
#[cfg(target_os = "macos")]
#[test]
fn a_taken_over_runner_is_locked_in() {
    let app = Fixture::new();
    let secret = app.temp.path().join("secret");
    std::fs::write(&secret, "x").unwrap();
    let written = app.temp.path().join("written");
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    for (kind, arg) in [
        ("read", secret.display().to_string()),
        ("read", "/etc/passwd".into()),
        ("list", app.temp.path().display().to_string()),
        ("write", written.display().to_string()),
        ("tcp", listener.local_addr().unwrap().to_string()),
        ("listen", String::new()),
        ("exec", String::new()),
        ("signal", std::process::id().to_string()),
    ] {
        assert!(
            attempt(kind, &arg),
            "{kind} {arg} should work outside the sandbox"
        );
        let outcome = app.run(&format!("//native {kind} {arg}"), "t", json!({}));
        assert_eq!(
            outcome.result,
            Some(json!(false)),
            "{kind} {arg}: {outcome:?}"
        );
    }
}

#[test]
fn a_runner_that_ignores_the_rules_is_stopped() {
    let app = Fixture::new();
    std::thread::scope(|scope| {
        for kind in ["flood", "hang", "garbage", "endless", "memory"] {
            // Windows has no memory check outside QuickJS yet.
            if kind == "memory" && cfg!(windows) {
                continue;
            }
            let app = &app;
            scope.spawn(move || {
                let started = Instant::now();
                let outcome = app.run(&format!("//native {kind}"), "t", json!({}));
                assert!(outcome.error.is_some(), "{kind}: {outcome:?}");
                assert!(
                    started.elapsed() < Duration::from_secs(8),
                    "{kind}: {:?}",
                    started.elapsed()
                );
            });
        }
    });
    assert_eq!(app.body("return 1").result, Some(json!(1)));
}

#[test]
fn an_app_lives_through_edits_approval_and_deletion() {
    let _lock = crate::storage::database::test_lock().blocking_lock();
    let temp = tempfile::tempdir().unwrap();
    crate::storage::set_grove_dir_override(Some(temp.path().join("grove")));
    let session = |chat: &str| store::By {
        id: chat.into(),
        session: Some(("p".into(), "t".into())),
    };

    let app = create("Receipts", "Adds them up", &session("chat-a")).unwrap();
    let id = app.id.as_str();
    let source = source_dir(id);
    assert!(current_dir(id).join("web/index.html").is_file());
    assert!(source.join(".git").is_dir() && !current_dir(id).join(".git").exists());
    let first = status(id);
    assert!(first.version.is_some() && first.error.is_none());

    // A working edit becomes the current version.
    let docs = temp.path().join("docs");
    std::fs::create_dir(&docs).unwrap();
    let write_manifest = |name: &str, folder: &Path| {
        let text = json!({
            "name": name,
            "tables": { "items": { "fields": { "name": "string" } } },
            "access": { "folders": { "docs": folder } },
        });
        std::fs::write(source.join("app.json"), text.to_string()).unwrap();
    };
    write_manifest("Bills", &docs);
    std::fs::write(
        source.join("server/index.js"),
        "export default { add: (ctx, row) => ctx.db.table('items').insert(row), count: (ctx) => ctx.db.table('items').count() }",
    )
    .unwrap();
    attribute(id, &session("chat-b"));
    sync(id).unwrap();
    assert_ne!(status(id).version, first.version);
    assert_eq!(status(id).functions, ["add", "count"]);
    let saved = store::get(id).unwrap().unwrap();
    assert_eq!(
        (saved.name.as_str(), saved.last.id.as_str()),
        ("Bills", "chat-b")
    );
    assert_eq!(saved.created_by, "chat-a");
    call(id, "add", &json!({ "name": "x" }), "page").unwrap();

    // A broken one leaves it running.
    std::fs::write(source.join("server/index.js"), "export default {").unwrap();
    assert!(sync(id).is_err());
    assert!(status(id).error.is_some());
    assert_eq!(call(id, "count", &json!({}), "page"), Ok(json!(1)));
    std::fs::write(
        source.join("server/index.js"),
        "export default { count: (ctx) => ctx.db.table('items').count() }",
    )
    .unwrap();
    sync(id).unwrap();
    assert_eq!(status(id).error, None);

    // An answer holds for the folder it was given for, and only that one.
    let pending = loaded_access(id);
    assert_eq!(pending[0].state, store::State::Pending);
    let answer = store::Answer {
        kind: pending[0].kind,
        name: pending[0].name.clone(),
        value: pending[0].value.clone(),
    };
    store::decide(id, &[answer], true).unwrap();
    assert_eq!(loaded_access(id)[0].state, store::State::Allowed);
    let other = temp.path().join("other");
    std::fs::create_dir(&other).unwrap();
    write_manifest("Bills", &other);
    sync(id).unwrap();
    assert_eq!(loaded_access(id)[0].state, store::State::Pending);

    assert_eq!(store::changed_in("p", "t").unwrap().len(), 1);
    delete(id).unwrap();
    assert!(!dir(id).exists());
    assert!(store::list().unwrap().is_empty());
    assert!(delete("../x").is_err());
    crate::storage::set_grove_dir_override(None);
}
