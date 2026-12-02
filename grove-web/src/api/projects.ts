// Projects API client

import { apiClient } from './client';
import { createStudioFileApi } from './studio-factory';
import type { StudioFileEntry, StudioWorkDirEntry } from './studio-types';
import type { LinkedProjectsResponse, TaskResponse } from './tasks';

// ============================================================================
// Types
// ============================================================================

export interface ProjectListItem {
  id: string;
  name: string;
  path: string;
  added_at: string;
  task_count: number;
  live_count: number;
  is_git_repo: boolean;
  /** Whether the filesystem path still exists. false = "missing" state. */
  exists: boolean;
  /** Project type: "repo" or "studio" */
  project_type: string;
  archived: boolean;
}

interface ProjectListResponse {
  projects: ProjectListItem[];
  /** ID of the project matching the current working directory (if any) */
  current_project_id: string | null;
}

export interface ProjectResponse {
  id: string;
  name: string;
  path: string;
  current_branch: string;
  /** Worktree tasks only. Local Task is on `local_task`. */
  tasks: TaskResponse[];
  /** The single Local Task for this project (with real session status). */
  local_task: TaskResponse | null;
  added_at: string;
  is_git_repo: boolean;
  /** Whether the filesystem path still exists. false = "missing" state. */
  exists: boolean;
  /** Project type: "repo" or "studio" */
  project_type: string;
  archived: boolean;
}

interface AddProjectRequest {
  path: string;
  name?: string;
}

interface NewProjectRequest {
  parent_dir: string;
  name: string;
  init_git: boolean;
  project_type?: string;
}

export interface ProjectStatsResponse {
  total_tasks: number;
  live_tasks: number;
  idle_tasks: number;
  merged_tasks: number;
  archived_tasks: number;
}

interface BranchInfo {
  name: string;
  is_current: boolean;
}

interface BranchesResponse {
  branches: BranchInfo[];
  current: string;
}

// ============================================================================
// API Functions
// ============================================================================

/**
 * List all registered projects
 */
export async function listProjects(archived = false): Promise<ProjectListResponse> {
  const query = archived ? '?archived=true' : '';
  return apiClient.get<ProjectListResponse>(`/api/v1/projects${query}`);
}

/**
 * Get a single project with its tasks
 */
export async function getProject(id: string): Promise<ProjectResponse> {
  return apiClient.get<ProjectResponse>(`/api/v1/projects/${id}`);
}

/**
 * Add a new project
 */
export async function addProject(path: string, name?: string): Promise<ProjectResponse> {
  return apiClient.post<AddProjectRequest, ProjectResponse>('/api/v1/projects', {
    path,
    name,
  });
}

/**
 * Create a brand new project: mkdir + (optional) git init + register.
 * Name is used as both the directory name and the Grove project name.
 */
export async function createNewProject(
  parentDir: string,
  name: string,
  initGit: boolean,
  projectType?: string,
): Promise<ProjectResponse> {
  return apiClient.post<NewProjectRequest, ProjectResponse>('/api/v1/projects/new', {
    parent_dir: parentDir,
    name,
    init_git: initGit,
    project_type: projectType,
  });
}

interface CloneProjectRequest {
  url: string;
  name?: string;
}

/**
 * Clone a remote git repository into ~/.grove/cloned/<name>/ and register it.
 */
export async function cloneProject(url: string, name?: string): Promise<ProjectResponse> {
  return apiClient.post<CloneProjectRequest, ProjectResponse>('/api/v1/projects/clone', {
    url,
    name,
  });
}

/**
 * Delete a project
 */
export async function deleteProject(id: string): Promise<void> {
  return apiClient.delete(`/api/v1/projects/${id}`);
}

export async function renameProject(id: string, name: string): Promise<ProjectResponse> {
  return apiClient.patch<{ name: string }, ProjectResponse>(`/api/v1/projects/${id}`, { name });
}

/** Hide a project from normal project discovery without changing its tasks. */
export async function archiveProject(id: string): Promise<void> {
  return apiClient.post<undefined, void>(`/api/v1/projects/${id}/archive`);
}

/** Save the order of active projects, top to bottom. Home always stays first. */
export async function reorderProjects(projectIds: string[]): Promise<void> {
  await apiClient.put<{ project_ids: string[] }, void>(`/api/v1/projects/order`, { project_ids: projectIds });
}

/** Return an archived project to normal project discovery. */
export async function restoreProject(id: string): Promise<void> {
  return apiClient.post<undefined, void>(`/api/v1/projects/${id}/restore`);
}

/**
 * Get project statistics
 */
export async function getProjectStats(id: string): Promise<ProjectStatsResponse> {
  return apiClient.get<ProjectStatsResponse>(`/api/v1/projects/${id}/stats`);
}

/**
 * Get branches for a project
 * @param id - Project ID
 * @param remote - Remote name ("local", "origin", "upstream", etc.). Default: "local"
 */
export async function getBranches(id: string, remote: string = 'local'): Promise<BranchesResponse> {
  return apiClient.get<BranchesResponse>(`/api/v1/projects/${id}/branches?remote=${encodeURIComponent(remote)}`);
}

interface RemotesResponse {
  remotes: string[];
}

/**
 * Get all remotes for a project
 */
export async function getRemotes(id: string): Promise<RemotesResponse> {
  return apiClient.get<RemotesResponse>(`/api/v1/projects/${id}/git/remotes`);
}

interface OpenResponse {
  success: boolean;
  message: string;
}

/**
 * Open project in IDE
 */
export async function openIDE(id: string): Promise<OpenResponse> {
  return apiClient.post<undefined, OpenResponse>(`/api/v1/projects/${id}/open-ide`);
}

/**
 * Open project in terminal
 */
