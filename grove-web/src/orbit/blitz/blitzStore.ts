import { useEffect, useState, useSyncExternalStore } from "react";
import { apiAt, getApiBaseUrl, getHomeApiBase, getMachineApiBase, setMachineApiBase } from "../../api/client";
import { getMachines, openMachine, type MachineStatus } from "../../api/machines";
import { machineSwitchFailure, switchHome, switchMachine } from "../../api/machineSwitch";
import type { ChatSessionResponse } from "../../api/tasks";
import type { ProjectResponse } from "../../api/projects";
import { convertProject, noteSwitch, projectFromListItem, workspaces } from "../../context/workspaceSnapshots";
import { showBuddy } from "./blitzBuddy";
import { readNavigationState, writeNavigationState } from "../../utils/navigationState";
import { liveChatsReducer, type LiveChats } from "../dashboard/liveChats";
import type { BlitzOpenTarget } from "./blitzContext";
import { askMachine, inTime, mergeList, readCache, readMachine, toSession, unlessSame, writeCache, type MachineList } from "./blitzLoad";
import { HOME_MACHINE, LOCAL_TASK_ID, sessionKey, type BlitzSession } from "./blitzModel";

/**
 * What Blitz knows of every machine. It lives outside React: showing another
 * machine rebuilds the whole app, and the lists, the place in them and any
 * read under way must come through that untouched.
 */

/** How often a machine is read that has to be read Task by Task, and how old its list may be when Blitz comes up. */
const OLDER_REFRESH_MS = 60_000;
const OLDER_ENTER_MS = 15_000;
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
function patch(id: string, change: Partial<StoredMachine>) {
  const machine = machineOf(id);
  if (!machine || Object.entries(change).every(([key, value]) => machine[key as keyof StoredMachine] === value)) return;
  set({ machines: state.machines.map((m) => (m.id === id ? { ...m, ...change } : m)) });
}

const MACHINES_MS = 15_000;
async function findMachines(): Promise<Pick<StoredMachine, "id" | "name" | "status" | "addr">[]> {
  const shown = getMachineApiBase();
  try {
    const overview = await getMachines(AbortSignal.timeout(MACHINES_MS));
    return [
      { id: overview.this.id, name: overview.this.name, status: "online", addr: getHomeApiBase() },
      ...await Promise.all(overview.machines.map(async (machine) => ({
        id: machine.id, name: machine.name, status: machine.id === overview.current ? "online" as const : machine.status,
        // An address is a port or path of this server's: known before the machine itself has answered.
        addr: machine.id === overview.current && shown !== null ? shown
          : machineOf(machine.id)?.addr ?? (machine.status === "online" ? await inTime(openMachine(machine.id), MACHINES_MS).catch(() => null) : null),
      }))),
    ];
  } catch {
    // An older server knows no machines; one that failed to answer keeps those already listed.
    return state.machines.length ? state.machines : [{ id: HOME_MACHINE, name: "This machine", status: "online", addr: getApiBaseUrl() }];
  }
}

/** `again`: read once more after this one. `outdated`: the list changed here meanwhile, so what comes back is not to be shown. */
const reading = new Map<string, { again: boolean; outdated: boolean }>();
const readAt = new Map<string, number>();
/** Machines whose server can't answer for all its Sessions at once yet. */
const older = new Set<string>();

function changedHere(id: string) {
  const job = reading.get(id);
  if (job) { job.again = true; job.outdated = true; }
}

async function read(id: string): Promise<void> {
  // Asked again while being read: once more after. What is on its way still counts.
  const busy = reading.get(id);
  if (busy) { busy.again = true; return; }
  const machine = machineOf(id);
  if (!machine || machine.addr === null) return;
  const job = { again: false, outdated: false };
  reading.set(id, job);
  const source = { id, name: machine.name, addr: machine.addr };
  const before = state.lists[id];
  const show = (list: MachineList) => {
    const merged = mergeList(state.lists[id], list);
    set({ lists: { ...state.lists, [id]: merged } });
  };
  const first = !machine.loaded;
  if (first) patch(id, { loading: true });
  try {
    // Its name is in every row: under a new one the rows are asked for again.
    const answer = await askMachine(source, before?.sessions.every((s) => s.machineName === machine.name) ? before.rev : undefined);
    if (answer) {
      older.delete(id);
      if (!job.outdated && answer.list) show(answer.list);
      noteLive(id, answer.live);
    } else {
      older.add(id);
      show(await readMachine(source, first ? (partial) => { show(partial); patch(id, { loaded: true }); } : undefined));
    }
    patch(id, { loaded: true, loading: false, error: null });
    if (state.lists[id] !== before) writeCache(Object.fromEntries(Object.entries(state.lists).filter(([key]) => machineOf(key))));
  } catch (error) {
    // What was read before stays: old rows are better than none.
    patch(id, { loading: false, error: (error as Error).message || "Couldn't read its Sessions" });
  }
  readAt.set(id, Date.now());
  reading.delete(id);
  if (job.again) await read(id);
}

let finding: Promise<void> | null = null;
const findAll = () => (finding ??= findMachines().then((found) => {
  set({
    machines: unlessSame(state.machines, found.map((machine) => {
      const { id, name, status, addr } = machine;
      const before = machineOf(id);
      return { id, name, status, addr, error: before?.error ?? null, loaded: before?.loaded || !!state.lists[id], loading: before?.loading ?? false };
    })),
  });
}).finally(() => { finding = null; }));

/**
 * Which machines there are, then what changed on each. Each shows as it
 * answers: none waits for another. A machine that can't tell what changed is
 * read whole when that is due, and asked only for what is live in between.
 */
