// Tasks API client

import { apiClient, apiAt } from './client';
import { createStudioFileApi } from './studio-factory';
import type { StudioFileEntry, StudioWorkDirEntry } from './studio-types';

// ============================================================================
// Types
// ============================================================================

export interface CommitResponse {
  hash: string;
  message: string;
  time_ago: string;
}

export interface TaskResponse {
  id: string;
  name: string;
  branch: string;
  target: string;
  status: string;
  additions: number;
  deletions: number;
  files_changed: number;
  commits: CommitResponse[];
  created_at: string;
  updated_at: string;
  path: string;
  multiplexer: string;
  enableTerminal: boolean;
  enableChat: boolean;
  created_by: string;
  is_local: boolean;
}

interface TaskListResponse {
  tasks: TaskResponse[];
}

interface CreateTaskRequest {
  name: string;
  target?: string;
  notes?: string;
}

type TaskFilter = 'active' | 'archived';

interface NotesResponse {
  content: string;
}

interface UpdateNotesRequest {
  content: string;
}

interface CommitRequest {
  message: string;
}

interface GitOperationResponse {
  success: boolean;
  message: string;
  warning?: string;
}

interface DiffFileEntry {
  path: string;
  status: string; // "A" | "M" | "D" | "R"
  additions: number;
  deletions: number;
}

export interface DiffResponse {
  files: DiffFileEntry[];
  total_additions: number;
  total_deletions: number;
}

interface CommitEntry {
  hash: string;
  message: string;
  time_ago: string;
}

export interface CommitsResponse {
  commits: CommitEntry[];
  total: number;
  /** Number of leading commits to skip when building version options */
  skip_versions: number;
  /** True when total exceeds commits.length (list capped at MAX_VERSION_COMMITS) */
  truncated?: boolean;
}

export interface CommentReply {
  id: number;
  content: string;
  agent: string;
  model: string;
  role: string;
  timestamp: string;
  /** On a share link: written by the person reading it. */
  mine?: boolean;
  /** False where the reader did not write it: they may still delete it, but not rewrite it. */
  editable?: boolean;
}

export type CommentType = 'inline' | 'file' | 'project';

export interface ReviewCommentEntry {
  id: number;
  comment_type?: CommentType; // defaults to 'inline'
  file_path?: string; // optional (None for project-level)
  side?: 'ADD' | 'DELETE'; // optional (None for file/project-level)
  start_line?: number; // optional (None for file/project-level)
  end_line?: number; // optional (None for file/project-level)
  content: string;
  agent: string;
  model: string;
  role: string;
  timestamp: string;
  status: string; // "open" | "resolved" | "outdated"
  replies: CommentReply[];
  via_share?: boolean; // written by someone the task was shared with
  /** On a share link: written by the person reading it, who may change it. */
  mine?: boolean;
  /** False where the reader did not write it: they may still delete it, but not rewrite it. */
  editable?: boolean;
  /** Where in the rendered file a comment made on a preview or a design page sits. */
  anchor?: Record<string, unknown>;
}

export interface ReviewCommentsResponse {
  comments: ReviewCommentEntry[];
  open_count: number;
  resolved_count: number;
  outdated_count: number;
  git_user_name?: string;
}

export interface LinkedProjectItem {
  id: string;
  name: string;
  exists: boolean;
  project_type: string | null;
  is_git_repo: boolean;
  /** Task whose Code Review stands for this project in an aggregated Review
   *  panel (its Local Task). Null when the project can't be reviewed. */
  review_task_id: string | null;
  /** Project-level defaults only: archived, which counts as removed. */
  archived?: boolean;
}

export interface LinkedProjectsResponse {
  linked_projects: LinkedProjectItem[];
}

// ============================================================================
// API Functions
// ============================================================================

/**
 * List tasks for a project
 */
export async function listTasks(
  projectId: string,
  filter: TaskFilter = 'active',
  signal?: AbortSignal,
): Promise<TaskResponse[]> {
  const response = await apiClient.get<TaskListResponse>(
    `/api/v1/projects/${projectId}/tasks?filter=${filter}`,
    signal,
  );
  return response.tasks;
}

/**
 * Get a single task by id.
 *
 * Unlike `listTasks`, whose list deliberately omits the synthetic Local Task
 * (`_local`) — it's delivered separately via `project.localTask` — the backend
 * `get_task` handler resolves `_local` too. So this is the correct way to look
 * up a task's path regardless of whether it's worktree-backed or local.
 */
