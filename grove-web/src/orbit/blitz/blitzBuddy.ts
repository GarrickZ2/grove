import { useSyncExternalStore } from "react";
import { BLITZ_BUDDY_KEY } from "../../utils/machineView";

/**
 * The Buddy open in Blitz. It is one of the Sessions in the list: it takes the
 * place of the one before it, and going anywhere else takes its place. Kept for
 * this tab, per machine, as the open page is.
 */
const listeners = new Set<() => void>();
const read = () => { try { return sessionStorage.getItem(BLITZ_BUDDY_KEY); } catch { return null; } };

export function showBuddy(id: string | null): void {
  if (id === read()) return;
  try { if (id) sessionStorage.setItem(BLITZ_BUDDY_KEY, id); else sessionStorage.removeItem(BLITZ_BUDDY_KEY); } catch { /* It does not open without storage. */ }
  for (const listener of listeners) listener();
}

export const useShownBuddy = (): string | null => useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, read, () => null);
