import { pageRows } from "../../components/Layout/sessionPaging";
import type { BlitzGroupBy } from "./blitzMode";

/**
 * Blitz: every Session of every Project on every machine, in one place. This
 * module is pure: it turns the Session lists and live activity into the groups
 * the sidebar list and the board both draw.
 *
 * What it answers is "what is still in my hands": live Sessions (asking,
 * working, finished unread) first, then the ones touched on the user's last few
 * working days (counted in days the user worked, not calendar days, so a few
 * days off empties nothing), then Routine output folded one row per Routine,
 * and the rest under Earlier, which search reaches as well.
 */

export const HOME_MACHINE = "home";
export const LOCAL_TASK_ID = "_local";
export const LOCAL_TASK_NAME = "Local";

/** A Session as Blitz lists it. */
export interface BlitzSession {
  /** Unique across machines; equals the live-activity key on this machine. */
  key: string;
  machineId: string;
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
}

/** One row: a Session, or a Routine's runs folded into one. */
export type BlitzEntry =
  | { kind: "session"; key: string; item: BlitzItem }
  | { kind: "series"; key: string; routine: { id: string; name: string }; projectName: string; items: BlitzItem[] };

export type BlitzGroupTone = "attention" | "live" | "done" | "plain" | "muted";

export interface BlitzGroup {
  key: string;
  label: string;
  tone: BlitzGroupTone;
  entries: BlitzEntry[];
  /** Rows shown before "Show more". */
  limit: number;
  /** Starts folded (Earlier). */
  folded?: boolean;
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

/** Working days counted back from the user's latest one. */
export const RECENT_DAYS = 3;
/** The working set is never shorter than this while there are older Sessions. */
export const RECENT_MIN = 6;

/**
 * The user's own Sessions from their last few working days: the days on which
 * they touched one, so time off does not empty the list.
 */
export function recentWork(own: BlitzItem[]): Set<string> {
  const sorted = own.filter((item) => item.updatedAt !== null).sort(byRecent);
  const days: number[] = [];
  const picked = new Set<string>();
  for (const item of sorted) {
    const day = dayOf(item.updatedAt!);
    if (!days.includes(day)) days.push(day);
    if (days.length > RECENT_DAYS && picked.size >= RECENT_MIN) break;
    picked.add(item.key);
  }
  return picked;
}

const STATE_GROUP: Record<Exclude<BlitzState, null | "connecting">, { key: string; label: string; tone: BlitzGroupTone }> = {
  permission: { key: "needs", label: "Needs you", tone: "attention" },
  input: { key: "needs", label: "Needs you", tone: "attention" },
  working: { key: "working", label: "Working", tone: "live" },
  unread: { key: "unread", label: "Done, unread", tone: "done" },
};

const ORDER = ["needs", "working", "unread", "buddies", "recent", "routines", "earlier"];

function byState(items: BlitzItem[]): BlitzGroup[] {
  const groups = new Map<string, BlitzGroup>();
  const add = (key: string, label: string, tone: BlitzGroupTone, entry: BlitzEntry, limit: number, folded = false) => {
    const group = groups.get(key) ?? { key, label, tone, entries: [], limit, folded };
    group.entries.push(entry);
    groups.set(key, group);
  };
  for (const item of items.filter(isLive).sort(compareItems)) {
    const group = STATE_GROUP[item.state as keyof typeof STATE_GROUP];
    add(group.key, group.label, group.tone, sessionEntry(item), 50);
  }
  // Buddies are few and long-lived: they keep their own group while idle.
  for (const item of items.filter((item) => item.buddy && !isLive(item)).sort(compareItems)) add("buddies", "Buddies", "plain", sessionEntry(item), 50);
  const { own, series } = fold(items.filter((item) => !isLive(item) && !item.buddy));
  const recent = recentWork(own.filter((item) => !item.routine));
  for (const item of own.sort(compareItems)) {
    if (item.pinned || recent.has(item.key)) add("recent", "Recent work", "plain", sessionEntry(item), 50);
    else add("earlier", "Earlier", "muted", sessionEntry(item), 12, true);
  }
  for (const entry of series) add("routines", "Routines", "plain", entry, 50);
  return ORDER.flatMap((key) => (groups.has(key) ? [groups.get(key)!] : []));
}

/** Live first, then the rest by recency, Routine rows after the Sessions. */
function within(items: BlitzItem[]): BlitzEntry[] {
  const { own, series } = fold(items);
  return [...own.sort(compareItems).map(sessionEntry), ...series];
}

function byKey(items: BlitzItem[], keyOf: (item: BlitzItem) => { key: string; label: string; projectId?: string; detail?: string }, limit: number): BlitzGroup[] {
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
      key: bucket.key, label: bucket.label, limit, entries: within(bucket.items), projectId: bucket.projectId, detail: bucket.detail,
      tone: bucket.items.some(needsYou) ? "attention" : bucket.items.some(isLive) ? "live" : "plain",
    }));
}

