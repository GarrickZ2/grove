import { useEffect, useState } from "react";
import { RotateCcw, Clock, AlertTriangle } from "lucide-react";
import {
  listSketchHistory,
  restoreSketchCheckpoint,
  type SketchHistoryEntry,
} from "../../../api";
import { DialogShell } from "../../ui/DialogShell";
import { Button as OrbitButton } from "../../../orbit/ui/Button";
import { DialogBody, DialogFoot, DialogHead, DialogPanel } from "../../../orbit/ui/Dialog";

interface Props {
  isOpen: boolean;
  projectId: string;
  taskId: string;
  sketchId: string;
  sketchName: string;
  onClose: () => void;
  /** Fired after a successful restore so the page can trigger a refetch. */
  onRestored: () => void;
}

function formatTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString();
  } catch {
    return iso;
  }
}

export function SketchHistoryDialog({
  isOpen,
  projectId,
  taskId,
  sketchId,
  sketchName,
  onClose,
  onRestored,
}: Props) {
  const [entries, setEntries] = useState<SketchHistoryEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !sketchId) return;
    let cancelled = false;
    // Defer initial setState to a microtask so the synchronous loading/error
    // resets aren't flagged as setState-in-effect.
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setLoading(true);
      setError(null);
      listSketchHistory(projectId, taskId, sketchId)
        .then((data) => {
          if (cancelled) return;
          setEntries(data);
        })
        .catch((e) => {
          if (cancelled) return;
          setError(e instanceof Error ? e.message : "Failed to load history");
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, projectId, taskId, sketchId]);

  const doRestore = async (checkpointId: string) => {
    setRestoringId(checkpointId);
    setError(null);
    try {
      await restoreSketchCheckpoint(projectId, taskId, sketchId, checkpointId);
      onRestored();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Restore failed");
    }
    setRestoringId(null);
    setConfirmId(null);
  };

  const confirmTarget = confirmId
    ? entries?.find((e) => e.id === confirmId) ?? null
    : null;

  return (
    <DialogShell isOpen={isOpen} onClose={onClose} maxWidth="max-w-xl">
      <DialogPanel>
        <DialogHead title="Sketch history" description={<p>Restore a previous version of <b>{sketchName}</b></p>} />
        <DialogBody className="oui-dlg-body-list oui-dlg-scroll">
          {loading && <div className="oui-dlg-list-empty">Loading history…</div>}
          {!loading && error && <p className="oui-dlg-error" role="alert">{error}</p>}
          {!loading && !error && entries && (
            <>
              {entries.length === 0 && (
                <div className="oui-dlg-list-empty">
                  No checkpoints available for this sketch yet.
                  <br />
                  Each AI draw creates a checkpoint — come back after the next agent edit.
                </div>
              )}
              {entries.map((e) => (
                <div key={e.id} className="oui-dlg-row">
                  <Clock aria-hidden="true" />
                  <span className="oui-dlg-row-copy">
                    <b>{formatTimestamp(e.ts)}</b>
                    <span className="oui-truncate">
                      {e.label ? e.label : e.element_count != null ? `${e.element_count} elements` : <i>no preview</i>}
                    </span>
                  </span>
                  <OrbitButton size="sm" onClick={() => setConfirmId(e.id)} disabled={restoringId !== null}>
                    <RotateCcw aria-hidden="true" />
                    {restoringId === e.id ? "Restoring…" : "Restore"}
                  </OrbitButton>
                </div>
              ))}
            </>
          )}
        </DialogBody>
        <DialogFoot>
          <OrbitButton onClick={onClose}>Close</OrbitButton>
        </DialogFoot>
      </DialogPanel>

      {confirmTarget && (
        <DialogShell isOpen onClose={() => setConfirmId(null)} maxWidth="max-w-sm" zIndex={60}>
          <DialogPanel size="sm">
            <DialogHead
              icon={AlertTriangle}
              tone="warning"
              title="Restore this checkpoint?"
              description={
                <p>
                  This overwrites the current scene of <b>{sketchName}</b> with the version from{" "}
                  {formatTimestamp(confirmTarget.ts)}. The overwritten state is not
                  automatically backed up — if you need it later, open History again and
                  restore the most recent entry.
                </p>
              }
            />
            <DialogFoot>
              <OrbitButton variant="ghost" onClick={() => setConfirmId(null)}>Cancel</OrbitButton>
              <OrbitButton variant="primary" onClick={() => { void doRestore(confirmTarget.id); }} disabled={restoringId !== null}>
                {restoringId === confirmTarget.id ? "Restoring…" : "Restore"}
              </OrbitButton>
            </DialogFoot>
          </DialogPanel>
        </DialogShell>
      )}
    </DialogShell>
  );
}