export async function getTask(
  projectId: string,
  taskId: string,
  signal?: AbortSignal,
): Promise<TaskResponse> {
  return apiClient.get<TaskResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}`,
    signal,
  );
}

/** Grove Projects linked to a Task. */
export async function getLinkedProjects(
  projectId: string,
  taskId: string,
): Promise<LinkedProjectsResponse> {
  return apiClient.get<LinkedProjectsResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/linked-projects`,
  );
}

/** Replace the Task's linked Project set. */
export async function updateLinkedProjects(
  projectId: string,
  taskId: string,
  projectIds: string[],
): Promise<LinkedProjectsResponse> {
  return apiClient.put<{ project_ids: string[] }, LinkedProjectsResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/linked-projects`,
    { project_ids: projectIds },
  );
}

/**
 * Create a new task
 */
export async function createTask(
  projectId: string,
  name: string,
  target?: string,
  notes?: string
): Promise<TaskResponse> {
  return apiClient.post<CreateTaskRequest, TaskResponse>(
    `/api/v1/projects/${projectId}/tasks`,
    { name, target, notes }
  );
}

/**
 * Rename a task
 */
export async function renameTask(
  projectId: string,
  taskId: string,
  name: string
): Promise<TaskResponse> {
  return apiClient.patch<{ name: string }, TaskResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}`,
    { name }
  );
}

/**
 * Persist the sidebar order of a project's active tasks (top to bottom).
 */
export async function reorderTasks(projectId: string, taskIds: string[]): Promise<void> {
  await apiClient.put<{ task_ids: string[] }, void>(
    `/api/v1/projects/${projectId}/tasks/order`,
    { task_ids: taskIds }
  );
}

/**
 * Archive a task
 */
export async function archiveTask(
  projectId: string,
  taskId: string,
  options?: { force?: boolean }
): Promise<TaskResponse> {
  const force = options?.force ?? false;
  return apiClient.post<undefined, TaskResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/archive?force=${force}`
  );
}

/**
 * Activate a task workspace. Fire-and-forget signal that the user has
 * entered this task's page; backend uses it to attach the file watcher
 * lazily. Idempotent.
 */
export async function activateTask(projectId: string, taskId: string): Promise<void> {
  await apiClient.post<undefined, void>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/activate`
  );
}

// ============================================================================
// Symbol indexing (cmd+click navigation)
// ============================================================================

export interface SymbolCandidate {
  name: string;
  kind: string;
  file_path: string;
  /** 0-indexed line where the identifier begins. */
  line: number;
  /** 0-indexed column where the identifier begins. */
  col: number;
  /** 0-indexed line where the surrounding declaration ends. */
  end_line: number;
  container?: string;
  language: string;
}

interface SymbolLookupResponse {
  candidates: SymbolCandidate[];
}

/**
 * Resolve a clicked identifier to its definition(s). Backend ranks
 * same-file matches first, then by line distance to the click.
 */
export async function lookupSymbol(
  projectId: string,
  taskId: string,
  name: string,
  fromFile?: string,
  fromLine?: number,
): Promise<SymbolCandidate[]> {
  const params = new URLSearchParams({ name });
  if (fromFile) params.set('from_file', fromFile);
  if (fromLine !== undefined) params.set('from_line', String(fromLine));
  const res = await apiClient.get<SymbolLookupResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/symbols/lookup?${params}`,
  );
  return res.candidates;
}

/**
 * Force a fresh full reindex. Idempotent on success.
 */
export async function reindexSymbols(projectId: string, taskId: string): Promise<void> {
  await apiClient.post<undefined, void>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/symbols/reindex`,
  );
}

/**
 * Recover an archived task
 */
export async function recoverTask(projectId: string, taskId: string): Promise<TaskResponse> {
  return apiClient.post<undefined, TaskResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/recover`
  );
}

/**
 * Delete a task
 */
export async function deleteTask(projectId: string, taskId: string): Promise<void> {
  return apiClient.delete(`/api/v1/projects/${projectId}/tasks/${taskId}`);
}

/**
 * Get notes for a task
 */
export async function getNotes(projectId: string, taskId: string): Promise<NotesResponse> {
  return apiClient.get<NotesResponse>(`/api/v1/projects/${projectId}/tasks/${taskId}/notes`);
}

/**
 * Update notes for a task
 */
export async function updateNotes(
  projectId: string,
  taskId: string,
  content: string
): Promise<NotesResponse> {
  return apiClient.put<UpdateNotesRequest, NotesResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/notes`,
    { content }
  );
}

/**
 * Sync task: fetch and rebase onto target
 */
