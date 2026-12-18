import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { DialogShell } from "../ui/DialogShell";
import { formatKeyDisplay, useCommand, useContextKey, useKeyboardScope } from "../../keyboard";
import { Button as OrbitButton } from "../../orbit/ui/Button";
import { DialogBody, DialogFoot, DialogHead, DialogPanel } from "../../orbit/ui/Dialog";

interface CommitDialogProps {
  isOpen: boolean;
  isLoading?: boolean;
  error?: string | null;
  onCommit: (message: string) => void;
  onCancel: () => void;
}

export function CommitDialog({
  isOpen,
  isLoading = false,
  error = null,
  onCommit,
  onCancel,
}: CommitDialogProps) {
  const [message, setMessage] = useState("");

  // Reset message when dialog opens
  useEffect(() => {
    if (isOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMessage("");
    }
  }, [isOpen]);

  // Catalog handlers register inside <CommitDialogBindings> only while
  // isOpen=true. Multiple CommitDialog wrappers can coexist (TaskOperation
  // dialogs mount several at once, all but one with isOpen=false); a
  // top-level useCommand would otherwise overwrite each other on every
  // re-render — only the last-mounted dialog's binding would be live.
  useKeyboardScope("dialog.commit", isOpen);

  const handleSubmit = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      if (message.trim() && !isLoading) {
        onCommit(message.trim());
      }
    },
    [message, isLoading, onCommit],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Cmd/Ctrl + Enter to submit
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      handleSubmit(e);
    }
  };

  return (
    <DialogShell isOpen={isOpen} onClose={onCancel} maxWidth="max-w-[520px]">
      {isOpen && (
        <CommitDialogBindings onCancel={onCancel} onSubmit={handleSubmit} messageNotEmpty={message.trim().length > 0} />
      )}
      <DialogPanel onSubmit={handleSubmit}>
        <DialogHead title="Commit changes" />
        <DialogBody>
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={handleKeyDown}
            aria-label="Commit message"
            placeholder="Describe your changes…"
            rows={4}
            autoFocus
            className="oui-dlg-textarea"
          />
          {error && <p className="oui-dlg-error" role="alert">{error}</p>}
        </DialogBody>
        <DialogFoot>
          <OrbitButton variant="ghost" onClick={onCancel} disabled={isLoading}>
            Cancel
          </OrbitButton>
          <OrbitButton type="submit" variant="primary" disabled={!message.trim() || isLoading}>
            {isLoading ? (
              <>
                <Loader2 className="oui-spin" aria-hidden="true" />
                Committing…
              </>
            ) : (
              <>
                Commit
                <kbd>{formatKeyDisplay("Mod+Enter")}</kbd>
              </>
            )}
          </OrbitButton>
        </DialogFoot>
      </DialogPanel>
    </DialogShell>
  );
}

// Registers the git.commit.* catalog handlers only while the dialog is
// actually open. See top-of-component comment for the multi-mount rationale.
function CommitDialogBindings({
  onCancel,
  onSubmit,
  messageNotEmpty,
}: {
  onCancel: () => void;
  onSubmit: () => void;
  messageNotEmpty: boolean;
}) {
  // git.commit.submit gates on a non-empty commit message.
  useContextKey("commitMessageNotEmpty", messageNotEmpty);
  useCommand("git.commit.cancel", onCancel, [onCancel]);
  useCommand("git.commit.submit", onSubmit, [onSubmit]);
  return null;
}
