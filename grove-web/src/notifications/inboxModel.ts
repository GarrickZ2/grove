import type { HookEntryResponse } from "../api/hooks";
import type { InboxMachine } from "../api/inbox";

export interface InboxItem extends HookEntryResponse {
  key: string;
  machineId: string;
  machineName: string;
}

export type InboxType = "needs" | "finished" | "comments";
export type InboxGroupBy = "time" | "machine" | "project";

export interface InboxView {
  type: InboxType | null;
  machine: string | null;
  groupBy: InboxGroupBy;
}

export interface InboxGroup {
  key: string;
  label: string;
  items: InboxItem[];
}

export const TYPE_LABELS: Record<InboxType, string> = { needs: "Needs you", finished: "Finished", comments: "Comments" };
export const GROUP_LABELS: Record<InboxGroupBy, string> = { time: "Date", machine: "Machine", project: "Project" };

export const sameNotification = (a: HookEntryResponse, b: HookEntryResponse) =>
  a.project_id === b.project_id && a.task_id === b.task_id && (a.chat_id ?? "") === (b.chat_id ?? "");

export function toItems(machines: InboxMachine[]): InboxItem[] {
  return machines
    .flatMap((machine) => machine.hooks.map((hook): InboxItem => ({
      ...hook,
      key: [machine.id, hook.project_id, hook.task_id, hook.chat_id ?? ""].join("|"),
      machineId: machine.id,
      machineName: machine.name,
    })))
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
}

export function typeOf(item: Pick<HookEntryResponse, "kind" | "level">): InboxType {
  if (item.kind === "comment") return "comments";
  if (item.kind === "permission_required" || item.kind === "elicitation_required") return "needs";
  return item.level === "warn" || item.level === "critical" ? "needs" : "finished";
}

const EVENT_LABELS: Record<string, string> = {
  permission_required: "Approval required",
  elicitation_required: "Answer required",
  turn_complete: "Finished",
  comment: "Comment",
};

/** What happened, in words; null where only its message says. */
export function eventOf(item: Pick<HookEntryResponse, "kind" | "level" | "message">): string | null {
  return EVENT_LABELS[item.kind ?? ""] ?? (item.message ? null : item.level === "critical" ? "Critical" : item.level === "warn" ? "Needs attention" : "Notice");
}

/** The Session it is about; else the Task, and for the Project's own Task the Project. */
export function titleOf(item: InboxItem): string {
  return item.chat_title || item.task_name;
}

/** Where that is, without what the title or the group already says. */
export function placeOf(item: InboxItem, groupBy: InboxGroupBy, severalMachines: boolean): string[] {
  const title = titleOf(item);
  return [
    severalMachines && groupBy !== "machine" ? item.machineName : null,
    groupBy !== "project" ? item.project_name : null,
    // The Project's own Task bears the Project's name.
    item.task_id !== "_local" && item.task_name !== item.project_name ? item.task_name : null,
  ].filter((part): part is string => !!part && part !== title);
}

export function filterInbox(items: InboxItem[], view: InboxView): InboxItem[] {
  return items.filter((item) => (!view.type || typeOf(item) === view.type)
    && (!view.machine || item.machineId === view.machine));
}

const startOfDay = (time: number) => { const day = new Date(time); day.setHours(0, 0, 0, 0); return day.getTime(); };

function dayOf(item: InboxItem, now: number): [string, string] {
  const at = Date.parse(item.timestamp);
  const today = startOfDay(now);
  if (at >= today) return ["today", "Today"];
  // Noon of the day before, so a day of 23 or 25 hours doesn't matter.
  if (at >= startOfDay(today - 12 * 3_600_000)) return ["yesterday", "Yesterday"];
  return ["earlier", "Earlier"];
}

/** Groups in the order of their newest notification. */
export function groupInbox(items: InboxItem[], by: InboxGroupBy, now: number): InboxGroup[] {
  const groups = new Map<string, InboxGroup>();
  const several = items.some((item) => item.machineId !== items[0].machineId);
  for (const item of items) {
    const [key, label] = by === "time" ? dayOf(item, now)
      : by === "machine" ? [item.machineId, item.machineName]
      : [`${item.machineId}|${item.project_id}`, several ? `${item.project_name} · ${item.machineName}` : item.project_name];
    const group = groups.get(key);
    if (group) group.items.push(item);
    else groups.set(key, { key, label, items: [item] });
  }
  return [...groups.values()];
}

const VIEW_KEY = "grove:inbox-view";
export const DEFAULT_VIEW: InboxView = { type: null, machine: null, groupBy: "time" };

export function readView(): InboxView {
  try {
    const saved = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "null") as Partial<InboxView> | null;
    return {
      type: saved?.type && saved.type in TYPE_LABELS ? saved.type : null,
      machine: typeof saved?.machine === "string" ? saved.machine : null,
      groupBy: saved?.groupBy && saved.groupBy in GROUP_LABELS ? saved.groupBy : "time",
    };
  } catch {
    return DEFAULT_VIEW;
  }
}

export function writeView(view: InboxView): void {
  try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* Kept for this page only. */ }
}
