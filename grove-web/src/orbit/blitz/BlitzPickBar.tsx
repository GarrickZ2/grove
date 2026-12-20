import { Columns2, X } from "lucide-react";
import { useBlitzData } from "./blitzContext";

/** What is picked, and the way to open it side by side; under the list, and over the board. */
export function BlitzPickBar() {
  const { picked, setPicked, split, setSplit } = useBlitzData();
  return (
    <div className="blitz-pickbar orbit-ui" role="region" aria-label="Picked sessions">
      <span className="blitz-pickbar-count">{picked.length} picked{picked.length < 2 && !split ? " · ⌘-click one more" : ""}</span>
      <button type="button" className="blitz-pickbar-go" disabled={picked.length < 2 && !split} title={split ? "Back to one Session" : "Work on the picked Sessions side by side"} onClick={() => setSplit(!split)}>
        <Columns2 size={14} aria-hidden="true" />{split ? "Close" : "Side by side"}
      </button>
      <button type="button" className="orbit-section-add" title="Clear" aria-label="Clear picked sessions" onClick={() => { setPicked([]); setSplit(false); }}><X size={14} /></button>
    </div>
  );
}
