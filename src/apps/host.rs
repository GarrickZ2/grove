//! The trusted side of a call: starts the sandboxed runner, answers what it
//! asks for after checking it, and stops it when it goes over its limits.

use super::manifest::{Grant, Level, Manifest, Reach, Role};
use super::store::{OpenFolder, Reachable};
use super::visitors::{within, SLOW};
use super::{access, data, runner};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

const JS_MS: u64 = 2000;
/// Time the runner may take, not counting what Grove does for it.
const RUN_MAX: Duration = Duration::from_millis(2500);
/// Reading many files or a slow server: the whole call, all included.
const CALL_MAX: Duration = Duration::from_secs(60);
/// One call is one transaction, so other calls of the App wait for it.
const DB_MAX: Duration = Duration::from_millis(500);
const MEMORY_MAX: u64 = 160 << 20;
const LINE_MAX: u64 = 16 << 20;
const OPS_MAX: usize = 5000;
const LOG_MAX: usize = 4000;
/// What one visitor may do in a minute, apart from reading.
const CHANGES_PER_MINUTE: u32 = 60;
const FETCHES_PER_MINUTE: u32 = 120;
/// The same for all visitors of an App: the requests come from the user's address.
const APP_FETCHES_PER_MINUTE: u32 = 600;
/// What all visitors of an App may write in the user's folders in a day.
const FOLDER_BYTES_PER_DAY: u64 = 500 << 20;

/// What the owner had when they shared the App and did not want seen.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Hidden {
    /// The last of the owner's rows that are hidden, for each table.
    pub tables: BTreeMap<String, i64>,
    /// Paths in the App's files.
    pub files: BTreeSet<PathBuf>,
}

/// Who a call is for.
#[derive(Debug, Clone)]
pub struct Caller {
    pub id: String,
    pub name: String,
    pub role: String,
    /// What the role may touch. The owner has none and may touch everything.
    pub limits: Option<Role>,
    pub hidden: Hidden,
    /// Someone from outside, held to so much a minute.
    pub metered: bool,
}

impl Caller {
    pub fn owner() -> Self {
        Self {
            id: "owner".into(),
            name: "Owner".into(),
            role: "owner".into(),
            limits: None,
            hidden: Hidden::default(),
            metered: false,
        }
    }

    fn may_change(&self, outcome: &Outcome) -> Result<(), String> {
        // Once for each call, however much it changes.
        if self.metered
            && !outcome.changed
            && !within(format!("change:{}", self.id), CHANGES_PER_MINUTE)
        {
            return Err(SLOW.into());
        }
        Ok(())
    }

    fn may_fetch(&self, files: &Path) -> Result<(), String> {
        if self.metered
            && !(within(format!("fetch:{}", self.id), FETCHES_PER_MINUTE)
                && within(format!("fetch:{}", files.display()), APP_FETCHES_PER_MINUTE))
        {
            return Err(SLOW.into());
        }
        Ok(())
    }

    fn table(&self, name: &str) -> Grant {
        self.limits
            .as_ref()
            .map_or(Grant::ALL, |role| role.table(name))
    }

    /// The files this person sees as `ctx.files`. Someone limited to their own
    /// has a folder of their own.
    fn files(&self, all: &Path, write: bool) -> Result<PathBuf, String> {
        let grant = self.limits.as_ref().map_or(Grant::ALL, Role::files);
        match if write { grant.write } else { grant.read } {
            Reach::All => Ok(all.to_path_buf()),
            Reach::Own => Ok(all.join("visitors").join(&self.id)),
            Reach::None => Err("your role can't use files".into()),
        }
    }

    /// Whether `path` in the folder this person sees is one kept from them.
    fn kept_from(&self, all: &Path, root: &Path, path: &str) -> bool {
        let path = root.join(path);
        path.exists()
            && (self.hidden.files.iter()).any(|hidden| access::same_file(&all.join(hidden), &path))
    }

