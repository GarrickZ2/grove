//! Task DTOs (request/response types)

use serde::{Deserialize, Serialize};

use super::super::projects::TaskResponse;

/// Task list query parameters
#[derive(Debug, Deserialize)]
pub struct TaskListQuery {
    pub filter: Option<String>, // "active" | "archived"
}

#[derive(Debug, Deserialize)]
pub struct ArchiveQuery {
    /// If true, skip safety checks and archive immediately.
    #[serde(default)]
    pub force: Option<bool>,
}

// `Box<str>` keeps the struct small: handlers return `(StatusCode, Json<Self>)`
// as the `Err` variant, and clippy's `result_large_err` fails CI once the
// variant exceeds 128 bytes. Serialized JSON is identical to `String`.
#[derive(Debug, Serialize)]
pub struct ArchiveConfirmResponse {
    pub error: Box<str>,
    pub code: Box<str>,
    pub task_name: Box<str>,
    pub branch: Box<str>,
    pub target: Box<str>,
    pub worktree_dirty: bool,
    pub branch_merged: bool,
    pub dirty_check_failed: bool,
    pub merge_check_failed: bool,
    /// A Studio task: no branch or working tree, and archiving keeps its files.
    pub studio: bool,
}

impl ArchiveConfirmResponse {
    /// Create an error response with default/safe values for status fields
    pub fn error(code: &str, error: &str, task_name: String) -> Self {
        Self {
            error: error.into(),
            code: code.into(),
            task_name: task_name.into(),
            branch: String::new().into(),
            target: String::new().into(),
            worktree_dirty: false,
            // Default to merged to avoid false "not merged" warnings
            branch_merged: true,
            // Mark checks as failed to indicate we couldn't verify
            dirty_check_failed: true,
            merge_check_failed: true,
            studio: false,
        }
    }

    /// Create a confirmation required response with actual check results
    pub fn confirm_required(
        task_name: String,
        branch: String,
        target: String,
        worktree_dirty: bool,
        branch_merged: bool,
        dirty_check_failed: bool,
        merge_check_failed: bool,
    ) -> Self {
        Self {
            error: "Archive requires confirmation".into(),
            code: "ARCHIVE_CONFIRM_REQUIRED".into(),
            task_name: task_name.into(),
            branch: branch.into(),
            target: target.into(),
            worktree_dirty,
            branch_merged,
            dirty_check_failed,
            merge_check_failed,
            studio: false,
        }
    }

    /// Confirmation for a Studio task that has files. Archiving keeps them.
    pub fn studio_confirm_required(task_name: String) -> Self {
        Self {
            studio: true,
            ..Self::confirm_required(
                task_name,
                String::new(),
                String::new(),
                false,
                true,
                false,
                false,
            )
        }
    }
}

/// Task list response
#[derive(Debug, Serialize)]
pub struct TaskListResponse {
    pub tasks: Vec<TaskResponse>,
}

/// Create task request
#[derive(Debug, Deserialize)]
pub struct CreateTaskRequest {
    pub name: String,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
}

/// Rename task request
#[derive(Debug, Deserialize)]
pub struct RenameTaskRequest {
    pub name: String,
}

/// Request body for reordering a project's active tasks.
#[derive(Debug, Deserialize)]
pub struct ReorderTasksRequest {
    /// Active task IDs, top to bottom.
    pub task_ids: Vec<String>,
}

/// Notes response
#[derive(Debug, Serialize)]
pub struct NotesResponse {
    pub content: String,
}

/// Update notes request
#[derive(Debug, Deserialize)]
pub struct UpdateNotesRequest {
    pub content: String,
}

/// Commit request
#[derive(Debug, Deserialize)]
pub struct CommitRequest {
    pub message: String,
}

/// Merge request
#[derive(Debug, Deserialize)]
pub struct MergeRequest {
    /// Merge method: "squash" or "merge-commit" (default: auto-select based on commit count)
    #[serde(default)]
    pub method: Option<String>,
}

/// Rebase-to request (change target branch)
#[derive(Debug, Deserialize)]
pub struct RebaseToRequest {
    pub target: String,
}

