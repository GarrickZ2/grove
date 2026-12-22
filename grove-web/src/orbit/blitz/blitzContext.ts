import { createContext, useContext } from "react";
import type { MachineStatus } from "../../api/machines";
import type { LiveChat } from "../dashboard/liveChats";
import type { BlitzItem } from "./blitzModel";

export interface BlitzMachine {
  id: string;
  name: string;
  /** Where to reach it; null for the machine this window shows. */
  base: string | null;
  status: MachineStatus | "this";
  /** Why its Sessions could not be read, if they could not. */
  error: string | null;
  /** Its Sessions are listed: as just read, or as they were last time. */
  loaded: boolean;
  /** Being read now. */
  loading: boolean;
}

export interface BlitzOpenTarget { key: string; state?: BlitzItem["state"]; machineId: string; projectId: string; taskId: string; chatId: string; buddy?: { id: string } | null }

export interface BlitzSheetTarget { key: string; state: BlitzItem["state"] }

export type BlitzSessionAction = "rename" | "archive" | "delete";

export interface BlitzData {
  items: BlitzItem[];
  /** Live detail (prompt, permission, plan) by Session key. */
  live: Record<string, LiveChat>;
  machines: BlitzMachine[];
  loaded: boolean;
  /** The Session open in the workspace. */
  openKey: string | null;
  /** The Session asked for and not on screen yet: marked at once. */
  opening: string | null;
  /** Open a Session in the workspace; false when its machine could not be reached. */
  open: (item: BlitzOpenTarget) => Promise<boolean>;
  /** The New page, on another machine when one is named; false when it could not be reached. */
  newSession: (machineId?: string) => Promise<boolean>;
  /** Board view: the Session whose workspace floats over the board, and its state when it was opened. */
  sheet: BlitzSheetTarget | null;
  setSheet: (sheet: BlitzSheetTarget | null) => void;
  togglePin: (item: BlitzItem) => void;
  /** Rename, archive or delete a Session, asking first where it should. Not for a Buddy, which has its own page. */
  act: (item: BlitzItem, action: BlitzSessionAction) => void;
  /** Sessions picked to work on side by side. */
  picked: string[];
  togglePick: (key: string) => void;
  setPicked: (keys: string[]) => void;
  /** Read the lists again now. */
  refresh: () => void;
  /** The picked Sessions are open side by side. */
  split: boolean;
  setSplit: (split: boolean) => void;
  /** Search text, shared by the list and the board. */
  query: string;
  setQuery: (query: string) => void;
  /** Where to reach a Session's machine; null for this one. */
  baseOf: (item: { machineId: string }) => string | null;
}

export const BlitzContext = createContext<BlitzData | null>(null);

export function useBlitzData(): BlitzData {
  const value = useContext(BlitzContext);
  if (!value) throw new Error("useBlitzData outside BlitzProvider");
  return value;
}