export async function syncTask(projectId: string, taskId: string): Promise<GitOperationResponse> {
  return apiClient.post<undefined, GitOperationResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/sync`
  );
}

/**
 * Commit changes in task
 */
export async function commitTask(
  projectId: string,
  taskId: string,
  message: string
): Promise<GitOperationResponse> {
  return apiClient.post<CommitRequest, GitOperationResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/commit`,
    { message }
  );
}

interface MergeRequest {
  method?: "squash" | "merge-commit";
}

/**
 * Merge task into target branch
 */
export async function mergeTask(
  projectId: string,
  taskId: string,
  method?: "squash" | "merge-commit",
  at?: string | null,
): Promise<GitOperationResponse> {
  const body = method ? { method } : undefined;
  return apiAt(at).post<MergeRequest | undefined, GitOperationResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/merge`,
    body
  );
}

/**
 * Get diff (changed files) for a task
 */
export async function getDiff(projectId: string, taskId: string): Promise<DiffResponse> {
  return apiClient.get<DiffResponse>(`/api/v1/projects/${projectId}/tasks/${taskId}/diff`);
}

/**
 * Get commit history for a task
 */
export async function getCommits(projectId: string, taskId: string): Promise<CommitsResponse> {
  return apiClient.get<CommitsResponse>(`/api/v1/projects/${projectId}/tasks/${taskId}/commits`);
}

/**
 * Get review comments for a task
 */
export async function getReviewComments(
  projectId: string,
  taskId: string
): Promise<ReviewCommentsResponse> {
  return apiClient.get<ReviewCommentsResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/review`
  );
}

/**
 * Reset task: remove worktree and branch, recreate from target
 */
export async function resetTask(
  projectId: string,
  taskId: string
): Promise<GitOperationResponse> {
  return apiClient.post<undefined, GitOperationResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/reset`
  );
}

export interface FileMetadata {
  path: string;
  favicon?: string;
}

export interface FilesResponse {
  files: string[];
  metadata?: FileMetadata[];
}

export interface DirEntry {
  path: string;
  is_dir: boolean;
}

export interface DirEntriesResponse {
  entries: DirEntry[];
}

interface RebaseToRequest {
  target: string;
}

/**
 * Get all git-tracked files in a task's worktree
 */
export async function getTaskFiles(projectId: string, taskId: string): Promise<FilesResponse> {
  return apiClient.get<FilesResponse>(`/api/v1/projects/${projectId}/tasks/${taskId}/files`);
}

export async function getTaskDirEntries(projectId: string, taskId: string, dirPath: string): Promise<DirEntriesResponse> {
  return apiClient.get<DirEntriesResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/dir-entries?path=${encodeURIComponent(dirPath)}`
  );
}

/**
 * Change task's target branch (rebase-to)
 */
export async function rebaseToTask(
  projectId: string,
  taskId: string,
  target: string
): Promise<GitOperationResponse> {
  return apiClient.post<RebaseToRequest, GitOperationResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/rebase-to`,
    { target }
  );
}

// ============================================================================
// Chat Session API (Multi-Chat support)
// ============================================================================

export interface ChatSessionResponse {
  id: string;
  title: string;
  agent: string;
  created_at: string;
  /** Absolute path to this chat's history.jsonl on disk. */
  history_path: string;
  /** Pinned to the top of its task's session list. */
  pinned?: boolean;
  /** Last activity (RFC 3339); only the chat list returns it, on newer servers. */
  updated_at?: string;
  /** Set when the Agent can no longer be resumed; the history stays readable. */
  readonly?: ChatReadOnly;
  /** The Session whose Agent spawned this one; absent for one the user started. */
  parent_id?: string;
  /** The Routine that created this Session for one of its runs. */
  routine?: { id: string; name: string };
}

export interface ChatReadOnly {
  reason: "imported" | "agent_expired";
  meta?: Record<string, unknown>;
}

export interface ImportableSession {
  session_id: string;
  cwd: string;
  title?: string;
  updated_at?: string;
}

export interface ImportSessionsPage {
  sessions: ImportableSession[];
  next_cursor?: string;
}

interface ChatListResponse {
  chats: ChatSessionResponse[];
}

interface CreateChatRequest {
  title?: string;
  agent?: string;
  config_options?: Record<string, string | boolean>;
}

interface UpdateChatTitleRequest {
  title: string;
}

interface UploadChatAttachmentRequest {
  name: string;
  mime_type?: string;
  data: string;
}

interface UploadChatAttachmentResponse {
  type: "resource_link";
  uri: string;
  name: string;
  mime_type?: string;
  size: number;
}

/**
 * List all chats for a task
 */
export async function listChats(
  projectId: string,
  taskId: string
): Promise<ChatSessionResponse[]> {
  const response = await apiClient.get<ChatListResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats`
  );
  return response.chats;
}

