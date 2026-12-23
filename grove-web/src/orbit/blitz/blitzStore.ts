import { useEffect, useState, useSyncExternalStore } from "react";
import { apiAt, getApiBaseUrl, getHomeApiBase, getMachineApiBase, setMachineApiBase } from "../../api/client";
import { getMachines, openMachine, type MachineStatus } from "../../api/machines";
import { switchHome, switchMachine } from "../../api/machineSwitch";
import type { ChatSessionResponse } from "../../api/tasks";
import type { ProjectResponse } from "../../api/projects";
import { convertProject, noteSwitch, projectFromListItem, workspaces } from "../../context/workspaceSnapshots";
import { showBuddy } from "./blitzBuddy";
import { readNavigationState, writeNavigationState } from "../../utils/navigationState";
import { liveChatsReducer, type LiveChats } from "../dashboard/liveChats";
import type { BlitzOpenTarget } from "./blitzContext";
import { readCache, readMachine, toSession, writeCache, type MachineList } from "./blitzLoad";
import { HOME_MACHINE, LOCAL_TASK_ID, sessionKey, type BlitzSession } from "./blitzModel";

/**
 * What Blitz knows of every machine. It lives outside React: showing another
 * machine rebuilds the whole app, and the lists, the place in them and any
 * read under way must come through that untouched.
 */

const REMOTE_REFRESH_MS = 5 * 60_000;
export const PENDING_OPEN_KEY = "grove:blitz-pending-open";

export interface StoredMachine {
  id: string;
  name: string;
  status: MachineStatus;
  /** Its address from this window; null until known. */
  addr: string | null;
  error: string | null;
  loaded: boolean;
  loading: boolean;
}

interface State {
  machines: StoredMachine[];
  /** By the machine's own id, as are the Sessions' keys. */
  lists: Record<string, MachineList>;
  live: Record<string, LiveChats>;
  /** The Session asked for and not on screen yet. */
  opening: string | null;
}

