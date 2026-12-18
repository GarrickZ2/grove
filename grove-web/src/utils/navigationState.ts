import { REPO_NAV_IDS, STUDIO_NAV_IDS } from "../data/nav";
import { isStandaloneDisplay } from "./standalone";

export interface NavigationState {
  page: string;
  projectId: string | null;
  hasExitedWelcome: boolean;
}

export interface TaskPageLocation {
  projectId: string;
  taskId: string | null;
}

export const NAVIGATION_KEY = "grove:navigation";
const pages = new Set<string>([...REPO_NAV_IDS, ...STUDIO_NAV_IDS, "new", "settings", "projects"]);

// A tab's place belongs to that tab. An installed app has one window whose
// session storage is gone once the OS ends it, so its place has to outlive that.
function navigationStorage(): Storage {
  return isStandaloneDisplay() ? localStorage : sessionStorage;
}

function read(key: string): unknown {
  try {
    const raw = navigationStorage().getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    navigationStorage().setItem(key, JSON.stringify(value));
  } catch {
    // Navigation remains usable when browser storage is unavailable.
  }
}

export function readNavigationState(): NavigationState | null {
  const value = read(NAVIGATION_KEY);
  if (!value || typeof value !== "object") return null;
  const state = value as Partial<NavigationState>;
  if (typeof state.page !== "string" || (!pages.has(state.page) && !/^plugin:.+/.test(state.page))) return null;
  if (state.projectId !== null && typeof state.projectId !== "string") return null;
  if (typeof state.hasExitedWelcome !== "boolean") return null;
  return { page: state.page, projectId: state.projectId ?? null, hasExitedWelcome: state.hasExitedWelcome };
}

export function writeNavigationState(state: NavigationState): void {
  write(NAVIGATION_KEY, state);
}

function taskKey(projectId?: string): string {
  return `grove:task-location:zen:${projectId}`;
}

export function readTaskPageLocation(projectId?: string): TaskPageLocation | null {
  const value = read(taskKey(projectId));
  if (!value || typeof value !== "object") return null;
  const state = value as Partial<TaskPageLocation>;
  if (typeof state.projectId !== "string" || state.projectId !== projectId) return null;
  if (state.taskId !== null && typeof state.taskId !== "string") return null;
  return { projectId: state.projectId, taskId: state.taskId };
}

export function writeTaskPageLocation(state: TaskPageLocation): void {
  write(taskKey(state.projectId), state);
}

export function restoredTaskNavigation(state: NavigationState | null): Record<string, unknown> | null {
  if (!state || state.page !== "tasks") return null;
  const location = readTaskPageLocation(state.projectId ?? undefined);
  if (!location) return null;
  return {
    projectId: location.projectId,
    taskId: location.taskId ?? undefined,
    restore: true,
  };
}
