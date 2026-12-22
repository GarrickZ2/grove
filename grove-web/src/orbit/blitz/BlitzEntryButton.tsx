import { Zap } from "lucide-react";
import "./blitz.css";
import { chatNeedsHuman } from "../dashboard/liveChats";
import { useLiveChats } from "../dashboard/useLiveChats";

/** Orbit's way into Blitz, with a dot while a Session in any Project waits on the user. */
export function BlitzEntryButton({ active, onOpen }: { active: boolean; onOpen: () => void }) {
  const chats = useLiveChats();
  const waiting = Object.values(chats).some(chatNeedsHuman);
  const label = active ? "Leave Blitz (⇧⌘A)" : waiting ? "Blitz, a Session needs you (⇧⌘A)" : "Blitz (⇧⌘A)";
  return (
    <button className={`orbit-icon-button${active ? " blitz-entry-on" : ""}`} type="button" title={label} aria-label={label} aria-pressed={active} onClick={onOpen}>
      <Zap size={17} />
      {waiting && <span className="orbit-blitz-waiting" aria-hidden="true" />}
    </button>
  );
}
