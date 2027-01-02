import { Check, Loader2, Mic, X } from "lucide-react";
import { dictation, readDictation, useDictation, useDictationReady } from "../../../AI/dictation";
import { RecordingTime } from "../../../AI/RecordingTime";
import { Waveform } from "../../../AI/Waveform";
import { useEscapeScope } from "../../../../keyboard/useEscapeScope";
import "./orbit-composer.css";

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
  const { status, elapsed, limit, error } = useDictation();
  useEscapeScope(true, dictation.cancel);
  const failed = status === "error";
  const waiting = status === "starting" || status === "processing";
  return (
    <div className="oc-dictation" role="group" aria-label="Voice input">
      <div className="oc-bar">
        <button type="button" className="oc-tool" onClick={dictation.cancel} aria-label={failed ? "Close" : "Cancel voice input"} title={failed ? "Close" : "Cancel (Esc)"}><X /></button>
        {failed ? <span className="oc-dictation-error" role="alert">{error || "Transcription failed"}</span> : (
          <>
            <Waveform live={status === "recording"} levels={() => readDictation().levels} />
            <RecordingTime className="oc-dictation-time" elapsed={elapsed} limit={limit} />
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