/// Git operation response
#[derive(Debug, Serialize)]
pub struct GitOperationResponse {
    pub success: bool,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

/// Diff file status
#[derive(Debug, Clone, Serialize)]
pub enum DiffStatus {
    #[serde(rename = "A")]
    Added,
    #[serde(rename = "M")]
    Modified,
    #[serde(rename = "D")]
    Deleted,
    #[serde(rename = "R")]
    Renamed,
    #[serde(rename = "U")]
    Untracked,
}

/// Diff file entry
#[derive(Debug, Serialize)]
pub struct DiffFileEntry {
    pub path: String,
    pub old_path: Option<String>,
    pub status: DiffStatus,
    pub additions: u32,
    pub deletions: u32,
    pub is_binary: bool,
}

/// Diff response
#[derive(Debug, Serialize)]
pub struct DiffResponse {
    pub files: Vec<DiffFileEntry>,
    pub total_additions: u32,
    pub total_deletions: u32,
}

/// Diff query parameters
#[derive(Debug, Deserialize)]
pub struct DiffQuery {
    /// Start ref (defaults to task.target)
    pub from_ref: Option<String>,
    /// End ref (commit hash); omit for working tree comparison
    pub to_ref: Option<String>,
}

/// Single file diff query parameters
#[derive(Debug, Deserialize)]
pub struct SingleFileDiffQuery {
    pub path: String,
    pub old_path: Option<String>,
    pub from_ref: Option<String>,
    pub to_ref: Option<String>,
}

/// Commit entry for history
#[derive(Debug, Serialize)]
pub struct CommitEntry {
    pub hash: String,
    pub message: String,
    pub time_ago: String,
}

/// Commits response
#[derive(Debug, Serialize)]
pub struct CommitsResponse {
    pub commits: Vec<CommitEntry>,
    pub total: u32,
    /// Number of leading commits (newest-first) to skip when building version options.
    /// When working tree is clean: equals the count of consecutive commits whose tree
    /// matches HEAD's tree (at least 1, since commits[0] IS HEAD).
    /// When working tree is dirty: 0 (all commits become versions, Latest = working tree).
    pub skip_versions: u32,
    /// True when `total` exceeds the entries returned — `commits` is capped at
    /// MAX_VERSION_COMMITS for very long ranges.
    pub truncated: bool,
}

/// Review comment reply entry
#[derive(Debug, Serialize)]
pub struct ReviewCommentReplyEntry {
    pub id: u32,
    pub content: String,
    pub agent: String,
    pub model: String,
    pub role: String,
    pub timestamp: String,
    /// Written by the owner, who may rewrite only their own words.
    pub editable: bool,
}

/// Review comment entry
#[derive(Debug, Serialize)]
pub struct ReviewCommentEntry {
    pub id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub side: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_line: Option<u32>,
    pub content: String,
    pub agent: String,
    pub model: String,
    pub role: String,
    pub timestamp: String,
    pub status: String,
    /// Written by the owner, who may rewrite only their own words.
    pub editable: bool,
    pub replies: Vec<ReviewCommentReplyEntry>,
    /// Written by someone the Task was shared with.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub via_share: bool,
    /// Where in the rendered file the comment sits, for a comment made on a
    /// preview or a design page.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<serde_json::Value>,
}

/// Review comments response
#[derive(Debug, Serialize)]
pub struct ReviewCommentsResponse {
    pub comments: Vec<ReviewCommentEntry>,
    pub open_count: u32,
    pub resolved_count: u32,
    pub outdated_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git_user_name: Option<String>,
}

/// File metadata
#[derive(Debug, Serialize, Deserialize)]
pub struct FileMetadata {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub favicon: Option<String>,
}

/// File list response
#[derive(serde::Serialize)]
pub struct FilesResponse {
    pub files: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Vec<FileMetadata>>,
}

/// File content response
#[derive(Debug, Serialize)]
pub struct FileContentResponse {
    pub content: String,
    pub path: String,
}

/// Write file request
#[derive(Debug, Deserialize)]
pub struct WriteFileRequest {
    pub content: String,
}

/// File path query parameter
#[derive(Debug, Deserialize)]
pub struct FilePathQuery {
    pub path: String,
    pub action: Option<String>,
}

/// Reply to review comment request
#[derive(Debug, Deserialize)]
pub struct ReplyCommentRequest {
    pub comment_id: u32,
    pub message: String,
    pub author: Option<String>,
}

/// Update review comment status request
#[derive(Debug, Deserialize)]
pub struct UpdateCommentStatusRequest {
    pub status: String, // "open" | "resolved"
}

/// Edit comment content request
#[derive(Debug, Deserialize)]
pub struct EditCommentRequest {
    pub content: String,
}

/// Edit reply content request
#[derive(Debug, Deserialize)]
pub struct EditReplyRequest {
    pub content: String,
}

/// Bulk delete review comments request
#[derive(Debug, Deserialize)]
pub struct BulkDeleteRequest {
    /// Status filter (OR): ["resolved", "outdated", "open"]
    pub statuses: Option<Vec<String>>,
    /// Author filter (OR): ["Claude", "You"]
    pub authors: Option<Vec<String>>,
}

/// Create review comment request
#[derive(Debug, Deserialize)]
pub struct CreateReviewCommentRequest {
    pub content: String,
    /// Comment type: "inline" | "file" | "project" (defaults to "inline")
    pub comment_type: Option<String>,
    /// Structured fields
    pub file_path: Option<String>,
    pub side: Option<String>,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
    pub author: Option<String>,
    /// For a file comment made on a preview: where in the rendered file it sits.
    #[serde(default)]
    pub anchor: Option<serde_json::Value>,
}

/// Create file request
#[derive(Debug, Deserialize)]
pub struct CreateFileRequest {
    pub path: String,
    #[serde(default)]
    pub content: Option<String>,
}

/// Create directory request
#[derive(Debug, Deserialize)]
pub struct CreateDirectoryRequest {
    pub path: String,
}

/// Delete file/directory request (via query param)
#[derive(Debug, Deserialize)]
pub struct DeletePathQuery {
    pub path: String,
}

/// Copy file request
#[derive(Debug, Deserialize)]
pub struct CopyFileRequest {
    pub source: String,
    pub destination: String,
}

/// Move file request
#[derive(Debug, Deserialize)]
pub struct MoveFileRequest {
    pub source: String,
    pub destination: String,
}

/// File system operation response
#[derive(Debug, Serialize)]
pub struct FsOperationResponse {
    pub success: bool,
    pub message: String,
}

/// Artifact file entry
#[derive(Debug, Serialize)]
pub struct ArtifactFile {
    pub name: String,
    pub path: String,
    pub directory: String,
    pub size: u64,
    pub modified_at: String,
    pub is_dir: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub favicon: Option<String>,
}

/// Artifacts response
#[derive(Debug, Serialize)]
pub struct ArtifactsResponse {
    pub input: Vec<ArtifactFile>,
    pub output: Vec<ArtifactFile>,
}

/// Artifact query parameters
#[derive(Debug, Deserialize)]
pub struct ArtifactQuery {
    pub path: String,
    pub dir: String,
    pub action: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct GraphResponse {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

#[derive(Debug, Serialize)]
pub struct GraphNode {
    pub chat_id: String,
    pub name: String,
    pub agent: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duty: Option<String>,
    pub status: String,
    /// Settled outcome of the agent's last turn while idle: `"error"` or
    /// `"done"` (see `agent_graph::node_outcome`). Absent otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
    /// Count of pending messages where this node is the recipient.
    pub pending_in: usize,
    /// Count of pending messages where this node is the sender.
    pub pending_out: usize,
    /// Pending messages involving this node, with sender/receiver names resolved.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub pending_messages: Vec<PendingMessageInfo>,
    /// The Session whose Agent spawned this one; absent for one the user started.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    /// Last activity (RFC 3339), for ordering Sessions that are not connected.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

/// A pending message summary for hover cards.
#[derive(Debug, Clone, Serialize)]
pub struct PendingMessageInfo {
    pub from: String,
    pub from_name: String,
    pub to: String,
    pub to_name: String,
    /// First 120 chars of the message body.
    pub body_excerpt: String,
}

#[derive(Debug, Serialize)]
pub struct GraphEdge {
    pub edge_id: i64,
    pub from: String,
    pub to: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub purpose: Option<String>,
    pub state: String,
    /// Pending message on this edge, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_message: Option<PendingMessageInfo>,
}

#[derive(Debug, Deserialize)]
pub struct SpawnNodeRequest {
    pub from_chat_id: Option<String>,
    pub agent: String,
    pub name: String,
    pub duty: Option<String>,
    pub purpose: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AddEdgeRequest {
    pub from: String,
    pub to: String,
    pub duty: Option<String>,
    pub purpose: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateEdgePurposeRequest {
    pub purpose: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateChatDutyRequest {
    pub duty: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SendChatMessageRequest {
    pub text: String,
}

#[derive(Debug, Serialize)]
pub struct GraphErrorResponse {
    pub error: String,
    pub code: String,
}

/// Candidate for spawning a brand-new agent session via @-mention.
#[derive(Debug, Serialize)]
pub struct MentionAgent {
    pub name: String,
    pub display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_id: Option<String>,
}

/// Candidate for sending a message to an existing reachable session
/// (caller has an outgoing edge to it).
#[derive(Debug, Serialize)]
pub struct MentionOutgoing {
    pub session_id: String,
    pub name: String,
    /// Underlying agent id (e.g. "claude", "codex") so the dropdown can
    /// render the correct agent icon.
    pub agent: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duty: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct MentionCandidatesResponse {
    pub agents: Vec<MentionAgent>,
    pub outgoing: Vec<MentionOutgoing>,
}
