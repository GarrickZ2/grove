//! Approvals a person grants one chat Session: using their own browser, or
//! their computer. Each Session asks the first time it needs one; the user
//! answers in that Session's chat. Creating an App is asked there too, each time.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::watch;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Capability {
    PersonalBrowser,
    Computer,
    /// Creating one App, named by the subject.
    AppCreate,
    /// Letting other people use an App. Kept with the App (`apps::share`).
    AppRelease,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Approval {
    None,
    Pending,
    Allowed,
    Denied,
}

/// The Session asking, and the Task it belongs to.
#[derive(Debug, Clone)]
pub struct Requester {
    pub project: String,
    pub task: String,
    pub chat: String,
}

struct Entry {
    project: String,
    task: String,
    state: watch::Sender<Approval>,
}

/// Chat, capability, and what it is for when that is not everything.
type Key = (String, Capability, String);

static ENTRIES: LazyLock<Mutex<HashMap<Key, Arc<Entry>>>> = LazyLock::new(Default::default);

fn entry(requester: &Requester, capability: Capability, subject: &str) -> Arc<Entry> {
    ENTRIES
        .lock()
        .unwrap()
        .entry((requester.chat.clone(), capability, subject.to_string()))
        .or_insert_with(|| {
            Arc::new(Entry {
                project: requester.project.clone(),
                task: requester.task.clone(),
                state: watch::channel(Approval::None).0,
            })
        })
        .clone()
}

/// How a request for approval ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Allowed,
    Denied,
    /// Nobody answered in time.
    Unanswered,
}

/// Wait for the user to allow this Session, unless they already did.
pub async fn wait(requester: &Requester, capability: Capability, timeout: Duration) -> Decision {
    let entry = entry(requester, capability, "");
    let mut state = entry.state.subscribe();
    if *state.borrow() == Approval::Allowed {
        return Decision::Allowed;
    }
    entry.state.send_replace(Approval::Pending);
    let decision = answer(&mut state, timeout).await;
    // Another call of this Session may still be waiting on the same card.
    if decision == Decision::Unanswered && entry.state.receiver_count() == 1 {
        entry.state.send_replace(Approval::None);
    }
    decision
}

async fn answer(state: &mut watch::Receiver<Approval>, timeout: Duration) -> Decision {
    let answered = state.wait_for(|state| *state != Approval::Pending);
    match tokio::time::timeout(timeout, answered).await {
        Ok(Ok(state)) if *state == Approval::Allowed => Decision::Allowed,
        Ok(Ok(state)) if *state == Approval::Denied => Decision::Denied,
        _ => Decision::Unanswered,
    }
}

/// Ask about one thing, for this time only. Without an answer in time the card
/// stays, and the next call for the same thing gets what the user said.
pub async fn ask_once(
    requester: &Requester,
    capability: Capability,
    subject: &str,
    timeout: Duration,
) -> Decision {
    let entry = entry(requester, capability, subject);
    let mut state = entry.state.subscribe();
    entry.state.send_if_modified(|state| {
        let ask = *state == Approval::None;
        if ask {
            *state = Approval::Pending;
        }
        ask
    });
    let decision = answer(&mut state, timeout).await;
    if decision != Decision::Unanswered {
        entry.state.send_replace(Approval::None);
    }
    decision
}

/// The user's answer to a Session's pending request.
pub fn decide(
    project: &str,
    task: &str,
    chat: &str,
    capability: Capability,
    subject: &str,
    allow: bool,
) -> Result<(), String> {
    let entries = ENTRIES.lock().unwrap();
    let entry = entries
        .get(&(chat.to_string(), capability, subject.to_string()))
        .filter(|entry| entry.project == project && entry.task == task)
        .ok_or("Nothing is waiting for that answer.")?;
    entry.state.send_replace(if allow {
        Approval::Allowed
    } else {
        Approval::Denied
    });
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    pub chat_id: String,
    pub capability: Capability,
    /// The App it is about, or the name of the one to create.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub subject: String,
}

