// A voice call in front of one Session: the voice service listens and talks,
// the Session's Agent does the work. The browser holds the call; Grove only
// signs it in (see api/call.ts).

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { startCall } from "../../../../api/call";
import { callSignals, permissionOption, type CallSnapshot, type PermissionChoice } from "./callSignals";
import { playCallEnd, playCallStart } from "./callSounds";

type Conversation = Awaited<ReturnType<typeof import("@elevenlabs/client")["Conversation"]["startSession"]>>;

export type CallPhase = "connecting" | "live";

export interface CallLine {
  role: "user" | "agent";
  text: string;
  at: number;
}

export type CallRequestStatus = "working" | "done" | "declined" | "stopped";

/** Work asked for on the call: the words sent into the Session, and how it went. */
export interface CallRequest {
  text: string;
  at: number;
  status: CallRequestStatus;
}

export interface CallState {
  phase: CallPhase;
  /** The voice line is talking. */
  speaking: boolean;
  muted: boolean;
  startedAt: number;
  /** Everything said on the call, in order. */
  lines: CallLine[];
  requests: CallRequest[];
}

/** A finished call, for the Session's timeline. */
export interface CallLog {
  projectId: string;
  taskId: string;
  chatId: string;
  startedAt: number;
  endedAt: number;
  lines: CallLine[];
  requests: CallRequest[];
  conversationId: string;
}

/** How long the line must be quiet before Grove's news is spoken, so it never cuts in. */
const QUIET_MS = 1500;

export interface AgentCallBridge {
  projectId: string;
  taskId: string;
  chatId: string | null;
  snapshot: CallSnapshot;
  /** Puts the text into the Session as the user. False when it can't. */
  send: (text: string) => boolean;
  stop: () => void;
  answer: (optionId: string, requestId: string) => boolean;
  /** A call that was live has ended. */
  onLog?: (log: CallLog) => void;
}

/** "Auto" speaks the browser's language; English is the Agent's own default. */
function callLanguage(configured: string): string | null {
  const code = (configured || (typeof navigator !== "undefined" ? navigator.language.split("-")[0] : "")).toLowerCase();
  return code && code !== "en" ? code : null;
}

export interface CallError {
  message: string;
  /** No voice service is connected yet: offer to connect one here. */
  needsService: boolean;
}

function toCallError(cause: unknown): CallError {
  const data = (cause as { data?: { code?: string } } | null)?.data;
  const message = cause instanceof Error ? cause.message
    : typeof (cause as { message?: unknown } | null)?.message === "string" ? (cause as { message: string }).message
      : String(cause);
  return { message, needsService: data?.code === "no_voice_service" };
}