    /// Take what is kept from them out of a list, and folders with nothing else.
    fn visible(&self, all: &Path, folder: &Path, mut entries: Value) -> Value {
        if self.hidden.files.is_empty() {
            return entries;
        }
        let hidden = |path: &Path| {
            path.strip_prefix(all)
                .is_ok_and(|path| self.hidden.files.contains(path))
        };
        if let Some(list) = entries.as_array_mut() {
            list.retain(|entry| {
                let path = folder.join(entry["name"].as_str().unwrap_or(""));
                if entry["isFolder"] == true {
                    let inside = access::walkdir_files(&path);
                    inside.is_empty() || inside.iter().any(|(file, _)| !hidden(file))
                } else {
                    !hidden(&path)
                }
            });
        }
        entries
    }
}

/// What a call may touch.
pub struct Scope<'a> {
    pub manifest: &'a Manifest,
    pub source: &'a str,
    pub db: &'a Mutex<Connection>,
    pub files: &'a Path,
    /// Folders and hosts open to this caller.
    pub reach: &'a Reachable,
    pub caller: &'a Caller,
    /// `app.json` lets this function past the caller's role.
    pub elevated: bool,
}

#[derive(Debug, Default, PartialEq)]
pub struct Outcome {
    pub result: Option<Value>,
    pub error: Option<String>,
    /// The error is the App's own words for its user.
    pub user_error: bool,
    pub logs: Vec<String>,
    /// The call changed the App's data or files.
    pub changed: bool,
}

/// The clocks the watchdog reads.
struct Guard {
    done: AtomicBool,
    stopped: Mutex<Option<&'static str>>,
    started: Instant,
    /// Runner time so far, and since when it has been running again.
    run: Mutex<(Duration, Option<Instant>)>,
    db_since: Mutex<Option<Instant>>,
}

impl Guard {
    fn over(&self, pid: u32) -> Option<&'static str> {
        let run = {
            let run = self.run.lock().unwrap();
            run.0 + run.1.map_or(Duration::ZERO, |since| since.elapsed())
        };
        if run > RUN_MAX || self.started.elapsed() > CALL_MAX {
            return Some("Stopped: it took too long");
        }
        if self
            .db_since
            .lock()
            .unwrap()
            .is_some_and(|since| since.elapsed() > DB_MAX)
        {
            return Some("Stopped: it kept the database busy for more than half a second");
        }
        (resident_bytes(pid) > MEMORY_MAX).then_some("Stopped: it used too much memory")
    }

    fn pause(&self) {
        let mut run = self.run.lock().unwrap();
        if let Some(since) = run.1.take() {
            run.0 += since.elapsed();
        }
    }

    fn resume(&self) {
        self.run.lock().unwrap().1 = Some(Instant::now());
    }

    fn stopped(&self) -> Option<String> {
        self.stopped.lock().unwrap().map(str::to_string)
    }
}

/// Run one function. Blocking; call it off the async runtime, inside one.
pub fn call(scope: &Scope, function: &str, args: &Value) -> Outcome {
    run(scope, Some(function), args)
}

/// Load the code without calling anything; the result lists its functions.
pub fn check(scope: &Scope) -> Outcome {
    run(scope, None, &Value::Null)
}

