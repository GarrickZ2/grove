import { pageRows } from "../../components/Layout/sessionPaging";
import type { BlitzGroupBy, BlitzSplitBy } from "./blitzMode";

/**
 * Blitz: every Session of every Project on every machine, in one place. This
 * module is pure: it turns the Session lists and live activity into the groups
 * the sidebar list and the board both draw.
 *
 * Status is what a Session is doing: needing the user, working, finished
 * unread, or idle. When it was last touched only orders the rows; grouping by
 * time is a grouping of its own. A Routine's runs fold into one row.
 */

export const HOME_MACHINE = "home";
export const LOCAL_TASK_ID = "_local";
export const LOCAL_TASK_NAME = "Local";

/** A Session as Blitz lists it. */
export interface BlitzSession {
  /** Unique across machines; equals the live-activity key on this machine. */
  key: string;
  machineId: string;
  /** The machine's own id, the same whichever machine the window shows. */
  machineKey?: string;
  machineName: string;
  projectId: string;
  projectName: string;
  taskId: string;
  taskName: string;
  chatId: string;
  title: string;
  agent: string;
  /** Last activity (ms); null when the server does not say. */
  updatedAt: number | null;
  pinned: boolean;
  readonly: boolean;
  /** The Session of the same Task whose Agent spawned this one. */
  parentId?: string;
  /** The Routine that created it for one of its runs. */
  routine: { id: string; name: string } | null;
  /** Set when this is a Buddy's conversation: the Buddy opens instead of a Task. */
  buddy: { id: string; avatar: string | null; status: "idle" | "working" | "waiting"; waiting: number } | null;
}

/** Live state, from the Agent's own reports; null when it is not running. */
export type BlitzState = "permission" | "input" | "working" | "connecting" | "unread" | null;

export interface BlitzItem extends BlitzSession {
  state: BlitzState;
  /** When it entered its state (ms), for live ones. */
  since: number | null;
  /** The Sessions its Agent spawned, listed under it. It then stands for all of them: their most urgent state and latest activity. */
  kids?: BlitzItem[];
  /** The Session itself, where it stands for its kids too. */
  self?: BlitzItem;
}

/** One row: a Session, or a Routine's runs folded into one. */
export type BlitzEntry =
  | { kind: "session"; key: string; item: BlitzItem }
  | { kind: "series"; key: string; routine: { id: string; name: string }; projectName: string; items: BlitzItem[] };

export type BlitzGroupTone = "attention" | "live" | "done" | "plain";

export interface BlitzGroup {
  key: string;
  label: string;
  tone: BlitzGroupTone;
  entries: BlitzEntry[];
  /** Set when the group is one Project. */
  projectId?: string;
  /** A quieter second part of the label: the machine of a Project group. */
  detail?: string;
  /** The group split again by a second grouping; entries still holds them all. */
  sections?: BlitzGroup[];
}

export const sessionKey = (machineId: string, projectId: string, taskId: string, chatId: string) =>
  machineId === HOME_MACHINE ? `${projectId}:${taskId}:${chatId}` : `${machineId}|${projectId}:${taskId}:${chatId}`;

const LIVE_RANK: Record<string, number> = { permission: 0, input: 0, working: 1, unread: 2 };
const liveRank = (item: BlitzItem) => LIVE_RANK[item.state ?? ""] ?? 3;
/** Working, asking or finished unread. Merely opening a Session connects its Agent, which is not work and moves nothing. */
export const isLive = (item: BlitzItem) => item.state !== null && item.state !== "connecting";
export const needsYou = (item: BlitzItem) => item.state === "permission" || item.state === "input";
const recency = (item: BlitzItem) => item.updatedAt ?? 0;
const byRecent = (a: BlitzItem, b: BlitzItem) => recency(b) - recency(a);

/** Asking first, then working, then finished unread, then pinned, then most recent. */
export function compareItems(a: BlitzItem, b: BlitzItem): number {
  return liveRank(a) - liveRank(b) || Number(b.pinned) - Number(a.pinned) || byRecent(a, b);
}

export const entryTime = (entry: BlitzEntry) => (entry.kind === "session" ? recency(entry.item) : recency(entry.items[0]));
const sessionEntry = (item: BlitzItem): BlitzEntry => ({ kind: "session", key: item.key, item });

/** The Session a row is, without what it stands for. */
export const selfOf = (item: BlitzItem): BlitzItem => item.self ?? item;

