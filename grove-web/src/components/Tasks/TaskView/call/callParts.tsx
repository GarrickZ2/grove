// Pieces the chat's call card and the Calls panel share.

import { useMemo } from "react";
import { Check } from "lucide-react";
import type { CallRequest } from "./useAgentCall";
import type { CallRecord } from "./callLogs";
import { speechLevels } from "./callView";

interface SpeechBarsProps {
  call: Pick<CallRecord, "lines" | "requests" | "startedAt" | "endedAt">;
  count?: number;
  /** 0–1 of the call already played. */
  played?: number;
  markers?: boolean;
  onSeek?: (fraction: number) => void;
  className?: string;
}

/** The call drawn as who talked when, with where each request was made. */
export function SpeechBars({ call, count = 96, played, markers = false, onSeek, className = "" }: SpeechBarsProps) {
  const levels = useMemo(() => speechLevels(call.lines, call.startedAt, call.endedAt, count), [call.lines, call.startedAt, call.endedAt, count]);
  const span = Math.max(1, call.endedAt - call.startedAt);
  return (
    <div
      className={`ocall-bars${onSeek ? " is-seekable" : ""} ${className}`}
      onClick={onSeek ? (e) => {
        const box = e.currentTarget.getBoundingClientRect();
        onSeek(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)));
      } : undefined}
      aria-hidden="true"
    >
      {markers && (
        <div className="ocall-bars-marks">
          {call.requests.map((request, i) => (
            <span key={i} className="ocall-bars-mark" style={{ left: `${(Math.max(0, request.at - call.startedAt) / span) * 100}%` }}>{i + 1}</span>
          ))}
        </div>
      )}
      <div className="ocall-bars-row">
        {levels.map((level, i) => (
          <i key={i} className={played !== undefined && i / count < played ? "is-played" : ""} style={{ height: level === 0 ? undefined : `${Math.round(level * 100)}%` }} />
        ))}
      </div>
    </div>
  );
}

const STATUS_TEXT: Record<CallRequest["status"], string> = {
  working: "Working",
  done: "Done",
  declined: "Declined",
  stopped: "Stopped",
};

/** One request from the call, as a small card that leads to its turn. */
export function CallRequestCard({ request, number, live, activity, onTurn }: {
  request: CallRequest;
  number: number;
  live: boolean;
  activity?: string | null;
  onTurn?: () => void;
}) {
  const working = request.status === "working";
  const status = working
    ? (live ? `Working${activity ? ` · ${activity}` : ""}` : "Cut off when the call ended")
    : STATUS_TEXT[request.status];
  return (
    <div className={`ocall-req is-${request.status}${working && live ? " is-live" : ""}`}>
      <span className="ocall-req-n">{number}</span>
      <div className="ocall-req-body">
        <div className="ocall-req-text">{request.text}</div>
        <div className="ocall-req-status">{status}</div>
      </div>
      {working && live ? <span className="ocall-spinner" aria-hidden="true" /> : request.status === "done" ? <Check className="ocall-req-check" aria-hidden="true" /> : null}
      {onTurn && <button type="button" className="ocall-req-turn" onClick={onTurn}>Turn ›</button>}
    </div>
  );
}

/** Dots, one per request, coloured by how it went. */
export function RequestDots({ requests }: { requests: readonly CallRequest[] }) {
  return (
    <span className="ocall-dots" aria-hidden="true">
      {requests.map((request, i) => <i key={i} className={`is-${request.status}`} />)}
    </span>
  );
}
