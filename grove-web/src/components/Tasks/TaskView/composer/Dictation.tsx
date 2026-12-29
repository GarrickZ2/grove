import { useEffect, useState } from "react";
import { Check, Loader2, Mic, X } from "lucide-react";
import { dictation, readDictation, useDictation, useDictationReady } from "../../../AI/dictation";
import { useEscapeScope } from "../../../../keyboard/useEscapeScope";

const BARS = 64;
const SAMPLE_MS = 90;

/** Starts voice input into the composer. Not set up yet: opens its settings. */
export function DictationButton({ owner, target, disabled }: { owner: string; target: () => HTMLElement | null; disabled?: boolean }) {
  const ready = useDictationReady();
  const press = () => {
    if (!ready) {
      window.dispatchEvent(new Event("grove:open-ai-settings"));
      return;
    }
    const element = target();
    if (element) dictation.start(owner, element);
  };
  return (
    <button type="button" className="oc-tool oc-mic" onClick={press} disabled={disabled || ready === null} aria-label="Voice input" title="Voice input">
      <Mic />
    </button>
  );
}

/** Stands in for the composer's tools while it listens. */
export function DictationBar() {
  const { status, elapsed, error } = useDictation();
  useEscapeScope(true, dictation.cancel);
  const failed = status === "error";
  const waiting = status === "starting" || status === "processing";
  return (
    <div className="oc-dictation" role="group" aria-label="Voice input">
      <div className="oc-bar">
        <button type="button" className="oc-tool" onClick={dictation.cancel} aria-label={failed ? "Close" : "Cancel voice input"} title={failed ? "Close" : "Cancel (Esc)"}><X /></button>
        {failed ? <span className="oc-dictation-error" role="alert">{error || "Transcription failed"}</span> : (
          <>
            <Waveform live={status === "recording"} />
            <span className="oc-dictation-time">{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}</span>
            <button type="button" className="oc-orb is-send" data-icon={waiting ? "spin" : "check"} onClick={dictation.finish} disabled={waiting} aria-label="Finish voice input" title="Finish">
              <span className="oc-orb-ic is-check"><Check /></span>
              <span className="oc-orb-ic is-spin"><Loader2 /></span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** How loud the last few seconds were, newest on the right. */
function Waveform({ live }: { live: boolean }) {
  const [bars, setBars] = useState<number[]>(() => Array(BARS).fill(0));
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => {
      const levels = readDictation().levels;
      const loud = levels?.length ? Math.max(...levels) / 255 : 0;
      setBars((current) => [...current.slice(1), loud]);
    }, SAMPLE_MS);
    return () => window.clearInterval(timer);
  }, [live]);
  return (
    <span className={`oc-wave${live ? "" : " is-still"}`} aria-hidden="true">
      {bars.map((level, index) => <i key={index} style={{ height: `${Math.max(12, level * 100)}%` }} />)}
    </span>
  );
}
