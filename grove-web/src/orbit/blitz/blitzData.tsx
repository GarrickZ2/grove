import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { apiAt } from "../../api/client";
import { pinBuddy } from "../../api/buddies";
import { BuddyLaunchContext } from "../../components/Buddy/buddyLaunchContext";
import { setChatPinned } from "../../api/tasks";
import { useRadioEvents } from "../../hooks/useRadioEvents";
import { useProject } from "../../context/ProjectContext";
import type { LiveChat } from "../dashboard/liveChats";
import { useLiveChats } from "../dashboard/useLiveChats";
import { BlitzContext, type BlitzData, type BlitzMachine, type BlitzOpenTarget, type BlitzSheetTarget } from "./blitzContext";
import { buddySession } from "./blitzLoad";
import { showBuddy, useShownBuddy } from "./blitzBuddy";
import { useIsMobile } from "../../hooks/useIsMobile";
import { noteBlitzOpen, useBlitzSettings } from "./blitzMode";
import { groupItems, HOME_MACHINE, LOCAL_TASK_ID, LOCAL_TASK_NAME, sessionKey, type BlitzItem, type BlitzSession, type BlitzState } from "./blitzModel";
import { isHere, newElsewhere, openElsewhere, PENDING_OPEN_KEY, reloadTask, reread, setOpening, setPinned, syncMachines, useBlitzStore, useKept, type PendingOpen } from "./blitzStore";
import { noteGroups } from "./blitzOrder";
import { useSessionActions } from "./useSessionActions";

/**
 * Blitz's data, shared by the sidebar list and the board: the Sessions of
 * every Project on this machine and on every paired machine that answers, with
 * their live state. What was known shows at once; every machine is asked what
 * changed when Blitz comes up and every few seconds after, and only those rows
 * are replaced. The live state of the machine shown comes from the radio
 * channel as it happens. The lists themselves are kept in blitzStore, which a
 * change of machine leaves alone.
 */

const REFRESH_MS = 10_000;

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