export function useAgentCall(bridge: AgentCallBridge) {
  const [call, setCall] = useState<CallState | null>(null);
  const [error, setErrorState] = useState<CallError | null>(null);
  const setError = useCallback((message: string | null) => setErrorState(message ? { message, needsService: false } : null), []);
  const conversationRef = useRef<Conversation | null>(null);
  const bridgeRef = useRef(bridge);
  useLayoutEffect(() => {
    bridgeRef.current = bridge;
  });
  const lastSnapshotRef = useRef<CallSnapshot | null>(null);
  const speakingRef = useRef(false);
  const heldRef = useRef<string[]>([]);
  const chatRef = useRef<string | null>(null);
  /** Where the call was placed, which may no longer be the Session on screen when it ends. */
  const placeRef = useRef<{ projectId: string; taskId: string } | null>(null);
  const quietTimerRef = useRef<number | null>(null);
  /** The call as it stands, for the log written when it ends. */
  const callRef = useRef<CallState | null>(null);
  const conversationIdRef = useRef("");
  useLayoutEffect(() => {
    callRef.current = call;
  });

  // News waits until nobody has spoken for a moment, and goes as one message:
  // a message sent while a reply is being formed makes the line start over.
  const flushHeld = useCallback(() => {
    if (quietTimerRef.current !== null) window.clearTimeout(quietTimerRef.current);
    quietTimerRef.current = null;
    if (!conversationRef.current || heldRef.current.length === 0) return;
    quietTimerRef.current = window.setTimeout(() => {
      quietTimerRef.current = null;
      const conversation = conversationRef.current;
      if (!conversation || speakingRef.current || heldRef.current.length === 0) return;
      conversation.sendUserMessage(heldRef.current.splice(0).join("\n"));
    }, QUIET_MS);
  }, []);

  /** The newest request still running ends as `status`. */
  const settleRequest = useCallback((status: CallRequestStatus) => {
    setCall((prev) => {
      if (!prev) return prev;
      let index = prev.requests.length - 1;
      while (index >= 0 && prev.requests[index].status !== "working") index--;
      if (index < 0) return prev;
      return { ...prev, requests: prev.requests.map((r, i) => (i === index ? { ...r, status } : r)) };
    });
  }, []);

  const end = useCallback(() => {
    const conversation = conversationRef.current;
    const ended = callRef.current;
    const chatId = chatRef.current;
    const place = placeRef.current;
    const conversationId = conversationIdRef.current;
    conversationIdRef.current = "";
    placeRef.current = null;
    conversationRef.current = null;
    lastSnapshotRef.current = null;
    heldRef.current = [];
    chatRef.current = null;
    speakingRef.current = false;
    if (quietTimerRef.current !== null) window.clearTimeout(quietTimerRef.current);
    quietTimerRef.current = null;
    callRef.current = null;
    setCall(null);
    if (conversation) void conversation.endSession().catch(() => undefined);
    if (ended?.phase === "live") {
      playCallEnd();
      if (chatId && place && ended.lines.length > 0) bridgeRef.current.onLog?.({ ...place, chatId, startedAt: ended.startedAt, endedAt: Date.now(), lines: ended.lines, requests: ended.requests, conversationId });
    }
  }, []);

  const start = useCallback(async () => {
    const current = bridgeRef.current;
    if (conversationRef.current || !current.chatId) return;
    setError(null);
    const chatId = current.chatId;
    chatRef.current = chatId;
    placeRef.current = { projectId: current.projectId, taskId: current.taskId };
    setCall({ phase: "connecting", speaking: false, muted: false, startedAt: Date.now(), lines: [], requests: [] });
    try {
      const [info, { Conversation }] = await Promise.all([
        startCall({ projectId: current.projectId, taskId: current.taskId, chatId }),
        import("@elevenlabs/client"),
      ]);
      if (chatRef.current !== chatId) return;
      const language = callLanguage(info.language);
      const conversation = await Conversation.startSession({
        signedUrl: info.signedUrl,
        connectionType: "websocket",
        overrides: {
          agent: {
            prompt: { prompt: info.prompt },
            ...(language ? { language: language as never } : {}),
          },
          ...(info.voiceId ? { tts: { voiceId: info.voiceId } } : {}),
        },
        clientTools: {
          do_work: ({ text }: { text?: string }) => {
            const message = (text ?? "").trim();
            if (!message) return "Nothing to send.";
            if (!bridgeRef.current.send(message)) return "Couldn't start: the session isn't connected.";
            const request: CallRequest = { text: message, at: Date.now(), status: "working" };
            setCall((prev) => (prev ? { ...prev, requests: [...prev.requests, request] } : prev));
            return "Started on it. The result comes back as a [Grove] message.";
          },
          stop_work: () => {
            if (!bridgeRef.current.snapshot.busy) return "Nothing is running right now.";
            bridgeRef.current.stop();
            settleRequest("stopped");
            return "Stopped.";
          },
          answer_permission: ({ choice }: { choice?: PermissionChoice }) => {
            const permission = bridgeRef.current.snapshot.permission;
            if (!permission) return "There is no permission request waiting.";
            const option = permissionOption(permission, choice ?? "deny");
            if (!option) return "That choice isn't offered for this request.";
            if (!bridgeRef.current.answer(option.option_id, permission.id)) return "Could not send the answer.";
            if (choice === "deny") settleRequest("declined");
            return `Answered: ${option.name}.`;
          },
          read_latest: () => {
            const { snapshot } = bridgeRef.current;
            const reply = snapshot.reply.trim();
            const state = snapshot.permission ? "Waiting for the user's permission."
              : snapshot.busy ? `Working${snapshot.activity ? `, now: ${snapshot.activity}` : ""}.`
                : "Not working on anything.";
            return `${state}${reply ? ` Latest written result: ${reply.slice(0, 2000)}` : " No written result yet."}`;
          },
        },
        onConnect: () => {
          lastSnapshotRef.current = bridgeRef.current.snapshot;
          playCallStart();
          setCall((prev) => (prev ? { ...prev, phase: "live", startedAt: Date.now() } : prev));
        },
        onModeChange: ({ mode }) => {
          speakingRef.current = mode === "speaking";
          setCall((prev) => (prev ? { ...prev, speaking: mode === "speaking" } : prev));
          flushHeld();
        },
        // The user speaking holds Grove's news back too.
        onVadScore: ({ vadScore }) => { if (vadScore > 0.6) flushHeld(); },
        onMessage: ({ message, role }) => {
          flushHeld();
          if (!message?.trim() || message.startsWith("[Grove]")) return;
          const line: CallLine = { role: role === "user" ? "user" : "agent", text: message.trim(), at: Date.now() };
          setCall((prev) => {
            if (!prev) return prev;
            // Typed words come back as heard; they're already on the transcript.
            const last = prev.lines.at(-1);
            if (last && last.role === line.role && last.text === line.text && line.at - last.at < 10_000) return prev;
            return { ...prev, lines: [...prev.lines, line] };
          });
        },
        // Cut off mid-sentence: keep what was actually said.
        onAgentResponseCorrection: ({ original_agent_response, corrected_agent_response }) => {
          setCall((prev) => {
            if (!prev) return prev;
            const original = original_agent_response.trim();
            let index = prev.lines.length - 1;
            while (index >= 0 && !(prev.lines[index].role === "agent" && prev.lines[index].text === original)) index--;
            if (index < 0) return prev;
            const text = corrected_agent_response.trim();
            const lines = text ? prev.lines.map((line, i) => (i === index ? { ...line, text } : line)) : prev.lines.filter((_, i) => i !== index);
            return { ...prev, lines };
          });
        },
        onDisconnect: (details) => {
          if (details.reason === "error") setError(details.message || "The call dropped.");
          if (conversationRef.current) end();
        },
        onError: (message) => setError(message),
      });
      if (chatRef.current !== chatId) {
        void conversation.endSession();
        return;
      }
      conversationRef.current = conversation;
      conversationIdRef.current = conversation.getId();
    } catch (cause) {
      chatRef.current = null;
      setCall(null);
      setErrorState(toCallError(cause));
    }
  }, [end, flushHeld, setError, settleRequest]);

  /** Typed words go to the voice line as if spoken. */
  const say = useCallback((text: string) => {
    const message = text.trim();
    const conversation = conversationRef.current;
    if (!message || !conversation) return false;
    conversation.sendUserMessage(message);
    setCall((prev) => (prev ? { ...prev, lines: [...prev.lines, { role: "user", text: message, at: Date.now() }] } : prev));
    return true;
  }, []);

  const toggleMute = useCallback(() => {
    setCall((prev) => {
      if (!prev) return prev;
      conversationRef.current?.setMicMuted(!prev.muted);
      return { ...prev, muted: !prev.muted };
    });
  }, []);

  // ElevenLabs speaks up after at most 30 s of silence. Grove's rule is that the
  // line stays quiet unless there's news, so keep that timer from running out.
  const live = call?.phase === "live";
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => conversationRef.current?.sendUserActivity(), 15000);
    return () => window.clearInterval(timer);
  }, [live]);

  // Hang up when the call's Session is no longer the one on screen.
  useEffect(() => {
    if (chatRef.current && bridge.chatId !== chatRef.current) end();
  }, [bridge.chatId, end]);

  useEffect(() => () => end(), [end]);

  // Tell the voice line what the Session did since the last look.
  const { snapshot } = bridge;
  useEffect(() => {
    const conversation = conversationRef.current;
    const prev = lastSnapshotRef.current;
    if (!conversation || !prev) return;
    lastSnapshotRef.current = snapshot;
    if (prev.busy && !snapshot.busy) settleRequest("done");
    for (const signal of callSignals(prev, snapshot)) {
      if (signal.kind === "context") conversation.sendContextualUpdate(signal.text);
      else heldRef.current.push(signal.text);
    }
    flushHeld();
  }, [snapshot, flushHeld, settleRequest]);

  return { call, error, start, end, toggleMute, say, clearError: () => setError(null) };
}
