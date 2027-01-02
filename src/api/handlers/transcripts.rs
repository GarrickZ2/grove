//! Voice input's recent texts and statistics.

use axum::extract::{Path, Query};
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;

use crate::storage::transcripts::{self, Transcript, TranscriptStats};

#[derive(Deserialize)]
pub struct ListQuery {
    #[serde(default)]
    pub query: String,
    pub before: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddRequest {
    pub text: String,
    /// Where the text went.
    pub app: String,
    pub duration_ms: u64,
}

fn failed(error: impl std::fmt::Display) -> StatusCode {
    eprintln!("[transcripts] {error}");
    StatusCode::INTERNAL_SERVER_ERROR
}

/// GET /api/v1/ai/transcripts
pub async fn list(Query(q): Query<ListQuery>) -> Result<Json<Vec<Transcript>>, StatusCode> {
    transcripts::list(&q.query, q.before)
        .map(Json)
        .map_err(failed)
}

/// POST /api/v1/ai/transcripts
pub async fn add(Json(req): Json<AddRequest>) -> Result<StatusCode, StatusCode> {
    if req.text.trim().is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    transcripts::add(&req.text, req.app.trim(), req.duration_ms).map_err(failed)?;
    Ok(StatusCode::NO_CONTENT)
}

/// DELETE /api/v1/ai/transcripts/{id}
pub async fn delete(Path(id): Path<i64>) -> Result<StatusCode, StatusCode> {
    transcripts::delete(id).map_err(failed)?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /api/v1/ai/transcripts/stats
pub async fn stats() -> Result<Json<TranscriptStats>, StatusCode> {
    transcripts::stats().map(Json).map_err(failed)
}