/** List archived chats for the SessionList's read-only section. */
export async function listArchivedChats(
  projectId: string,
  taskId: string,
): Promise<ChatSessionResponse[]> {
  const response = await apiClient.get<ChatListResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats/archived`,
  );
  return response.chats;
}

export async function archiveChat(
  projectId: string,
  taskId: string,
  chatId: string,
): Promise<ChatSessionResponse> {
  return apiClient.post<Record<string, never>, ChatSessionResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}/archive`,
    {},
  );
}

export async function restoreChat(
  projectId: string,
  taskId: string,
  chatId: string,
): Promise<ChatSessionResponse> {
  return apiClient.post<Record<string, never>, ChatSessionResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}/restore`,
    {},
  );
}

/** Pin a session to the top of its task's session list, or unpin it. */
export async function setChatPinned(
  projectId: string,
  taskId: string,
  chatId: string,
  pinned: boolean,
): Promise<ChatSessionResponse> {
  return apiClient.put<{ pinned: boolean }, ChatSessionResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}/pin`,
    { pinned },
  );
}

/**
 * Create a new chat for a task
 */
export async function createChat(
  projectId: string,
  taskId: string,
  title?: string,
  agent?: string,
  /** Config values chosen before the session exists; sent with session/new where the Agent accepts them. */
  configOptions?: Record<string, string | boolean>,
): Promise<ChatSessionResponse> {
  return apiClient.post<CreateChatRequest, ChatSessionResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats`,
    { title, agent, ...(configOptions && Object.keys(configOptions).length > 0 ? { config_options: configOptions } : {}) }
  );
}

/**
 * Update a chat's title
 */
export async function updateChatTitle(
  projectId: string,
  taskId: string,
  chatId: string,
  title: string
): Promise<ChatSessionResponse> {
  return apiClient.patch<UpdateChatTitleRequest, ChatSessionResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}`,
    { title }
  );
}

// ── @-mention candidates (agent-graph) ──────────────────────────────────

export interface MentionAgent {
  name: string;
  display_name: string;
  icon_id?: string;
}

export interface MentionOutgoing {
  session_id: string;
  name: string;
  agent: string;
  duty?: string;
}

export interface MentionCandidatesResponse {
  agents: MentionAgent[];
  outgoing: MentionOutgoing[];
}

/**
 * Fetch @-mention candidates for the chat composer: agents that can be
 * spawned, sessions reachable via outgoing edges, and senders waiting on a
 * reply from this chat.
 */
export async function getMentionCandidates(
  projectId: string,
  taskId: string,
  chatId: string,
): Promise<MentionCandidatesResponse> {
  return apiClient.get<MentionCandidatesResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/graph/chats/${chatId}/mention-candidates`,
  );
}

/**
 * Send a direct user message to a chat node from the graph popup.
 * Mirrors what the chat panel send button does, but routed through a
 * graph-scoped REST endpoint so it works without the chat WS being open.
 */
export async function sendGraphChatMessage(
  projectId: string,
  taskId: string,
  chatId: string,
  text: string,
): Promise<void> {
  await apiClient.post<{ text: string }, void>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/graph/chats/${chatId}/message`,
    { text },
  );
}

export interface GraphPendingMessageInfo {
  from: string;
  from_name: string;
  to: string;
  to_name: string;
  body_excerpt: string;
}

export interface GraphNodeResponse {
  chat_id: string;
  name: string;
  agent: string;
  duty?: string;
  status: string;
  pending_in: number;
  pending_out: number;
  pending_messages: GraphPendingMessageInfo[];
}

export interface GraphEdgeResponse {
  edge_id: number;
  from: string;
  to: string;
  purpose?: string;
  state: string;
  pending_message?: GraphPendingMessageInfo;
}

export interface GraphResponse {
  nodes: GraphNodeResponse[];
  edges: GraphEdgeResponse[];
}

export interface SpawnGraphNodeRequest {
  from_chat_id?: string | null;
  agent: string;
  name: string;
  duty?: string;
  purpose?: string;
}

export interface SpawnGraphNodeResponse {
  chat_id: string;
  name: string;
  duty?: string;
  agent: string;
}

export interface AddGraphEdgeRequest {
  from: string;
  to: string;
  duty?: string;
  purpose?: string;
}