fn run(scope: &Scope, function: Option<&str>, args: &Value) -> Outcome {
    let mut outcome = Outcome::default();
    let mut child = match spawn() {
        Ok(child) => child,
        Err(error) => {
            outcome.error = Some(format!("could not start the app: {error}"));
            return outcome;
        }
    };
    let pid = child.id();
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        outcome.error = Some("could not start the app".into());
        return outcome;
    };
    let guard = Arc::new(Guard {
        done: AtomicBool::new(false),
        stopped: Mutex::new(None),
        started: Instant::now(),
        run: Mutex::new((Duration::ZERO, Some(Instant::now()))),
        db_since: Mutex::new(None),
    });
    let child = Arc::new(Mutex::new(child));
    // On its own thread: a runner that floods the pipe, or never reads what it
    // asked for, must not be able to put this check off.
    let watchdog = std::thread::spawn({
        let (guard, child) = (guard.clone(), child.clone());
        move || {
            while !guard.done.load(Ordering::SeqCst) {
                if let Some(why) = guard.over(pid) {
                    *guard.stopped.lock().unwrap() = Some(why);
                    let _ = child.lock().unwrap().kill();
                    return;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    });
    let request = json!({
        "source": scope.source,
        "function": function,
        "args": args,
        "ms": JS_MS,
        "user": {
            "id": scope.caller.id,
            "name": scope.caller.name,
            "role": scope.caller.role,
            "isOwner": scope.caller.limits.is_none(),
        },
        "access": scope.reach.view(),
        "elevated": scope.elevated,
        "folders": scope.manifest.access.folders.keys().collect::<Vec<_>>(),
    });
    match drive(scope, stdin, stdout, &request, &guard, &mut outcome) {
        Ok(result) => outcome.result = Some(result),
        Err(error) => {
            outcome.error = Some(error);
            outcome.changed = false;
        }
    }
    guard.done.store(true, Ordering::SeqCst);
    let _ = watchdog.join();
    let mut child = child.lock().unwrap();
    let _ = child.kill();
    let _ = child.wait();
    outcome
}

fn drive(
    scope: &Scope,
    mut stdin: std::process::ChildStdin,
    stdout: std::process::ChildStdout,
    request: &Value,
    guard: &Guard,
    outcome: &mut Outcome,
) -> Result<Value, String> {
    // Bounded to one waiting message, so a flood stays in the pipe.
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let mut line = Vec::new();
            let read = reader
                .by_ref()
                .take(LINE_MAX + 1)
                .read_until(b'\n', &mut line)
                .unwrap_or(0);
            if read == 0 {
                return;
            }
            let message = if read as u64 > LINE_MAX {
                Err("Stopped: it sent more than 16 MB at once".to_string())
            } else {
                serde_json::from_slice::<Value>(&line)
                    .map_err(|_| "The app stopped unexpectedly".to_string())
            };
            // The test harness prints its own lines before the runner starts.
            if cfg!(test) && !line.starts_with(b"{") {
                continue;
            }
            let failed = message.is_err();
            if tx.send(message).is_err() || failed {
                return;
            }
        }
    });
    let gone = || {
        guard
            .stopped()
            .unwrap_or_else(|| "The app stopped unexpectedly".into())
    };
    let next = || rx.recv().unwrap_or_else(|_| Err(gone()));

    let ready = next()?;
    if let Some(error) = ready["fail"].as_str() {
        return Err(error.into());
    }
    writeln!(stdin, "{request}").map_err(|_| gone())?;

    let mut transaction: Option<Transaction> = None;
    let mut operations = 0;
    loop {
        let message = next()?;
        if let Some(why) = guard.stopped() {
            return Err(why);
        }
        if let Some(result) = message.get("done") {
            if let Some(transaction) = transaction.take() {
                transaction.commit(guard)?;
            }
            return Ok(result.clone());
        }
        if let Some(error) = message.get("fail") {
            outcome.user_error = message["user"] == true;
            return Err(error.as_str().unwrap_or("The app failed").to_string());
        }
        operations += 1;
        if operations > OPS_MAX {
            return Err("Stopped: it did more than 5000 operations in one call".into());
        }
        guard.pause();
        let answer = answer(scope, &message, &mut transaction, guard, outcome);
        guard.resume();
        let reply = match answer {
            Ok(value) => json!({ "ok": value }),
            Err(error) => json!({ "error": error }),
        };
        writeln!(stdin, "{reply}").map_err(|_| gone())?;
    }
}

/// Rolls back unless committed.
struct Transaction<'a> {
    conn: MutexGuard<'a, Connection>,
    wrote: bool,
    open: bool,
}

impl<'a> Transaction<'a> {
    fn begin(db: &'a Mutex<Connection>, guard: &Guard) -> Result<Self, String> {
        let conn = db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        conn.execute_batch("BEGIN IMMEDIATE")
            .map_err(|error| error.to_string())?;
        *guard.db_since.lock().unwrap() = Some(Instant::now());
        Ok(Self {
            conn,
            wrote: false,
            open: true,
        })
    }

    fn commit(mut self, guard: &Guard) -> Result<(), String> {
        self.conn
            .execute_batch("COMMIT")
            .map_err(|error| error.to_string())?;
        self.open = false;
        *guard.db_since.lock().unwrap() = None;
        Ok(())
    }
}

