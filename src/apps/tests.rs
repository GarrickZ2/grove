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
        "elevated" => {
            println!("{}", json!({"op":"count","table":"items","elevated":true}));
            let mut reply = String::new();
            let _ = std::io::stdin().read_line(&mut reply);
            println!("{}", json!({ "done": reply.contains("\"ok\"") }));
        }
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
        folders: &[store::OpenFolder],
    ) -> host::Outcome {
        let scope = host::Scope {
            manifest: &self.manifest,
            source,
            db: &self.db,
            files: &self.temp.path().join("files"),
            reach: &store::Reachable {
                folders: folders.to_vec(),
                ..Default::default()
            },
            caller: &host::Caller::owner(),
            elevated: false,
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
    let folders = [store::OpenFolder {
        name: "docs".into(),
        path: docs.clone(),
        level: manifest::Level::Read,
    }];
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
fn an_app_lives_through_edits_and_deletion() {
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
            "access": { "folders": { "docs": folder }, "microphone": true },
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

    // It may use what it names until the user turns that off, by name.
    let access = || status(id).access;
    assert_eq!(access()[0].state, store::State::Allowed);
    let answer = store::Answer {
        kind: access()[0].kind,
        name: access()[0].name.clone(),
        value: access()[0].value.clone(),
    };
    store::decide(id, &[answer], false).unwrap();
    assert_eq!(access()[0].state, store::State::Declined);
    let other = temp.path().join("other");
    std::fs::create_dir(&other).unwrap();
    write_manifest("Bills", &other);
    sync(id).unwrap();
    assert_eq!(access()[0].state, store::State::Declined);
    assert_eq!(
        (access()[1].kind, access()[1].state),
        (store::Kind::Microphone, store::State::Allowed)
    );

    delete(id).unwrap();
    assert!(!dir(id).exists());
    assert!(store::list().unwrap().is_empty());
    assert!(delete("../x").is_err());
    crate::storage::set_grove_dir_override(None);
}

fn as_role(role: &str, id: &str) -> host::Caller {
    let limits = manifest::Role {
        tables: [("items".to_string(), "read:all, write:own".to_string())].into(),
        files: Some("write:own".into()),
        ..Default::default()
    };
    host::Caller {
        id: id.into(),
        name: id.into(),
        role: role.into(),
        limits: Some(limits),
        hidden: Default::default(),
        metered: false,
    }
}

#[test]
fn a_role_is_held_to_its_limits_unless_the_function_is_elevated() {
    let app = Fixture::new();
    let run = |caller: &host::Caller, elevated: bool, body: &str| {
        let source = format!("export default {{ t(ctx, a) {{ {body} }} }}");
        let scope = host::Scope {
            manifest: &app.manifest,
            source: &source,
            db: &app.db,
            files: &app.temp.path().join("files"),
            reach: &store::Reachable::default(),
            caller,
            elevated,
        };
        host::call(&scope, "t", &json!({}))
    };
    let (ann, bob) = (as_role("guest", "ann"), as_role("guest", "bob"));
    let made = run(&ann, false, "ctx.files.write('a.txt', 'ann'); return ctx.db.table('items').insert({ name: ctx.user.name })");
    assert_eq!(made.result, Some(json!(1)), "{made:?}");
    let other = run(&bob, false, "const files = ctx.files.list().length; return [ctx.db.table('items').update(1, { name: 'x' }), ctx.db.table('items').remove(1), files, ctx.db.table('items').count(), typeof ctx.elevated]");
    assert_eq!(other.result, Some(json!([0, 0, 0, 1, "undefined"])));
    let up = "ctx.files.read('../ann/a.txt')";
    assert!(run(&bob, false, up).error.is_some());
    let mut stranger = bob.clone();
    stranger.limits = Some(Default::default());
    let body = "return ctx.db.table('items').count()";
    assert!(run(&stranger, false, body).error.is_some());
    // The sandbox only claiming to be elevated gains nothing.
    let claim = |elevated| {
        let scope = host::Scope {
            manifest: &app.manifest,
            source: "//native elevated",
            db: &app.db,
            files: app.temp.path(),
            reach: &store::Reachable::default(),
            caller: &stranger,
            elevated,
        };
        host::call(&scope, "t", &json!({})).result
    };
    assert_eq!(
        (claim(false), claim(true)),
        (Some(json!(false)), Some(json!(true)))
    );
    let past = run(
        &stranger,
        true,
        "return ctx.elevated.db.table('items').remove(1)",
    );
    assert_eq!(past.result, Some(json!(1)), "{past:?}");
    let said = run(&bob, false, "throw new ctx.UserError('Full')");
    assert!(said.user_error && !run(&bob, false, "null.x").user_error);
}

#[test]
fn files_from_before_sharing_stay_with_the_owner() {
    let app = Fixture::new();
    let files = app.temp.path().join("files");
    for file in ["old/Plan.txt", "mixed/old.txt", "mixed/new.txt"] {
        std::fs::create_dir_all(files.join(file).parent().unwrap()).unwrap();
        std::fs::write(files.join(file), "x").unwrap();
    }
    let mut guest = as_role("guest", "ann");
    guest.limits.as_mut().unwrap().files = Some("write:all".into());
    guest.hidden.files = ["old/Plan.txt", "mixed/old.txt"].map(Into::into).into();
    let run = |body: &str| {
        let source = format!("export default {{ t(ctx) {{ {body} }} }}");
        let scope = host::Scope {
            manifest: &app.manifest,
            source: &source,
            db: &app.db,
            files: &files,
            reach: &store::Reachable::default(),
            caller: &guest,
            elevated: false,
        };
        host::call(&scope, "t", &json!({}))
    };
    let names = "const n = (p) => ctx.files.list(p).map((f) => f.name);";
    let seen = run(&format!(
        "{names} return [n(''), n('mixed'), n('./mixed/')]"
    ));
    assert_eq!(
        seen.result,
        Some(json!([["mixed"], ["new.txt"], ["new.txt"]])),
        "{seen:?}"
    );
    for path in [
        "old/Plan.txt",
        "old/./Plan.txt",
        "OLD/plan.TXT",
        "mixed//old.txt",
    ] {
        for op in ["read('P')", "write('P', 'y')", "remove('P')"] {
            let body = format!("return ctx.files.{}", op.replace('P', path));
            assert!(run(&body).error.is_some(), "{body}");
        }
    }
    assert_eq!(
        run("return ctx.files.read('mixed/new.txt')").result,
        Some(json!("x"))
    );
    assert!(files.join("old/Plan.txt").exists());
}

/// Everything a link does, over HTTP, as a visitor's browser would.
#[cfg(target_os = "macos")]
#[test]
fn an_app_without_roles_can_be_released_and_taken_down() {
    let _lock = crate::storage::database::test_lock().blocking_lock();
    let temp = tempfile::tempdir().unwrap();
    crate::storage::set_grove_dir_override(Some(temp.path().join("grove")));
    let by = store::By {
        id: "chat".into(),
        session: None,
    };
    let app = create("Notes", "", &by).unwrap();
    let id = app.id.as_str();
    let write = |file: &str, text: &str| std::fs::write(source_dir(id).join(file), text).unwrap();
    write(
        "app.json",
        r#"{"name":"Notes","tables":{"notes":{"fields":{"text":"string"}}}}"#,
    );
    write(
        "server/index.js",
        "export default {
            add: (ctx, text) => ctx.db.table('notes').insert({ text }),
            list: (ctx) => ctx.db.table('notes').all().map((row) => row.text),
        }",
    );
    sync(id).unwrap();
    let sharing = status(id).sharing;
    assert!(sharing.standard_roles);
    let names: Vec<_> = sharing.roles.iter().map(|role| role.name.clone()).collect();
    assert_eq!(names, ["reader", "writer"]);
    assert!(call_as(id, "writer", "add", &json!("x")).is_ok());
    assert!(call_as(id, "reader", "add", &json!("y")).is_err());

    let version = status(id).version.unwrap();
    release(id, &version, &names, &Reveal::default()).unwrap();
    let link = share::create_link(id, "reader", None, None).unwrap();
    assert!(share::find(&link.token).is_ok());
    // From disk, as after a restart, the released version offers them too.
    LIVE.lock().unwrap().clear();
    assert!(released(id).unwrap().0.manifest.standard_roles);
    write("web/index.html", "<!doctype html><p>changed</p>");
    sync(id).unwrap();
    assert!(status(id).sharing.unreleased);

    share::stop(id).unwrap();
    assert!(status(id).sharing.released_at.is_none());
    assert!(share::find(&link.token).is_err());
    let version = status(id).version.unwrap();
    release(id, &version, &names, &Reveal::default()).unwrap();
    crate::storage::set_grove_dir_override(None);
}

#[cfg(target_os = "macos")]
#[test]
fn a_shared_app_from_release_to_stop() {
    let _lock = crate::storage::database::test_lock().blocking_lock();
    let temp = tempfile::tempdir().unwrap();
    crate::storage::set_grove_dir_override(Some(temp.path().join("grove")));
    let by = store::By {
        id: "chat".into(),
        session: Some(("p".into(), "t".into())),
    };
    let app = create("Signup", "", &by).unwrap();
    let id = app.id.as_str();
    let write = |file: &str, text: &str| std::fs::write(source_dir(id).join(file), text).unwrap();
    write("app.json", &json!({
        "name": "Signup",
        "icon": "icon.svg",
        "tables": { "signups": { "fields": { "name": "string" }, "owned": true } },
        "functions": { "total": { "elevated": "Counts everyone" } },
        "roles": {
            "guest": { "label": "Guest", "call": ["join", "mine", "total", "broken"], "tables": { "signups": "write:own" } },
            "helper": { "label": "Helper", "call": ["mine", "secret"], "tables": { "signups": "read:all" }, "files": "read:all" },
        },
    }).to_string());
    let server = |version: &str| {
        write(
            "server/index.js",
            &format!(
                "export default {{
            join: (ctx) => ctx.db.table('signups').insert({{ name: ctx.user.name }}),
            mine: (ctx) => ctx.db.table('signups').all().map((row) => row.name),
            total: (ctx) => ctx.elevated.db.table('signups').count(),
            broken: () => {{ throw new Error('/Users/secret/path') }},
            secret: () => '{version}',
        }}"
            ),
        );
        sync(id).unwrap();
    };
    write("icon.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>");
    server("one");
    assert!(icon(id).is_some_and(|icon| icon.starts_with("data:image/svg+xml;base64,")));
    assert_eq!(released_icon(id), None);
    let version = || status(id).version.unwrap();
    assert_eq!(status(id).sharing.elevated[0].roles, ["guest"]);
    assert_eq!(call_as(id, "guest", "total", &json!({})), Ok(json!(0)));
    assert!(call_as(id, "guest", "secret", &json!({})).is_err());

    // Nothing is shared until the user says so, for what they looked at.
    assert!(share::create_link(id, "guest", None, None).is_err());
    let roles = ["guest".to_string(), "helper".to_string()];
    assert!(release(id, "0000000000000000", &roles, &Reveal::default()).is_err());
    assert!(release(id, &version(), &["owner".to_string()], &Reveal::default()).is_err());
    // What the user had stays theirs unless they show it.
    let own = json!({ "op": "insert", "table": "signups", "row": { "name": "Me" } });
    operate(id, &own).unwrap();
    operate(
        id,
        &json!({ "op": "files.write", "path": "a/Plan.txt", "content": "x" }),
    )
    .unwrap();
    assert_eq!(
        json!(status(id).sharing.kept),
        json!({ "tables": [["signups", 1]], "files": 1 })
    );
    share::ask(id, "First version", &by).unwrap();
    assert_eq!(share::requests_in("p", "t").unwrap().len(), 1);
    release(id, &version(), &roles, &Reveal::default()).unwrap();
    assert!(share::requests_in("p", "t").unwrap().is_empty());
    let link = share::create_link(id, "guest", Some(7), Some(2)).unwrap();
    assert!(share::any_open());
    assert_eq!(released_icon(id), icon(id));
    // Grove starts again: nothing is in memory.
    LIVE.lock().unwrap().clear();
    let (told, asked) = std::sync::mpsc::channel();
    let (app, folder) = (id.to_string(), temp.path().join("grove"));
    std::thread::spawn(move || {
        crate::storage::set_grove_dir_override(Some(folder));
        told.send(status(&app).sharing.released_at.is_some())
    });
    assert_eq!(asked.recv_timeout(Duration::from_secs(20)), Ok(true));

    let folder = temp.path().join("grove");
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .on_thread_start(move || crate::storage::set_grove_dir_override(Some(folder.clone())))
        .build()
        .unwrap();
    runtime.block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server_task = tokio::spawn(async move {
            axum::serve(listener, visitors::router()).await.unwrap();
        });
        let http = reqwest::Client::new();
        let at = |path: &str| format!("{base}/a/{}{path}", link.token);
        let post = |path: &str, key: &str, body: Value| {
            let request = http.post(at(path)).bearer_auth(key).json(&body);
            async move {
                let response = request.send().await.unwrap();
                let status = response.status().as_u16();
                (status, response.json::<Value>().await.unwrap_or_default())
            }
        };
        let call = |key: &str, name: &str| {
            let sent = post("/call", key, json!({ "name": name, "args": {} }));
            async move {
                let (status, body) = sent.await;
                (
                    status,
                    body.get("result")
                        .or(body.get("error"))
                        .cloned()
                        .unwrap_or(body),
                )
            }
        };
        // No Grove behind this port.
        for path in ["/", "/api/v1/apps", "/api/v1/version", "/apps/x"] {
            let status = http
                .get(format!("{base}{path}"))
                .send()
                .await
                .unwrap()
                .status();
            assert_eq!(status.as_u16(), 404, "{path}");
        }
        let shell = http.get(at("")).send().await.unwrap();
        let policy = shell.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .to_string();
        assert!(policy.contains("frame-src 'self'") && policy.contains("frame-ancestors 'none'"));
        let info: Value = http
            .get(at("/info"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            (&info["app"], &info["you"]),
            (&json!("Signup"), &Value::Null)
        );

        assert_eq!(call("", "join").await.0, 401);
        assert_eq!(post("/join", "", json!({ "name": "  " })).await.0, 400);
        let join = |name: &str| {
            let sent = post("/join", "", json!({ "name": name }));
            async move { sent.await.1["credential"].as_str().map(str::to_string) }
        };
        let ann = join("Ann").await.unwrap();
        let bob = join("Bob").await.unwrap();
        assert_eq!(join("Cat").await, None, "the link was for two");

        assert_eq!(call(&ann, "join").await, (200, json!(2)));
        assert_eq!(call(&bob, "join").await, (200, json!(3)));
        assert_eq!(call(&ann, "mine").await, (200, json!(["Ann"])));
        assert_eq!(call(&ann, "total").await, (200, json!(3)));
        assert_eq!(call(&ann, "secret").await.0, 422);
        assert_eq!(
            call(&ann, "broken").await,
            (422, json!("Something went wrong in this app"))
        );
        let bob_id = bob.split('.').next().unwrap().to_string();
        let forged = format!("{bob_id}.{}", ann.split('.').nth(1).unwrap());
        assert_eq!(call(&forged, "mine").await.0, 401);

        // The page's files, for this visitor and this address only.
        let (_, opened) = post("/open", &ann, json!({ "base": base })).await;
        let files = opened["files"].as_str().unwrap().to_string();
        let page = http.get(format!("{files}index.html")).send().await.unwrap();
        assert_eq!(page.status().as_u16(), 200);
        let policy = page.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .to_string();
        assert!(policy.starts_with("sandbox allow-scripts") && policy.contains(&files));
        let ann_id = ann.split('.').next().unwrap();
        let other = files.replace(ann_id, &bob_id);
        assert_eq!(
            http.get(format!("{other}index.html"))
                .send()
                .await
                .unwrap()
                .status()
                .as_u16(),
            401
        );
        for path in ["%2e%2e/app.json", "..%2fserver%2findex.js"] {
            let status = http
                .get(format!("{files}{path}"))
                .send()
                .await
                .unwrap()
                .status();
            assert_ne!(status.as_u16(), 200, "{path}");
        }

        // Someone else's rows are marked as theirs for the Agent.
        let rows = tokio::task::spawn_blocking({
            let id = id.to_string();
            move || operate(&id, &json!({ "op": "all", "table": "signups" })).unwrap()
        })
        .await
        .unwrap();
        assert_eq!(rows[0]["_added_by"], json!("owner"));
        assert_eq!(rows[1]["_added_by"], json!({ "visitor": "Ann" }));

        // The user's edits stay theirs until the next release.
        server("two");
        share::set_role(id, &bob_id, "helper").unwrap();
        assert!(status(id).sharing.unreleased);
        assert_eq!(call(&bob, "secret").await, (200, json!("one")));
        assert_eq!(call(&bob, "mine").await, (200, json!(["Ann", "Bob"])));
        assert_eq!(call(&bob, "join").await.0, 422);
        release(id, &version(), &roles, &Reveal::default()).unwrap();
        assert_eq!(call(&bob, "secret").await, (200, json!("two")));

        // Shown at a later release.
        let shown = Reveal {
            tables: vec!["signups".into()],
            files: true,
            ..Reveal::default()
        };
        release(id, &version(), &roles, &shown).unwrap();
        let all = (200, json!(["Me", "Ann", "Bob"]));
        assert_eq!(call(&bob, "mine").await, all);
        assert_eq!(
            json!(status(id).sharing.kept),
            json!({ "tables": [], "files": 0 })
        );

        // A role taken out of the release stops working.
        release(id, &version(), &["guest".to_string()], &Reveal::default()).unwrap();
        assert_eq!(call(&bob, "secret").await.0, 422);
        share::remove_visitor(id, &bob_id).unwrap();
        assert_eq!(call(&bob, "mine").await.0, 403);

        // Too much of it, then the end of it.
        let mut last = 200;
        for _ in 0..70 {
            last = call(&ann, "join").await.0;
            if last == 429 {
                break;
            }
        }
        assert_eq!(last, 429);
        assert_eq!(call(&ann, "mine").await.0, 200, "reading goes on");
        share::stop(id).unwrap();
        assert_eq!(call(&ann, "mine").await.0, 410);
        assert_eq!(
            http.get(format!("{files}index.html"))
                .send()
                .await
                .unwrap()
                .status()
                .as_u16(),
            410
        );
        server_task.abort();
    });
    assert!(!share::any_open());
    assert_eq!(
        call(id, "total", &json!({}), "page"),
        Ok(json!(62)),
        "the data stays: the first three, and what Ann added before it was too much"
    );
    delete(id).unwrap();
    assert!(share::links(id).unwrap().is_empty());
    crate::storage::set_grove_dir_override(None);
}

