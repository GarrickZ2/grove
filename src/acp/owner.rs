//! Which Grove runs a Session that this one can only read. Several can be open
//! on one computer, and a Session belongs to the one that opened it first.

use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;

/// One of the Groves on this computer, as people tell them apart.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionOwner {
    /// "desktop", "remote" or "web"; none for a process that serves nobody.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
}

#[cfg(feature = "gui")]
static DESKTOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// This process is the desktop app, with a server of its own.
#[cfg(feature = "gui")]
pub fn mark_desktop() {
    DESKTOP.store(true, std::sync::atomic::Ordering::Relaxed);
}

fn is_desktop() -> bool {
    #[cfg(feature = "gui")]
    return DESKTOP.load(std::sync::atomic::Ordering::Relaxed);
    #[cfg(not(feature = "gui"))]
    false
}

impl SessionOwner {
    pub(super) fn this_process() -> Self {
        let port = crate::hooks::ACTIVE_BASE_URL
            .get()
            .and_then(|url| url.rsplit(':').next()?.trim_end_matches('/').parse().ok());
        let kind = if is_desktop() {
            Some("desktop")
        } else if crate::hooks::os_render_disabled() {
            Some("remote")
        } else if port.is_some() {
            Some("web")
        } else {
            None
        };
        Self {
            kind: kind.map(str::to_owned),
            port,
        }
    }

    /// For the terminal app: `Grove Remote (port 3900)`.
    pub fn label(&self) -> String {
        let name = match self.kind.as_deref() {
            Some("desktop") => "The Grove desktop app",
            Some("remote") => "Grove Remote",
            Some("web") => "Grove Web",
            _ => "Another Grove",
        };
        match self.port {
            Some(port) => format!("{name} (port {port})"),
            None => name.to_owned(),
        }
    }
}

/// Who runs the Session behind `sock`, and whether a turn is going on there.
/// None when it doesn't say: a Grove from before it could be asked, or a stuck one.
pub async fn ask(sock: &Path) -> Option<(SessionOwner, bool)> {
    let answer = super::send_socket_command(sock, &super::SocketCommand::Status);
    match tokio::time::timeout(Duration::from_secs(1), answer).await {
        Ok(Ok(super::SocketResponse::Status { owner, busy })) => Some((owner, busy)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_owner_is_named_as_far_as_it_is_known() {
        let owner = |kind: &str, port| SessionOwner {
            kind: Some(kind.into()),
            port,
        };
        assert_eq!(
            owner("remote", Some(3900)).label(),
            "Grove Remote (port 3900)"
        );
        assert_eq!(owner("desktop", None).label(), "The Grove desktop app");
        assert_eq!(owner("something new", None).label(), "Another Grove");
        assert_eq!(SessionOwner::default().label(), "Another Grove");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_owner_says_who_it_is_and_whether_it_is_busy() {
        use std::sync::atomic::Ordering;
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("s.sock");
        let listener = tokio::net::UnixListener::bind(&sock).unwrap();
        let key = format!("owner-{}", uuid::Uuid::new_v4());
        let (handle, _updates, _guard) =
            super::super::new_handle_for_test(&key, "project", "task", "chat");
        for busy in [false, true] {
            handle.is_busy.store(busy, Ordering::Relaxed);
            let serve = async {
                let (stream, _) = listener.accept().await.unwrap();
                super::super::handle_socket_connection(stream, &handle)
                    .await
                    .unwrap();
            };
            let (answer, ()) = tokio::join!(ask(&sock), serve);
            assert_eq!(answer.map(|(_, busy)| busy), Some(busy));
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_older_grove_that_cannot_say_is_unknown() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("s.sock");
        let listener = tokio::net::UnixListener::bind(&sock).unwrap();
        let serve = async {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut asked = String::new();
            stream.read_to_string(&mut asked).await.unwrap();
            stream
                .write_all(b"{\"type\":\"error\",\"message\":\"Invalid command\"}\n")
                .await
                .unwrap();
        };
        let (answer, ()) = tokio::join!(ask(&sock), serve);
        assert_eq!(answer, None);
    }
}
