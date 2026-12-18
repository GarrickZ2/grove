import { useState } from "react";
import { DialogShell } from "../../ui/DialogShell";
import { Button as OrbitButton } from "../../../orbit/ui/Button";
import { DialogBody, DialogField, DialogFoot, DialogHead, DialogPanel } from "../../../orbit/ui/Dialog";

interface RenameTaskDialogProps {
  isOpen: boolean;
  taskName: string;
  onClose: () => void;
  onRename: (newName: string) => void;
}

export function RenameTaskDialog({
  isOpen,
  taskName,
  onClose,
  onRename,
}: RenameTaskDialogProps) {
  const [newName, setNewName] = useState(taskName);

  const handleRename = () => {
    if (newName.trim() && newName !== taskName) {
      onRename(newName.trim());
    }
  };

  const handleClose = () => {
    setNewName(taskName);
    onClose();
  };

  return (
    <DialogShell isOpen={isOpen} onClose={handleClose}>
      <DialogPanel>
        <DialogHead title="Rename task" />
        <DialogBody>
          <DialogField label="Current name" as="div">
            <div className="oui-dlg-static oui-truncate">{taskName}</div>
          </DialogField>
          <DialogField label="New name">
            <input
              className="oui-field"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Enter new task name"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  handleRename();
                }
              }}
            />
          </DialogField>
        </DialogBody>
        <DialogFoot>
          <OrbitButton variant="ghost" onClick={handleClose}>Cancel</OrbitButton>
          <OrbitButton variant="primary" onClick={handleRename} disabled={!newName.trim() || newName === taskName}>
            Rename
          </OrbitButton>
        </DialogFoot>
      </DialogPanel>
    </DialogShell>
  );
}
