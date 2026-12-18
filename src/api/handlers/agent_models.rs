//! How plugins want an Agent's model list shown.
//!
//! POST /api/v1/agent-models/annotate
//! `{ agent, current?, models: [{ id, name, description? }] }`
//!
//! Returns the model middleware's answer for the Agent (names, descriptions,
//! badges, meter, styles, hidden, disabled, order), or 204 when no plugin
//! answers. Pickers apply it on top of the list the Agent reported.

use axum::{http::StatusCode, response::IntoResponse, Json};
use serde::Deserialize;

use crate::plugins::model_middleware::{self, ModelInfo};

#[derive(Debug, Deserialize)]
pub struct AnnotateRequest {
    pub agent: String,
    #[serde(default)]
    pub current: Option<String>,
    pub models: Vec<ModelInfo>,
}

/// POST /api/v1/agent-models/annotate
pub async fn annotate(Json(request): Json<AnnotateRequest>) -> impl IntoResponse {
    let agent = crate::storage::installed_agents::canonicalize_agent_id(&request.agent);
    let current = request.current.filter(|id| !id.is_empty());
    match model_middleware::annotate(&agent, current.as_deref(), &request.models).await {
        Some(annotations) => Json(annotations).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}
