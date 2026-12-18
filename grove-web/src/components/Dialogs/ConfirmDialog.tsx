import { AlertTriangle, Info } from "lucide-react";
import { DialogShell } from "../ui/DialogShell";
import { useCommand, useKeyboardScope } from "../../keyboard";
import { Button as OrbitButton } from "../../orbit/ui/Button";
import { DialogBody, DialogFoot, DialogHead, DialogPanel, HoldButton } from "../../orbit/ui/Dialog";

/** Confirm labels that destroy something; Orbit asks for a press-and-hold on these. */
const DESTRUCTIVE_LABEL = /^(delet|remov|uninstall|reset|clean|discard|eras|wipe|purg|drop|destroy|force)/i;

function holdLabel(label: string): string {
  return `Hold to ${label.charAt(0).toLowerCase()}${label.slice(1)}`;
}

interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
  actionsDisabled?: boolean;
  compactActions?: boolean;
  variant?: "danger" | "warning" | "info";
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  isOpen,
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  secondaryActionLabel,
  onSecondaryAction,
  actionsDisabled = false,
  compactActions = false,
  variant = "danger",
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  // Escape to cancel, Cmd/Ctrl+Enter to confirm (catalog: dialog.confirm).
  // Register the handlers in a child component that only mounts while
  // isOpen=true. Multiple ConfirmDialog wrappers (TaskOperationDialogs
  // renders ~6 at once, each with isOpen=false) would otherwise all
  // register the same handler and noisily overwrite each other on every
  // re-render — only the last-mounted one would actually be live.
  useKeyboardScope("dialog.confirm", isOpen);

  const size = compactActions ? "sm" : "md";
  // In-progress labels ("Deleting…") arrive with actions disabled; they
  // keep the hold button so the footer doesn't jump.
  const hold = variant === "danger" && DESTRUCTIVE_LABEL.test(confirmLabel);
  const stringMessage = typeof message === "string";
  const cancel = (
    <OrbitButton variant="ghost" size={size} onClick={onCancel} disabled={actionsDisabled}>
      {cancelLabel}
    </OrbitButton>
  );
  // Two ways forward sit together, with Cancel set apart from both.
  const secondary = Boolean(secondaryActionLabel && onSecondaryAction);
  return (
    <DialogShell isOpen={isOpen} onClose={onCancel} maxWidth={secondary ? "max-w-[500px]" : "max-w-[420px]"}>
      {isOpen && (
        <ConfirmDialogBindings onConfirm={onConfirm} onCancel={onCancel} />
      )}
      <DialogPanel>
        <DialogHead
          icon={variant === "info" ? Info : AlertTriangle}
          tone={variant}
          title={title}
          description={stringMessage ? <p className="oui-dlg-message">{message}</p> : undefined}
        />
        {!stringMessage && (
          <DialogBody>
            <div className="oui-dlg-message is-node">{message}</div>
          </DialogBody>
        )}
        <DialogFoot
          lead={secondary ? cancel : undefined}
        >
          {secondary ? (
            <OrbitButton variant="secondary" size={size} onClick={onSecondaryAction} disabled={actionsDisabled}>
              {secondaryActionLabel}
            </OrbitButton>
          ) : cancel}
          {hold ? (
            <HoldButton onConfirm={onConfirm} disabled={actionsDisabled} size={size}>
              {actionsDisabled ? confirmLabel : holdLabel(confirmLabel)}
            </HoldButton>
          ) : (
            <OrbitButton
              variant="primary"
              size={size}
              onClick={onConfirm}
              disabled={actionsDisabled}
              className={variant === "danger" ? "oui-btn-tone" : undefined}
              style={variant === "danger" ? ({ "--oui-tone": "var(--o-error)" } as React.CSSProperties) : undefined}
            >
              {confirmLabel}
            </OrbitButton>
          )}
        </DialogFoot>
      </DialogPanel>
    </DialogShell>
  );
}

// Wires the catalog handlers only while the dialog is actually open.
// If we declared these at the outer level, every ConfirmDialog wrapper
// (TaskOperationDialogs renders ~6 simultaneously, all isOpen=false)
// would register identical handlers and noisily overwrite each other —
// only the last-mounted dialog's binding would be live.
function ConfirmDialogBindings({
  onConfirm,
  onCancel,
}: {
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useCommand("dialog.confirm.cancel", onCancel, [onCancel]);
  useCommand("dialog.confirm.submit", onConfirm, [onConfirm]);
  return null;
}
