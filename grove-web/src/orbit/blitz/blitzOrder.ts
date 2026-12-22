import { useSyncExternalStore } from "react";
import type { BlitzSplitBy } from "./blitzMode";

/**
 * The order of Projects, of a Project's Tasks and of machines, kept per browser and shared by the
 * list and the board: theirs to set by dragging, never changed by what goes on
 * in them. Status and time have an order of their own.
 */
export type BlitzOrdered = Extract<BlitzSplitBy, "project" | "machine" | "task">;
export type BlitzOrders = Record<BlitzOrdered, string[]>;

const KEY = "grove:orbit-blitz-order";
const MOST = 1000;
const NONE: BlitzOrders = { project: [], machine: [], task: [] };

export const isOrdered = (by: BlitzSplitBy | "none"): by is BlitzOrdered => by === "project" || by === "machine" || by === "task";

const machineOf = (key: string) => key.split("|")[0];

/** With keys not seen before: a new Project of a known machine leads; a machine just added, and all of its, go last. */
export function withNewKeys(order: string[], keys: string[]): string[] {
  const known = new Set(order);
  const machines = new Set(order.filter((key) => key.includes("|")).map(machineOf));
  const fresh = keys.filter((key) => !known.has(key));
  if (!fresh.length) return order;
  const leads = (key: string) => key.includes("|") && machines.has(machineOf(key));
  return [...fresh.filter(leads), ...order, ...fresh.filter((key) => !leads(key))].slice(0, MOST);
}

/** `key` right before or after `target`; whatever is not on screen between them stays put. */
export function moveKey(order: string[], key: string, target: string, side: "before" | "after"): string[] {
  if (key === target) return order;
  const rest = order.filter((k) => k !== key);
  const at = rest.indexOf(target);
  if (at < 0) return order;
  rest.splice(side === "before" ? at : at + 1, 0, key);
  return rest;
}

let cached: BlitzOrders | null = null;
const listeners = new Set<() => void>();

function read(): BlitzOrders {
  if (cached) return cached;
  let saved: Partial<Record<BlitzOrdered, unknown>> = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as typeof saved; } catch { /* Starts anew. */ }
  const keys = (value: unknown) => (Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : []);
  cached = { project: keys(saved?.project), machine: keys(saved?.machine), task: keys(saved?.task) };
  return cached;
}

function write(by: BlitzOrdered, keys: string[]): void {
  if (keys === read()[by]) return;
  cached = { ...read(), [by]: keys };
  try { localStorage.setItem(KEY, JSON.stringify(cached)); } catch { /* Kept for this visit only. */ }
  for (const listener of listeners) listener();
}

export const noteGroups = (by: BlitzOrdered, keys: string[]) => write(by, withNewKeys(read()[by], keys));
export const moveGroup = (by: BlitzOrdered, key: string, target: string, side: "before" | "after") => write(by, moveKey(read()[by], key, target, side));

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => { if (event.key === KEY) { cached = null; listener(); } };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(listener); window.removeEventListener("storage", onStorage); };
}

export const useBlitzOrders = (): BlitzOrders => useSyncExternalStore(subscribe, read, () => NONE);