const DAY = 86_400_000;

function dayBucket(at: number | null, now: number): { key: string; label: string } {
  if (at == null) return { key: "4", label: "Earlier" };
  const midnight = dayOf(now);
  if (at >= midnight) return { key: "0", label: "Today" };
  if (at >= midnight - DAY) return { key: "1", label: "Yesterday" };
  if (at >= midnight - 6 * DAY) return { key: "2", label: "This week" };
  if (at >= midnight - 29 * DAY) return { key: "3", label: "This month" };
  return { key: "4", label: "Earlier" };
}

function byTime(items: BlitzItem[], now: number): BlitzGroup[] {
  const { own, series } = fold(items);
  const groups = new Map<string, BlitzGroup>();
  const entries = [...own.map(sessionEntry), ...series].sort((a, b) => entryTime(b) - entryTime(a));
  for (const entry of entries) {
    const { key, label } = dayBucket(entryTime(entry) || null, now);
    const group = groups.get(key) ?? { key, label, tone: "plain" as const, entries: [], limit: 12, folded: key === "4" };
    group.entries.push(entry);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** The groups for a grouping. */
export function groupItems(items: BlitzItem[], groupBy: BlitzGroupBy, now: number = Date.now()): BlitzGroup[] {
  switch (groupBy) {
    case "status": return byState(items);
    case "project": {
      // With Sessions from more than one machine every Project group names its machine, the one this window shows too.
      const manyMachines = new Set(items.map((item) => item.machineId)).size > 1;
      return byKey(items, (item) => (item.buddy
        ? { key: `${item.machineId}|buddies`, label: "Buddies", detail: manyMachines ? item.machineName : undefined }
        : { key: `${item.machineId}|${item.projectId}`, label: item.projectName, projectId: item.projectId, detail: manyMachines ? item.machineName : undefined }), 6);
    }
    case "machine": return byKey(items, (item) => ({ key: item.machineId, label: item.machineName }), 10);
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
  return hits.length ? [{ key: "results", label: "Results", tone: "plain", entries: hits.map(sessionEntry), limit: 50 }] : [];
}

/** Rows the list shows in a group: the first `limit`, plus what is running or needs the user and the open one. */
export function visibleEntries(group: BlitzGroup, limit: number, openKey: string | null): BlitzEntry[] {
  return pageRows(group.entries, limit, (entry) => entry.kind === "session" && (needsYou(entry.item) || isLive(entry.item) || entry.key === openKey));
}

/** Every Session in a group, a Routine row's runs included. */
export function groupMembers(group: BlitzGroup): BlitzItem[] {
  return group.entries.flatMap((entry) => (entry.kind === "session" ? [entry.item] : entry.items));
}

/** Groups by one grouping, each split into sections by a second. */
export function groupItemsThen(items: BlitzItem[], by: BlitzGroupBy, then: BlitzGroupBy | "none", now: number): BlitzGroup[] {
  const groups = groupItems(items, by, now);
  if (then === "none" || then === by) return groups;
  return groups.map((group) => {
    const sections = groupItems(groupMembers(group), then, now)
      .filter((section) => section.entries.length > 0)
      .map((section) => ({ ...section, key: `${group.key}/${section.key}`, limit: Math.min(section.limit, 6), folded: false }));
    // One section says nothing the group does not: no heading for it.
    return sections.length > 1 ? { ...group, sections } : group;
  });
}

/** Groups in the order already on screen; ones not seen yet go last. */
export function keepOrder(groups: BlitzGroup[], order: string[]): BlitzGroup[] {
  const place = new Map(order.map((key, index) => [key, index]));
  return groups.map((group, index) => ({ group, at: place.get(group.key) ?? order.length + index })).sort((a, b) => a.at - b.at).map(({ group }) => group);
}