/// People reach the user's folders only as far as `app.json`, the user and
/// their role all go.
#[cfg(target_os = "macos")]
#[test]
fn folders_are_shared_as_the_user_agrees() {
    let _lock = crate::storage::database::test_lock().blocking_lock();
    let temp = tempfile::Builder::new().prefix("grove").tempdir().unwrap();
    crate::storage::set_grove_dir_override(Some(temp.path().join("grove")));
    let app = create("Films", "", &store::By::default()).unwrap();
    let id = app.id.as_str();
    for name in ["films", "notes", "own"] {
        std::fs::create_dir(temp.path().join(name)).unwrap();
        std::fs::write(temp.path().join(name).join("a.txt"), name).unwrap();
    }
    std::fs::write(temp.path().join("films/.env"), "key").unwrap();
    let path = |name: &str| temp.path().join(name).to_string_lossy().into_owned();
    let write = |films: &str| {
        let manifest = json!({ "name": "Films", "access": {
            "folders": {
                "films": { "path": path(films), "share": "read" },
                "notes": { "path": path("notes"), "write": true, "share": "write" },
                "own": path("own"),
            },
            "network": [{ "host": "example.com", "share": true }, "own.example.com"],
        } });
        std::fs::write(source_dir(id).join("app.json"), manifest.to_string()).unwrap();
        let code = "export default {
            who: (ctx) => [ctx.user, ctx.access],
            list: (ctx, { f }) => ctx.folders[f].list().map((e) => e.name),
            read: (ctx, { f, p }) => ctx.folders[f].read(p),
            put: (ctx, { f, p }) => ctx.folders[f].write(p, 'new'),
            drop: (ctx, { f, p }) => ctx.folders[f].remove(p),
        }";
        std::fs::write(source_dir(id).join("server/index.js"), code).unwrap();
        sync(id).unwrap();
    };
    write("films");
    let version = || status(id).version.unwrap();
    let roles = ["reader".to_string(), "writer".to_string()];
    let offered = || store::offered(id, &super::version(id).unwrap().manifest);
    assert_eq!(offered().len(), 3);
    let share_all = || Reveal {
        access: offered(),
        ..Reveal::default()
    };
    release(id, &version(), &roles, &Reveal::default()).unwrap();
    let person = |role: &str| {
        let link = share::create_link(id, role, None, None).unwrap();
        let link = share::find(&link.token).unwrap();
        let key = share::join(&link, "Ann").unwrap();
        share::authenticate(&link.token, &key).unwrap().1
    };
    let (reader, writer) = (person("reader"), person("writer"));
    let ask = |who: &share::Visitor, name: &str, f: &str, p: &str| {
        call_visitor(id, who, name, &json!({ "f": f, "p": p }))
    };
    // Released without them, as every release before this was.
    assert!(ask(&reader, "read", "films", "a.txt").is_err());
    let who = ask(&reader, "who", "", "").unwrap();
    assert_eq!(
        who[1],
        json!({ "folders": {}, "network": [], "commands": [] })
    );

    release(id, &version(), &roles, &share_all()).unwrap();
    assert_eq!(status(id).sharing.access.len(), 3);
    let who = ask(&reader, "who", "", "").unwrap();
    assert_eq!(
        (&who[0]["name"], &who[0]["role"], &who[0]["isOwner"]),
        (&json!("Ann"), &json!("reader"), &json!(false))
    );
    assert_eq!(
        who[1],
        json!({ "folders": { "films": "read", "notes": "read" }, "network": ["example.com"], "commands": [] })
    );
    assert_eq!(ask(&reader, "read", "films", "a.txt"), Ok(json!("films")));
    assert_eq!(ask(&reader, "list", "films", ""), Ok(json!(["a.txt"])));
    assert!(ask(&reader, "read", "films", ".env").is_err());
    assert!(ask(&writer, "read", "own", "a.txt").is_err());
    assert!(ask(&reader, "put", "notes", "b.txt").is_err());
    assert!(ask(&writer, "put", "films", "b.txt").is_err());
    assert!(ask(&writer, "put", "notes", "b.txt").is_ok());
    assert!(ask(&writer, "put", "notes", "../films/a.txt").is_err());
    assert!(ask(&writer, "drop", "notes", "a.txt").is_ok());
    assert!(!temp.path().join("notes/a.txt").exists());
    let owner = call(id, "who", &json!({}), "page").unwrap();
    assert_eq!(owner[0]["isOwner"], json!(true));
    assert_eq!(owner[1]["folders"]["notes"], json!("write"));

    // Turned off for the App is off for everyone.
    let films = store::Answer {
        kind: store::Kind::Folder,
        name: "films".into(),
        value: offered()[0].value.clone(),
    };
    store::decide(id, std::slice::from_ref(&films), false).unwrap();
    assert!(ask(&reader, "read", "films", "a.txt").is_err());
    store::decide(id, &[films], true).unwrap();
    assert!(ask(&reader, "read", "films", "a.txt").is_ok());

    // A new version that points elsewhere needs a new yes for that.
    let before = offered();
    write("own");
    let stale = Reveal {
        access: before.clone(),
        ..Reveal::default()
    };
    assert!(release(id, &version(), &roles, &stale).is_err());
    let rest = Reveal {
        access: before[1..].to_vec(),
        ..Reveal::default()
    };
    release(id, &version(), &roles, &rest).unwrap();
    assert!(ask(&reader, "read", "films", "a.txt").is_err());
    assert!(ask(&reader, "read", "notes", "b.txt").is_ok());
    share::stop(id).unwrap();
    assert!(ask(&reader, "read", "notes", "b.txt").is_err());
    delete(id).unwrap();
    crate::storage::set_grove_dir_override(None);
}

