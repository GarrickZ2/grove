import { useCallback, useEffect, useRef, useState } from "react";
import { getSubagentHistory } from "../../../api/tasks";
import type { ServerEvent } from "./TaskChat";

const ACK_TIMEOUT_MS = 3000;
const POLL_MS = 5000;

interface Run {
  sessionId: string;
  /** Number of the newest record in the loaded work; null while loading. */
  total: number | null;
  /** Events since the server started sending this Subagent's work. */
  waiting: ServerEvent[];
  /** A text went on while loading: only a new request tells what it has. */
  again: boolean;
  watching?: () => void;
}

export type SubagentDetailsStatus = "loading" | "ready" | "failed";

/**
 * Load the work of the Subagent whose details are open, and keep it current:
 * by the session's socket when `socket` returns one, otherwise by asking again.
 */
export function useSubagentDetails({ projectId, taskId, chatId, sessionId, live, polls, version, includeMedia, includeToolDetails, socket, onLoaded }: {
  projectId: string;
  taskId: string;
  chatId: string | null;
  sessionId: string | undefined;
  live: boolean;
  polls: boolean;
  /** Changes when the Chat's history was loaded again. */
  version: number;
  includeMedia: boolean;
  includeToolDetails: boolean;
  socket: (chatId: string) => WebSocket | null | undefined;
  /** `whole`: these events are all of its work; otherwise they go on from what is shown. */
  onLoaded: (sessionId: string, events: ServerEvent[], whole: boolean) => void;
}) {
  const [state, setState] = useState<{ key: string; status: SubagentDetailsStatus } | null>(null);
  const key = `${chatId}:${sessionId}`;
  const run = useRef<Run | null>(null);
  const loadedRef = useRef(onLoaded);
  useEffect(() => { loadedRef.current = onLoaded; }, [onLoaded]);
  const socketRef = useRef(socket);
  useEffect(() => { socketRef.current = socket; }, [socket]);

  useEffect(() => {
    if (!chatId || !sessionId) return;
    const current: Run = { sessionId, total: null, waiting: [], again: false };
    run.current = current;
    let stopped = false;
    let started = false;
    const load = async () => {
      started = true;
      try {
        for (let attempt = 0; ; attempt += 1) {
          current.again = false;
          const result = await getSubagentHistory(projectId, taskId, chatId, sessionId, { includeMedia, includeToolDetails });
          if (stopped) return;
          if (current.again && attempt < 3) {
            current.waiting = current.waiting.filter((event) => !event.append);
            continue;
          }
          loadedRef.current(sessionId, [
            ...result.events,
            ...current.waiting.filter((event) => typeof event.seq !== "number" || event.seq > result.total),
          ], true);
          current.total = result.total;
          current.waiting = [];
          setState({ key, status: "ready" });
          return;
        }
      } catch {
        if (stopped) return;
        // An older Grove sends every Subagent's work with the history.
        const events = current.waiting.filter((event) => event.type === "subagent_event");
        current.total = 0;
        current.waiting = [];
        if (events.length) loadedRef.current(sessionId, events, false);
        setState((previous) => previous?.key === key && previous.status === "ready" ? previous : { key, status: "failed" });
      }
    };
    const ws = live ? socketRef.current(chatId) : null;
    let ack: ReturnType<typeof setTimeout> | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    if (ws?.readyState === WebSocket.OPEN) {
      const begin = () => { if (!stopped && !started) void load(); };
      current.watching = begin;
      ack = setTimeout(begin, ACK_TIMEOUT_MS);
      ws.send(JSON.stringify({ type: "watch_subagent", session_id: sessionId }));
    } else {
      void load();
      if (polls) poll = setInterval(() => void load(), POLL_MS);
    }
    return () => {
      stopped = true;
      clearTimeout(ack);
      clearInterval(poll);
      if (run.current === current) run.current = null;
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "unwatch_subagent", session_id: sessionId }));
    };
  }, [projectId, taskId, chatId, sessionId, live, polls, version, includeMedia, includeToolDetails, key]);

  /** Take a live event first. True: it needs nothing more. */
  const receive = useCallback((event: ServerEvent): boolean => {
    const current = run.current;
    if (!current) return false;
    if (event.type === "subagent_watching") {
      if (event.session_id === current.sessionId) current.watching?.();
      return true;
    }
    const own = event.type === "subagent_event" && event.session_id === current.sessionId;
    if (current.total !== null) return own && typeof event.seq === "number" && event.seq <= current.total;
    if (own) {
      current.waiting.push(event);
      // A request needs its answer now, loaded or not.
      return !["permission_request", "permission_response", "ask_form", "elicitation_request", "elicitation_resolved", "elicitation_validation_error", "elicitation_complete"].includes(event.event?.type);
    }
    const exchange = event.type === "subagent_event" && event.event?.type === "session_message" ? event.event as ServerEvent : undefined;
    if (exchange && [exchange.sender, exchange.recipient].includes(current.sessionId)) {
      if (exchange.append) current.again = true;
      current.waiting.push(exchange);
    }
    if (event.type === "session_message" || event.type === "subagent_update") {
      if (event.append) current.again = true;
      current.waiting.push(event);
    }
    return false;
  }, []);

  return { status: !sessionId ? undefined : state?.key === key ? state.status : "loading" as const, receive };
}
