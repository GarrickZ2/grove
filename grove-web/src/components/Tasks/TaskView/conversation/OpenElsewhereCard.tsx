import { memo } from "react";
import { Eye, Loader2 } from "lucide-react";
import type { SessionOwner } from "../../../../api/tasks";
import { ownerName } from "./ownerName";

/** Above the composer of a Session that another Grove runs: which one, and how to have it here. */
export const OpenElsewhereCard = memo(function OpenElsewhereCard({
  owner,
  taking,
  onContinue,
}: {
  owner: SessionOwner | null;
  taking: boolean;
  onContinue: () => void;
}) {
  const name = ownerName(owner);
  return (
    <div className="ocv-readonly" role="status" aria-live="polite">
      <span className="ocv-readonly-icon" aria-hidden="true"><Eye /></span>
      <div className="ocv-readonly-text">
        <div className="ocv-readonly-title">{name ? `Open in ${name}` : "Open in another Grove"}</div>
        <div className="ocv-readonly-detail">You can read along. Continuing here closes it there.</div>
      </div>
      <div className="ocv-readonly-actions">
        <button type="button" className="ocv-btn is-primary" disabled={taking} aria-busy={taking || undefined} onClick={onContinue}>
          {taking && <Loader2 className="ocv-spin" aria-hidden="true" />}
          Continue here
        </button>
      </div>
    </div>
  );
});
