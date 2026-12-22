//! A chat Session waiting for the user: to let it use their browser, their
//! computer or an App's data, or to let an App it built use something.

use axum::extract::Path;
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};

use crate::api::error::ApiError;
use crate::apps::store::{self, AccessItem, Answer, State};
use crate::session_approval::{self, Capability, Pending};

type TaskPath = Path<(String, String)>;

/// A request with what its card shows.
#[derive(Serialize)]
pub struct Request {
    #[serde(flatten)]
    pending: Pending,
    #[serde(rename = "appName", skip_serializing_if = "Option::is_none")]
    app_name: Option<String>,
    /// What the App asks to use.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    access: Vec<AccessItem>,
}

fn requests(project: &str, task: &str) -> Vec<Request> {
    let mut requests: Vec<Request> = session_approval::pending(project, task)
        .into_iter()
        .map(|pending| Request {
            app_name: store::get(&pending.subject)
                .ok()
                .flatten()
                .map(|app| app.name),
            pending,
            access: Vec::new(),
        })
        .collect();
    for app in store::changed_in(project, task).unwrap_or_default() {
        let access: Vec<AccessItem> = crate::apps::loaded_access(&app.id)
            .into_iter()
            .filter(|item| item.state == State::Pending)
            .collect();
        if !access.is_empty() {
            requests.push(Request {
                pending: Pending {
                    chat_id: app.last.id,
                    capability: Capability::AppAccess,
                    subject: app.id,
                },
                app_name: Some(app.name),
                access,
            });
        }
    }
    requests
}

/// GET /api/v1/approvals/{project}/{task}
pub async fn pending(Path((project, task)): TaskPath) -> Json<Vec<Request>> {
    Json(requests(&project, &task))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecideRequest {
    chat_id: String,
    capability: Capability,
    #[serde(default)]
    subject: String,
    /// For `app_access`: the items the user saw.
    #[serde(default)]
    access: Vec<Answer>,
    allow: bool,
}

/// POST /api/v1/approvals/{project}/{task}
pub async fn decide(
    Path((project, task)): TaskPath,
    Json(request): Json<DecideRequest>,
) -> Result<Json<Vec<Request>>, (StatusCode, Json<ApiError>)> {
    if request.capability == Capability::AppAccess {
        store::decide(&request.subject, &request.access, request.allow)
    } else {
        session_approval::decide(
            &project,
            &task,
            &request.chat_id,
            request.capability,
            &request.subject,
            request.allow,
        )
    }
    .map_err(ApiError::bad_request)?;
    Ok(Json(requests(&project, &task)))
}