/** Every Session below one, depth first. */
export const belowOf = (item: BlitzItem): BlitzItem[] => (item.kids ?? []).flatMap((kid) => [selfOf(kid), ...belowOf(kid)]);

/** Whether a row is the Session `key`, or has it below. */
export const holds = (item: BlitzItem, key: string | null): boolean => key !== null && (item.key === key || belowOf(item).some((kid) => kid.key === key));

/** The kids shown under a folded row: those waiting on the user, and the open one. */
export const peekingKids = (item: BlitzItem, openKey: string | null): BlitzItem[] => belowOf(item).filter((kid) => needsYou(kid) || kid.key === openKey);

const urgency = (item: BlitzItem) => (item.state === "connecting" ? 3 : liveRank(item) + (item.state === null ? 1 : 0));

/** Sessions an Agent spawned go under the Session that spawned them; one whose parent is not listed stays on its own. */
export function nestSpawned(items: BlitzItem[]): BlitzItem[] {
  if (!items.some((item) => item.parentId)) return items;
  const at = (item: BlitzItem, chatId: string) => `${item.machineId}|${item.projectId}|${item.taskId}|${chatId}`;
  const listed = new Set(items.map((item) => at(item, item.chatId)));
  const under = new Map<string, BlitzItem[]>();
  const isKid = (item: BlitzItem) => !!item.parentId && item.parentId !== item.chatId && listed.has(at(item, item.parentId));
  for (const item of items) {
    if (!isKid(item)) continue;
    const parent = at(item, item.parentId!);
    under.set(parent, [...(under.get(parent) ?? []), item]);
  }
  const placed = new Set<string>();
  const nest = (item: BlitzItem): BlitzItem => {
    placed.add(item.key);
    const kids = (under.get(at(item, item.chatId)) ?? []).filter((kid) => !placed.has(kid.key))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || byRecent(a, b)).map(nest);
    if (!kids.length) return item;
    const lead = [item, ...kids].reduce((best, one) => (urgency(one) < urgency(best) ? one : best));
    return { ...item, state: lead.state, since: lead.since, updatedAt: Math.max(recency(item), ...kids.map(recency)) || null, kids, self: item };
  };
  const roots = items.filter((item) => !isKid(item)).map(nest);
  // Sessions that name each other as parents would be under no one.
  return [...roots, ...items.flatMap((item) => (placed.has(item.key) ? [] : [nest(item)]))];
}

/** Routine output that is not live or pinned folds into one row per Routine; the rest stay rows. */
function fold(items: BlitzItem[]): { own: BlitzItem[]; series: BlitzEntry[] } {
  const own: BlitzItem[] = [];
  const runs = new Map<string, BlitzItem[]>();
  for (const item of items) {
    if (item.routine && !isLive(item) && !item.pinned) {
      const id = `${item.machineId}|${item.projectId}|${item.routine.id}`;
      runs.set(id, [...(runs.get(id) ?? []), item]);
    } else {
      own.push(item);
    }
  }
  const series = [...runs.entries()].map(([id, list]): BlitzEntry => {
    const sorted = [...list].sort(byRecent);
    return { kind: "series", key: `series:${id}`, routine: sorted[0].routine!, projectName: sorted[0].projectName, items: sorted };
  }).sort((a, b) => entryTime(b) - entryTime(a));
  return { own, series };
}

const dayOf = (at: number) => new Date(at).setHours(0, 0, 0, 0);

const STATE_GROUP: Record<Exclude<BlitzState, null | "connecting">, string> = { permission: "needs", input: "needs", working: "working", unread: "unread" };
const LIVE_GROUPS: BlitzGroup[] = [
  { key: "needs", label: "Needs you", tone: "attention", entries: [] },
  { key: "working", label: "Working", tone: "live", entries: [] },
  { key: "unread", label: "Done, unread", tone: "done", entries: [] },
];
const IDLE_GROUP: BlitzGroup = { key: "idle", label: "Idle", tone: "plain", entries: [] };

/** Pinned first, then the most recent, a Routine's row placed by its latest run. */
function idleEntries(items: BlitzItem[]): BlitzEntry[] {
  const { own, series } = fold(items);
  const pinned = (entry: BlitzEntry) => Number(entry.kind === "session" && entry.item.pinned);
  return [...own.map(sessionEntry), ...series].sort((a, b) => pinned(b) - pinned(a) || entryTime(b) - entryTime(a));
}