export async function openTerminal(id: string): Promise<OpenResponse> {
  return apiClient.post<undefined, OpenResponse>(`/api/v1/projects/${id}/open-terminal`);
}

/**
 * Initialize a git repository in a non-git project directory.
 * Runs `git init` + an empty initial commit so the repo is immediately usable.
 */
export async function initGitRepo(id: string): Promise<ProjectResponse> {
  return apiClient.post<undefined, ProjectResponse>(`/api/v1/projects/${id}/init-git`);
}

// ============================================================================
// Studio Resource API
// ============================================================================

export type ResourceFile = StudioFileEntry;
export type WorkDirectoryEntry = StudioWorkDirEntry;

const resourceApi = (id: string) =>
  createStudioFileApi(`/api/v1/projects/${id}/resource`);

export function listResources(id: string, path?: string) {
  return resourceApi(id).list(path);
}

export function uploadResource(id: string, files: File[], path?: string) {
  return resourceApi(id).upload(files, path);
}

export function uploadResourceWithProgress(
  id: string,
  file: File,
  path: string | undefined,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
) {
  return resourceApi(id).uploadWithProgress(file, path, onProgress, signal);
}

export function deleteResource(id: string, path: string) {
  return resourceApi(id).delete(path);
}

export function listResourceWorkdirs(id: string) {
  return resourceApi(id).listWorkdirs();
}

export function addResourceWorkdir(id: string, path: string) {
  return resourceApi(id).addWorkdir(path);
}

export function deleteResourceWorkdir(id: string, name: string) {
  return resourceApi(id).deleteWorkdir(name);
}

export function openResourceWorkdir(id: string, name: string) {
  return resourceApi(id).openWorkdir(name);
}

export function previewResource(id: string, path: string) {
  return resourceApi(id).preview(path);
}

export function resourceDownloadUrl(id: string, path: string) {
  return resourceApi(id).downloadUrl(path);
}

/** Open a shared-asset file with the OS default application or reveal in file manager. */
export function openResourceFile(id: string, path: string, action: "app" | "reveal" = "app") {
  return resourceApi(id).open(path, action !== "app" ? { action } : undefined);
}

export function revealResourceFile(id: string, path: string) {
  return openResourceFile(id, path, "reveal");
}

export function createResourceFolder(id: string, path: string) {
  return resourceApi(id).createFolder(path);
}

export function moveResource(id: string, from: string, to: string, options?: { force?: boolean; renameTo?: string }) {
  return resourceApi(id).move(from, to, options);
}

export async function createResourceLink(
  id: string,
  payload: { name: string; url: string; description?: string; path?: string },
): Promise<ResourceFile> {
  return apiClient.post<typeof payload, ResourceFile>(
    `/api/v1/projects/${id}/resource/link`,
    payload,
  );
}

export async function updateResourceLink(
  id: string,
  oldPath: string,
  payload: { name: string; url: string; description?: string },
): Promise<ResourceFile> {
  return apiClient.patch<typeof payload, ResourceFile>(
    `/api/v1/projects/${id}/resource/link?path=${encodeURIComponent(oldPath)}`,
    payload,
  );
}

export async function getInstructions(id: string): Promise<{ content: string }> {
  return apiClient.get<{ content: string }>(`/api/v1/projects/${id}/instructions`);
}

export async function updateInstructions(id: string, content: string): Promise<{ content: string }> {
  return apiClient.put<{ content: string }, { content: string }>(`/api/v1/projects/${id}/instructions`, { content });
}

/**
 * The Project's default linked Projects. New user-created tasks copy this set
 * once at creation; existing tasks are never changed by it.
 */
export async function getProjectLinkedProjects(id: string): Promise<LinkedProjectsResponse> {
  return apiClient.get<LinkedProjectsResponse>(`/api/v1/projects/${id}/linked-projects`);
}

/** Replace the Project's default linked Project set. */
export async function updateProjectLinkedProjects(id: string, projectIds: string[]): Promise<LinkedProjectsResponse> {
  return apiClient.put<{ project_ids: string[] }, LinkedProjectsResponse>(
    `/api/v1/projects/${id}/linked-projects`,
    { project_ids: projectIds },
  );
}

export async function getMemory(id: string): Promise<{ content: string }> {
  return apiClient.get<{ content: string }>(`/api/v1/projects/${id}/memory`);
}

export async function migrateMemory(id: string): Promise<{ log_id: string }> {
  return apiClient.post<Record<string, never>, { log_id: string }>(
    `/api/v1/projects/${id}/memory/migrate`,
    {},
  );
}

// ============================================================================
// Server-side folder browser
// ============================================================================

export interface FolderEntry {
  name: string;
  /** Absolute path of this entry — use this for navigation, don't join client-side. */
  path: string;
  is_git_repo: boolean;
}

export interface ListFolderResponse {
  /** Absolute path that was listed. */
  path: string;
  /** Parent dir, or null at filesystem root. */
  parent: string | null;
  /** Sub-directories (files + dotfiles excluded), sorted case-insensitively. */
  entries: FolderEntry[];
  /** User's home dir on the Grove server, for the "Home" button. */
  home: string | null;
}

export interface FolderRootsResponse {
  roots: string[];
  home: string | null;
}

export async function getFolderRoots(): Promise<FolderRootsResponse> {
  return apiClient.get<FolderRootsResponse>('/api/v1/folders/roots', AbortSignal.timeout(10000));
}

/**
 * List sub-directories under `path` for the web folder picker.
 * Throws on absolute-path violations, .. traversal, missing path, or non-dir.
 */
export async function listFolder(path: string): Promise<ListFolderResponse> {
  const qs = new URLSearchParams({ path });
  return apiClient.get<ListFolderResponse>(`/api/v1/folders/list?${qs.toString()}`, AbortSignal.timeout(15000));
}
