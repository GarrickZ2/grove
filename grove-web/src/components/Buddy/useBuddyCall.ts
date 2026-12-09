import { useEffect, useMemo } from "react";
import type { Buddy } from "../../api/buddies";
import { saveCallLog } from "../../api/call";
import { useAgentCall } from "../Tasks/TaskView/call/useAgentCall";
import type { CallSnapshot } from "../Tasks/TaskView/call/callSignals";
import type { CallLogMessage } from "../Tasks/TaskView/call/callLogs";
import { callsKey, updateCalls, useCalls } from "../Tasks/TaskView/call/callStore";
import type { BuddyTimelineState } from "./timeline/buddyTimelineState";
import { useBuddyAt } from "./buddyMachine";

/** Asked for when the user presses Call; heard by the Buddy's conversation in the same window. */
export const BUDDY_CALL_EVENT = "grove-buddy-call";
export function startBuddyCall(buddyId: string) {
  window.dispatchEvent(new CustomEvent(BUDDY_CALL_EVENT, { detail: { buddyId } }));
}

/** What the voice line needs to know about the Buddy's conversation. */
export function buddyCallSnapshot(state: BuddyTimelineState): CallSnapshot {
  let reply = "";
  const said: string[] = [];
  for (let at = state.rows.length - 1; at >= 0; at--) {
    const row = state.rows[at];
    if (row.kind === "say") { if (row.text) said.unshift(row.text); continue; }
    if (row.kind !== "message") continue;
    const message = state.messages[row.index];
    if (message?.type === "user") break;
    if (!reply && message?.type === "assistant" && message.content.trim()) reply = message.content;
  }
  const working = state.activity ? state.rows.find((row) => row.kind === "activity" && row.id === state.activity) : undefined;
  const step = working?.kind === "activity" ? working.steps.at(-1)?.title ?? null : null;
  const pending = [...state.rows].reverse().find((row) => row.kind === "approval" && !row.resolved);
  return {
    busy: state.busy,
    activity: state.busy ? step : null,
    permission: pending?.kind === "approval" ? { id: pending.id, description: pending.title, options: pending.options } : null,
    // With `say`, what it said is the answer; its other text is working notes.
    reply: said.length ? said.join("\n\n") : reply,
  };
}

interface BuddyCallBridge {
  buddy: Pick<Buddy, "id" | "name" | "project_hash" | "local_task_id" | "active_session_id">;
  state: BuddyTimelineState;
  /** Sends text to the Buddy as the user; false when it can't. */
  send: (text: string) => boolean;
  stop: () => void;
  respond: (id: string, option: string) => void;
}

/** A call with a Buddy: the same voice line as a Session's, in front of the Buddy. */
export function useBuddyCall({ buddy, state, send, stop, respond }: BuddyCallBridge) {
  const snapshot = useMemo(() => buddyCallSnapshot(state), [state]);
  const at = useBuddyAt();
  const call = useAgentCall({
    projectId: buddy.project_hash,
    taskId: buddy.local_task_id,
    chatId: buddy.active_session_id ?? null,
    snapshot,
    send,
    stop,
    answer: (optionId, requestId) => { respond(requestId, optionId); return true; },
    onLog: (log) => {
      void saveCallLog(log, at).catch((cause) => console.error("Failed to keep the call transcript", cause));
    },
  });

  // The Call button, in this window's header.
  const { start } = call;
  useEffect(() => {
    const ask = (event: Event) => {
      if ((event as CustomEvent<{ buddyId: string }>).detail?.buddyId === buddy.id) void start();
    };
    window.addEventListener(BUDDY_CALL_EVENT, ask);
    return () => window.removeEventListener(BUDDY_CALL_EVENT, ask);
  }, [buddy.id, start]);

  // The Calls tab shows the Buddy's calls and the one on now.
  const key = callsKey(buddy.project_hash, buddy.local_task_id);
  const records = useMemo(
    () => state.rows.flatMap((row): CallLogMessage[] => (row.kind === "call" ? [row.log] : [])),
    [state.rows],
  );
  const live = call.call;
  const activity = snapshot.activity;
  const liveView = useMemo(() => (live ? { ...live, activity } : null), [live, activity]);
  useEffect(() => {
    updateCalls(key, { chatId: buddy.active_session_id ?? null, agentLabel: buddy.name, calls: records, live: liveView });
  }, [key, buddy.active_session_id, buddy.name, records, liveView]);
  useEffect(() => () => updateCalls(key, { live: null, calls: [] }), [key]);
  const transcriptShown = useCalls(key).liveShown;

  return { ...call, snapshot, transcriptShown };
}
