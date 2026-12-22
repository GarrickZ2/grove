import { noteBlitzOpen, useBlitzSettings } from "./blitzMode";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { apiAt, getHomeApiBase } from "../../api/client";
import { getMachines } from "../../api/machines";
import { pinBuddy } from "../../api/buddies";
import { BuddyLaunchContext } from "../../components/Buddy/buddyLaunchContext";
import { switchHome, switchMachine } from "../../api/machineSwitch";
import type { ProjectListItem } from "../../api/projects";
import { setChatPinned, type ChatSessionResponse, type TaskResponse } from "../../api/tasks";
import { useRadioEvents } from "../../hooks/useRadioEvents";
import { useProject } from "../../context/ProjectContext";
import { liveChatsReducer, type LiveChat, type LiveChats } from "../dashboard/liveChats";
import { useLiveChats } from "../dashboard/useLiveChats";
import { BlitzContext, type BlitzData, type BlitzMachine, type BlitzOpenTarget, type BlitzSheetTarget } from "./blitzContext";
import { HOME_MACHINE, LOCAL_TASK_ID, LOCAL_TASK_NAME, sessionKey, type BlitzItem, type BlitzSession, type BlitzState } from "./blitzModel";

/**
 * Blitz's data, shared by the sidebar list and the board: the Sessions of
 * every Project on this machine and on every paired machine that answers, with
 * their live state. This machine's live state comes from the radio channel as
 * it happens; a paired machine's is read every few seconds.
 */

const REFRESH_MS = 60_000;
const REMOTE_LIVE_MS = 10_000;
const PARALLEL = 6;
const PENDING_OPEN_KEY = "grove:blitz-pending-open";

const UNREAD_KEY = "grove:blitz-unread";

/** Sessions that finished unread, kept across a reload. */
function readUnread(): Set<string> {
  try {
    const keys: unknown = JSON.parse(localStorage.getItem(UNREAD_KEY) ?? "[]");
    return new Set(Array.isArray(keys) ? keys.filter((key): key is string => typeof key === "string") : []);
  } catch {
    return new Set();
  }
}

interface Source { id: string; name: string; base: string | null }

async function inBatches<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += PARALLEL) out.push(...await Promise.all(items.slice(i, i + PARALLEL).map(run)));
  return out;
}

function toSession(source: Source, project: ProjectListItem, taskId: string, taskName: string, chat: ChatSessionResponse): BlitzSession {
  const updated = chat.updated_at ? Date.parse(chat.updated_at) : NaN;
  return {
    key: sessionKey(source.id, project.id, taskId, chat.id),
    machineId: source.id, machineName: source.name,
    projectId: project.id, projectName: project.name,
    taskId, taskName,
    chatId: chat.id, title: chat.title || "Untitled", agent: chat.agent,
    updatedAt: Number.isFinite(updated) ? updated : null,
    pinned: !!chat.pinned, readonly: !!chat.readonly,
    routine: chat.routine && typeof chat.routine === "object" ? chat.routine : null,
    buddy: null,
  };
}

/** Every Session of every unarchived Task of every Project a machine has. */
async function readMachine(source: Source): Promise<BlitzSession[]> {
  const api = apiAt(source.base);
  const { projects } = await api.get<{ projects: ProjectListItem[] }>("/api/v1/projects");
  const live = projects.filter((project) => !project.archived && project.exists);
  const tasks = (await inBatches(live, async (project) => {
    const local = { project, taskId: LOCAL_TASK_ID, taskName: LOCAL_TASK_NAME };
    try {
      const { tasks: list } = await api.get<{ tasks: TaskResponse[] }>(`/api/v1/projects/${encodeURIComponent(project.id)}/tasks?filter=active`);
      return [local, ...list.filter((task) => task.status !== "archived").map((task) => ({ project, taskId: task.id, taskName: task.name }))];
    } catch {
      return [local];
    }
  })).flat();
  const lists = await inBatches(tasks, async ({ project, taskId, taskName }) => {
    try {
      const { chats } = await api.get<{ chats: ChatSessionResponse[] }>(`/api/v1/projects/${encodeURIComponent(project.id)}/tasks/${encodeURIComponent(taskId)}/chats`);
      return chats.map((chat) => toSession(source, project, taskId, taskName, chat));
    } catch {
      return [];
    }
  });
  return lists.flat();
}

function stateOf(chat: LiveChat | undefined, unread: boolean): BlitzState {
  if (chat?.status === "permission_required") return "permission";
  if (chat?.waitingForInput) return "input";
  if (chat?.status === "busy") return "working";
  if (chat?.status === "connecting") return "connecting";
  return unread ? "unread" : null;
}