#[test]
fn group_permissions_distinguish_current_and_future_requests() {
    let _lock = crate::storage::database::test_lock().blocking_lock();
    let temp = tempfile::tempdir().unwrap();
    crate::storage::set_grove_dir_override(Some(temp.path().join("grove")));
    let app = create("Groups", "", &store::By::default()).unwrap();
    let id = &app.id;
    let write = |hosts: &[&str]| {
        let manifest = json!({"name":"Groups","access":{"network":hosts,"microphone":true}});
        std::fs::write(source_dir(id).join("app.json"), manifest.to_string()).unwrap();
        sync(id).unwrap();
    };
    let network = || {
        status(id)
            .access
            .into_iter()
            .filter(|item| item.kind == store::Kind::Network)
            .map(|item| store::Answer {
                kind: item.kind,
                name: item.name,
                value: item.value,
            })
            .collect::<Vec<_>>()
    };
    let decide = |items: &[store::Answer], allow, future| {
        store::decide_access(
            id,
            items,
            allow,
            Some(store::Group {
                kind: store::Kind::Network,
                future,
            }),
        )
    };
    let hosts = || store::allowed(id, &version(id).unwrap().manifest).hosts;
    write(&["a.example.com"]);
    let first = network();
    decide(&first, true, false).unwrap();
    write(&["a.example.com", "b.example.com"]);
    assert_eq!(hosts(), ["a.example.com"]);
    assert!(decide(&first, true, true).is_err());
    decide(&network(), true, true).unwrap();
    store::decide(id, &first, false).unwrap();
    write(&["a.example.com", "b.example.com", "c.example.com"]);
    assert_eq!(hosts(), ["b.example.com", "c.example.com"]);
    assert!(status(id).access_groups["network"]);
    decide(&[], false, false).unwrap();
    write(&["d.example.com"]);
    assert!(hosts().is_empty());
    assert_eq!(
        status(id).access.last().unwrap().state,
        store::State::Allowed
    );
    delete(id).unwrap();
    assert!(store::access_groups(id).is_empty());
    crate::storage::set_grove_dir_override(None);
}

