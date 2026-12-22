import type { ProjectListItem } from "../api/projects";
import type { Project } from "../data/types";

/** What each machine's workspace last showed. Switching machines rebuilds the app:
 *  a machine seen before opens on that at once and refreshes, without the splash. */
export interface WorkspaceSnapshot { projects: Project[]; currentProjectId: string | null; selectedProject: Project | null }
export const workspaces = new Map<string, WorkspaceSnapshot>();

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
