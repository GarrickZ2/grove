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
  /** What the machine calls this content; absent once it was changed here, or on an older server. */
  rev?: string;
}

/** A machine that never answers is given up on: it would otherwise not be asked again. */
const ANSWER_MS = 30_000;
export const inTime = <T>(answer: Promise<T>, ms = ANSWER_MS): Promise<T> => new Promise<T>((resolve, reject) => {
  const timer = window.setTimeout(() => reject(new Error("No answer")), ms);
  answer.then(resolve, reject).finally(() => window.clearTimeout(timer));
});

interface MachineApi { get: <T>(path: string) => Promise<T>; buddies: () => Promise<BuddySummary[]> }
const apiOf = (addr: string): MachineApi => ({ get: (path) => apiAt(addr).get(path, AbortSignal.timeout(ANSWER_MS)), buddies: () => inTime(listBuddies(addr)) });

const PARALLEL = 6;
const PARTIAL_MS = 300;

export function toSession(source: Source, project: Pick<ProjectListItem, "id" | "name">, taskId: string, taskName: string, chat: Omit<ListedSession, "project" | "task_id" | "task_name">): BlitzSession {
  const updated = chat.updated_at ? Date.parse(chat.updated_at) : NaN;
  return {
    key: sessionKey(source.id, project.id, taskId, chat.id),
    machineId: source.id, machineKey: source.id, machineName: source.name,
    projectId: project.id, projectName: project.name,
    taskId, taskName,
    chatId: chat.id, title: chat.title || "Untitled", agent: chat.agent,
    updatedAt: Number.isFinite(updated) ? updated : null,
    pinned: !!chat.pinned, readonly: !!chat.readonly,
    parentId: chat.parent_id,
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

interface ListedSession extends Pick<ChatSessionResponse, "id" | "title" | "agent" | "updated_at" | "pinned" | "readonly" | "parent_id" | "routine"> { project: string; task_id: string; task_name: string }
interface MachineAnswer { rev: string; live: unknown[]; projects?: ProjectListItem[]; buddies?: BuddySummary[]; sessions?: ListedSession[] }

/**
 * All of a machine in one question. `known` is the content already here: while
 * that is still so, `list` is null. The answer is null on a server that does
 * not know the question yet, which `readMachine` reads Task by Task.
 */
export async function askMachine(source: Source, known?: string, { get }: Pick<MachineApi, "get"> = apiOf(source.addr)): Promise<{ list: MachineList | null; live: unknown[] } | null> {
  let answer: MachineAnswer;
  try {
    answer = await get<MachineAnswer>(`/api/v1/sessions${known ? `?known=${encodeURIComponent(known)}` : ""}`);
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null;
    throw error;
  }
  const { rev, live, projects, buddies = [], sessions = [] } = answer;
  if (!projects) return { list: null, live };
  const theirs = new Set(buddies.map((buddy) => buddy.project_hash));
  const shown = new Map(projects.filter((project) => !project.archived && project.exists && !theirs.has(project.id)).map((project) => [project.id, project]));
  return {
    live,
    list: {
      rev, projects,
      sessions: [
        ...buddies.map((buddy) => buddySession(source.id, source.name, buddy)),
        ...sessions.flatMap((chat) => {
          const project = shown.get(chat.project);
          return project ? [toSession(source, project, chat.task_id, chat.task_id === LOCAL_TASK_ID ? LOCAL_TASK_NAME : chat.task_name, chat)] : [];
        }),
      ],
    },
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** `value`, or what was there before when it says the same: nothing is then drawn again. */
export const unlessSame = <T>(before: T, value: T): T => (same(before, value) ? before : value);

/** A list just read, with every row that did not change left the one it was. */
export function mergeList(before: MachineList | undefined, next: MachineList): MachineList {
  if (!before) return next;
  const old = new Map(before.sessions.map((s) => [s.key, s]));
  const sessions = next.sessions.map((s) => { const was = old.get(s.key); return was ? unlessSame(was, s) : s; });
  const still = sessions.length === before.sessions.length && sessions.every((s, i) => s === before.sessions[i]);
  return { ...next, sessions: still ? before.sessions : sessions, projects: unlessSame(before.projects, next.projects) };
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