/** The four states, in a fixed order; ones with nothing in them are left out. */
function byState(items: BlitzItem[]): BlitzGroup[] {
  const live = items.filter(isLive).sort(compareItems);
  return withEveryState([
    ...LIVE_GROUPS.map((group) => ({ ...group, entries: live.filter((item) => STATE_GROUP[item.state as keyof typeof STATE_GROUP] === group.key).map(sessionEntry) })),
    { ...IDLE_GROUP, entries: idleEntries(items.filter((item) => !isLive(item))) },
  ]).filter((group) => group.entries.length > 0);
}

/** Status groups with the empty states put back, so "nothing is waiting" can be seen and nothing jumps. */
export function withEveryState(groups: BlitzGroup[]): BlitzGroup[] {
  return [...LIVE_GROUPS, IDLE_GROUP].map((state) => groups.find((group) => group.key === state.key) ?? state);
}

/** Live first, then the rest by recency, Routine rows after the Sessions. */
function within(items: BlitzItem[]): BlitzEntry[] {
  const { own, series } = fold(items);
  return [...own.sort(compareItems).map(sessionEntry), ...series];
}

function byKey(items: BlitzItem[], keyOf: (item: BlitzItem) => { key: string; label: string; projectId?: string; detail?: string }): BlitzGroup[] {
  const buckets = new Map<string, { key: string; label: string; projectId?: string; detail?: string; items: BlitzItem[] }>();
  for (const item of items) {
    const { key, label, projectId, detail } = keyOf(item);
    const bucket = buckets.get(key) ?? { key, label, projectId, detail, items: [] };
    bucket.items.push(item);
    buckets.set(key, bucket);
  }
  return [...buckets.values()]
    .map((bucket) => ({ bucket, top: [...bucket.items].sort(compareItems)[0] }))
    .sort((a, b) => compareItems(a.top, b.top))
    .map(({ bucket }): BlitzGroup => ({
      key: bucket.key, label: bucket.label, entries: within(bucket.items), projectId: bucket.projectId, detail: bucket.detail,
      tone: bucket.items.some(needsYou) ? "attention" : bucket.items.some(isLive) ? "live" : "plain",
    }));
}

const DAY = 86_400_000;

function dayBucket(at: number | null, now: number): { key: string; label: string } {
  if (at == null) return { key: "4", label: "Older" };
  const midnight = dayOf(now);
  if (at >= midnight) return { key: "0", label: "Today" };
  if (at >= midnight - DAY) return { key: "1", label: "Yesterday" };
  if (at >= midnight - 6 * DAY) return { key: "2", label: "Last 7 days" };
  if (at >= midnight - 29 * DAY) return { key: "3", label: "Last 30 days" };
  return { key: "4", label: "Older" };
}