export async function getTaskGraph(
  projectId: string,
  taskId: string,
): Promise<GraphResponse> {
  return apiClient.get<GraphResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/graph`,
  );
}

export async function spawnGraphNode(
  projectId: string,
  taskId: string,
  body: SpawnGraphNodeRequest,
): Promise<SpawnGraphNodeResponse> {
  return apiClient.post<SpawnGraphNodeRequest, SpawnGraphNodeResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/graph/spawn`,
    body,
  );
}

export async function addGraphEdge(
  projectId: string,
  taskId: string,
  body: AddGraphEdgeRequest,
): Promise<{ edge_id: number }> {
  return apiClient.post<AddGraphEdgeRequest, { edge_id: number }>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/graph/edges`,
    body,
  );
}

export async function updateGraphChatDuty(
  projectId: string,
  taskId: string,
  chatId: string,
  duty?: string,
): Promise<void> {
  await apiClient.patch<{ duty?: string }, void>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/graph/chats/${chatId}/duty`,
    { duty },
  );
}

export async function updateGraphEdgePurpose(
  projectId: string,
  taskId: string,
  edgeId: number,
  purpose?: string,
): Promise<void> {
  await apiClient.patch<{ purpose?: string }, void>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/graph/edges/${edgeId}`,
    { purpose },
  );
}

export async function deleteGraphEdge(
  projectId: string,
  taskId: string,
  edgeId: number,
): Promise<void> {
  await apiClient.delete(
    `/api/v1/projects/${projectId}/tasks/${taskId}/graph/edges/${edgeId}`,
  );
}

export async function remindGraphEdge(
  projectId: string,
  taskId: string,
  edgeId: number,
): Promise<void> {
  await apiClient.postNoContent(
    `/api/v1/projects/${projectId}/tasks/${taskId}/graph/edges/${edgeId}/remind`,
  );
}

/**
 * Fork a chat: 调用后端 ACP `session/fork` 派生新会话,返回新 chat 行。
 * `cursorId` 指定从哪条消息之前分叉,不传则派生整段会话。
 */
export async function forkChat(
  projectId: string,
  taskId: string,
  chatId: string,
  cursorId?: string,
): Promise<ChatSessionResponse> {
  return apiClient.post<{ cursor_id?: string }, ChatSessionResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}/fork`,
    { cursor_id: cursorId },
  );
}

/**
 * Rewind a chat with ACP `session/rewind`: the Agent drops the user message
 * that `cursorId` lies before and everything after it. Files are not restored.
 */
export async function rewindChat(
  projectId: string,
  taskId: string,
  chatId: string,
  cursorId: string,
): Promise<void> {
  await apiClient.post<{ cursor_id: string }, void>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}/rewind`,
    { cursor_id: cursorId },
  );
}

export function listImportSessions(projectId: string, taskId: string, chatId: string, cursor?: string) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  return apiClient.get<ImportSessionsPage>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}/import-sessions${query}`,
  );
}

export function importSession(
  projectId: string,
  taskId: string,
  chatId: string,
  session: Pick<ImportableSession, "session_id" | "title">,
) {
  return apiClient.post<typeof session, ChatSessionResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}/import-sessions`,
    session,
  );
}

/**
 * Delete a chat
 */
export async function deleteChat(
  projectId: string,
  taskId: string,
  chatId: string,
  scope: "grove" | "agent" = "grove",
): Promise<void> {
  return apiClient.delete(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}?scope=${scope}`
  );
}

export async function uploadChatAttachment(
  projectId: string,
  taskId: string,
  chatId: string,
  payload: UploadChatAttachmentRequest,
  at?: string | null,
  { onProgress, signal }: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<UploadChatAttachmentResponse> {
  const path = `/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}/attachments`;
  return onProgress
    ? apiAt(at).postWithProgress<UploadChatAttachmentRequest, UploadChatAttachmentResponse>(path, payload, onProgress, signal)
    : apiAt(at).post<UploadChatAttachmentRequest, UploadChatAttachmentResponse>(path, payload, signal);
}

// ============================================================================
// File Content API (for Monaco Editor)
// ============================================================================

interface FileContentResponse {
  content: string;
  path: string;
}

interface WriteFileRequest {
  content: string;
}

/**
 * Read a file's content from a task's worktree
 */
export async function getFileContent(
  projectId: string,
  taskId: string,
  filePath: string
): Promise<FileContentResponse> {
  return apiClient.get<FileContentResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/file?path=${encodeURIComponent(filePath)}`
  );
}

/**
 * Write content to a file in a task's worktree
 */
export async function writeFileContent(
  projectId: string,
  taskId: string,
  filePath: string,
  content: string
): Promise<FileContentResponse> {
  return apiClient.put<WriteFileRequest, FileContentResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/file?path=${encodeURIComponent(filePath)}`,
    { content }
  );
}

