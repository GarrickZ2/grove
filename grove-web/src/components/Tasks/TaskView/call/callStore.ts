// What the Calls panel shows, shared with the chat that holds the call: the
// Session's finished calls and the one on now. The chat writes it; the panel,
// mounted elsewhere in the workspace, reads it.

import { useSyncExternalStore } from "react";
import type { CallState } from "./useAgentCall";
import type { CallRecord } from "./callLogs";

export type CallsFocus = { kind: "list" } | { kind: "live" } | { kind: "call"; id: string };

export interface LiveCall extends CallState {
  /** What the Session's Agent is doing right now. */
  activity: string | null;
}

export interface CallsView {
  chatId: string | null;
  /** Who the voice speaks as: the Session's Agent. */
  agentLabel: string;
  live: LiveCall | null;
  calls: CallRecord[];
  /** The Calls panel is showing the call on now. */
  liveShown: boolean;
  focus: CallsFocus;
  /** Changes whenever something asks the panel to show `focus`. */
  focusSeq: number;
}

const EMPTY: CallsView = { chatId: null, agentLabel: "Agent", live: null, calls: [], liveShown: false, focus: { kind: "list" }, focusSeq: 0 };

const views = new Map<string, CallsView>();
const listeners = new Set<() => void>();

export const callsKey = (projectId: string, taskId: string) => `${projectId}:${taskId}`;

export function readCalls(key: string): CallsView {
  return views.get(key) ?? EMPTY;
}

export function updateCalls(key: string, patch: Partial<Omit<CallsView, "focusSeq">>) {
  const prev = readCalls(key);
  const changed = (Object.keys(patch) as (keyof typeof patch)[]).some((k) => prev[k] !== patch[k]);
  if (!changed) return;
  views.set(key, { ...prev, ...patch });
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useCalls(key: string): CallsView {
  return useSyncExternalStore(subscribe, () => readCalls(key), () => EMPTY);
}

export const OPEN_CALLS_EVENT = "grove:open-calls";
export interface OpenCallsDetail { projectId: string; taskId: string }

/** Opens the Calls panel on `focus` (the list, the call on now, or one call). */
export function openCalls(projectId: string, taskId: string, focus: CallsFocus) {
  const key = callsKey(projectId, taskId);
  const prev = readCalls(key);
  views.set(key, { ...prev, focus, focusSeq: prev.focusSeq + 1 });
  listeners.forEach((listener) => listener());
  window.dispatchEvent(new CustomEvent<OpenCallsDetail>(OPEN_CALLS_EVENT, { detail: { projectId, taskId } }));
}

export const SHOW_CALL_TURN_EVENT = "grove:call-show-turn";
export interface ShowCallTurnDetail { projectId: string; taskId: string; callId: string; number: number }

/** Scrolls the chat to the turn a call's request started. */
export function showCallTurn(detail: ShowCallTurnDetail) {
  window.dispatchEvent(new CustomEvent<ShowCallTurnDetail>(SHOW_CALL_TURN_EVENT, { detail }));
}
