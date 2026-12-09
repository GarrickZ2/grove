import { createContext, useContext, useSyncExternalStore } from "react";
import { subscribeMachineApiBase } from "../../api/client";

/**
 * The server the Buddy page is reading from: the machine of the Buddy in view.
 * Null for the machine this window shows. Pass it as `at` to the API.
 */
export const BuddyMachineContext = createContext<string | null>(null);

export const useBuddyAt = () => useContext(BuddyMachineContext);

/** Which machine the Buddy page reads, when it's not the one this window shows. */
export interface BuddyScope {
  machineId: string;
  /** For the API: see `BuddyMachineContext`. */
  at: string;
}

let scope: BuddyScope | null = null;
const listeners = new Set<() => void>();

export const getBuddyScope = () => scope;
export function setBuddyScope(next: BuddyScope | null) {
  if (next?.machineId === scope?.machineId && next?.at === scope?.at) return;
  scope = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const useBuddyScope = () => useSyncExternalStore(subscribe, getBuddyScope);

// The window went to another machine: the Buddy page starts there too.
subscribeMachineApiBase(() => setBuddyScope(null));
