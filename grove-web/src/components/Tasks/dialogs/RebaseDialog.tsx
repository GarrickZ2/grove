import { useState, useMemo, useEffect, useCallback } from "react";
import { GitBranchPlus, Check } from "lucide-react";
import { DialogShell } from "../../ui/DialogShell";
import { useCommand, useContextKey, useKeyboardScope } from "../../../keyboard";
import { Button as OrbitButton } from "../../../orbit/ui/Button";
import { DialogBody, DialogFoot, DialogHead, DialogPanel } from "../../../orbit/ui/Dialog";
import { SearchField } from "../../../orbit/ui/SearchField";

interface RebaseDialogProps {
  isOpen: boolean;
  taskName?: string;
  currentTarget: string;
  availableBranches: string[];
  onClose: () => void;
  onRebase: (targetBranch: string) => void;
}

export function RebaseDialog({
  isOpen,
  taskName,
  currentTarget,
  availableBranches,
  onClose,
  onRebase,
}: RebaseDialogProps) {
  const [selectedBranch, setSelectedBranch] = useState(currentTarget);
  const [searchQuery, setSearchQuery] = useState("");

  const handleClose = useCallback(() => {
    setSelectedBranch(currentTarget);
    setSearchQuery("");
    onClose();
  }, [currentTarget, onClose]);

  // Catalog handlers register inside <RebaseDialogBindings> only while
  // isOpen=true. Multiple RebaseDialog wrappers can coexist (one per task
  // row, all but the active one with isOpen=false); a top-level useCommand
  // would otherwise overwrite each other on every re-render — only the
  // last-mounted dialog's binding would be live.
  useKeyboardScope("dialog.rebase", isOpen);

  // Reset state when dialog opens
  useEffect(() => {
    if (isOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedBranch(currentTarget);

      setSearchQuery("");
    }
  }, [isOpen, currentTarget]);

  // Filter branches by search query
  const filteredBranches = useMemo(() => {
    if (!searchQuery) return availableBranches;
    const query = searchQuery.toLowerCase();
    return availableBranches.filter((branch) =>
      branch.toLowerCase().includes(query)
    );
  }, [availableBranches, searchQuery]);

  const handleSubmit = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      if (selectedBranch && selectedBranch !== currentTarget) {
        onRebase(selectedBranch);
        onClose();
      }
    },
    [selectedBranch, currentTarget, onRebase, onClose],
  );

  const changed = selectedBranch !== currentTarget;
  return (
    <DialogShell isOpen={isOpen} onClose={handleClose}>
      {isOpen && (
        <RebaseDialogBindings onCancel={handleClose} onSubmit={handleSubmit} canSubmit={changed} />
      )}
      <DialogPanel onSubmit={handleSubmit}>
        <DialogHead
          title="Change target branch"
          description={taskName ? <p>{taskName} · currently targets <span className="oui-mono">{currentTarget}</span></p> : undefined}
        />
        <DialogBody>
          <SearchField value={searchQuery} onChange={setSearchQuery} label="Search branches" placeholder="Search branches…" />
          <div className="oui-dlg-list oui-scroll" role="listbox" aria-label="Target branch">
            {filteredBranches.length === 0 ? (
              <div className="oui-dlg-list-empty">No branches found</div>
            ) : (
              filteredBranches.map((branch) => {
                const isCurrent = branch === currentTarget;
                const isSelected = selectedBranch === branch;
                return (
                  <button
                    key={branch}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => setSelectedBranch(branch)}
                    disabled={isCurrent}
                    className={`oui-dlg-choice${isSelected && !isCurrent ? " is-selected" : ""}`}
                  >
                    <span className="oui-mono oui-truncate">{branch}</span>
                    {isCurrent && <span className="oui-dlg-tag">current</span>}
                    {isSelected && !isCurrent && <Check className="oui-dlg-check" aria-hidden="true" />}
                  </button>
                );
              })
            )}
          </div>
          {changed && (
            <div className="oui-dlg-flow">
              <span className="oui-mono">{currentTarget}</span>
              <span className="oui-dlg-arrow" aria-label="to">→</span>
              <span className="oui-mono">{selectedBranch}</span>
            </div>
          )}
        </DialogBody>
        <DialogFoot>
          <OrbitButton variant="ghost" onClick={handleClose}>Cancel</OrbitButton>
          <OrbitButton type="submit" variant="primary" disabled={!changed}>
            <GitBranchPlus aria-hidden="true" />
            Change target
          </OrbitButton>
        </DialogFoot>
      </DialogPanel>
    </DialogShell>
  );
}

// Registers the git.rebase.* catalog handlers only while the dialog is
// actually open. See top-of-component comment for the multi-mount rationale.
function RebaseDialogBindings({
  onCancel,
  onSubmit,
  canSubmit,
}: {
  onCancel: () => void;
  onSubmit: () => void;
  canSubmit: boolean;
}) {
  // git.rebase.submit gates on `targetSelected` — only meaningful when a
  // branch other than the current target is chosen (matches handleSubmit).
  useContextKey("targetSelected", canSubmit);
  useCommand("git.rebase.cancel", onCancel, [onCancel]);
  useCommand("git.rebase.submit", onSubmit, [onSubmit]);
  return null;
}
