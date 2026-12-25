import { useSyncExternalStore } from "react";
import { isTouchClient } from "../../hooks/useIsMobile";

/**
 * Blitz settings, kept per browser: whether Blitz is on, which view the main
 * area shows (the list keeps the workspace, the board shows every Session as a
 * card) and how Sessions are grouped. One store so the sidebar and the board
 * always agree.
 */
export type BlitzView = "list" | "board";
export type BlitzGroupBy = "status" | "project" | "machine" | "recent";
/** What a group can be split by; Tasks only say something inside their Project. */
export type BlitzSplitBy = BlitzGroupBy | "task";

export interface BlitzSettings {
  on: boolean;
  view: BlitzView;
  groupBy: BlitzGroupBy;
  /** Sections inside each group; one of THEN_BY[groupBy]. */
  thenBy: BlitzSplitBy | "none";
}

/**
 * What each grouping can be split by. Any by any other, but for one: a Project
 * lives on one machine, so it is split by its Tasks instead.
 */
export const THEN_BY: Record<BlitzGroupBy, BlitzSplitBy[]> = {
  status: ["project", "machine", "recent"],
  project: ["task", "status", "recent"],
  machine: ["project", "status", "recent"],
  recent: ["project", "status", "machine"],
};

const KEY = "grove:orbit-blitz";
const SETTINGS_KEY = "grove:orbit-blitz-settings";
const EVENT = "grove:orbit-blitz-changed";
const VIEWS: BlitzView[] = ["list", "board"];
const GROUPS: BlitzGroupBy[] = ["status", "project", "machine", "recent"];

let cached: BlitzSettings | null = null;

function load(): BlitzSettings {
  let on = false;
  let saved: Partial<BlitzSettings> = {};
  try {
    on = localStorage.getItem(KEY) === "1";
    saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as Partial<BlitzSettings>;
  } catch { /* storage unavailable: defaults */ }
  const groupBy = GROUPS.includes(saved.groupBy as BlitzGroupBy) ? saved.groupBy as BlitzGroupBy : "status";
  return {
    on,
    // The board is for a computer's screen: a phone or iPad has the list alone.
    view: !isTouchClient() && VIEWS.includes(saved.view as BlitzView) ? saved.view as BlitzView : "list",
    groupBy,
    thenBy: THEN_BY[groupBy].includes(saved.thenBy as BlitzSplitBy) ? saved.thenBy as BlitzSplitBy : "none",
  };
}

function read(): BlitzSettings {
  if (!cached) cached = load();
  return cached;
}

function write(next: BlitzSettings) {
  cached = next;
  try {
    if (next.on) localStorage.setItem(KEY, "1"); else localStorage.removeItem(KEY);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ view: next.view, groupBy: next.groupBy, thenBy: next.thenBy }));
  } catch { /* storage unavailable: this window still follows */ }
  window.dispatchEvent(new Event(EVENT));
}

export function setBlitzMode(on: boolean) { if (read().on !== on) write({ ...read(), on }); }
export const toggleBlitzMode = () => setBlitzMode(!read().on);
export function setBlitzView(view: BlitzView) { if (read().view !== view) write({ ...read(), view }); }
export function setBlitzGroupBy(groupBy: BlitzGroupBy) {
  const current = read();
  if (current.groupBy !== groupBy) write({ ...current, groupBy, thenBy: current.thenBy !== "none" && THEN_BY[groupBy].includes(current.thenBy) ? current.thenBy : "none" });
}
export function setBlitzThenBy(thenBy: BlitzSplitBy | "none") {
  const current = read();
  if (current.thenBy !== thenBy && (thenBy === "none" || THEN_BY[current.groupBy].includes(thenBy))) write({ ...current, thenBy });
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === SETTINGS_KEY) { cached = null; onChange(); }
  };
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => { window.removeEventListener(EVENT, onChange); window.removeEventListener("storage", onStorage); };
}

const OFF: BlitzSettings = { on: false, view: "list", groupBy: "status", thenBy: "none" };

export function useBlitzSettings(): BlitzSettings {
  return useSyncExternalStore(subscribe, read, () => OFF);
}

export function useBlitzMode(): boolean {
  return useBlitzSettings().on;
}

/** Whether the user opened a Session from Blitz yet: once they have, Blitz never opens one for them. */
let openedByUser = false;
export function noteBlitzOpen(): void { openedByUser = true; }
export function blitzOpenedByUser(): boolean { return openedByUser; }
