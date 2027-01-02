//! The owner grants a program, not a shell string. The runner can supply
//! arguments but never a different path, working directory or environment.

use super::{host::Scope, live, store};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::{oneshot, watch};

const MAX_RUNNING: usize = 8;
const HISTORY: usize = 32;
const OUTPUT_LIMIT: usize = 256 * 1024;

pub(super) fn resolve(name: &str) -> Result<String, String> {
    let path = crate::check::resolve_program(name)
        .filter(|path| path.is_absolute())
        .ok_or_else(|| format!("Cannot find the executable `{name}`"))?;
    // Preserve the executable's name (some programs dispatch on argv[0]).
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| "The executable path is not UTF-8".into())
}

#[derive(Default)]
pub(super) struct Jobs(VecDeque<Job>);

struct Job {
    id: String,
    command: String,
    cancel: Option<oneshot::Sender<()>>,
    result: watch::Receiver<Value>,
}

impl Job {
    fn running(&self) -> bool {
        self.result.borrow()["state"] == "running"
    }

    fn cancel(&mut self) {
        if let Some(sender) = self.cancel.take() {
            let _ = sender.send(());
        }
    }
}

impl Jobs {
    pub fn cancel(&mut self, command: &str) {
        for job in &mut self.0 {
            if job.command == command {
                job.cancel();
            }
        }
    }

    pub fn retain_commands(&mut self, commands: &[String]) {
        for job in &mut self.0 {
            if !commands.contains(&job.command) {
                job.cancel();
            }
        }
    }

    fn status(&mut self, id: &str, cancel: bool) -> Result<Value, String> {
        let job = self
            .0
            .iter_mut()
            .find(|job| job.id == id)
            .ok_or("Unknown job")?;
        if cancel {
            job.cancel();
        }
        Ok(job.result.borrow().clone())
    }
}

#[derive(Deserialize)]
struct Request {
    command: String,
    args: Vec<String>,
    options: Options,
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Options {
    background: bool,
    timeout_ms: Option<u64>,
}

pub(super) fn handle(scope: &Scope<'_>, message: &Value) -> Result<Value, String> {
    let id = scope
        .reach
        .app_id
        .as_deref()
        .filter(|_| scope.caller.limits.is_none())
        .ok_or("Only the app owner can run commands")?;
    let app = live(id);
    if message["op"] == "job" {
        let job = message["id"].as_str().ok_or("Expected a job ID")?;
        return app
            .jobs
            .lock()
            .unwrap()
            .status(job, message["options"]["cancel"] == true);
    }
    let request: Request =
        serde_json::from_value(message.clone()).map_err(|error| error.to_string())?;
    let name = &request.command;
    if !scope.manifest.access.commands.contains(name) {
        return Err(format!("Declare `{name}` in access.commands first"));
    }
    let background = request.options.background;
    let limit = if background { 3_600_000 } else { 45_000 };
    let timeout = request.options.timeout_ms.unwrap_or(limit);
    if timeout == 0 || timeout > limit {
        return Err(format!("timeout_ms must be between 1 and {limit}"));
    }
    let runtime = tokio::runtime::Handle::try_current().map_err(|error| error.to_string())?;
    let mut jobs = app.jobs.lock().unwrap();
    // Serialize the last permission check and spawn with revocation. A call
    // already in progress may still hold the previous version's manifest.
    let declared = app
        .version
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|version| version.manifest.access.commands.contains(name));
    let path = resolve(name)?;
    if !declared || !store::command_allowed(id, name, &path)? {
        return Err(format!("Allow `{name}` on the app's page first"));
    }
    if jobs.0.iter().filter(|job| job.running()).count() >= MAX_RUNNING {
        return Err("Too many commands running in this app".into());
    }
    if jobs.0.len() >= HISTORY {
        let index = jobs
            .0
            .iter()
            .position(|job| !job.running())
            .ok_or("Too many jobs")?;
        jobs.0.remove(index);
    }
    std::fs::create_dir_all(scope.files).map_err(|error| error.to_string())?;
    let child = crate::tmux::spawn_app_command(&path, &request.args, scope.files)
        .map_err(|error| format!("Could not start {name}: {error}"))?;
    let job_id = uuid::Uuid::new_v4().to_string();
    let (cancel, stop) = oneshot::channel();
    let (send, mut result) = watch::channel(json!({"id":job_id,"state":"running"}));
    jobs.0.push_back(Job {
        id: job_id.clone(),
        command: request.command,
        cancel: Some(cancel),
        result: result.clone(),
    });
    runtime.spawn(async move {
        let mut value = run(child, stop, Duration::from_millis(timeout)).await;
        value["id"] = json!(job_id);
        send.send_replace(value);
    });
    drop(jobs);
    if !background {
        runtime
            .block_on(result.changed())
            .map_err(|_| "Command stopped unexpectedly")?;
    }
    let value = result.borrow().clone();
    Ok(value)
}

async fn output(mut pipe: impl AsyncRead + Unpin) -> std::io::Result<(String, bool)> {
    let mut bytes = Vec::new();
    let mut buffer = [0; 8192];
    let mut truncated = false;
    loop {
        let count = pipe.read(&mut buffer).await?;
        if count == 0 {
            return Ok((String::from_utf8_lossy(&bytes).into_owned(), truncated));
        }
        let keep = count.min(OUTPUT_LIMIT - bytes.len());
        bytes.extend_from_slice(&buffer[..keep]);
        truncated |= keep < count;
    }
}

async fn run(
    mut child: tokio::process::Child,
    mut stop: oneshot::Receiver<()>,
    timeout: Duration,
) -> Value {
    let tree = crate::platform::ProcessTree::adopt(&child);
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    let finished = async {
        let (status, (stdout, out_cut), (stderr, err_cut)) =
            tokio::try_join!(child.wait(), output(stdout), output(stderr))?;
        Ok::<_, std::io::Error>(json!({
            "state": "finished", "code": status.code(), "ok": status.success(),
            "stdout": stdout, "stderr": stderr, "truncated": out_cut || err_cut,
        }))
    };
    let state = tokio::select! {
        result = finished => match result {
            Ok(value) => return value,
            Err(error) => json!({"state":"failed","error":error.to_string()}),
        },
        _ = &mut stop => json!({"state":"cancelled"}),
        _ = tokio::time::sleep(timeout) => json!({"state":"timed_out"}),
    };
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        // The launcher put this command in its own process group.
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
    }
    tree.terminate();
    let _ = child.kill().await;
    state
}