let state: State = { machines: [], lists: readCache(), live: {}, opening: null };
const listeners = new Set<() => void>();
function set(change: Partial<State>) {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useBlitzStore = () => useSyncExternalStore(subscribe, () => state);

/** The machine this window shows. */
export const isHere = (machine: Pick<StoredMachine, "addr">) => machine.addr === getApiBaseUrl();
const machineOf = (id: string) => state.machines.find((m) => m.id === id);
const patch = (id: string, change: Partial<StoredMachine>) => set({ machines: state.machines.map((m) => (m.id === id ? { ...m, ...change } : m)) });

async function findMachines(): Promise<Pick<StoredMachine, "id" | "name" | "status" | "addr">[]> {
  const shown = getMachineApiBase();
  try {
    const overview = await getMachines();
    return [
      { id: overview.this.id, name: overview.this.name, status: "online", addr: getHomeApiBase() },
      ...await Promise.all(overview.machines.map(async (machine) => ({
        id: machine.id, name: machine.name, status: machine.id === overview.current ? "online" as const : machine.status,
        // An address is a port or path of this server's: known before the machine itself has answered.
        addr: machine.id === overview.current && shown !== null ? shown
          : machineOf(machine.id)?.addr ?? (machine.status === "online" ? await openMachine(machine.id).catch(() => null) : null),
      }))),
    ];
  } catch {
    // An older server knows no machines; one that failed to answer keeps those already listed.
    return state.machines.length ? state.machines : [{ id: HOME_MACHINE, name: "This machine", status: "online", addr: getApiBaseUrl() }];
  }
}

const reading = new Map<string, { again: boolean }>();
const readAt = new Map<string, number>();

async function read(id: string): Promise<void> {
  // Asked again while being read: once more after. What is on its way still counts.
  const busy = reading.get(id);
  if (busy) { busy.again = true; return; }
  const machine = machineOf(id);
  if (!machine || machine.addr === null) return;
  const job = { again: false };
  reading.set(id, job);
  const show = (list: MachineList) => set({ lists: { ...state.lists, [id]: list } });
  const first = !machine.loaded;
  patch(id, { loading: true });
  try {
    const list = await readMachine({ id, name: machine.name, addr: machine.addr }, first ? (partial) => { show(partial); patch(id, { loaded: true }); } : undefined);
    show(list);
    patch(id, { loaded: true, loading: false, error: null });
    writeCache(Object.fromEntries(Object.entries(state.lists).filter(([key]) => machineOf(key))));
  } catch (error) {
    // What was read before stays: old rows are better than none.
    patch(id, { loading: false, error: (error as Error).message || "Couldn't read its Sessions" });
  }
  readAt.set(id, Date.now());
  reading.delete(id);
  if (job.again) await read(id);
}

/** Which machines there are, then the list of each that is due. Each shows as it answers: none waits for another. */
export async function syncMachines(every: boolean): Promise<void> {
  const found = await findMachines();
  set({
    machines: found.map((machine) => {
      const before = machineOf(machine.id);
      return { ...machine, error: before?.error ?? null, loaded: before?.loaded || !!state.lists[machine.id], loading: before?.loading ?? false };
    }),
  });
  for (const machine of state.machines) {
    if (machine.status !== "online") continue;
    if (every || isHere(machine) || machine.error || Date.now() - (readAt.get(machine.id) ?? 0) >= REMOTE_REFRESH_MS) void read(machine.id);
  }
}

/** One Task's list changed, on the machine shown unless another is named: read just that Task again. */
export async function reloadTask(projectId: string, taskId: string, taskName: string, machineId?: string): Promise<void> {
  const machine = machineId ? machineOf(machineId) : state.machines.find(isHere);
  const project = machine && state.lists[machine.id]?.projects.find((p) => p.id === projectId);
  if (!machine || machine.addr === null || !project) return;
  const { chats } = await apiAt(machine.addr).get<{ chats: ChatSessionResponse[] }>(`/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/chats`);
  const list = state.lists[machine.id];
  if (!list) return;
  const mine = (s: BlitzSession) => !s.buddy && s.projectId === projectId && s.taskId === taskId;
  const name = list.sessions.find(mine)?.taskName ?? taskName;
  const fresh = chats.map((chat) => toSession({ id: machine.id, name: machine.name, addr: machine.addr! }, project, taskId, name, chat));
  set({ lists: { ...state.lists, [machine.id]: { ...list, sessions: [...list.sessions.filter((s) => !mine(s)), ...fresh] } } });
}

const asked = new Set<string>();
/** The live state of every machine but the one shown, whose own comes as it happens. */
export function pollLive(): void {
  for (const machine of state.machines) {
    if (machine.status !== "online" || machine.addr === null || isHere(machine)) continue;
    void apiAt(machine.addr).get<{ chats: unknown[] }>("/api/v1/radio/activity").then(({ chats }) => {
      const live = liveChatsReducer(state.live[machine.id] ?? {}, { type: "snapshot", chats, now: Date.now() });
      set({ live: { ...state.live, [machine.id]: live } });
      // Something runs in a Session its list does not have yet.
      const listed = new Set(state.lists[machine.id]?.sessions.map((s) => s.key));
      const fresh = Object.values(live).map((chat) => sessionKey(machine.id, chat.projectId, chat.taskId, chat.chatId)).filter((key) => !listed.has(key) && !asked.has(key));
      if (!fresh.length || !listed.size) return;
      for (const key of fresh) asked.add(key);
      void read(machine.id);
    }).catch(() => undefined);
  }
}

export function setPinned(key: string, pinned: boolean): void {
  patchSessions(key, (sessions) => sessions.map((s) => (s.key === key ? { ...s, pinned } : s)));
}

const patchSessions = (key: string, change: (sessions: BlitzSession[]) => BlitzSession[]) => set({
  lists: Object.fromEntries(Object.entries(state.lists).map(([id, list]) => [id, list.sessions.some((s) => s.key === key) ? { ...list, sessions: change(list.sessions) } : list])),
});
export const setTitle = (key: string, title: string) => patchSessions(key, (sessions) => sessions.map((s) => (s.key === key ? { ...s, title } : s)));
/** Archived or deleted. A list still being read may have it yet: that one is read once more. */
export function dropSession(key: string): void {
  for (const [id, list] of Object.entries(state.lists)) {
    const job = reading.get(id);
    if (job && list.sessions.some((s) => s.key === key)) job.again = true;
  }
  patchSessions(key, (sessions) => sessions.filter((s) => s.key !== key));
}

let openingTimer = 0;
/** The Session just asked for is marked at once; `null` when it is on screen, or never came. */
export function setOpening(key: string | null): void {
  window.clearTimeout(openingTimer);
  if (key) openingTimer = window.setTimeout(() => setOpening(null), 12_000);
  if (state.opening !== key) set({ opening: key });
}

/** What to open once the window is on another machine: a Session, or the New page in a Project of its. */
export type PendingOpen = (BlitzOpenTarget & { page?: undefined }) | { page: "new"; projectId: string | null };

const PROJECT_WAIT_MS = 4000;
const wholeProject = (addr: string, id: string) => Promise.race([
  apiAt(addr).get<ProjectResponse>(`/api/v1/projects/${encodeURIComponent(id)}`).then(convertProject).catch(() => null),
  new Promise<null>((resolve) => { window.setTimeout(() => resolve(null), PROJECT_WAIT_MS); }),
]);

/** The window goes to another machine, with what is known of it already in place, and opens `pending` there. */
async function goTo(machineId: string, pending: PendingOpen): Promise<boolean> {
  const machine = machineOf(machineId);
  if (!machine) return false;
  try { sessionStorage.setItem(PENDING_OPEN_KEY, JSON.stringify(pending)); } catch { /* Opens the machine only. */ }
  const { addr } = machine;
  try {
    if (addr === null || machine.error || !machine.loaded) await switchMachine(machine);
    else {
      const projects = (state.lists[machine.id]?.projects ?? []).map(projectFromListItem);
      const seen = workspaces.get(addr);
      const all = seen?.projects.length ? seen.projects : projects;
      // A New page needs the whole Project, Tasks included: read while the page in front stays as it is.
      const whole = pending.page === "new" && pending.projectId && seen?.selectedProject?.id !== pending.projectId ? await wholeProject(addr, pending.projectId) : null;
      const project = whole ?? [...(seen?.selectedProject ? [seen.selectedProject] : []), ...all].find((p) => p.id === pending.projectId);
      // Without this the app would first list the Projects, then open the last one used, and only then this one.
      if (project) workspaces.set(addr, { projects: all, currentProjectId: seen?.currentProjectId ?? null, selectedProject: project });
      noteSwitch();
      if (addr === getHomeApiBase()) switchHome(); else setMachineApiBase(addr, machine.name);
    }
    // Before the app is drawn there: it opens on what was asked for. A first visit would otherwise
    // open that, then leave it for the page a fresh launch starts on.
    const page = pending.page === "new" ? "new" : pending.buddy ? readNavigationState()?.page ?? "new" : pending.taskId === LOCAL_TASK_ID ? "work" : "tasks";
    writeNavigationState({ hasExitedWelcome: true, page, projectId: pending.projectId });
    showBuddy(pending.page !== "new" && pending.buddy ? pending.buddy.id : null);
    noteSwitch();
    return true;
  } catch {
    try { sessionStorage.removeItem(PENDING_OPEN_KEY); } catch { /* Nothing pending. */ }
    return false;
  }
}

/** Shows another machine's Session. */
export const openElsewhere = (target: BlitzOpenTarget) => goTo(target.machineId, target);

/** The Project a new Session on a machine starts in: the one last shown there, else the one last worked in. */
export function startingProject(list: MachineList | undefined, lastShown: string | null): string | null {
  const usable = new Set((list?.projects ?? []).filter((p) => p.exists && !p.archived).map((p) => p.id));
  if (lastShown && usable.has(lastShown)) return lastShown;
  const latest = (list?.sessions ?? []).filter((s) => !s.buddy && usable.has(s.projectId)).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
  return latest?.projectId ?? [...usable][0] ?? null;
}

/** The New page on another machine, so its Projects, Tasks and Agents are the ones to choose from. */
export function newElsewhere(machineId: string): Promise<boolean> {
  const addr = machineOf(machineId)?.addr;
  const lastShown = addr == null ? null : workspaces.get(addr)?.selectedProject?.id ?? null;
  return goTo(machineId, { page: "new", projectId: startingProject(state.lists[machineId], lastShown) });
}

const kept = new Map<string, unknown>();
/** State that outlives the app being rebuilt for another machine: folds, rows shown, the place in a list. */
export function useKept<T>(name: string, initial: T): [T, (next: T | ((value: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => (kept.has(name) ? kept.get(name) as T : initial));
  useEffect(() => { kept.set(name, value); }, [name, value]);
  return [value, setValue];
}
export const keptScroll = new Map<string, number>();