#[cfg(unix)]
#[test]
fn command_permissions_are_per_app_and_per_executable() {
    let _lock = crate::storage::database::test_lock().blocking_lock();
    let temp = tempfile::tempdir().unwrap();
    crate::storage::set_grove_dir_override(Some(temp.path().join("grove")));
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let _entered = runtime.enter();
    let app = create("Commands", "", &store::By::default()).unwrap();
    let id = &app.id;
    let source = source_dir(id);
    let manifest = json!({
        "name": "Commands",
        "access": { "commands": ["/bin/echo", "sleep"] },
        "functions": {"run": {"elevated": "Read all rows"}},
        "roles": {"guest": {"call": ["run", "job"]}}
    });
    std::fs::write(source.join("app.json"), manifest.to_string()).unwrap();
    std::fs::write(
        source.join("server/index.js"),
        r#"
        export default {
            run: (ctx, a) => ctx.exec(a.name, a.args, a.options),
            job: (ctx, a) => ctx.job(a.id, {cancel: a.cancel}),
            access: (ctx) => ctx.access.commands
        }
    "#,
    )
    .unwrap();
    sync(id).unwrap();
    let run = |name: &str, args: Value| call(id, "run", &json!({"name":name,"args":args}), "page");
    let ask = |name: &str| {
        let item = status(id)
            .access
            .into_iter()
            .find(|item| item.name == name)
            .unwrap();
        assert_eq!(item.state, store::State::Declined);
        assert!(item.share.is_none());
        store::Answer {
            kind: item.kind,
            name: item.name,
            value: item.value,
        }
    };
    let echo = ask("/bin/echo");
    let sleep = ask("sleep");
    assert!(run("/bin/echo", json!([])).is_err());
    let stale = store::Answer {
        value: "/bin/sh".into(),
        ..echo.clone()
    };
    assert!(store::decide(id, &[stale], true).is_err());
    store::decide(id, std::slice::from_ref(&echo), true).unwrap();
    assert_eq!(
        call(id, "access", &Value::Null, "page").unwrap(),
        json!(["/bin/echo"])
    );
    assert!(run("sleep", json!(["0"])).is_err());
    assert!(run("/bin/sh", json!([])).is_err());
    let output = run("/bin/echo", json!(["one; two", "$HOME"])).unwrap();
    assert_eq!(output["stdout"], "one; two $HOME\n");
    assert_eq!(output["code"], 0);
    assert!(call_as(id, "guest", "run", &json!({"name":"/bin/echo"})).is_err());
    assert!(call_as(id, "guest", "job", &output).is_err());
    assert!(store::offered(id, &version(id).unwrap().manifest).is_empty());
    store::decide(id, std::slice::from_ref(&sleep), true).unwrap();
    let start = || {
        call(
            id,
            "run",
            &json!({
                "name":"sleep", "args":["30"], "options":{"background":true}
            }),
            "schedule",
        )
        .unwrap()
    };
    let wait = |job: &Value, cancel: bool| {
        let until = Instant::now() + Duration::from_secs(3);
        loop {
            let result = call(
                id,
                "job",
                &json!({"id": job["id"], "cancel": cancel}),
                "page",
            )
            .unwrap();
            if result["state"] != "running" {
                return result;
            }
            assert!(Instant::now() < until);
            std::thread::sleep(Duration::from_millis(10));
        }
    };
    let finished = call(
        id,
        "run",
        &json!({
            "name": "/bin/echo", "args": ["done"], "options": {"background": true}
        }),
        "page",
    )
    .unwrap();
    assert_eq!(wait(&finished, false)["stdout"], "done\n");
    assert_eq!(wait(&start(), true)["state"], "cancelled");
    let job = start();
    store::decide(id, &[sleep], false).unwrap();
    assert_eq!(wait(&job, false)["state"], "cancelled");
    assert!(run("sleep", json!(["0"])).is_err());
    assert!(run("/bin/echo", json!([])).is_ok());
    let group = |future| {
        Some(store::Group {
            kind: store::Kind::Command,
            future,
        })
    };
    let commands = status(id)
        .access
        .into_iter()
        .map(|item| store::Answer {
            kind: item.kind,
            name: item.name,
            value: item.value,
        })
        .collect::<Vec<_>>();
    store::decide_access(id, &commands, true, group(true)).unwrap();
    let job = start();
    store::decide_access(id, &[], false, group(false)).unwrap();
    assert_eq!(wait(&job, false)["state"], "cancelled");
    assert!(run("/bin/echo", json!([])).is_err());
    let other = create("Other", "", &store::By::default()).unwrap();
    assert!(store::allowed(&other.id, &version(id).unwrap().manifest)
        .commands
        .is_empty());
    delete(&other.id).unwrap();
    delete(id).unwrap();
    crate::storage::set_grove_dir_override(None);
}

