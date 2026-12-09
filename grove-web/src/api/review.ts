// Review API client — Full diff data for diff review UI

import { apiClient, apiAt } from './client';
import type { ReviewCommentsResponse } from './tasks';

// ============================================================================
// Types
// ============================================================================

export interface DiffLine {
  line_type: 'context' | 'insert' | 'delete';
  old_line: number | null;
  new_line: number | null;
  content: string;
}

export interface DiffHunk {
  old_start: number;
  old_lines: number;
  new_start: number;
  new_lines: number;
  header: string;
  lines: DiffLine[];
}

export interface DiffFile {
  old_path: string;
  new_path: string;
  change_type: 'added' | 'modified' | 'deleted' | 'renamed';
  hunks: DiffHunk[];
  is_binary: boolean;
  additions: number;
  deletions: number;
  is_virtual?: boolean; // Virtual file (has comments but doesn't exist in diff)
  is_unsupported?: boolean; // Diff not supported for this file type
  load_error?: boolean; // Diff failed to load
  is_untracked?: boolean; // File is untracked (never git-added)
}

export interface DiffStatFile {
  path: string;
  old_path?: string | null;
  status: 'A' | 'M' | 'D' | 'R' | 'U';
  additions: number;
  deletions: number;
  is_binary: boolean;
}

export interface DiffStatsResult {
  files: DiffStatFile[];
  total_additions: number;
  total_deletions: number;
}

// ============================================================================
// API Functions
// ============================================================================

/** Get diff stats (file list with addition/deletion counts, no hunk content) */
export async function getDiffStats(
  projectId: string,
  taskId: string,
  fromRef?: string,
  toRef?: string,
  at?: string | null,
): Promise<DiffStatsResult> {
  let url = `/api/v1/projects/${projectId}/tasks/${taskId}/diff`;
  const params: string[] = [];
  if (fromRef) params.push(`from_ref=${encodeURIComponent(fromRef)}`);
  if (toRef) params.push(`to_ref=${encodeURIComponent(toRef)}`);
  if (params.length > 0) url += `?${params.join('&')}`;
  return apiAt(at).get<DiffStatsResult>(url);
}

export async function getSingleFileDiff(
  projectId: string,
  taskId: string,
  filePath: string,
  fromRef?: string,
  toRef?: string,
  oldPath?: string,
): Promise<DiffFile> {
  let url = `/api/v1/projects/${projectId}/tasks/${taskId}/diff/file?path=${encodeURIComponent(filePath)}`;
  if (fromRef) url += `&from_ref=${encodeURIComponent(fromRef)}`;
  if (toRef) url += `&to_ref=${encodeURIComponent(toRef)}`;
  if (oldPath) url += `&old_path=${encodeURIComponent(oldPath)}`;
  return apiClient.get<DiffFile>(url);
}

/** Create a new review comment (inline, file, or project level) */
async function createComment(
  projectId: string,
  taskId: string,
  params: {
    comment_type?: 'inline' | 'file' | 'project';
    filePath?: string;
    side?: string;
    startLine?: number;
    endLine?: number;
    content: string;
    author?: string;
    anchor?: unknown;
  },
): Promise<ReviewCommentsResponse> {
  return apiClient.post<Record<string, unknown>, ReviewCommentsResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/review/comments`,
    {
      comment_type: params.comment_type || 'inline',
      file_path: params.filePath,
      side: params.side,
      start_line: params.startLine,
      end_line: params.endLine,
      content: params.content,
      author: params.author,
      anchor: params.anchor,
    },
  );
}

/** Create an inline comment */
export async function createInlineComment(
  projectId: string,
  taskId: string,
  anchor: { filePath: string; side: string; startLine: number; endLine: number },
  content: string,
  author?: string,
): Promise<ReviewCommentsResponse> {
  return createComment(projectId, taskId, {
    comment_type: 'inline',
    filePath: anchor.filePath,
    side: anchor.side,
    startLine: anchor.startLine,
    endLine: anchor.endLine,
    content,
    author,
  });
}

/** Create a file-level comment; `anchor` is where in the rendered file it sits, when made on a preview. */
export async function createFileComment(
  projectId: string,
  taskId: string,
  filePath: string,
  content: string,
  author?: string,
  anchor?: unknown,
): Promise<ReviewCommentsResponse> {
  return createComment(projectId, taskId, {
    comment_type: 'file',
    filePath,
    content,
    author,
    anchor,
  });
}

/** Create a project-level comment */
export async function createProjectComment(
  projectId: string,
  taskId: string,
  content: string,
  author?: string,
): Promise<ReviewCommentsResponse> {
  return createComment(projectId, taskId, {
    comment_type: 'project',
    content,
    author,
  });
}

/** Reply to a review comment (no status change) */
export async function replyReviewComment(
  projectId: string,
  taskId: string,
  commentId: number,
  message: string,
  author?: string,
): Promise<ReviewCommentsResponse> {
  return apiClient.post<Record<string, unknown>, ReviewCommentsResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/review`,
    { comment_id: commentId, message, author },
  );
}

/** Update a review comment's status (open/resolved) */
export async function updateCommentStatus(
  projectId: string,
  taskId: string,
  commentId: number,
  status: 'open' | 'resolved',
): Promise<ReviewCommentsResponse> {
  return apiClient.put<Record<string, unknown>, ReviewCommentsResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/review/comments/${commentId}/status`,
    { status },
  );
}

/** Get file content from worktree (for expanding context lines) */
export async function getFileContent(
  projectId: string,
  taskId: string,
  filePath: string,
): Promise<string> {
  const resp = await apiClient.get<{ content: string; path: string }>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/file?path=${encodeURIComponent(filePath)}`,
  );
  return resp.content;
}

/** Delete a review comment */
export async function deleteComment(
  projectId: string,
  taskId: string,
  commentId: number,
): Promise<ReviewCommentsResponse> {
  return apiClient.delete<ReviewCommentsResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/review/comments/${commentId}`,
  );
}

/** Edit a review comment's content */
export async function editComment(
  projectId: string,
  taskId: string,
  commentId: number,
  content: string,
): Promise<ReviewCommentsResponse> {
  return apiClient.put<Record<string, unknown>, ReviewCommentsResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/review/comments/${commentId}/content`,
    { content },
  );
}

/** Edit a reply's content */
export async function editReply(
  projectId: string,
  taskId: string,
  commentId: number,
  replyId: number,
  content: string,
): Promise<ReviewCommentsResponse> {
  return apiClient.put<Record<string, unknown>, ReviewCommentsResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/review/comments/${commentId}/replies/${replyId}`,
    { content },
  );
}

/** Bulk delete comments by status and/or author filters */
export async function bulkDeleteComments(
  projectId: string,
  taskId: string,
  statuses?: string[],
  authors?: string[],
): Promise<ReviewCommentsResponse> {
  return apiClient.post<Record<string, unknown>, ReviewCommentsResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/review/bulk-delete`,
    {
      statuses: statuses && statuses.length > 0 ? statuses : undefined,
      authors: authors && authors.length > 0 ? authors : undefined,
    },
  );
}

/** Delete a reply */
export async function deleteReply(
  projectId: string,
  taskId: string,
  commentId: number,
  replyId: number,
): Promise<ReviewCommentsResponse> {
  return apiClient.delete<ReviewCommentsResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/review/comments/${commentId}/replies/${replyId}`,
  );
}
