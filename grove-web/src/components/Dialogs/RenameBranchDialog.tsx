import { useState } from "react";
import { DialogShell } from "../ui/DialogShell";
import { useCommand, useKeyboardScope } from "../../keyboard";
import { Button as OrbitButton } from "../../orbit/ui/Button";
import { DialogBody, DialogField, DialogFoot, DialogHead, DialogPanel } from "../../orbit/ui/Dialog";

interface RenameBranchDialogProps {
  isOpen: boolean;
  branchName: string;
  onClose: () => void;
  onRename: (oldName: string, newName: string) => void;
}

export function RenameBranchDialog({
  isOpen,
  branchName,
  onClose,
  onRename,
}: RenameBranchDialogProps) {
  // Derive: when branchName prop changes, reset newName. Uses the
  // "store previous value" pattern instead of a useEffect+setState.
  const [newName, setNewName] = useState(branchName);
  const [prevBranchName, setPrevBranchName] = useState(branchName);
  if (branchName !== prevBranchName) {
    setPrevBranchName(branchName);
    setNewName(branchName);
  }

  const handleRename = () => {
    if (newName.trim() && newName !== branchName) {
      onRename(branchName, newName.trim());
    }
  };

  const handleClose = () => {
    setNewName(branchName);
    onClose();
  };

  // Escape closes; Enter renames when the new name is non-empty and changed.
  // Catalog scope: dialog.renameBranch.
  //
  // Catalog handlers register inside <RenameBranchDialogBindings> only while
  // isOpen=true. Multiple RenameBranchDialog wrappers can coexist (one per
  // task row, all isOpen=false at rest); a top-level useCommand would
  // otherwise overwrite each other on every re-render — only the last-
  // mounted dialog's binding would be live.
  useKeyboardScope("dialog.renameBranch", isOpen);

  return (
    <DialogShell isOpen={isOpen} onClose={handleClose}>
      {isOpen && (
        <RenameBranchDialogBindings
          onClose={handleClose}
          onSubmit={handleRename}
          newName={newName}
          branchName={branchName}
        />
      )}
      <DialogPanel>
        <DialogHead title="Rename branch" />
        <DialogBody>
          <DialogField label="Current name" as="div">
            <div className="oui-dlg-static oui-mono oui-truncate">{branchName}</div>
          </DialogField>
          <DialogField label="New name">
            <input
              className="oui-field oui-mono"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Enter new branch name"
              spellCheck={false}
              autoFocus
            />
          </DialogField>
        </DialogBody>
        <DialogFoot>
          <OrbitButton variant="ghost" onClick={handleClose}>
            Cancel
          </OrbitButton>
          <OrbitButton
            variant="primary"
            onClick={handleRename}
            disabled={!newName.trim() || newName === branchName}
          >
            Rename
          </OrbitButton>
        </DialogFoot>
      </DialogPanel>
    </DialogShell>
  );
}

// Registers the dialog.renameBranch.* catalog handlers only while the dialog
// is actually open. See top-of-component comment for the multi-mount rationale.
function RenameBranchDialogBindings({
  onClose,
  onSubmit,
  newName,
  branchName,
}: {
  onClose: () => void;
  onSubmit: () => void;
  newName: string;
  branchName: string;
}) {
  useCommand("dialog.renameBranch.close", onClose, [onClose]);
  useCommand(
    "dialog.renameBranch.submit",
    onSubmit,
    { enabled: () => newName.trim().length > 0 && newName !== branchName },
    [onSubmit, newName, branchName],
  );
  return null;
}
