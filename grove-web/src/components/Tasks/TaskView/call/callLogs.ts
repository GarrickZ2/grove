// A finished call as it sits in the Session's history (the `call_log` event),
// and how its requests line up with the Session's own turns.

import type { CallLine, CallRequest, CallRequestStatus } from "./useAgentCall";

export interface CallRecord {
  /** Stable within a Session: when the call started. */
  id: string;
  startedAt: number;
  endedAt: number;
  lines: CallLine[];
  requests: CallRequest[];
  /** The voice service's id for the call: its recording, title and summary. */
  conversationId: string;
}

export type CallLogMessage = { type: "call_log" } & CallRecord;

const STATUSES: CallRequestStatus[] = ["working", "done", "declined", "stopped"];

export function callLogFromEvent(event: Record<string, unknown>): CallLogMessage | null {
  if (!Array.isArray(event.lines)) return null;
  const startedAt = typeof event.started_at === "number" ? event.started_at : 0;
  const endedAt = typeof event.ended_at === "number" ? event.ended_at : startedAt;
  const lines = event.lines.flatMap((line): CallLine[] => {
    const { role, text, at } = (line ?? {}) as { role?: unknown; text?: unknown; at?: unknown };
    if ((role !== "user" && role !== "agent") || typeof text !== "string" || !text.trim()) return [];
    // Logs kept before lines had times put them all at the end.
    return [{ role, text, at: typeof at === "number" && at > 0 ? at : endedAt }];
  });
  const requests = (Array.isArray(event.requests) ? event.requests : []).flatMap((request): CallRequest[] => {
    const { text, at, status } = (request ?? {}) as { text?: unknown; at?: unknown; status?: unknown };
    if (typeof text !== "string" || !text.trim()) return [];
    return [{
      text,
      at: typeof at === "number" ? at : startedAt,
      status: STATUSES.includes(status as CallRequestStatus) ? status as CallRequestStatus : "done",
    }];
  });
  if (lines.length === 0) return null;
  const conversationId = typeof event.conversation_id === "string" ? event.conversation_id : "";
  return { type: "call_log", id: String(startedAt), startedAt, endedAt, lines, requests, conversationId };
}

/** Like a notice, the card closes the streamed text before it. */
export function appendCallLog<T extends { type: string }>(messages: T[], log: CallLogMessage): (T | CallLogMessage)[] {
  return [
    ...messages.map((message) => (message.type === "assistant" || message.type === "thinking" ? { ...message, complete: true } : message)),
    log,
  ];
}

/** Where a call's request sits in the Session: its user message, by its words
 *  and the time it went out. */
export interface CallMark {
  callId: string;
  /** 1-based, in the order the call asked. */
  number: number;
  /** Into the call, in ms. */
  offset: number;
  /** The first request of its call. */
  first: boolean;
  /** When its call started. */
  startedAt: number;
}

interface UserLike { type: string; content?: string; sentAt?: number }

const SAME_REQUEST_MS = 2 * 60_000;

/** Each user message a call sent, keyed by its index in `messages`. */
export function callMarks(messages: readonly UserLike[], calls: readonly CallRecord[]): Map<number, CallMark> {
  const marks = new Map<number, CallMark>();
  for (const call of calls) {
    call.requests.forEach((request, i) => {
      const text = request.text.trim();
      let best = -1;
      let bestGap = Infinity;
      messages.forEach((message, index) => {
        if (message.type !== "user" || marks.has(index) || (message.content ?? "").trim() !== text) return;
        const gap = message.sentAt ? Math.abs(message.sentAt - request.at) : SAME_REQUEST_MS - 1;
        if (gap < SAME_REQUEST_MS && gap < bestGap) {
          best = index;
          bestGap = gap;
        }
      });
      if (best >= 0) marks.set(best, { callId: call.id, number: i + 1, offset: Math.max(0, request.at - call.startedAt), first: i === 0, startedAt: call.startedAt });
    });
  }
  return marks;
}

/** "03:41" (or "1:02:03") into a call. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${String(m).padStart(2, "0")}:${s}`;
}

export function requestCounts(requests: readonly CallRequest[]) {
  const count = (status: CallRequestStatus) => requests.filter((r) => r.status === status).length;
  return { done: count("done"), declined: count("declined"), stopped: count("stopped"), working: count("working") };
}

/** "6 requests · 4 done · 1 declined", or "No requests". */
export function requestSummary(requests: readonly CallRequest[], live = false): string {
  if (requests.length === 0) return "No requests";
  const { done, declined, stopped, working } = requestCounts(requests);
  const parts = [`${requests.length} ${requests.length === 1 ? "request" : "requests"}`];
  if (done) parts.push(`${done} done`);
  if (working) parts.push(live ? `${working} working` : `${working} cut off`);
  if (declined) parts.push(`${declined} declined`);
  if (stopped) parts.push(`${stopped} stopped`);
  return parts.join(" · ");
}