// ============================================================================
// File System Operations API
// ============================================================================

interface FsOperationResponse {
  success: boolean;
  message: string;
}

interface CreateFileRequest {
  path: string;
  content?: string;
}

interface CreateDirectoryRequest {
  path: string;
}


/**
 * Create a new file in a task's worktree
 */
export async function createFile(
  projectId: string,
  taskId: string,
  path: string,
  content?: string
): Promise<FsOperationResponse> {
  return apiClient.post<CreateFileRequest, FsOperationResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/fs/create-file`,
    { path, content }
  );
}

/**
 * Create a new directory in a task's worktree
 */
export async function createDirectory(
  projectId: string,
  taskId: string,
  path: string
): Promise<FsOperationResponse> {
  return apiClient.post<CreateDirectoryRequest, FsOperationResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/fs/create-dir`,
    { path }
  );
}

/**
 * Delete a file or directory in a task's worktree
 */
export async function deleteFileOrDir(
  projectId: string,
  taskId: string,
  path: string
): Promise<FsOperationResponse> {
  return apiClient.delete<FsOperationResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/fs/delete?path=${encodeURIComponent(path)}`
  );
}

/**
 * Open a worktree file (or directory) with the OS default application.
 * Runs on the machine hosting the Grove server.
 */
export async function openTaskFile(
  projectId: string,
  taskId: string,
  path: string,
  action: "app" | "reveal" = "app",
): Promise<void> {
  const actionQuery = action !== "app" ? `&action=${encodeURIComponent(action)}` : "";
  await apiClient.postNoContent(
    `/api/v1/projects/${projectId}/tasks/${taskId}/fs/open?path=${encodeURIComponent(path)}${actionQuery}`
  );
}

/** Reveal a worktree file in the host file manager (selects it in Finder on macOS). */
export async function revealTaskFile(
  projectId: string,
  taskId: string,
  path: string
): Promise<void> {
  return openTaskFile(projectId, taskId, path, "reveal");
}

interface MoveFileRequest {
  source: string;
  destination: string;
}

/**
 * Move or rename a file or directory in a task's worktree
 */
export async function moveFileOrDir(
  projectId: string,
  taskId: string,
  source: string,
  destination: string
): Promise<FsOperationResponse> {
  return apiClient.post<MoveFileRequest, FsOperationResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/fs/move`,
    { source, destination }
  );
}


// ============================================================================
// Chat History & Take Control API (read-only observation mode)
// ============================================================================

interface SessionMetadata {
  pid: number;
  agent_name: string;
  agent_version: string;
  available_modes?: [string, string][] | null;
  mode_descriptions?: Record<string, string> | null;
  current_mode_id?: string | null;
  available_models?: [string, string][] | null;
  current_model_id?: string | null;
  available_thought_levels?: [string, string][] | null;
  current_thought_level_id?: string | null;
  thought_level_config_id?: string | null;
  config_options?: SessionConfigOption[] | null;
  uses_config_options?: boolean;
  prompt_capabilities?: {
    image?: boolean;
    audio?: boolean;
    embedded_context?: boolean;
  } | null;
  available_commands?: {
    name: string;
    description: string;
    input_hint?: string;
  }[] | null;
  current_usage?: {
    used: number;
    size: number;
    cost?: { amount: number; currency: string } | null;
  } | null;
}

export interface SessionConfigSelectValue {
  value: string;
  name: string;
  description?: string | null;
}

export interface SessionConfigSelectGroup {
  group: string;
  name: string;
  options: SessionConfigSelectValue[];
}

export type SessionConfigOption = {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
  currentValue: string | boolean;
} & (
  | {
      type: "select";
      currentValue: string;
      options: SessionConfigSelectValue[] | SessionConfigSelectGroup[];
    }
  | {
      type: "boolean";
      currentValue: boolean;
    }
);

