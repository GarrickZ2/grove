import { memo } from "react";
import { Phone, Play } from "lucide-react";
import { clock, requestCounts, type CallLogMessage } from "./callLogs";
import { RequestDots, SpeechBars } from "./callParts";
import { callTitle, useCallSummary } from "./callView";
import { openCalls } from "./callStore";
import "./call.css";

const timeOf = (ms: number) => (ms ? new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "");

/** A finished call where it ended in the Session: what came of it, and the
 *  way into its recording and transcript in the Calls panel. */
export const CallLogCard = memo(function CallLogCard({ message, projectId, taskId, openable = true }: { message: CallLogMessage; projectId: string; taskId: string;
  /** False where there is no Calls panel to open it in (the mini Buddy window). */
  openable?: boolean }) {
  const summary = useCallSummary(message.conversationId);
  const counts = requestCounts(message.requests);
  const open = () => { if (openable) openCalls(projectId, taskId, { kind: "call", id: message.id }); };
  const rest = [
    counts.working ? `${counts.working} cut off` : null,
    counts.declined ? `${counts.declined} declined` : null,
    counts.stopped ? `${counts.stopped} stopped` : null,
  ].filter(Boolean);
  return (
    <div className="ocall-log">
      <div className="ocall-divider"><span>Call ended · {timeOf(message.endedAt)}</span></div>
      <div className="ocall-card">
        <button type="button" className="ocall-card-main" onClick={open} disabled={!openable}>
          <span className="ocall-card-kicker">
            <span className="ocall-card-icon"><Phone aria-hidden="true" /></span>
            Call · <span className="ocall-mono">{clock(message.endedAt - message.startedAt)}</span>
            <span className="ocall-card-when">· {timeOf(message.startedAt)}</span>
          </span>
          <span className="ocall-card-title">{callTitle(message, summary)}</span>
          {summary?.summary && <span className="ocall-card-summary">{summary.summary}</span>}
          <SpeechBars call={message} count={110} markers={message.requests.length > 0} className="is-card" />
        </button>
        <div className="ocall-card-side">
          <span className="ocall-card-count">{message.requests.length === 0 ? "No requests" : `${message.requests.length} ${message.requests.length === 1 ? "request" : "requests"}`}</span>
          {message.requests.length > 0 && <RequestDots requests={message.requests} />}
          {message.requests.length > 0 && (
            <span className="ocall-card-results">
              {counts.done > 0 && <b>{counts.done} done</b>}
              {rest.length > 0 && <span>{counts.done > 0 ? " · " : ""}{rest.join(" · ")}</span>}
            </span>
          )}
          <span className="ocall-card-fill" />
          {openable && (
            <button type="button" className="ocall-card-open" onClick={open}>
              <Play aria-hidden="true" />{message.conversationId ? "Play & transcript" : "Transcript"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
});

/** Above the first message a call sent: where the call began. */
export function CallStartDivider({ at }: { at: number }) {
  return (
    <div className="ocall-divider is-start">
      <span><Phone aria-hidden="true" />Call started · {timeOf(at)}</span>
    </div>
  );
}

/** Over a message the call sent: which request it was and when it was said. */
export function CallMarkChip({ number, offset, onClick }: { number: number; offset: number; onClick: () => void }) {
  return (
    <button type="button" className="ocall-mark" onClick={onClick} title="Show in the call">
      <span className="ocall-mark-n">{number}</span>
      Said on the call · <span className="ocall-mono">{clock(offset)}</span>
    </button>
  );
}
