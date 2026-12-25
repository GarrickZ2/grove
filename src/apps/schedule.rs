//! Functions an App has Grove call by itself (`schedules` in `app.json`), with
//! no window open and no Agent involved.

use super::store::{self, Kind, State};
use super::{current_dir, manifest};
use serde_json::json;
use std::collections::HashSet;
use std::sync::{LazyLock, Mutex, Once};
use std::time::Duration;

const TICK: Duration = Duration::from_secs(10);

type Job = (String, String);

/// Calls that have not ended: the next one waits for them.
static RUNNING: LazyLock<Mutex<HashSet<Job>>> = LazyLock::new(Default::default);

struct Running(Job);

impl Running {
    fn start(job: &Job) -> Option<Self> {
        let mut running = RUNNING.lock().unwrap_or_else(|p| p.into_inner());
        running.insert(job.clone()).then(|| Self(job.clone()))
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let mut running = RUNNING.lock().unwrap_or_else(|p| p.into_inner());
        running.remove(&self.0);
    }
}

/// Inside a tokio runtime.
pub fn start() {
    static STARTED: Once = Once::new();
    STARTED.call_once(|| {
        tokio::spawn(async {
            loop {
                tokio::time::sleep(TICK).await;
                let now = chrono::Utc::now().timestamp_millis();
                let due = tokio::task::spawn_blocking(move || due(now)).await;
                for job in due.unwrap_or_default() {
                    tokio::task::spawn_blocking(move || run(job));
                }
            }
        });
    });
}

/// What to call now, already claimed. After a sleep that is one call, not
/// every one that was missed.
fn due(now: i64) -> Vec<Running> {
    let mut due = Vec::new();
    for app in store::list().unwrap_or_default() {
        let file = current_dir(&app.id).join(manifest::FILE);
        let Some(manifest) = std::fs::read_to_string(file)
            .ok()
            .and_then(|text| manifest::parse(&text).ok())
            .filter(|manifest| !manifest.schedules.is_empty())
        else {
            continue;
        };
        for item in store::access(&app.id, &manifest) {
            if item.kind != Kind::Schedule || item.state != State::Allowed {
                continue;
            }
            let Some(every) = manifest::interval(&item.value) else {
                continue;
            };
            let Some(running) = Running::start(&(app.id.clone(), item.name)) else {
                continue;
            };
            let (id, function) = &running.0;
            match store::claim(id, function, every.as_millis() as i64, now) {
                Ok(true) => due.push(running),
                Ok(false) => {}
                Err(error) => eprintln!("[apps] could not schedule {function} of {id}: {error}"),
            }
        }
    }
    due
}

fn run(job: Running) {
    let (id, function) = &job.0;
    let result = super::call(id, function, &json!({}), "schedule");
    let _ = store::finished(id, function, result.err().as_deref());
}

/// One look at the time `now`, waiting for what it starts.
#[cfg(test)]
pub fn tick(now: i64) -> usize {
    let due = due(now);
    let count = due.len();
    due.into_iter().for_each(run);
    count
}