interface ChatHistoryResponse {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  events: any[];
  /** Number of the newest record; poll with it for what comes after. */
  total: number;
  /** Number of the first record in this window; 0 when nothing comes before it. */
  start?: number;
  omitted_turns?: number;
  /** The polled position is gone from the history: load it again. */
  resync?: boolean;
  /** What each Subagent did last, for those named in this window. */
  subagent_activity?: Record<string, string>;
  runtime?: { active: boolean; busy: boolean | null };
  context?: {
    attachment_counts: { image: number; audio: number; resource: number };
    read_memory_ids: string[];
    plan_entries?: Array<{ content: string; priority?: string; status: string }>;
    plan_file_path?: string;
    plan_documents?: unknown[];
    native_plans_seen?: boolean;
    /** Every Subagent of the session, when earlier turns were left out. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    subagents?: any[];
  };
  session: SessionMetadata | null;
}

export interface ChatHistoryOptions {
  recentTurns?: number;
  /** Page backwards: only history before this record (use a previous `start`). */
  before?: number;
  /** Everything from this record on (use a previous `start`). */
  from?: number;
  includeMedia?: boolean;
  includeToolDetails?: boolean;
}

/** Which Grove on that computer runs a Session: "desktop", "remote" or "web". */
export interface SessionOwner {
  kind?: string;
  port?: number;
}

interface TakeControlResponse {
  /** Not taken: a turn may be going on there. */
  maybe_busy?: boolean;
  success: boolean;
}

interface ReconnectChatResponse {
  success: boolean;
}

/**
 * Get incremental chat history (for read-only polling mode)
 */
export async function getChatHistory(
  projectId: string,
  taskId: string,
  chatId: string,
  offset: number = 0,
  options: ChatHistoryOptions = {},
  at?: string | null,
): Promise<ChatHistoryResponse> {
  const query = new URLSearchParams({ offset: String(offset) });
  if (options.recentTurns) query.set('recent_turns', String(options.recentTurns));
  if (options.before !== undefined) query.set('before', String(options.before));
  if (options.from !== undefined) query.set('from', String(options.from));
  if (options.includeMedia === false) query.set('include_media', 'false');
  if (options.includeToolDetails === false) query.set('include_tool_details', 'false');
  return apiAt(at).get<ChatHistoryResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}/history?${query}`
  );
}

/** The whole work of one Subagent. */
export async function getSubagentHistory(
  projectId: string,
  taskId: string,
  chatId: string,
  sessionId: string,
  options: Pick<ChatHistoryOptions, 'includeMedia' | 'includeToolDetails'> = {},
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ events: any[]; total: number }> {
  const query = new URLSearchParams({ session_id: sessionId });
  if (options.includeMedia === false) query.set('include_media', 'false');
  if (options.includeToolDetails === false) query.set('include_tool_details', 'false');
  return apiClient.get(`/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}/subagent-history?${query}`);
}

/**
 * Read a file by absolute path (for Plan File rendering)
 */
export async function readFile(path: string): Promise<{ path: string; content: string }> {
  return apiClient.get(`/api/v1/read-file?path=${encodeURIComponent(path)}`);
}

/**
 * Take control of a remote session (kill the current owner). With `onlyIfIdle`
 * it is left alone, and `maybe_busy` set, unless no turn is going on there.
 */
export async function takeControl(
  projectId: string,
  taskId: string,
  chatId: string,
  onlyIfIdle = false,
): Promise<TakeControlResponse> {
  return apiClient.post<undefined, TakeControlResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}/take-control${onlyIfIdle ? "?only_if_idle=true" : ""}`
  );
}

/** Restart the ACP owner while preserving the chat and persisted session. */
export async function reconnectChat(
  projectId: string,
  taskId: string,
  chatId: string,
  signal?: AbortSignal,
  at?: string | null,
): Promise<ReconnectChatResponse> {
  return apiAt(at).post<undefined, ReconnectChatResponse>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/chats/${chatId}/reconnect`, undefined, signal,
  );
}

// ============================================================================
// Studio Artifacts API
// ============================================================================

export interface ArtifactFile extends StudioFileEntry {
  directory: string;
}

export type ArtifactWorkDirectoryEntry = StudioWorkDirEntry;

export interface ArtifactsResponse {
  input: ArtifactFile[];
  output: ArtifactFile[];
}

export async function listArtifacts(projectId: string, taskId: string): Promise<ArtifactsResponse> {
  return apiClient.get<ArtifactsResponse>(`/api/v1/projects/${projectId}/tasks/${taskId}/artifacts`);
}

const artifactApi = (projectId: string, taskId: string) =>
  createStudioFileApi(`/api/v1/projects/${projectId}/tasks/${taskId}/artifacts`);

export function previewArtifact(projectId: string, taskId: string, dir: string, path: string) {
  return artifactApi(projectId, taskId).preview(path, { dir });
}

export function artifactDownloadUrl(projectId: string, taskId: string, dir: string, path: string) {
  return artifactApi(projectId, taskId).downloadUrl(path, { dir });
}

export function deleteArtifact(projectId: string, taskId: string, dir: string, path: string) {
  return artifactApi(projectId, taskId).delete(path, { dir });
}

/** Open an artifact file with the OS default application or reveal in file manager. */
export function openArtifactFile(
  projectId: string,
  taskId: string,
  dir: string,
  path: string,
  action: "app" | "reveal" = "app",
) {
  return artifactApi(projectId, taskId).open(path, action !== "app" ? { dir, action } : { dir });
}

export function revealArtifactFile(projectId: string, taskId: string, dir: string, path: string) {
  return openArtifactFile(projectId, taskId, dir, path, "reveal");
}

export function uploadArtifacts(projectId: string, taskId: string, files: File[]) {
  return artifactApi(projectId, taskId).upload(files) as Promise<ArtifactFile[]>;
}

/** Upload one file to input/, reporting progress (0..1) as it goes. */
export function uploadArtifactWithProgress(
  projectId: string,
  taskId: string,
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<ArtifactFile[]> {
  const formData = new FormData();
  formData.append('file', file);
  return apiClient.postFormDataWithProgress<ArtifactFile[]>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/artifacts/upload`,
    formData,
    onProgress,
    signal,
  );
}

