//! The trusted side of a call: starts the sandboxed runner, answers what it
//! asks for after checking it, and stops it when it goes over its limits.

use super::manifest::Manifest;
use super::{access, data, runner};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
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

/// What a call may touch.
pub struct Scope<'a> {
    pub manifest: &'a Manifest,
    pub source: &'a str,
    pub db: &'a Mutex<Connection>,
    pub files: &'a Path,
    /// Folders the user allowed, by the name code uses.
    pub folders: &'a [(String, PathBuf)],
    /// Hosts the user allowed.
    pub hosts: &'a [String],
}

#[derive(Debug, Default, PartialEq)]
pub struct Outcome {
    pub result: Option<Value>,
    pub error: Option<String>,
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
        "user": { "id": "owner", "role": "owner" },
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
            let result = data::run(&transaction.conn, scope.manifest, "owner", message)?;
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
            match op {
                "files.list" if !scope.files.exists() => Ok(json!([])),
                "files.list" => access::list(scope.files, path),
                "files.read" => access::read(scope.files, path, base64),
                "files.write" => {
                    outcome.changed = true;
                    access::write(
                        scope.files,
                        path,
                        message["content"]
                            .as_str()
                            .ok_or("content must be a string")?,
                        base64,
                    )
                }
                "files.remove" => {
                    outcome.changed = true;
                    access::remove(scope.files, path)
                }
                "folder.list" | "folder.read" => {
                    let name = message["folder"].as_str().unwrap_or("");
                    let (_, root) = scope
                        .folders
                        .iter()
                        .find(|(allowed, _)| allowed == name)
                        .ok_or_else(|| format!("the user has not allowed the folder `{name}`"))?;
                    if op == "folder.list" {
                        access::list(root, path)
                    } else {
                        access::read(root, path, base64)
                    }
                }
                "fetch" => {
                    let handle =
                        tokio::runtime::Handle::try_current().map_err(|error| error.to_string())?;
                    let declared = &scope.manifest.access.network;
                    access::host_allowed(message["url"].as_str().unwrap_or(""), declared)?;
                    access::host_allowed(message["url"].as_str().unwrap_or(""), scope.hosts)
                        .map_err(|_| "the user has not allowed this host".to_string())?;
                    handle.block_on(access::fetch(message, scope.hosts))
                }
                other => Err(format!("unknown operation `{other}`")),
            }
        }
    }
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
