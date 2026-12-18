import { X } from "lucide-react";
import type { Automation, AutomationUpsert } from "../../../api/automations";
import type { Buddy } from "../../../api/buddies";
import { DialogShell } from "../../ui/DialogShell";
import { AutomationEditor } from "../../../orbit/automation/AutomationEditor";
import { Button } from "../../../orbit/ui/Button";
import { DialogHead } from "../../../orbit/ui/Dialog";

/** New / edit routine, built on the Automation page's editor. */
export function RoutineDialog({ buddy, initial, onClose, onSubmit }: {
  buddy: Buddy;
  initial: Automation | null;
  onClose: () => void;
  onSubmit: (input: AutomationUpsert) => Promise<void>;
}) {
  return (
    <DialogShell isOpen onClose={onClose} maxWidth="max-w-2xl">
      <div className="oui-dlg oui-dlg-tall oau-routine-dlg">
        <DialogHead
          title={initial ? "Edit routine" : "New routine"}
          aside={<Button variant="ghost" iconOnly size="sm" onClick={onClose} aria-label="Close routine"><X /></Button>}
        />
        <AutomationEditor
          projectId={buddy.project_hash}
          initial={initial}
          buddy={buddy}
          autoFocus={!initial}
          onSubmit={async (input) => { await onSubmit(input); onClose(); }}
          footer={({ submit, submitting }) => (
            <>
              <span className="oau-foot-line" />
              <Button variant="ghost" size="sm" onClick={onClose} disabled={submitting}>Cancel</Button>
              <Button variant="primary" size="sm" onClick={() => void submit()} disabled={submitting}>
                {submitting ? "Saving…" : initial ? "Save" : "Create"}<kbd>⌘↵</kbd>
              </Button>
            </>
          )}
        />
      </div>
    </DialogShell>
  );
}
