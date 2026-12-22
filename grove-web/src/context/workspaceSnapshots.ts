import type { ProjectListItem, ProjectResponse } from "../api/projects";
import type { TaskResponse } from "../api/tasks";
import type { Project, Task } from "../data/types";

/** What each machine's workspace last showed. Switching machines rebuilds the app:
 *  a machine seen before opens on that at once and refreshes, without the splash. */
export interface WorkspaceSnapshot { projects: Project[]; currentProjectId: string | null; selectedProject: Project | null }
export const workspaces = new Map<string, WorkspaceSnapshot>();

let switchedAt = 0;
export function noteSwitch(): void { switchedAt = Date.now(); }
/** The page was just rebuilt for another machine, or the New page for another Project or Task: what stays on screen comes back in place, without entering again. */
export const justSwitched = () => Date.now() - switchedAt < 2500;

/** Normalize API project_type to the frontend union type. */
export function normalizeProjectType(apiType: string | undefined): 'repo' | 'studio' {
  if (apiType === 'studio') return 'studio';
  return 'repo'; // default for undefined, 'repo', and any future types
}

// Convert ProjectListItem to a minimal Project (without full tasks)
export function projectFromListItem(item: ProjectListItem): Project {
  return {
    id: item.id,
    name: item.name,
    path: item.path,
    currentBranch: "", // Will be loaded when selected
    tasks: [], // Will be loaded when selected
    localTask: null, // Will be loaded when selected
    addedAt: new Date(item.added_at),
    taskCount: item.task_count,
    isGitRepo: item.is_git_repo,
    exists: item.exists,
    projectType: normalizeProjectType(item.project_type),
    archived: item.archived,
  };
}

// Convert API TaskResponse to frontend Task type
function convertTask(task: TaskResponse): Task {
  return {
    id: task.id,
    name: task.name,
    branch: task.branch,
    target: task.target,
    status: task.status === "archived" ? "archived" : "active",
    createdAt: new Date(task.created_at),
    updatedAt: new Date(task.updated_at),
    multiplexer: task.multiplexer || "tmux",
    createdBy: task.created_by || "",
    isLocal: task.is_local || false,
  };
}

// Convert API ProjectResponse to frontend Project type
export function convertProject(project: ProjectResponse): Project {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    currentBranch: project.current_branch,
    tasks: project.tasks.map(convertTask),
    localTask: project.local_task ? convertTask(project.local_task) : null,
    addedAt: new Date(project.added_at),
    isGitRepo: project.is_git_repo,
    exists: project.exists,
    projectType: normalizeProjectType(project.project_type),
    archived: project.archived,
  };
}
