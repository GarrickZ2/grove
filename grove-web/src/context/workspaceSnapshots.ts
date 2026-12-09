import type { Project } from "../data/types";

/** What each machine's workspace last showed. Switching machines rebuilds the app:
 *  a machine seen before opens on that at once and refreshes, without the splash. */
export interface WorkspaceSnapshot { projects: Project[]; currentProjectId: string | null; selectedProject: Project | null }
export const workspaces = new Map<string, WorkspaceSnapshot>();