interface BlitzProviderProps {
  /** Blitz is on: read and keep the lists current. Off, nothing is fetched. */
  active: boolean;
  /** The Session the workspace shows on this machine, from the active chat. */
  openChat: { projectId: string; chatId: string } | null;
  navigate: (page: string, data?: Record<string, unknown>) => void;
  children: ReactNode;
}

export function BlitzProvider({ active, openChat, navigate, children }: BlitzProviderProps) {
  const { projects } = useProject();
  const homeLive = useLiveChats();
  const [sources, setSources] = useState<BlitzMachine[]>([]);
  const [byMachine, setByMachine] = useState<Record<string, BlitzSession[]>>({});
  const [remoteLive, setRemoteLive] = useState<Record<string, LiveChats>>({});
  const [loaded, setLoaded] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [split, setSplit] = useState(false);
  const settings = useBlitzSettings();
  // A Session on another machine reloads the window onto that machine: its sheet comes back with it.
  const [sheet, setSheet] = useState<BlitzSheetTarget | null>(() => {
    try {
      const pending = JSON.parse(sessionStorage.getItem(PENDING_OPEN_KEY) ?? "null") as BlitzOpenTarget | null;
      return pending ? { key: sessionKey(HOME_MACHINE, pending.projectId, pending.taskId, pending.chatId), state: null } : null;
    } catch { return null; }
  });
  const [pinOverride, setPinOverride] = useState<Record<string, boolean>>({});
  const thisMachine = useRef<Source>({ id: HOME_MACHINE, name: "This machine", base: null });

  // Which machines there are; this one first.
  const readSources = useCallback(async (): Promise<BlitzMachine[]> => {
    try {
      const overview = await getMachines();
      const current = overview.current;
      const self = current === overview.this.id
        ? { id: overview.this.id, name: overview.this.name, base: null as string | null, status: "this" as const }
        : { id: overview.this.id, name: overview.this.name, base: getHomeApiBase(), status: "online" as const };
      const paired = overview.machines.map((machine) => ({
        id: machine.id, name: machine.name, status: machine.id === current ? "this" as const : machine.status,
        base: machine.id === current ? null : (null as string | null),
      }));
      const all = [self, ...paired].sort((a, b) => Number(b.status === "this") - Number(a.status === "this"));
      const here = all.find((machine) => machine.status === "this");
      thisMachine.current = { id: HOME_MACHINE, name: here?.name ?? "This machine", base: null };
      return all.map((machine) => ({ ...machine, error: null, loaded: false }));
    } catch {
      return [{ id: HOME_MACHINE, name: "This machine", base: null, status: "this", error: null, loaded: false }];
    }
  }, []);

  const readAll = useCallback(async (machines: BlitzMachine[]) => {
    const results = await Promise.all(machines.map(async (machine): Promise<[string, BlitzSession[] | null, string | null, string | null]> => {
      if (machine.status !== "this" && machine.status !== "online") return [machine.id, null, null, null];
      try {
        let base = machine.base;
        if (machine.status !== "this" && base === null) {
          const { reachMachine } = await import("../../api/machineSwitch");
          base = await reachMachine(machine);
        }
        const source = machine.status === "this" ? thisMachine.current : { id: machine.id, name: machine.name, base };
        return [machine.id, await readMachine(source), null, base];
      } catch (error) {
        return [machine.id, null, (error as Error).message || "Couldn't read its Sessions", null];
      }
    }));
    return { machines, results };
  }, []);

  const apply = useCallback(({ machines, results }: Awaited<ReturnType<typeof readAll>>) => {
    setSources(machines.map((machine) => {
      const [, sessions, error, base] = results.find(([id]) => id === machine.id) ?? [machine.id, null, null, null];
      return { ...machine, base: machine.status === "this" ? null : base ?? machine.base, error, loaded: sessions !== null };
    }));
    setByMachine(Object.fromEntries(results.flatMap(([id, sessions]) => {
      const machine = machines.find((m) => m.id === id);
      return sessions ? [[machine?.status === "this" ? HOME_MACHINE : id, sessions]] : [];
    })));
    setPinOverride({});
    setLoaded(true);
  }, []);

  const generation = useRef(0);
  const refresh = useCallback(() => {
    const run = ++generation.current;
    void readSources().then(readAll).then((result) => { if (run === generation.current) apply(result); });
  }, [readSources, readAll, apply]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const run = () => {
      const mine = ++generation.current;
      void readSources().then(readAll).then((result) => { if (!cancelled && mine === generation.current) apply(result); });
    };
    run();
    const timer = window.setInterval(run, REFRESH_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [active, projects, readSources, readAll, apply]);

  // One Task's list changed on this machine: read just that Task again.
  const reloadTask = useCallback((projectId: string, taskId: string) => {
    if (!active) return;
    const project = projects.find((p) => p.id === projectId);
    if (!project) return;
    void apiAt(null).get<{ chats: ChatSessionResponse[] }>(`/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/chats`)
      .then(({ chats }) => setByMachine((current) => {
        const list = current[HOME_MACHINE] ?? [];
        const taskName = list.find((s) => s.projectId === projectId && s.taskId === taskId)?.taskName ?? (taskId === LOCAL_TASK_ID ? LOCAL_TASK_NAME : taskId);
        const item = { id: project.id, name: project.name } as ProjectListItem;
        const fresh = chats.map((chat) => toSession(thisMachine.current, item, taskId, taskName, chat));
        return { ...current, [HOME_MACHINE]: [...list.filter((s) => !(s.projectId === projectId && s.taskId === taskId)), ...fresh] };
      }))
      .catch(() => undefined);
  }, [active, projects]);
  useRadioEvents({ onChatListChanged: reloadTask });

  // A paired machine's live state, read every few seconds while Blitz is on.
  useEffect(() => {
    const remote = sources.filter((machine) => machine.status !== "this" && machine.base);
    if (!active || !remote.length) return;
    let cancelled = false;
    const poll = () => {
      for (const machine of remote) {
        void apiAt(machine.base).get<{ chats: unknown[] }>("/api/v1/radio/activity")
          .then(({ chats }) => {
            if (cancelled) return;
            setRemoteLive((current) => ({ ...current, [machine.id]: liveChatsReducer(current[machine.id] ?? {}, { type: "snapshot", chats, now: Date.now() }) }));
          })
          .catch(() => undefined);
      }
    };
    poll();
    const timer = window.setInterval(poll, REMOTE_LIVE_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [active, sources]);

  // Every live detail under the Session's Blitz key.
  const live = useMemo(() => {
    const all: Record<string, LiveChat> = { ...homeLive };
    for (const [machineId, chats] of Object.entries(remoteLive)) {
      for (const chat of Object.values(chats)) all[sessionKey(machineId, chat.projectId, chat.taskId, chat.chatId)] = chat;
    }
    return all;
  }, [homeLive, remoteLive]);

  // This machine's Buddies: one long conversation each, opened as the Buddy, not as a Task.
  const buddies = useContext(BuddyLaunchContext);
  const homeName = sources.find((m) => m.status === "this")?.name ?? "This machine";
  const sessions = useMemo(() => {
    const own = buddies.items.filter((buddy) => !buddy.machine);
    const buddyProjects = new Set(own.map((buddy) => buddy.project_hash));
    const buddyRows: BlitzSession[] = active ? own.map((buddy) => ({
      key: `buddy|${buddy.id}`, machineId: HOME_MACHINE, machineName: homeName,
      projectId: buddy.project_hash, projectName: "Buddy", taskId: LOCAL_TASK_ID, taskName: LOCAL_TASK_NAME,
      chatId: buddy.active_session_id, title: buddy.name, agent: buddy.agent,
      updatedAt: buddy.last_activity_at ? Date.parse(buddy.last_activity_at) : null,
      pinned: buddy.pinned, readonly: false, routine: null, buddy: { id: buddy.id, avatar: buddy.avatar, status: buddy.status, waiting: buddy.waiting_delegations },
    })) : [];
    // A Buddy's own Project never shows as a Project.
    const tasks = Object.values(byMachine).flat().filter((s) => s.machineId !== HOME_MACHINE || !buddyProjects.has(s.projectId));
    return [...buddyRows, ...tasks];
  }, [byMachine, buddies.items, active, homeName]);
  const openKey = useMemo(() => {
    if (!openChat) return null;
    return sessions.find((s) => s.machineId === HOME_MACHINE && s.projectId === openChat.projectId && s.chatId === openChat.chatId)?.key ?? null;
  }, [sessions, openChat]);

  // The board covers the workspace: only the Session in the sheet is on screen.
  const seenKey = active && settings.view === "board" && sheet?.key !== openKey ? null : openKey;

  // Finished while the user looked elsewhere: unread until opened or busy again.
  const [unread, setUnread] = useState<{ previous: Record<string, LiveChat>; keys: Set<string> }>(() => ({ previous: {}, keys: readUnread() }));
  if (unread.previous !== live) {
    const keys = new Set(unread.keys);
    for (const [key, chat] of Object.entries(live)) {
      const before = unread.previous[key];
      if (before?.status === "busy" && chat.status === "idle" && key !== seenKey) keys.add(key);
      if (chat.status === "busy" || chat.status === "permission_required" || chat.waitingForInput) keys.delete(key);
    }
    setUnread({ previous: live, keys });
  }
  if (seenKey && unread.keys.has(seenKey)) {
    const keys = new Set(unread.keys);
    keys.delete(seenKey);
    setUnread({ previous: unread.previous, keys });
  }

  useEffect(() => {
    // The newest ones: Sessions deleted since would otherwise pile up here.
    try { localStorage.setItem(UNREAD_KEY, JSON.stringify([...unread.keys].slice(-200))); } catch { /* kept for this page only */ }
  }, [unread.keys]);

  const items = useMemo<BlitzItem[]>(() => sessions.map((session) => {
    const chat = live[session.key];
    const pinned = pinOverride[session.key] ?? session.pinned;
    const state = session.buddy
      ? (session.buddy.status === "waiting" || session.buddy.waiting > 0 ? "input" : session.buddy.status === "working" ? "working" : null)
      : stateOf(chat, unread.keys.has(session.key));
    return { ...session, pinned, state, since: chat?.since ?? null };
  }), [sessions, live, unread.keys, pinOverride]);

  const machines = useMemo(() => sources, [sources]);

  const open = useCallback(async (target: BlitzOpenTarget): Promise<boolean> => {
    noteBlitzOpen();
    if (target.buddy) { buddies.open(target.buddy.id); return true; }
    const go = () => navigate("tasks", { projectId: target.projectId, taskId: target.taskId, chatId: target.chatId, taskKnown: true, viewMode: "terminal" });
    if (target.machineId === HOME_MACHINE) { go(); return true; }
    // Another machine: the window switches to it, then opens the Session there.
    const machine = sources.find((m) => m.id === target.machineId);
    if (!machine) return false;
    try { sessionStorage.setItem(PENDING_OPEN_KEY, JSON.stringify({ ...target, machineId: HOME_MACHINE })); } catch { /* opens the machine only */ }
    try {
      if (machine.base === getHomeApiBase()) switchHome(); else await switchMachine(machine);
      return true;
    } catch {
      try { sessionStorage.removeItem(PENDING_OPEN_KEY); } catch { /* nothing pending */ }
      return false;
    }
  }, [navigate, sources, buddies]);

  // After a switch to another machine, open the Session that was asked for once its Projects are known.
  const hasProjects = projects.length > 0;
  useEffect(() => {
    if (!hasProjects) return;
    let pending: BlitzOpenTarget | null = null;
    try {
      pending = JSON.parse(sessionStorage.getItem(PENDING_OPEN_KEY) ?? "null") as BlitzOpenTarget | null;
      sessionStorage.removeItem(PENDING_OPEN_KEY);
    } catch { /* nothing pending */ }
    if (pending) navigate("tasks", { projectId: pending.projectId, taskId: pending.taskId, chatId: pending.chatId, taskKnown: true, viewMode: "terminal" });
  }, [hasProjects, navigate]);

  const togglePin = useCallback((item: BlitzItem) => {
    const next = !item.pinned;
    setPinOverride((current) => ({ ...current, [item.key]: next }));
    if (item.buddy) {
      void pinBuddy(item.buddy.id, next).then(() => window.dispatchEvent(new Event("grove-buddies-changed")))
        .catch(() => setPinOverride((current) => ({ ...current, [item.key]: !next })));
      return;
    }
    const machine = sources.find((m) => (item.machineId === HOME_MACHINE ? m.status === "this" : m.id === item.machineId));
    const request = item.machineId === HOME_MACHINE
      ? setChatPinned(item.projectId, item.taskId, item.chatId, next)
      : apiAt(machine?.base ?? null).put(`/api/v1/projects/${encodeURIComponent(item.projectId)}/tasks/${encodeURIComponent(item.taskId)}/chats/${encodeURIComponent(item.chatId)}/pin`, { pinned: next });
    void Promise.resolve(request).catch(() => setPinOverride((current) => ({ ...current, [item.key]: !next })));
  }, [sources]);

  const togglePick = useCallback((key: string) => {
    if (key.startsWith("buddy|")) return; // A Buddy opens as itself, not beside Sessions.
    setPicked((current) => (current.includes(key) ? current.filter((k) => k !== key) : [...current, key].slice(-4)));
  }, []);

  const baseOf = useCallback((item: { machineId: string }) => {
    if (item.machineId === HOME_MACHINE) return null;
    return sources.find((m) => m.id === item.machineId)?.base ?? null;
  }, [sources]);

  const value = useMemo<BlitzData>(() => ({
    items, live, machines, loaded, openKey, open, sheet, setSheet, togglePin, picked, togglePick, setPicked, refresh, query, setQuery, baseOf, split, setSplit,
  }), [items, live, machines, loaded, openKey, open, sheet, setSheet, togglePin, picked, togglePick, refresh, query, baseOf, split]);

  return <BlitzContext.Provider value={value}>{children}</BlitzContext.Provider>;
}