export async function syncMachines(why: "asked" | "enter" | "tick"): Promise<void> {
  await findAll();
  for (const machine of state.machines) {
    if (machine.status !== "online") continue;
    const age = Date.now() - (readAt.get(machine.id) ?? 0);
    const mayBe = why === "asked" ? 0 : why === "tick" ? OLDER_REFRESH_MS : isHere(machine) ? 0 : OLDER_ENTER_MS;
    if (!older.has(machine.id) || machine.error || age >= mayBe) void read(machine.id);
    if (older.has(machine.id)) pollLive(machine);
  }
}

const REFRESH_MS = 10_000;
/** Keeps every machine's lists in step while `on`: again when `again` changes, and when the window comes back into view, as timers sleep while it is hidden. */
export function useMachinesInStep(on: boolean, again?: unknown): void {
  useEffect(() => {
    if (!on) return;
    void syncMachines("enter");
    const timer = window.setInterval(() => { void syncMachines("tick"); }, REFRESH_MS);
    const seen = () => { if (document.visibilityState === "visible") void syncMachines("enter"); };
    document.addEventListener("visibilitychange", seen);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", seen); };
  }, [on, again]);
}

/** Another machine's live state; that of the one shown comes as it happens. Returns what it was and is. */
function noteLive(id: string, chats: unknown[]): { before: LiveChats | undefined; live: LiveChats } {
  const before = state.live[id];
  const live = unlessSame(before ?? {}, liveChatsReducer(before ?? {}, { type: "snapshot", chats, now: Date.now() }));
  const machine = machineOf(id);
  if (machine && !isHere(machine) && live !== before) set({ live: { ...state.live, [id]: live } });
  return { before, live };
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
  changedHere(machine.id);
  set({ lists: { ...state.lists, [machine.id]: mergeList(list, { projects: list.projects, sessions: [...list.sessions.filter((s) => !mine(s)), ...fresh] }) } });
}

const asked = new Set<string>();
/** What is live on a machine read Task by Task. A Session that started, stopped or is new there has its Task read again. */
function pollLive(machine: StoredMachine): void {
  if (machine.addr === null || isHere(machine)) return;
  void apiAt(machine.addr).get<{ chats: unknown[] }>("/api/v1/radio/activity", AbortSignal.timeout(MACHINES_MS)).then(({ chats }) => {
    const { before, live } = noteLive(machine.id, chats);
    const listed = new Set(state.lists[machine.id]?.sessions.map((s) => s.key));
    if (!before || !listed.size) return;
    const keyOf = (chat: LiveChats[string]) => sessionKey(machine.id, chat.projectId, chat.taskId, chat.chatId);
    const moved = [...new Set([...Object.keys(before), ...Object.keys(live)])].filter((key) => before[key]?.status !== live[key]?.status).map((key) => live[key] ?? before[key]);
    const tasks = new Map(moved.filter((chat) => listed.has(keyOf(chat))).map((chat) => [`${chat.projectId} ${chat.taskId}`, chat]));
    for (const chat of tasks.values()) void reloadTask(chat.projectId, chat.taskId, chat.taskId, machine.id).catch(() => undefined);
    const fresh = Object.values(live).map(keyOf).filter((key) => !listed.has(key) && !asked.has(key));
    if (!fresh.length) return;
    for (const key of fresh) asked.add(key);
    void read(machine.id);
  }).catch(() => undefined);
}

/** Something done here has reached the machine: its list is read again. */
export const reread = (machineId: string) => { void read(machineId); };

export function setPinned(key: string, pinned: boolean): void {
  patchSessions(key, (sessions) => sessions.map((s) => (s.key === key ? { ...s, pinned } : s)));
}

/** Changes a Session here ahead of its machine: what is being read may not have it yet, so that is read once more. */
function patchSessions(key: string, change: (sessions: BlitzSession[]) => BlitzSession[]) {
  const lists = Object.entries(state.lists).map(([id, list]): [string, MachineList] => {
    if (!list.sessions.some((s) => s.key === key)) return [id, list];
    changedHere(id);
    return [id, { projects: list.projects, sessions: change(list.sessions) }];
  });
  set({ lists: Object.fromEntries(lists) });
}
export const setTitle = (key: string, title: string) => patchSessions(key, (sessions) => sessions.map((s) => (s.key === key ? { ...s, title } : s)));
/** Archived or deleted. */
export const dropSession = (key: string) => patchSessions(key, (sessions) => sessions.filter((s) => s.key !== key));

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
    // Home is not a paired machine: there is nothing to connect to first.
    if (addr === getHomeApiBase() && (machine.error || !machine.loaded)) { noteSwitch(); switchHome(); }
    else if (addr === null || machine.error || !machine.loaded) await switchMachine(machine);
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

/** A Task's Session on a machine, by the machine's own id; null for the one this window belongs to. */
export interface PlaceElsewhere { machineId: string | null; projectId: string; taskId: string; chatId: string | null }

/** Goes there unless the window already shows that machine: then the caller opens it. Throws why it can't. */
export async function openPlace({ machineId, projectId, taskId, chatId }: PlaceElsewhere): Promise<"here" | "opening"> {
  if (machineId === null && getMachineApiBase() === null) return "here";
  await findAll();
  const machine = machineId === null ? state.machines.find((m) => m.addr === getHomeApiBase()) : machineOf(machineId);
  if (!machine) throw new Error("That machine is no longer paired");
  if (isHere(machine)) return "here";
  const target = { key: sessionKey(machine.id, projectId, taskId, chatId ?? ""), machineId: machine.id, projectId, taskId, chatId: chatId ?? "" };
  if (!await goTo(machine.id, target)) throw new Error(`Couldn't reach ${machine.name}: ${machineSwitchFailure(machine.id) ?? "something went wrong"}`);
  return "opening";
}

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
