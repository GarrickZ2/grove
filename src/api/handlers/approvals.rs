//! A chat Session waiting for the user: to let it use their browser or their
//! computer, to create an App, or to let other people use one.

use axum::extract::Path;
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};

use crate::api::error::ApiError;
use crate::apps::store::{self, AccessItem};
use crate::session_approval::{self, Capability, Pending};

type TaskPath = Path<(String, String)>;

/// A request with what its card shows.
#[derive(Serialize)]
pub struct Request {
    #[serde(flatten)]
    pending: Pending,
    #[serde(rename = "appName", skip_serializing_if = "Option::is_none")]
    app_name: Option<String>,
    /// What a release would let people do.
    #[serde(skip_serializing_if = "Option::is_none")]
    release: Option<Release>,
}

#[derive(Serialize)]
pub struct Release {
    version: Option<String>,
    sharing: crate::apps::Sharing,
    access: Vec<AccessItem>,
}

fn requests(project: &str, task: &str) -> Vec<Request> {
    let mut requests: Vec<Request> = session_approval::pending(project, task)
        .into_iter()
        .map(|pending| Request {
            app_name: (pending.capability == Capability::AppCreate)
                .then(|| pending.subject.clone()),
            pending,
            release: None,
        })
        .collect();
    for asked in crate::apps::share::requests_in(project, task).unwrap_or_default() {
        let status = crate::apps::status(&asked.app);
        requests.push(Request {
            pending: Pending {
                chat_id: asked.by.id,
                capability: Capability::AppRelease,
                subject: asked.app.clone(),
            },
            app_name: store::get(&asked.app).ok().flatten().map(|app| app.name),
            release: Some(Release {
                version: status.version,
                sharing: status.sharing,
                access: status.access,
            }),
        });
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
    allow: bool,
}

/// POST /api/v1/approvals/{project}/{task}
pub async fn decide(
    Path((project, task)): TaskPath,
    Json(request): Json<DecideRequest>,
) -> Result<Json<Vec<Request>>, (StatusCode, Json<ApiError>)> {
    session_approval::decide(
        &project,
        &task,
        &request.chat_id,
        request.capability,
        &request.subject,
        request.allow,
    )
    .map_err(ApiError::bad_request)?;
    Ok(Json(requests(&project, &task)))
}
