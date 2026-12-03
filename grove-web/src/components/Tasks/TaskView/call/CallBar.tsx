import { memo, useEffect, useRef, useState } from "react";
import { AlignLeft, AudioLines, Keyboard, Mic, MicOff, PhoneOff, Square } from "lucide-react";
import type { CallState } from "./useAgentCall";
import { clock } from "./callLogs";
import "./call.css";

interface CallBarProps {
  call: CallState;
  busy: boolean;
  /** The newest tool call's title while the Agent works. */
  activity: string | null;
  permissionPending: boolean;
  transcriptOpen: boolean;
  /** Opens the live transcript; left out where there is nowhere to show it. */
  onTranscript?: () => void;
  onStopAgent: () => void;
  onToggleMute: () => void;
  /** Typed words for the call. False when they couldn't go. */
  onSay: (text: string) => boolean;
  onHangUp: () => void;
}

/** The composer while a call is on: what was just said where the input was,
 *  the call's controls where its tools were. */
export const CallBar = memo(function CallBar({ call, busy, activity, permissionPending, transcriptOpen, onTranscript, onStopAgent, onToggleMute, onSay, onHangUp }: CallBarProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (typing) inputRef.current?.focus();
  }, [typing]);

  const live = call.phase === "live";
  const last = call.lines.at(-1);
  const before = call.lines.at(-2);
  const status = !live ? "Connecting…"
    : permissionPending ? "Needs your answer"
      : busy ? (activity || "Working")
        : call.speaking ? "Speaking"
          : call.muted ? "Muted" : "Listening";
  const tone = !live ? "idle" : permissionPending ? "ask" : busy ? "working" : "idle";

  const submit = () => {
    if (onSay(draft)) {
      setDraft("");
      setTyping(false);
    }
  };

  return (
    <div className="ocall" role="group" aria-label="Call">
      {typing ? (
        <div className="ocall-captions">
          <input
            ref={inputRef}
            className="ocall-type"
            value={draft}
            placeholder="Type to the call…"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              } else if (e.key === "Escape") {
                setTyping(false);
              }
            }}
          />
        </div>
      ) : (
        <div className="ocall-captions" aria-live="polite">
          {before && <span className="ocall-heard">{before.role === "user" ? `You: ${before.text}` : before.text}</span>}
          <span className={`ocall-said${last ? "" : " is-quiet"}`}>
            {last ? (last.role === "user" ? `You: ${last.text}` : last.text) : live ? "Say what you'd like done." : "Connecting…"}
          </span>
        </div>
      )}
      <div className="oc-bar ocall-bar">
        <div className="oc-tools">
          <button type="button" className={`oc-tool${call.muted ? " is-on" : ""}`} onClick={onToggleMute} disabled={!live} aria-pressed={call.muted} aria-label={call.muted ? "Unmute" : "Mute"} title={call.muted ? "Unmute" : "Mute"}>
            {call.muted ? <MicOff /> : <Mic />}
          </button>
          <button type="button" className={`oc-tool${typing ? " is-on" : ""}`} onClick={() => setTyping((v) => !v)} disabled={!live} aria-pressed={typing} aria-label="Type" title="Type">
            <Keyboard />
          </button>
          {busy && live && (
            <button type="button" className="oc-tool" onClick={onStopAgent} aria-label="Stop the work" title="Stop the work">
              <Square className="ocall-stop" />
            </button>
          )}
          <span className={`ocall-status is-${tone}`}>
            <CallLevel active={live && !call.muted} speaking={call.speaking} />
            {live && <span className="ocall-time">{clock(now - call.startedAt)}</span>}
            {live && <span className="ocall-sep" aria-hidden="true">·</span>}
            {busy && live && <span className="ocall-spinner" aria-hidden="true" />}
            <span className="ocall-status-text">{status}</span>
          </span>
        </div>
        <div className="oc-who">
          {onTranscript && (
            <button type="button" className={`oc-chip ocall-transcript-btn${transcriptOpen ? " is-on" : ""}`} onClick={onTranscript} aria-pressed={transcriptOpen}>
              <AlignLeft aria-hidden="true" /> Transcript
            </button>
          )}
          <button type="button" className="oc-orb ocall-end" onClick={onHangUp} aria-label="Hang up" title="Hang up">
            <PhoneOff />
          </button>
        </div>
      </div>
    </div>
  );
});

/** Five bars: still while the line is quiet, moving while it talks. */
export function CallLevel({ active, speaking }: { active: boolean; speaking: boolean }) {
  return (
    <span className={`ocall-level${active ? "" : " is-off"}${speaking ? " is-speaking" : ""}`} aria-hidden="true">
      <i /><i /><i /><i /><i />
    </span>
  );
}

interface CallOrbProps {
  disabled: boolean;
  onStart: () => void;
}

/** The empty composer's button: starts a call. */
export const CallOrb = memo(function CallOrb({ disabled, onStart }: CallOrbProps) {
  return (
    <button type="button" className="oc-orb ocall-start" onClick={onStart} disabled={disabled} aria-label="Start a call" title="Call">
      <AudioLines />
    </button>
  );
});
