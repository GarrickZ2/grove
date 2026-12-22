import { Activity, CalendarClock, FolderKanban, ListTodo, Monitor, type LucideIcon } from "lucide-react";
import type { BlitzGroupBy, BlitzSplitBy } from "./blitzMode";
import type { BlitzItem, BlitzState } from "./blitzModel";

export const STATE_LABEL: Record<Exclude<BlitzState, null>, string> = {
  permission: "Asking for permission",
  input: "Waiting for your answer",
  working: "Working",
  connecting: "Starting",
  unread: "Done, unread",
};

export const GROUP_OPTIONS: { id: BlitzSplitBy; icon: LucideIcon; title: string }[] = [
  { id: "status", icon: Activity, title: "Status" },
  { id: "project", icon: FolderKanban, title: "Project" },
  { id: "task", icon: ListTodo, title: "Task" },
  { id: "machine", icon: Monitor, title: "Machine" },
  { id: "recent", icon: CalendarClock, title: "Time" },
];

/** Where a Session lives, for tooltips and the board. */
export function whereText(item: BlitzItem, withMachine: boolean, withProject = true): string {
  const parts = withProject ? [item.projectName] : [];
  if (item.taskId !== "_local") parts.push(item.taskName);
  if (withMachine) parts.push(item.machineName);
  return parts.join(" / ") || "Local";
}

/** The row that opens more of a split group's sections. */
export const MORE_SECTIONS: Record<BlitzSplitBy, string> = { status: "Show more", project: "More Projects", task: "More Tasks", machine: "More machines", recent: "Show earlier" };

/** One group of each grouping, for the menu's "Split each … by". */
export const GROUP_NOUN: Record<BlitzGroupBy, string> = { status: "status", project: "Project", machine: "machine", recent: "period" };
