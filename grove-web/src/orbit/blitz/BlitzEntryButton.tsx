import { Zap } from "lucide-react";
import "./blitz.css";
import { chatNeedsHuman } from "../dashboard/liveChats";
import { useLiveChats } from "../dashboard/useLiveChats";

/** Orbit's way into Blitz, with how many Sessions in every Project wait on the user. */
export function BlitzEntryButton({ active, onOpen }: { active: boolean; onOpen: () => void }) {
  const chats = useLiveChats();
  const waiting = Object.values(chats).filter(chatNeedsHuman).length;
  const label = active ? "Leave Blitz (⇧⌘A)" : waiting ? `Blitz, ${waiting} need you (⇧⌘A)` : "Blitz (⇧⌘A)";
  return (
    <button className={`orbit-icon-button${active ? " blitz-entry-on" : ""}`} type="button" title={label} aria-label={label} aria-pressed={active} onClick={onOpen}>
      <Zap size={17} />
      {waiting > 0 && <span className="orbit-blitz-count" aria-hidden="true">{waiting > 9 ? "9+" : waiting}</span>}
    </button>
  );
}