#[test]
fn grove_calls_what_an_app_schedules() {
    let _lock = crate::storage::database::test_lock().blocking_lock();
    let temp = tempfile::tempdir().unwrap();
    crate::storage::set_grove_dir_override(Some(temp.path().join("grove")));
    let app = create("Quotes", "", &store::By::default()).unwrap();
    let id = app.id.as_str();
    let write = |code: &str| {
        let manifest = json!({
            "name": "Quotes",
            "tables": { "items": { "fields": {} } },
            "schedules": { "pull": "5m" },
        });
        let source = source_dir(id);
        std::fs::write(source.join("app.json"), manifest.to_string()).unwrap();
        std::fs::write(source.join("server/index.js"), code).unwrap();
        sync(id).unwrap();
    };
    write("export default { pull: (ctx, { any }) => ctx.db.table('items').insert({}) }");
    let rows = || {
        let count = json!({ "op": "count", "table": "items" });
        operate(id, &count).unwrap().as_i64().unwrap()
    };
    const MINUTE: i64 = 60_000;
    let start = 1_800_000_000_000;

    assert_eq!(schedule::tick(start), 1);
    assert_eq!((rows(), logs(id, 1)[0].by), (1, "schedule"));
    assert_eq!(schedule::tick(start + 4 * MINUTE), 0);
    assert_eq!(schedule::tick(start + 5 * MINUTE), 1);
    // Asleep for hours: once, not once for each it missed.
    assert_eq!(schedule::tick(start + 500 * MINUTE), 1);
    assert_eq!(schedule::tick(start + 501 * MINUTE), 0);
    // Another Grove that looked at the same moment does not get it too.
    assert_eq!(
        store::claim(id, "pull", 5 * MINUTE, start + 505 * MINUTE),
        Ok(true)
    );
    assert_eq!(
        store::claim(id, "pull", 5 * MINUTE, start + 505 * MINUTE),
        Ok(false)
    );
    assert_eq!(rows(), 3);

    // What went wrong is said until it works again.
    write("export default { pull() { throw new Error('no quotes') } }");
    assert_eq!(schedule::tick(start + 510 * MINUTE), 1);
    let item = || status(id).access.remove(0);
    assert!(item().problem.unwrap().contains("no quotes"));
    write("export default { pull() {} }");
    schedule::tick(start + 515 * MINUTE);
    assert_eq!(item().problem, None);

    let off = store::Answer {
        kind: store::Kind::Schedule,
        name: "pull".into(),
        value: "5m".into(),
    };
    store::decide(id, &[off], false).unwrap();
    assert_eq!(schedule::tick(start + 900 * MINUTE), 0);
    delete(id).unwrap();
    crate::storage::set_grove_dir_override(None);
}

