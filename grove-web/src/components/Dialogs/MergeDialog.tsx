import { useCallback, useState } from "react";
import { GitMerge, Loader2 } from "lucide-react";
import { DialogShell } from "../ui/DialogShell";
import { useCommand, useContextKey, useKeyboardScope } from "../../keyboard";
import { Button as OrbitButton } from "../../orbit/ui/Button";
import { Segmented } from "../../orbit/ui/Segmented";
import { DialogBody, DialogFoot, DialogHead, DialogPanel } from "../../orbit/ui/Dialog";

const ORBIT_METHODS: { value: MergeMethod; label: string; note: string }[] = [
  { value: "squash", label: "Squash and merge", note: "Combine all commits into one commit on the target branch" },
  { value: "merge-commit", label: "Merge commit", note: "Create a merge commit preserving all individual commits" },
];

type MergeMethod = "squash" | "merge-commit";

interface MergeDialogProps {
  isOpen: boolean;
  taskName: string;
  branchName: string;
  targetBranch: string;
  isLoading?: boolean;
  error?: string | null;
  onMerge: (method: MergeMethod) => void;
  onCancel: () => void;
}

export function MergeDialog({
  isOpen,
  taskName,
  branchName,
  targetBranch,
  isLoading = false,
  error = null,
  onMerge,
  onCancel,
}: MergeDialogProps) {
  const [selectedMethod, setSelectedMethod] = useState<MergeMethod>("squash");

  // Catalog handlers register inside <MergeDialogBindings> only while
  // isOpen=true. Multiple MergeDialog wrappers can coexist (one per task
  // row, all but the active one with isOpen=false); a top-level useCommand
  // would otherwise overwrite each other on every re-render — only the
  // last-mounted dialog's binding would be live.
  useKeyboardScope("dialog.merge", isOpen);

  const handleSubmit = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      if (!isLoading) {
        onMerge(selectedMethod);
      }
    },
    [isLoading, onMerge, selectedMethod],
  );

  const method = ORBIT_METHODS.find((m) => m.value === selectedMethod) ?? ORBIT_METHODS[0];
  return (
    <DialogShell isOpen={isOpen} onClose={onCancel} maxWidth="max-w-[520px]">
      {isOpen && (
        <MergeDialogBindings onCancel={onCancel} onSubmit={handleSubmit} methodSelected={!!selectedMethod} />
      )}
      <DialogPanel onSubmit={handleSubmit}>
        <DialogHead title={<>Merge “{taskName}”</>} />
        <DialogBody>
          <Segmented
            value={selectedMethod}
            options={ORBIT_METHODS.map(({ value, label }) => ({ value, label }))}
            onChange={setSelectedMethod}
            ariaLabel="Merge method"
            block
          />
          <div className="oui-dlg-flow">
            <span className="oui-mono" title={branchName}>{branchName}</span>
            <span className="oui-dlg-arrow" aria-label="into">→</span>
            <span className="oui-mono" title={targetBranch}>{targetBranch}</span>
          </div>
          <p key={method.value} className="oui-dlg-note oui-dlg-flow-note">{method.note}</p>
          {error && <p className="oui-dlg-error" role="alert">{error}</p>}
        </DialogBody>
        <DialogFoot>
          <OrbitButton variant="ghost" onClick={onCancel} disabled={isLoading}>
            Cancel
          </OrbitButton>
          <OrbitButton type="submit" variant="primary" disabled={isLoading}>
            {isLoading ? (
              <>
                <Loader2 className="oui-spin" aria-hidden="true" />
                Merging…
              </>
            ) : (
              <>
                <GitMerge aria-hidden="true" />
                Merge
              </>
            )}
          </OrbitButton>
        </DialogFoot>
      </DialogPanel>
    </DialogShell>
  );
}

// Registers the git.merge.* catalog handlers only while the dialog is
// actually open. See top-of-component comment for the multi-mount rationale.
function MergeDialogBindings({
  onCancel,
  onSubmit,
  methodSelected,
}: {
  onCancel: () => void;
  onSubmit: () => void;
  methodSelected: boolean;
}) {
  // git.merge.submit gates on `methodSelected`. A merge method always has a
  // default, so this is effectively "the dialog is open" — kept for catalog
  // consistency with the other submit gates.
  useContextKey("methodSelected", methodSelected);
  useCommand("git.merge.cancel", onCancel, [onCancel]);
  useCommand("git.merge.submit", onSubmit, [onSubmit]);
  return null;
}