function byTime(items: BlitzItem[], now: number): BlitzGroup[] {
  const { own, series } = fold(items);
  const groups = new Map<string, BlitzGroup>();
  const entries = [...own.map(sessionEntry), ...series].sort((a, b) => entryTime(b) - entryTime(a));
  for (const entry of entries) {
    const { key, label } = dayBucket(entryTime(entry) || null, now);
    const group = groups.get(key) ?? { key, label, tone: "plain" as const, entries: [] };
    group.entries.push(entry);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** The section of a Project for Tasks that hold nothing but a Routine's runs. */
export const ROUTINES = "routines";

/** By Task, but for Tasks a Routine made for its runs: one each would bury the user's own. */
function byTask(items: BlitzItem[]): BlitzGroup[] {
  const own = (item: BlitzItem) => !item.routine || isLive(item) || item.pinned || item.taskId === LOCAL_TASK_ID;
  const taskOf = (item: BlitzItem) => `${item.machineKey ?? item.machineId}|${item.projectId}|${item.taskId}`;
  const theirs = new Set(items.filter(own).map(taskOf));
  return byKey(items, (item) => {
    if (item.buddy) return { key: `${item.machineKey ?? item.machineId}|buddies`, label: "Buddies" };
    if (theirs.has(taskOf(item))) return { key: taskOf(item), label: item.taskId === LOCAL_TASK_ID ? LOCAL_TASK_NAME : item.taskName };
    return { key: `${item.machineKey ?? item.machineId}|${item.projectId}|${ROUTINES}`, label: "Routines" };
  });
}

/** The groups for a grouping. */
export function groupItems(items: BlitzItem[], groupBy: BlitzSplitBy, now: number = Date.now(), manyMachines = false): BlitzGroup[] {
  switch (groupBy) {
    case "status": return byState(items);
    case "project": {
      return byKey(items, (item) => (item.buddy
        ? { key: `${item.machineKey ?? item.machineId}|buddies`, label: "Buddies", detail: manyMachines ? item.machineName : undefined }
        : { key: `${item.machineKey ?? item.machineId}|${item.projectId}`, label: item.projectName, projectId: item.projectId, detail: manyMachines ? item.machineName : undefined }));
    }
    case "machine": return byKey(items, (item) => ({ key: item.machineKey ?? item.machineId, label: item.machineName }));
    case "task": return byTask(items);
    case "recent": return byTime(items, now);
  }
}

/** Search: every Session whose title, Project, Task, machine or Routine matches every word. */
export function searchItems(items: BlitzItem[], query: string): BlitzGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits = items.filter((item) => {
    const text = `${item.title} ${item.projectName} ${item.taskName} ${item.machineName} ${item.routine?.name ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  }).sort(compareItems);
  return hits.length ? [{ key: "results", label: "Results", tone: "plain", entries: hits.map(sessionEntry) }] : [];
}

/** Rows the list shows in a group: the first `limit`, plus what is running or needs the user and the open one. */
export function visibleEntries(group: BlitzGroup, limit: number, openKey: string | null): BlitzEntry[] {
  return pageRows(group.entries, limit, (entry) => entry.kind === "session" && (needsYou(entry.item) || isLive(entry.item) || holds(entry.item, openKey)));
}

/** A split group starts with this many of its sections, and each with this many rows: every group stays in reach. */
export const SECTIONS_FIRST = 3;
export const SECTION_ROWS = 3;
export const SECTIONS_STEP = 5;

/** The sections a split group shows: the first `limit`, plus any with work going on, waiting, or open. */
export function visibleSections(sections: BlitzGroup[], limit: number, openKey: string | null): BlitzGroup[] {
  return pageRows(sections, limit, (section) => groupMembers(section).some((item) => needsYou(item) || isLive(item) || holds(item, openKey)));
}

/**
 * The Projects shown when grouped by Project: those last worked in, plus the ones a section would show too.
 * Most Projects are not in use, and must not bury the few that are. Buddies always show.
 */
export function visibleProjects(groups: BlitzGroup[], limit: number, openKey: string | null): BlitzGroup[] {
  const shown = new Set(visibleSections(groups.filter((group) => group.projectId), limit, openKey));
  return groups.filter((group) => !group.projectId || shown.has(group));
}

/** Machines whose Sessions can be seen now; with one, naming it says nothing. */
export function connectedMachines<T extends { status: string; loaded: boolean }>(machines: T[]): number {
  return machines.filter((machine) => machine.status === "this" || machine.loaded).length;
}

/** Every row's Session in a group, a Routine row's runs included; spawned ones stay under theirs. */
export function groupMembers(group: BlitzGroup): BlitzItem[] {
  return group.entries.flatMap((entry) => (entry.kind === "session" ? [entry.item] : entry.items));
}

/** Groups by one grouping, each split into sections by a second. A Session and those it spawned stay together. */
export function groupItemsThen(items: BlitzItem[], by: BlitzGroupBy, then: BlitzSplitBy | "none", now: number, manyMachines = false): BlitzGroup[] {
  const groups = groupItems(nestSpawned(items), by, now, manyMachines);
  if (then === "none" || then === by) return groups;
  return groups.map((group) => {
    const sections = groupItems(groupMembers(group), then, now, manyMachines && by !== "machine")
      .filter((section) => section.entries.length > 0)
      .map((section) => ({ ...section, key: `${group.key}/${section.key}` }));
    // A single state, period or Task says little, and the rows name their Task themselves; a single Project or machine still tells whose the Sessions are.
    return sections.length > 1 || (sections.length === 1 && (then === "project" || then === "machine")) ? { ...group, sections } : group;
  });
}

/** Groups, or a group's sections, in a set order; ones it does not have go last. */
export function keepOrder(groups: BlitzGroup[], order: string[], within = ""): BlitzGroup[] {
  const place = new Map(order.map((key, index) => [key, index]));
  return groups.map((group, index) => ({ group, at: place.get(group.key.slice(within.length)) ?? order.length + index })).sort((a, b) => a.at - b.at).map(({ group }) => group);
}