/** What another machine was opened for, until the app is up there. */
function readPending(): PendingOpen | null {
  try { return JSON.parse(sessionStorage.getItem(PENDING_OPEN_KEY) ?? "null") as PendingOpen | null; } catch { return null; }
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
  const { projects, selectedProject } = useProject();
  const homeLive = useLiveChats();
  const store = useBlitzStore();
  const [picked, setPicked] = useKept<string[]>("picked", []);
  const [query, setQuery] = useKept("query", "");
  const [split, setSplit] = useState(false);
  const settings = useBlitzSettings();
  // Opening a Session on another machine rebuilds the app there: its sheet comes back with it.
  const [sheet, setSheet] = useState<BlitzSheetTarget | null>(() => {
    const pending = readPending();
    return pending && pending.page !== "new" ? { key: pending.key, state: pending.state ?? null } : null;
  });

  const machines = useMemo<BlitzMachine[]>(() => store.machines
    .map((machine): BlitzMachine => ({
      id: machine.id, name: machine.name, status: isHere(machine) ? "this" : machine.status, base: isHere(machine) ? null : machine.addr,
      error: machine.error, loaded: machine.status === "online" && machine.loaded, loading: machine.loading,
    })), [store.machines]);
  const here = machines.find((machine) => machine.status === "this");
  const hereId = here?.id ?? null;
  const hereName = here?.name ?? "This machine";

  const refresh = useCallback(() => { void syncMachines("asked"); }, []);
  // Again when Projects changed here, and when the window comes back into view: timers sleep while it is hidden.
  useEffect(() => {
    if (!active) return;
    void syncMachines("enter");
    const timer = window.setInterval(() => { void syncMachines("tick"); }, REFRESH_MS);
    const seen = () => { if (document.visibilityState === "visible") void syncMachines("enter"); };
    document.addEventListener("visibilitychange", seen);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", seen); };
  }, [active, projects]);
  useRadioEvents({ onChatListChanged: (projectId: string, taskId: string) => {
    if (active) void reloadTask(projectId, taskId, taskId === LOCAL_TASK_ID ? LOCAL_TASK_NAME : (selectedProject?.id === projectId && selectedProject.tasks.find((task) => task.id === taskId)?.name) || taskId).catch(() => undefined);
  } });

  // Nothing to wait for once this machine is in, or every machine has had its say.
  const loaded = !!here && (here.loaded || !!here.error);

  // Every live detail under the Session's own key.
  const live = useMemo(() => {
    const all: Record<string, LiveChat> = {};
    for (const [machineId, chats] of [...Object.entries(store.live).filter(([id]) => id !== hereId), ...(hereId ? [[hereId, homeLive] as const] : [])]) {
      for (const chat of Object.values(chats)) all[sessionKey(machineId, chat.projectId, chat.taskId, chat.chatId)] = chat;
    }
    return all;
  }, [homeLive, store.live, hereId]);

  const buddies = useContext(BuddyLaunchContext);
  const sessions = useMemo(() => machines.filter((machine) => machine.loaded).flatMap((machine): BlitzSession[] => {
    const listed = store.lists[machine.id]?.sessions ?? [];
    if (machine.id !== hereId) return listed;
    // This machine's Buddies as they are now, not as last read.
    const own = buddies.items.filter((buddy) => !buddy.machine);
    const theirs = new Set(own.map((buddy) => buddy.project_hash));
    const rest = own.length ? listed.filter((s) => !s.buddy && !theirs.has(s.projectId)) : listed;
    return [...own.map((buddy) => buddySession(machine.id, hereName, buddy)), ...rest].map((s) => ({ ...s, machineId: HOME_MACHINE, machineName: hereName }));
  }), [machines, store.lists, buddies.items, hereId, hereName]);
  // In the list a Buddy is open in place of the workspace; on a phone it has its own page.
  const { isMobile, isTablet } = useIsMobile();
  const phone = isMobile && !isTablet;
  const shownBuddy = useShownBuddy();
  const buddyInPlace = active && !phone && settings.view === "list" ? shownBuddy : null;
  const openKey = useMemo(() => {
    if (buddyInPlace) return sessions.find((s) => s.machineId === HOME_MACHINE && s.buddy?.id === buddyInPlace)?.key ?? null;
    if (!openChat) return null;
    return sessions.find((s) => s.machineId === HOME_MACHINE && s.projectId === openChat.projectId && s.chatId === openChat.chatId)?.key ?? null;
  }, [sessions, openChat, buddyInPlace]);
  // It was deleted: what was open before it is.
  const buddyGone = buddyInPlace !== null && !!here?.loaded && openKey === null;
  useEffect(() => { if (buddyGone) showBuddy(null); }, [buddyGone]);
  const { opening } = store;
  useEffect(() => { if (opening && opening === openKey) setOpening(null); }, [opening, openKey]);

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
    const state = session.buddy
      ? (session.buddy.status === "waiting" || session.buddy.waiting > 0 ? "input" : session.buddy.status === "working" ? "working" : null)
      : stateOf(chat, unread.keys.has(session.key));
    return { ...session, state, since: chat?.since ?? null };
  }), [sessions, live, unread.keys]);

  // Projects and machines keep their places; new ones get theirs once every list is in, not as each arrives.
  const settledIn = loaded && !machines.some((machine) => machine.loading && !machine.loaded);
  useEffect(() => {
    if (!settledIn) return;
    for (const by of ["project", "machine", "task"] as const) noteGroups(by, groupItems(items, by).map((group) => group.key));
  }, [settledIn, items]);

  const inList = settings.view === "list" && !phone;
  const launchBuddy = buddies.open;
  const openBuddy = useCallback((id: string) => { if (phone) launchBuddy(id); else showBuddy(id); }, [phone, launchBuddy]);
  const open = useCallback(async (target: BlitzOpenTarget): Promise<boolean> => {
    noteBlitzOpen();
    // Marked at once, wherever it is; its content follows.
    if (!target.buddy || inList) setOpening(target.key);
    if (target.machineId !== HOME_MACHINE) {
      const reached = await openElsewhere(target);
      if (!reached) setOpening(null);
      return reached;
    }
    if (target.buddy) openBuddy(target.buddy.id);
    else navigate("tasks", { projectId: target.projectId, taskId: target.taskId, chatId: target.chatId, taskKnown: true, viewMode: "terminal" });
    return true;
  }, [navigate, openBuddy, inList]);

  const newSession = useCallback(async (machineId?: string): Promise<boolean> => {
    noteBlitzOpen();
    setOpening(null);
    if (machineId && machineId !== hereId) return newElsewhere(machineId);
    setSheet(null);
    navigate("new");
    return true;
  }, [hereId, navigate]);

  // After a switch to another machine, open what was asked for once its Projects are known.
  const hasProjects = projects.length > 0;
  const shownProjectId = selectedProject?.id;
  const inSheet = settings.view === "board";
  useEffect(() => {
    if (!hasProjects) return;
    const pending = readPending();
    if (!pending) return;
    try { sessionStorage.removeItem(PENDING_OPEN_KEY); } catch { /* Nothing pending. */ }
    // Already open there, Tasks and all: asking for it again would go back to what the list knows of it.
    if (pending.page === "new") navigate("new", pending.projectId && pending.projectId !== shownProjectId ? { projectId: pending.projectId } : undefined);
    else if (!pending.buddy) navigate("tasks", { projectId: pending.projectId, taskId: pending.taskId, chatId: pending.chatId, taskKnown: true, viewMode: "terminal" });
    else if (!inSheet) openBuddy(pending.buddy.id);
  }, [hasProjects, navigate, openBuddy, inSheet, shownProjectId]);

  const baseOf = useCallback((item: { machineId: string }) => (
    item.machineId === HOME_MACHINE ? null : machines.find((m) => m.id === item.machineId)?.base ?? null
  ), [machines]);

  const togglePin = useCallback((item: BlitzItem) => {
    const next = !item.pinned;
    const base = baseOf(item);
    setPinned(item.key, next);
    const request = item.buddy
      ? pinBuddy(item.buddy.id, next, base)
      : base === null
        ? setChatPinned(item.projectId, item.taskId, item.chatId, next)
        : apiAt(base).put(`/api/v1/projects/${encodeURIComponent(item.projectId)}/tasks/${encodeURIComponent(item.taskId)}/chats/${encodeURIComponent(item.chatId)}/pin`, { pinned: next });
    void Promise.resolve(request as Promise<unknown>)
      .then(() => { if (item.machineKey) reread(item.machineKey); if (item.buddy && base === null) window.dispatchEvent(new Event("grove-buddies-changed")); })
      .catch(() => setPinned(item.key, !next));
  }, [baseOf]);

  const togglePick = useCallback((key: string) => {
    if (key.startsWith("buddy|")) return; // A Buddy opens as itself, not beside Sessions.
    setPicked((current) => (current.includes(key) ? current.filter((k) => k !== key) : [...current, key].slice(-4)));
  }, [setPicked]);

  // The workspace showed the Session that went: it goes to another of the Task's, or to a new one there.
  const goneOpen = useRef<BlitzItem | null>(null);
  const moveOn = useCallback((gone: BlitzItem) => {
    goneOpen.current = null;
    const next = items.filter((item) => item.machineId === HOME_MACHINE && !item.buddy && item.projectId === gone.projectId && item.taskId === gone.taskId && item.key !== gone.key)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
    if (next) void open(next);
    else navigate("new", { projectId: gone.projectId, taskId: gone.taskId });
  }, [items, open, navigate]);
  const isBoard = settings.view === "board";
  const shownKey = useRef(openKey);
  useEffect(() => { if (openKey) shownKey.current = openKey; }, [openKey]);
  const onGone = useCallback((item: BlitzItem) => {
    setPicked((current) => current.filter((key) => key !== item.key));
    if (sheet?.key === item.key) setSheet(null);
    if (shownKey.current !== item.key) return;
    // Over the board nothing comes up by itself: the workspace moves on once it is on screen again.
    if (isBoard) goneOpen.current = item;
    else moveOn(item);
  }, [setPicked, sheet, isBoard, moveOn]);
  useEffect(() => {
    const gone = goneOpen.current;
    if (gone && !isBoard && shownKey.current === gone.key) moveOn(gone);
  }, [isBoard, moveOn]);
  const { act, dialogs } = useSessionActions({ baseOf, onGone });

  const value = useMemo<BlitzData>(() => ({
    items, live, machines, loaded, openKey, opening, open, newSession, sheet, setSheet, togglePin, act, picked, togglePick, setPicked, refresh, query, setQuery, baseOf, split, setSplit,
  }), [items, live, machines, loaded, openKey, opening, open, newSession, sheet, setSheet, togglePin, act, picked, togglePick, refresh, query, setQuery, setPicked, baseOf, split]);

  return <BlitzContext.Provider value={value}>{children}{dialogs}</BlitzContext.Provider>;
}
