//! Hooks (notification) API handlers

use axum::{
    extract::{Path, Query},
    http::HeaderMap,
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

use super::buddies::{error, ApiError};
use crate::hooks::{self, NotificationLevel};
use crate::storage::{tasks, workspace};

// ============================================================================
// Response DTOs
// ============================================================================

#[derive(Debug, Clone, Serialize)]
pub struct HookEntryResponse {
    pub task_id: String,
    pub task_name: String,
    pub level: String,
    pub timestamp: DateTime<Utc>,
    pub message: Option<String>,
    pub project_id: String,
    pub project_name: String,
    /// None for legacy entries written before hooks tracked chat context.
    /// Frontend falls back to navigating to the task only when null.
    pub chat_id: Option<String>,
    /// The Session's title.
    pub chat_title: Option<String>,
    /// What produced it; None for entries older than the inbox.
    pub kind: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct HooksListResponse {
    pub hooks: Vec<HookEntryResponse>,
    pub total: u32,
}

#[cfg(test)]
mod buddy_tests {
    use super::*;
    use crate::storage::{buddies::test_support, database};

    #[tokio::test]
    async fn hidden_buddy_hooks_are_not_deleted_as_orphans() {
        let _lock = database::test_lock().lock().await;
        let _store = test_support::Store::new();
        let buddy = {
            let conn = database::try_connection().unwrap();
            test_support::seed_buddy(&conn, "notification-owner")
        };
        let saved = hooks::HooksFile {
            tasks: HashMap::from([(
                tasks::LOCAL_TASK_ID.to_string(),
                hooks::HookEntry {
                    level: NotificationLevel::Notice,
                    timestamp: Utc::now(),
                    message: Some("Please review".into()),
                    chat_id: buddy.active_session_id,
                    kind: None,
                },
            )]),
        };
        hooks::save_hooks(&buddy.project_hash, &saved).unwrap();
        assert!(workspace::load_projects().unwrap().is_empty());
        let response = list_all_hooks().await.unwrap().0;
        assert_eq!(response.hooks.len(), 1);
        assert_eq!(response.hooks[0].project_name, buddy.id);
        assert_eq!(hooks::load_all_hooks().len(), 1);
    }
}

// ============================================================================
// Handlers
// ============================================================================

/// GET /hooks — list this machine's notifications across all projects
pub async fn list_all_hooks() -> Result<Json<HooksListResponse>, StatusCode> {
    let hooks = entries().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let total = hooks.len() as u32;
    Ok(Json(HooksListResponse { hooks, total }))
}

#[derive(Debug, Deserialize)]
pub struct RemoveRequest {
    /// The paired machine they are on; this one when left out.
    #[serde(default)]
    pub machine_id: Option<String>,
    pub items: Vec<hooks::HookRef>,
}

/// POST /hooks/remove — take notifications out of this machine's inbox
pub async fn remove_hooks(Json(req): Json<RemoveRequest>) -> Result<StatusCode, ApiError> {
    hooks::remove_hooks(&req.items).map_err(error)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Default, Deserialize)]
pub struct InboxQuery {
    #[serde(default)]
    pub machine: Option<String>,
}

/// GET /machines/notifications — every machine's, or one's
pub async fn inbox(Query(query): Query<InboxQuery>) -> Result<Json<serde_json::Value>, ApiError> {
    let inbox = crate::machines::notifications::inbox(query.machine.as_deref()).await;
    Ok(Json(inbox.map_err(error)?))
}

/// POST /machines/notifications/remove — the same, on any machine
pub async fn remove_from_inbox(Json(req): Json<RemoveRequest>) -> Result<StatusCode, ApiError> {
    crate::machines::notifications::remove(req.machine_id.as_deref(), req.items)
        .await
        .map_err(error)?;
    Ok(StatusCode::NO_CONTENT)
}

/// This machine's notifications, with names. Ones whose Task or Project is
/// gone are removed.
pub(crate) fn entries() -> crate::error::Result<Vec<HookEntryResponse>> {
    let records = hooks::load_all_hooks();

    // Discovery excludes Buddy projects; resolve the actual notification owner
    // before deciding a hook is orphaned. A read error must not trigger cleanup.
    let mut project_names: HashMap<String, Option<String>> = HashMap::new();
    for record in &records {
        if !project_names.contains_key(&record.project_key) {
            let project = workspace::load_project_by_hash(&record.project_key)?;
            project_names.insert(record.project_key.clone(), project.map(|p| p.name));
        }
    }

    let mut all_hooks: Vec<HookEntryResponse> = Vec::new();
    // `None` value means we tried to load this project's tasks and failed —
    // we must NOT treat any of its hooks as stale, otherwise an unrelated IO
    // error would silently destroy valid hook records on disk.
    let mut task_names_by_project: HashMap<String, Option<HashMap<String, String>>> =
        HashMap::new();
    let mut stale_notifications = Vec::new();

    for record in records {
        let chat_title = record
            .entry
            .chat_id
            .as_deref()
            .and_then(|chat| hooks::chat_title(&record.project_key, &record.task_id, chat));
        let Some(project_name) = project_names
            .get(&record.project_key)
            .and_then(Option::as_ref)
        else {
            // Project no longer registered — drop the orphan hook so it doesn't
            // sit in the DB forever.
            stale_notifications.push((record.project_key, record.task_id));
            continue;
        };

        let task_names = task_names_by_project
            .entry(record.project_key.clone())
            .or_insert_with(|| {
                let active = tasks::load_tasks(&record.project_key).ok()?;
                let archived = tasks::load_archived_tasks(&record.project_key).ok()?;
                Some(
                    active
                        .iter()
                        .chain(archived.iter())
                        .map(|task| (task.id.clone(), task.name.clone()))
                        .collect(),
                )
            });

        // Load failed → keep the hook visible (with placeholder name) and skip
        // stale cleanup for this project entirely.
        let Some(task_names) = task_names.as_ref() else {
            all_hooks.push(HookEntryResponse {
                task_id: record.task_id,
                task_name: "(unknown task)".to_string(),
                level: level_to_string(record.entry.level),
                timestamp: record.entry.timestamp,
                message: record
                    .entry
                    .message
                    .as_deref()
                    .and_then(hooks::plain_message),
                project_id: record.project_key,
                project_name: project_name.clone(),
                chat_id: record.entry.chat_id,
                chat_title,
                kind: record.entry.kind,
            });
            continue;
        };

        let Some(task_name) = task_names.get(&record.task_id) else {
            stale_notifications.push((record.project_key, record.task_id));
            continue;
        };

        all_hooks.push(HookEntryResponse {
            task_id: record.task_id,
            task_name: task_name.clone(),
            level: level_to_string(record.entry.level),
            timestamp: record.entry.timestamp,
            message: record
                .entry
                .message
                .as_deref()
                .and_then(hooks::plain_message),
            project_id: record.project_key,
            project_name: project_name.clone(),
            chat_id: record.entry.chat_id,
            chat_title,
            kind: record.entry.kind,
        });
    }

    if !stale_notifications.is_empty() {
        let mut seen = HashSet::new();
        for (project_key, task_id) in stale_notifications {
            if seen.insert((project_key.clone(), task_id.clone())) {
                hooks::remove_task_hook(&project_key, &task_id);
            }
        }
    }

    Ok(all_hooks)
}

/// DELETE /projects/{id}/hooks/{taskId} — dismiss a single hook notification
pub async fn dismiss_hook(Path((project_id, task_id)): Path<(String, String)>) -> StatusCode {
    hooks::remove_task_hook(&project_id, &task_id);
    StatusCode::NO_CONTENT
}

pub async fn clear_all_hooks() -> StatusCode {
    hooks::remove_all_hooks();
    StatusCode::NO_CONTENT
}

#[derive(Debug, Deserialize)]
pub struct PreviewSoundRequest {
    pub sound: String,
}

/// POST /hooks/preview — play a system sound for preview
pub async fn preview_sound(Json(req): Json<PreviewSoundRequest>) -> StatusCode {
    hooks::play_sound(&req.sound);
    StatusCode::NO_CONTENT
}

/// POST /hooks/test — render one test notification (sound + banner per
/// config) on the server's machine. No hook record, no radio event: real
/// task state, the bell inbox and other surfaces are untouched. The response
/// says what happened so Settings can explain a silent result.
pub async fn send_test_notification(
) -> Result<Json<crate::notification_renderer::TestPlan>, StatusCode> {
    // The first banner may build the native notifier app; keep it off the
    // async workers.
    tokio::task::spawn_blocking(crate::notification_renderer::render_test)
        .await
        .map(Json)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

/// POST /hooks/report — attention-fact intake for same-machine producers.
///
/// The `grove hooks` CLI runs inside a task's tmux session: a short-lived
/// process whose radio publishes die with it. Reporting here hands the fact
/// to the live server process instead, so its `HookAdded` broadcast actually
/// reaches attached frontends.
///
/// Auth model: in no-auth mode the server is loopback-only, so anyone who can
/// reach this could already write `~/.grove` directly. In HMAC (mobile) mode
/// the CLI holds no secret key, so it authenticates with the per-boot
/// local-report token the server writes to `~/.grove/local_report_token`.
/// HMAC mode is FAIL-CLOSED: until a token exists and matches, every report
/// is rejected — a failed token write must never silently open the endpoint.
static LOCAL_REPORT_TOKEN: once_cell::sync::OnceCell<String> = once_cell::sync::OnceCell::new();
static LOCAL_REPORT_REQUIRED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

pub fn set_local_report_token(token: String) {
    let _ = LOCAL_REPORT_TOKEN.set(token);
}

/// Provision the per-boot local-report token and publish it to the token
/// file for same-machine CLIs. Called at server startup in HMAC mode only.
/// The `required` flag flips BEFORE the file write, so a failed write leaves
/// the endpoint rejecting everything instead of accepting everything.
pub fn provision_local_report_token() -> std::io::Result<()> {
    LOCAL_REPORT_REQUIRED.store(true, std::sync::atomic::Ordering::Relaxed);
    let token = crate::api::auth::generate_secret_key();
    let grove_dir = crate::storage::grove_dir();
    std::fs::create_dir_all(&grove_dir)?;
    let path = grove_dir.join("local_report_token");
    // Recreate rather than overwrite, so the token is never readable through
    // an older file's looser permissions, not even briefly.
    match std::fs::remove_file(&path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    std::io::Write::write_all(&mut options.open(&path)?, token.as_bytes())?;
    set_local_report_token(token);
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct HookReportRequest {
    pub project_id: String,
    pub task_id: String,
    pub level: String,
    pub message: Option<String>,
    pub chat_id: Option<String>,
}

/// Whether a same-machine report carries the local-report token (or none is
/// needed). Fail-closed: an unset token (provisioning failed) rejects all.
fn local_report_allowed(headers: &HeaderMap) -> bool {
    if !LOCAL_REPORT_REQUIRED.load(std::sync::atomic::Ordering::Relaxed) {
        return true;
    }
    let presented = headers
        .get("x-grove-local-token")
        .and_then(|v| v.to_str().ok());
    LOCAL_REPORT_TOKEN.get().is_some_and(|expected| {
        presented.is_some_and(|presented| {
            crate::api::auth::constant_time_eq(presented.as_bytes(), expected.as_bytes())
        })
    })
}

#[derive(Debug, Deserialize)]
pub struct CommentsChangedReport {
    pub project_id: String,
    pub task_id: String,
}

/// POST /comments/changed — a same-machine process (the agent's `grove mcp`)
/// wrote review comments; tell the surfaces showing them. Same auth as
/// `/hooks/report`.
pub async fn report_comments_changed(
    headers: HeaderMap,
    Json(req): Json<CommentsChangedReport>,
) -> StatusCode {
    if !local_report_allowed(&headers) {
        return StatusCode::UNAUTHORIZED;
    }
    crate::radio::publish(crate::radio::RadioEvent::CommentsChanged {
        project_id: req.project_id,
        task_id: req.task_id,
    });
    StatusCode::NO_CONTENT
}

pub async fn report_hook(headers: HeaderMap, Json(req): Json<HookReportRequest>) -> StatusCode {
    if !local_report_allowed(&headers) {
        return StatusCode::UNAUTHORIZED;
    }
    let level = hooks::level_from_str(&req.level).unwrap_or(NotificationLevel::Notice);
    // 5xx on persistence failure: the CLI treats any non-2xx as "not handed
    // off" and falls back to writing the record itself.
    match hooks::update_hook(
        &req.project_id,
        &req.task_id,
        crate::hooks::HookFact {
            kind: crate::hooks::HookKind::External,
            label: None,
            level: Some(level),
            message: req.message,
            chat_id: req.chat_id,
            permission: None,
        },
    ) {
        Ok(()) => StatusCode::NO_CONTENT,
        Err(e) => {
            eprintln!(
                "hooks: report for {}/{} failed to persist: {}",
                req.project_id, req.task_id, e
            );
            StatusCode::INTERNAL_SERVER_ERROR
        }
    }
}

fn level_to_string(level: NotificationLevel) -> String {
    match level {
        NotificationLevel::Notice => "notice".to_string(),
        NotificationLevel::Warn => "warn".to_string(),
        NotificationLevel::Critical => "critical".to_string(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuiOpenTaskQuery {
    pub project_id: String,
    pub task_id: String,
    pub chat_id: Option<String>,
    /// The paired machine the Task is on; this one when left out.
    pub machine_id: Option<String>,
}

/// POST /gui/open-task — banner "Open" click-through. Broadcasts a FocusTask
/// radio event (web pages / phones navigate) and, in GUI builds, surfaces the
/// desktop window. Registered for ALL builds behind the auth layer: a remote
/// GUI reaches it through its signing proxy, non-gui mobile builds still
/// serve the radio half.
pub async fn handle_gui_open_task(Query(q): Query<GuiOpenTaskQuery>) -> StatusCode {
    let machine_id = q.machine_id.filter(|id| !id.is_empty());
    // 广播 RadioEvent 焦点切换事件，使得所有连接的 Grove Web 网页端以及移动端客户端都能自动完成跳转！
    // Its ids are this machine's; another's mean nothing to them.
    if machine_id.is_none() {
        let target = q
            .chat_id
            .clone()
            .filter(|s| !s.is_empty())
            .map(|chat_id| crate::radio::TargetMode::Chat { chat_id });
        crate::radio::publish(crate::radio::RadioEvent::FocusTask {
            project_id: q.project_id.clone(),
            task_id: q.task_id.clone(),
            target,
        });
    }

    #[cfg(feature = "gui")]
    if let Some(app) = crate::cli::gui::TAURI_APP.get() {
        let _ = crate::tray::tray_open_task(
            app.clone(),
            q.project_id,
            q.task_id,
            q.chat_id,
            machine_id,
        );
    }

    StatusCode::OK
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuiResolvePermissionQuery {
    pub project_id: String,
    pub task_id: String,
    pub chat_id: String,
    pub option_id: String,
    /// The paired machine its Session runs on; this one when left out.
    pub machine_id: Option<String>,
}

/// POST /gui/resolve-permission — permission response from a native banner's
/// Approve/Deny buttons. Mirrors `walkie_talkie::tray_resolve_permission`:
/// look up the live ACP session by key and respond, on the machine it runs on. Same session handles as
/// the Tauri tray command, but reachable over authenticated HTTP so remote
/// GUI proxies (which sign these) and non-gui builds work too.
pub async fn handle_gui_resolve_permission(
    Query(q): Query<GuiResolvePermissionQuery>,
) -> StatusCode {
    let answer = crate::machines::notifications::PermissionAnswer {
        project_id: q.project_id,
        task_id: q.task_id,
        chat_id: q.chat_id,
        option_id: q.option_id,
    };
    let machine = q.machine_id.as_deref().filter(|id| !id.is_empty());
    match crate::machines::notifications::resolve_permission(machine, answer).await {
        Ok(()) => StatusCode::OK,
        Err(crate::error::GroveError::NotFound(_)) => StatusCode::NOT_FOUND,
        Err(crate::error::GroveError::InvalidData(_)) => StatusCode::CONFLICT,
        Err(error) => {
            eprintln!("[Grove] could not answer a permission request: {error}");
            StatusCode::BAD_GATEWAY
        }
    }
}