impl Drop for Transaction<'_> {
    fn drop(&mut self) {
        if self.open {
            let _ = self.conn.execute_batch("ROLLBACK");
        }
    }
}

fn answer<'a>(
    scope: &Scope<'a>,
    message: &Value,
    transaction: &mut Option<Transaction<'a>>,
    guard: &Guard,
    outcome: &mut Outcome,
) -> Result<Value, String> {
    let op = message["op"].as_str().unwrap_or("");
    let path = message["path"].as_str().unwrap_or("");
    let base64 = message["base64"] == true;
    match op {
        "log" => {
            let text: String = message["text"]
                .as_str()
                .unwrap_or("")
                .chars()
                .take(LOG_MAX)
                .collect();
            if outcome.logs.len() < 200 {
                outcome.logs.push(text);
            }
            Ok(Value::Null)
        }
        "all" | "count" | "insert" | "update" | "remove" => {
            if transaction.is_none() {
                *transaction = Some(Transaction::begin(scope.db, guard)?);
            }
            let transaction = transaction.as_mut().ok_or("no database")?;
            let table = message["table"].as_str().unwrap_or("");
            // The sandbox only asks; whether this function may is decided here.
            let grant = match message["elevated"] == true {
                true if scope.elevated => Grant::ALL,
                true => return Err("this function is not elevated in app.json".into()),
                false => scope.caller.table(table),
            };
            let kept = scope.caller.hidden.tables.get(table).copied();
            let who = data::Who {
                id: &scope.caller.id,
                grant,
                hidden: kept.filter(|_| message["elevated"] != true).unwrap_or(0),
            };
            if data::is_write(op) {
                scope.caller.may_change(outcome)?;
            }
            let result = data::run(&transaction.conn, scope.manifest, &who, message)?;
            if data::is_write(op) {
                transaction.wrote = true;
                outcome.changed = true;
            }
            Ok(result)
        }
        // Files, folders and the network can be slow. The database is let go
        // first, which only a call that has not written yet can do.
        _ => {
            if let Some(open) = transaction.take() {
                if open.wrote {
                    *transaction = Some(open);
                    return Err(
                        "read files, folders and the network before writing to ctx.db".into(),
                    );
                }
                open.commit(guard)?;
            }
            let files = |write| {
                let root = scope.caller.files(scope.files, write)?;
                if op != "files.list" && scope.caller.kept_from(scope.files, &root, path) {
                    return Err(format!("{path} is not available"));
                }
                Ok(root)
            };
            match op {
                "files.list" => match files(false)? {
                    root if root.exists() => {
                        let entries = access::list(&root, path)?;
                        // Built from what is on disk, as the hidden paths are.
                        let folder = root.join(path).components().collect::<PathBuf>();
                        Ok(scope.caller.visible(scope.files, &folder, entries))
                    }
                    _ => Ok(json!([])),
                },
                "files.read" => access::read(&files(false)?, path, base64),
                "files.write" => {
                    let root = files(true)?;
                    scope.caller.may_change(outcome)?;
                    outcome.changed = true;
                    access::write(
                        scope.files,
                        &root,
                        path,
                        message["content"]
                            .as_str()
                            .ok_or("content must be a string")?,
                        base64,
                    )
                }
                "files.remove" => {
                    let root = files(true)?;
                    scope.caller.may_change(outcome)?;
                    outcome.changed = true;
                    access::remove(&root, path)
                }
                "folder.list" | "folder.read" => {
                    let name = message["folder"].as_str().unwrap_or("");
                    let root = &open_folder(scope, name)?.path;
                    // People from outside don't learn of hidden files.
                    let guest = scope.caller.limits.is_some();
                    if guest {
                        access::refuse_hidden(root, path)?;
                    }
                    match (op, guest) {
                        ("folder.list", true) => {
                            access::list(root, path).map(access::without_hidden)
                        }
                        ("folder.list", false) => access::list(root, path),
                        _ => access::read(root, path, base64),
                    }
                }
                "folder.write" | "folder.remove" => {
                    let name = message["folder"].as_str().unwrap_or("");
                    let folder = open_folder(scope, name)?;
                    if folder.level < Level::Write {
                        return Err(format!("the folder `{name}` is read only here"));
                    }
                    scope.caller.may_change(outcome)?;
                    if op == "folder.remove" {
                        let removed = access::folder_remove(&folder.path, path)?;
                        outcome.changed = true;
                        return Ok(removed);
                    }
                    let content = message["content"]
                        .as_str()
                        .ok_or("content must be a string")?;
                    let guest = scope.caller.limits.is_some();
                    if guest {
                        spend(scope.files, content.len() as u64)?;
                    }
                    access::folder_write(&folder.path, path, content, base64, guest)?;
                    outcome.changed = true;
                    Ok(json!(true))
                }
                "exec" | "job" => super::commands::handle(scope, message),
                "fetch" => {
                    let handle =
                        tokio::runtime::Handle::try_current().map_err(|error| error.to_string())?;
                    let network = &scope.manifest.access.network;
                    let declared: Vec<String> =
                        network.iter().map(|host| host.host.clone()).collect();
                    let hosts = &scope.reach.hosts;
                    access::host_allowed(message["url"].as_str().unwrap_or(""), &declared)?;
                    access::host_allowed(message["url"].as_str().unwrap_or(""), hosts)
                        .map_err(|_| "the user has not allowed this host".to_string())?;
                    scope.caller.may_fetch(scope.files)?;
                    handle.block_on(access::fetch(message, hosts))
                }
                other => Err(format!("unknown operation `{other}`")),
            }
        }
    }
}

