import { apiAt } from "../../api/client";
import type { ProjectListItem } from "../../api/projects";
import { listBuddies, type BuddySummary } from "../../api/buddies";
import type { ChatSessionResponse, TaskResponse } from "../../api/tasks";
import { LOCAL_TASK_ID, LOCAL_TASK_NAME, sessionKey, type BlitzSession } from "./blitzModel";

/** Reads a machine's Sessions, and keeps the last list of each so Blitz opens with it. */

/** A machine and where to reach it: always its own address, whichever machine the window shows. */
export interface Source { id: string; name: string; addr: string }

export interface MachineList {
  sessions: BlitzSession[];
  /** Its Projects as the server lists them, for a window that goes there. */
  projects: ProjectListItem[];
}

interface MachineApi { get: <T>(path: string) => Promise<T>; buddies: () => Promise<BuddySummary[]> }
const apiOf = (addr: string): MachineApi => ({ get: (path) => apiAt(addr).get(path), buddies: () => listBuddies(addr) });

const PARALLEL = 6;
const PARTIAL_MS = 300;

export function toSession(source: Source, project: Pick<ProjectListItem, "id" | "name">, taskId: string, taskName: string, chat: ChatSessionResponse): BlitzSession {
  const updated = chat.updated_at ? Date.parse(chat.updated_at) : NaN;
  return {
    key: sessionKey(source.id, project.id, taskId, chat.id),
    machineId: source.id, machineKey: source.id, machineName: source.name,
    projectId: project.id, projectName: project.name,
    taskId, taskName,
    chatId: chat.id, title: chat.title || "Untitled", agent: chat.agent,
    updatedAt: Number.isFinite(updated) ? updated : null,
    pinned: !!chat.pinned, readonly: !!chat.readonly,
    routine: chat.routine && typeof chat.routine === "object" ? chat.routine : null,
    buddy: null,
  };
}

export function buddySession(machineId: string, machineName: string, buddy: BuddySummary): BlitzSession {
  return {
    key: `buddy|${buddy.id}`, machineId, machineKey: machineId, machineName,
    projectId: buddy.project_hash, projectName: "Buddy", taskId: LOCAL_TASK_ID, taskName: LOCAL_TASK_NAME,
    chatId: buddy.active_session_id, title: buddy.name, agent: buddy.agent,
    updatedAt: buddy.last_activity_at ? Date.parse(buddy.last_activity_at) : null,
    pinned: buddy.pinned, readonly: false, routine: null,
    buddy: { id: buddy.id, avatar: buddy.avatar, status: buddy.status, waiting: buddy.waiting_delegations },
  };
}

/** At most `limit` jobs at once; a slow one holds up only itself. */
function pool(limit: number) {
  const queue: (() => void)[] = [];
  let running = 0;
  return <T>(job: () => Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    const start = () => {
      running++;
      job().then(resolve, reject).finally(() => { running--; queue.shift()?.(); });
    };
    if (running < limit) start(); else queue.push(start);
  });
}

/**
 * Every Session of every unarchived Task of every Project a machine has.
 * A Project's Sessions are asked for as soon as its Tasks are known, and
 * `onPartial` gets what is in so far, so a far machine fills in as it answers.
 */
export async function readMachine(source: Source, onPartial?: (list: MachineList) => void, { get, buddies: listThem }: MachineApi = apiOf(source.addr)): Promise<MachineList> {
  // Its Buddies, each one conversation; a Buddy's own Project never shows as a Project.
  const [{ projects }, buddies] = await Promise.all([get<{ projects: ProjectListItem[] }>("/api/v1/projects"), listThem().catch(() => [])]);
  const run = pool(PARALLEL);
  const sessions: BlitzSession[] = [];
  const theirs = new Set(buddies.map((buddy) => buddy.project_hash));
  sessions.push(...buddies.map((buddy) => buddySession(source.id, source.name, buddy)));
  let told = Date.now();
  const readTask = async (project: ProjectListItem, taskId: string, taskName: string) => {
    try {
      const { chats } = await run(() => get<{ chats: ChatSessionResponse[] }>(`/api/v1/projects/${encodeURIComponent(project.id)}/tasks/${encodeURIComponent(taskId)}/chats`));
      sessions.push(...chats.map((chat) => toSession(source, project, taskId, taskName, chat)));
      if (onPartial && sessions.length && Date.now() - told >= PARTIAL_MS) { told = Date.now(); onPartial({ sessions: [...sessions], projects }); }
    } catch { /* A Task that can't be read leaves the others. */ }
  };
  await Promise.all(projects.filter((project) => !project.archived && project.exists && !theirs.has(project.id)).map(async (project) => {
    const local = readTask(project, LOCAL_TASK_ID, LOCAL_TASK_NAME);
    try {
      const { tasks } = await run(() => get<{ tasks: TaskResponse[] }>(`/api/v1/projects/${encodeURIComponent(project.id)}/tasks?filter=active`));
      await Promise.all(tasks.filter((task) => task.status !== "archived").map((task) => readTask(project, task.id, task.name)));
    } catch { /* Its Local Task still shows. */ }
    await local;
  }));
  return { sessions, projects };
}

const CACHE_KEY = "grove:blitz-sessions";

/** The list each machine had last time, by the machine's own id. */
export function readCache(): Record<string, MachineList> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}");
    if (!saved || typeof saved !== "object") return {};
    return Object.fromEntries(Object.entries(saved as Record<string, Partial<MachineList> | null>)
      .flatMap(([id, list]) => (list && Array.isArray(list.sessions) && Array.isArray(list.projects) ? [[id, list as MachineList]] : [])));
  } catch { return {}; }
}

/** Keeps the lists of the machines still paired. */
export function writeCache(lists: Record<string, MachineList>): void {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(lists)); } catch { /* No room: read again next time. */ }
}