/// Every request in a Task still waiting for the user.
pub fn pending(project: &str, task: &str) -> Vec<Pending> {
    let entries = ENTRIES.lock().unwrap();
    let mut pending: Vec<Pending> = entries
        .iter()
        .filter(|(_, entry)| {
            entry.project == project
                && entry.task == task
                && *entry.state.borrow() == Approval::Pending
        })
        .map(|((chat, capability, subject), _)| Pending {
            chat_id: chat.clone(),
            capability: *capability,
            subject: subject.clone(),
        })
        .collect();
    pending.sort_by(|a, b| a.chat_id.cmp(&b.chat_id));
    pending
}

#[cfg(test)]
mod tests {
    use super::*;

    fn requester(task: &str, chat: &str) -> Requester {
        Requester {
            project: "approval-test".to_string(),
            task: task.to_string(),
            chat: chat.to_string(),
        }
    }

    #[tokio::test]
    async fn each_session_asks_once_for_itself() {
        let first = requester("t1", "approval-chat-a");
        let second = requester("t1", "approval-chat-b");
        let waiting = tokio::spawn({
            let first = first.clone();
            async move { wait(&first, Capability::Computer, Duration::from_secs(5)).await }
        });
        while pending("approval-test", "t1").is_empty() {
            tokio::task::yield_now().await;
        }
        decide(
            "approval-test",
            "t1",
            &first.chat,
            Capability::Computer,
            "",
            true,
        )
        .unwrap();
        assert_eq!(waiting.await.unwrap(), Decision::Allowed);
        assert_eq!(
            wait(&first, Capability::Computer, Duration::from_millis(10)).await,
            Decision::Allowed
        );
        assert_eq!(
            wait(&second, Capability::Computer, Duration::from_millis(10)).await,
            Decision::Unanswered
        );
        assert_eq!(
            wait(
                &first,
                Capability::PersonalBrowser,
                Duration::from_millis(10)
            )
            .await,
            Decision::Unanswered
        );
    }

    #[tokio::test]
    async fn a_refusal_is_not_a_timeout() {
        let asking = requester("t2", "approval-chat-c");
        let waiting = tokio::spawn({
            let asking = asking.clone();
            async move { wait(&asking, Capability::Computer, Duration::from_secs(5)).await }
        });
        while pending("approval-test", "t2").is_empty() {
            tokio::task::yield_now().await;
        }
        decide(
            "approval-test",
            "t2",
            &asking.chat,
            Capability::Computer,
            "",
            false,
        )
        .unwrap();
        assert_eq!(waiting.await.unwrap(), Decision::Denied);
    }

    #[tokio::test]
    async fn no_answer_is_never_a_refusal() {
        let asking = requester("t4", "approval-chat-e");
        let first = tokio::spawn({
            let asking = asking.clone();
            async move { wait(&asking, Capability::Computer, Duration::from_millis(80)).await }
        });
        tokio::time::sleep(Duration::from_millis(40)).await;
        let second = wait(&asking, Capability::Computer, Duration::from_millis(80)).await;
        assert_eq!(first.await.unwrap(), Decision::Unanswered);
        assert_eq!(second, Decision::Unanswered);
        assert!(pending("approval-test", "t4").is_empty());
    }

    #[tokio::test]
    async fn a_late_answer_counts_once() {
        let asking = requester("t5", "approval-chat-f");
        let ask = || {
            ask_once(
                &asking,
                Capability::AppCreate,
                "Receipts",
                Duration::from_millis(20),
            )
        };
        let say = |allow| {
            decide(
                "approval-test",
                "t5",
                &asking.chat,
                Capability::AppCreate,
                "Receipts",
                allow,
            )
            .unwrap()
        };
        assert_eq!(ask().await, Decision::Unanswered);
        assert_eq!(pending("approval-test", "t5")[0].subject, "Receipts");
        say(true);
        assert_eq!(ask().await, Decision::Allowed);
        assert_eq!(ask().await, Decision::Unanswered);
        say(false);
        assert_eq!(ask().await, Decision::Denied);
        assert!(pending("approval-test", "t5").is_empty());
    }

    #[test]
    fn another_task_cannot_answer() {
        let _ = entry(
            &requester("t3", "approval-chat-d"),
            Capability::Computer,
            "",
        );
        assert!(decide(
            "approval-test",
            "other",
            "approval-chat-d",
            Capability::Computer,
            "",
            true
        )
        .is_err());
    }
}