fn open_folder<'a>(scope: &Scope<'a>, name: &str) -> Result<&'a OpenFolder, String> {
    (scope.reach.folders.iter())
        .find(|folder| folder.name == name)
        .ok_or_else(|| format!("the user has not allowed the folder `{name}`"))
}

/// Count what visitors write in the user's folders, for the App with these files.
fn spend(files: &Path, bytes: u64) -> Result<(), String> {
    static SPENT: LazyLock<Mutex<HashMap<PathBuf, (Instant, u64)>>> =
        LazyLock::new(Default::default);
    let mut spent = SPENT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let entry = (spent.entry(files.to_path_buf())).or_insert((Instant::now(), 0));
    if entry.0.elapsed() > Duration::from_secs(24 * 60 * 60) {
        *entry = (Instant::now(), 0);
    }
    if entry.1 + bytes > FOLDER_BYTES_PER_DAY {
        return Err("people have added 500 MB to this app's folders today; try tomorrow".into());
    }
    entry.1 += bytes;
    Ok(())
}

fn spawn() -> std::io::Result<Child> {
    let mut command = Command::new(std::env::current_exe()?);
    #[cfg(not(test))]
    command.arg(runner::ARG);
    // Under `cargo test` this executable is the test harness; one of its
    // tests is the runner.
    #[cfg(test)]
    {
        let _ = runner::ARG;
        command.args([
            "apps::tests::runner_process",
            "--exact",
            "--ignored",
            "--nocapture",
            "--test-threads=1",
        ]);
    }
    command
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    command.current_dir("/");
    // Windows needs it to start any process.
    #[cfg(windows)]
    if let Some(root) = std::env::var_os("SystemRoot") {
        command.env("SystemRoot", root);
    }
    crate::platform::detach_from_terminal(&mut command);
    command.spawn()
}

#[cfg(target_os = "macos")]
fn resident_bytes(pid: u32) -> u64 {
    unsafe {
        let mut info: libc::proc_taskinfo = std::mem::zeroed();
        let size = std::mem::size_of_val(&info) as i32;
        let read = libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTASKINFO,
            0,
            (&mut info as *mut libc::proc_taskinfo).cast(),
            size,
        );
        if read == size {
            info.pti_resident_size
        } else {
            0
        }
    }
}

#[cfg(target_os = "linux")]
fn resident_bytes(pid: u32) -> u64 {
    std::fs::read_to_string(format!("/proc/{pid}/statm"))
        .ok()
        .and_then(|text| text.split_whitespace().nth(1)?.parse::<u64>().ok())
        .map_or(0, |pages| pages * 4096)
}

/// QuickJS's own limit still holds.
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn resident_bytes(_pid: u32) -> u64 {
    0
}