/**
 * URL of a .zip of artifacts in one root: the whole root (no paths), one
 * folder or file, or a multi-selection. Paths are relative to `dir`.
 */
export function artifactsZipUrl(
  projectId: string,
  taskId: string,
  dir: string,
  paths: string[],
  name?: string,
): string {
  const params = new URLSearchParams({ dir });
  if (paths.length === 1) params.set('path', paths[0]);
  else if (paths.length > 1) params.set('paths', JSON.stringify(paths));
  if (name) params.set('name', name);
  return `/api/v1/projects/${projectId}/tasks/${taskId}/artifacts/zip?${params}`;
}

// ============================================================================
// Task git status (ahead/behind + uncommitted changes)
// ============================================================================

export type UncommittedStatus =
  | 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'untracked' | 'conflicted';

export interface UncommittedEntry {
  path: string;
  old_path?: string;
  status: UncommittedStatus;
  staged: boolean;
  additions?: number;
  deletions?: number;
}

export interface TaskGitStatusResponse {
  /** False for Studio tasks and tasks without a git worktree. */
  is_git: boolean;
  base?: string;
  /** Null when the base ref can't be resolved locally. */
  ahead: number | null;
  behind: number | null;
  uncommitted: UncommittedEntry[];
  uncommitted_truncated: boolean;
  uncommitted_total: number;
}

/** Ahead/behind against the target (local refs, no fetch) and the worktree's uncommitted changes. */
export async function getTaskGitStatus(projectId: string, taskId: string): Promise<TaskGitStatusResponse> {
  return apiClient.get<TaskGitStatusResponse>(`/api/v1/projects/${projectId}/tasks/${taskId}/git/status`);
}

export async function createArtifactLink(
  projectId: string,
  taskId: string,
  payload: { name: string; url: string; description?: string; path?: string },
): Promise<ArtifactFile> {
  return apiClient.post<typeof payload, ArtifactFile>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/artifacts/link`,
    payload,
  );
}

export async function updateArtifactLink(
  projectId: string,
  taskId: string,
  oldPath: string,
  payload: { name: string; url: string; description?: string },
): Promise<ArtifactFile> {
  return apiClient.patch<typeof payload, ArtifactFile>(
    `/api/v1/projects/${projectId}/tasks/${taskId}/artifacts/link?path=${encodeURIComponent(oldPath)}`,
    payload,
  );
}

export async function syncArtifactToResource(
  projectId: string,
  taskId: string,
  directory: string,
  path: string,
  options?: { force?: boolean; renameTo?: string },
): Promise<void> {
  await apiClient.post<
    { path: string; directory: string; force?: boolean; rename_to?: string },
    void
  >(
    `/api/v1/projects/${projectId}/tasks/${taskId}/artifacts/sync-to-resource`,
    { path, directory, force: options?.force, rename_to: options?.renameTo },
  );
}

export function listArtifactWorkdirs(projectId: string, taskId: string) {
  return artifactApi(projectId, taskId).listWorkdirs();
}

export function addArtifactWorkdir(projectId: string, taskId: string, path: string) {
  return artifactApi(projectId, taskId).addWorkdir(path);
}

export function deleteArtifactWorkdir(projectId: string, taskId: string, name: string) {
  return artifactApi(projectId, taskId).deleteWorkdir(name);
}

export function openArtifactWorkdir(projectId: string, taskId: string, name: string) {
  return artifactApi(projectId, taskId).openWorkdir(name);
}
