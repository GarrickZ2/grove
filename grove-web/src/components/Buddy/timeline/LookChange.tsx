import { useState } from "react";
import { ArrowRight } from "lucide-react";
import type { Buddy } from "../../../api/buddies";
import { errorMessage } from "../../../utils/errorMessage";
import { BuddyAvatar } from "../BuddyAvatar";
import type { LookRow } from "./buddyTimelineState";

/**
 * The Buddy changed how it looks: the old look beside the new one. While the
 * new one is still worn, the user can put the old one back or ask for another.
 */
export function LookChange({ buddy, row, onUndo, onAnother }: { buddy: Buddy; row: LookRow; onUndo?: (avatar: string | null) => Promise<void>; onAnother?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = buddy.avatar === row.after;
  const id = buddy.avatar_id ?? buddy.id;
  return <div className="buddy-look-change" role="group" aria-label={`${buddy.name} changed its look`}>
    <div className="buddy-look-change-faces">
      <BuddyAvatar id={id} avatar={row.before} size={40} label="Before" />
      <ArrowRight size={14} aria-hidden="true" />
      <BuddyAvatar id={id} avatar={row.after} size={56} label="After" />
    </div>
    {current && (onUndo || onAnother) && <div className="buddy-look-change-actions">
      {onUndo && <button type="button" disabled={busy} onClick={() => { setBusy(true); setError(null); onUndo(row.before).catch(reason => setError(errorMessage(reason))).finally(() => setBusy(false)); }}>Undo</button>}
      {onAnother && <button type="button" disabled={busy} onClick={onAnother}>Try another</button>}
    </div>}
    {!current && <span className="buddy-look-change-note">Changed since</span>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