#[test]
fn only_creating_an_app_asks_the_user() {
    use crate::session_approval::{decide, pending, Capability};
    let _lock = crate::storage::database::test_lock().blocking_lock();
    let temp = tempfile::tempdir().unwrap();
    crate::storage::set_grove_dir_override(Some(temp.path().join("grove")));
    let by = |chat: &str| store::By {
        id: chat.into(),
        session: Some(("apps-ask".into(), "t".into())),
    };
    // One thread: the folder override is this thread's.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let made = runtime.block_on(async {
        let create = |allow: bool| async move {
            let name = json!({ "name": " Receipts " });
            let asked = tokio::spawn(tools::call("app_create", by("chat-a"), name));
            while pending("apps-ask", "t").is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            assert!(store::list().unwrap().is_empty());
            let request = pending("apps-ask", "t").remove(0);
            assert_eq!(request.subject, "Receipts");
            let what = Capability::AppCreate;
            decide("apps-ask", "t", "chat-a", what, "Receipts", allow).unwrap();
            asked.await.unwrap()
        };
        assert!(create(false).await.unwrap_err().contains("does not want"));
        assert!(store::list().unwrap().is_empty());
        create(true).await.unwrap()
    });
    let id = made["id"].as_str().unwrap();
    let read = |by| {
        let args = json!({ "app": id, "op": "files.list" });
        runtime.block_on(tools::call("app_data", by, args))
    };
    // Any Agent may use its data, from outside Grove too.
    assert!(read(by("chat-b")).is_ok());
    assert!(read(store::By {
        id: "mcp:x".into(),
        session: None
    })
    .is_ok());
    assert!(pending("apps-ask", "t").is_empty());
    delete(id).unwrap();
    crate::storage::set_grove_dir_override(None);
}
