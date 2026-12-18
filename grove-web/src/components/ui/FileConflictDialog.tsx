import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Button as OrbitButton } from "../../orbit/ui/Button";
import { DialogBody, DialogField, DialogFoot, DialogHead, DialogPanel, OrbitDialogLayer } from "../../orbit/ui/Dialog";

export interface FileConflictDialogProps {
  /** The filename that caused the conflict */
  fileName: string;
  /** Current value of the "Save as" input */
  newName: string;
  /** Set of filenames that already exist at the destination */
  existingNames: Set<string>;
  onNewNameChange: (v: string) => void;
  onCancel: () => void;
  /** Called when the user chooses to overwrite the existing file */
  onOverwrite: () => void;
  /** Called when the user chooses to save under a different name */
  onRename: () => void;
}

/**
 * Shared conflict dialog for file move / sync operations.
 *
 * - If the current input name matches an existing file  → button shows "Overwrite"
 * - If the current input name is new                   → button shows "Rename"
 */
export function FileConflictDialog({
  fileName,
  newName,
  existingNames,
  onNewNameChange,
  onCancel,
  onOverwrite,
  onRename,
}: FileConflictDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const id = setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => clearTimeout(id);
  }, []);

  const trimmed = newName.trim();
  const isOverwrite = trimmed !== "" && existingNames.has(trimmed);
  const canConfirm = trimmed !== "";

  const handleConfirm = () => {
    if (!canConfirm) return;
    if (isOverwrite) onOverwrite();
    else onRename();
  };

  return createPortal(
    <OrbitDialogLayer open onClose={onCancel} zIndex={9999} maxWidth="max-w-[380px]">
      <DialogPanel>
        <DialogHead
          title="File already exists"
          description={<p><span className="oui-mono">{fileName}</span> already exists at the destination. Choose what to do:</p>}
        />
        <DialogBody>
          <DialogField
            label="Save as"
            note={isOverwrite ? <span className="oui-dlg-warn">This will replace the existing file.</span> : undefined}
          >
            <input
              ref={inputRef}
              value={newName}
              onChange={(e) => onNewNameChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleConfirm();
                if (e.key === "Escape") onCancel();
              }}
              spellCheck={false}
              className="oui-field oui-mono"
            />
          </DialogField>
        </DialogBody>
        <DialogFoot>
          <OrbitButton variant="ghost" onClick={onCancel}>Cancel</OrbitButton>
          <OrbitButton
            variant="primary"
            onClick={handleConfirm}
            disabled={!canConfirm}
            className={isOverwrite ? "oui-btn-tone" : undefined}
            style={isOverwrite ? ({ "--oui-tone": "var(--o-warn)" } as React.CSSProperties) : undefined}
          >
            {isOverwrite ? "Overwrite" : "Rename"}
          </OrbitButton>
        </DialogFoot>
      </DialogPanel>
    </OrbitDialogLayer>,
    document.body,
  );
}

/**
 * State shape for tracking an in-progress file conflict resolution.
 */
export interface FileConflictState {
  /** Relative path of the file being moved/copied */
  fromPath: string;
  /** Target folder path (not including filename) */
  toFolderPath: string;
  /** Current "Save as" input value */
  newName: string;
  /** Set of filenames that already exist in the target folder */
  existingNames: Set<string>;
}
