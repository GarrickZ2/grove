import { X } from "lucide-react";
import type { Automation, AutomationUpsert } from "../../../api/automations";
import type { Buddy } from "../../../api/buddies";
import { AutomationDialog } from "../../Automation/AutomationDialog";
import { DialogShell } from "../../ui/DialogShell";
import { AutomationEditor } from "../../../orbit/automation/AutomationEditor";
import { Button } from "../../../orbit/ui/Button";
import { DialogHead } from "../../../orbit/ui/Dialog";
import { useOrbitInterface } from "../../../orbit/ui/interfaceContext";

/** New / edit routine. Orbit uses the Automation page's editor; Workbench keeps its dialog. */
export function RoutineDialog({ buddy, initial, onClose, onSubmit }: {
  buddy: Buddy;
  initial: Automation | null;
  onClose: () => void;
  onSubmit: (input: AutomationUpsert) => Promise<void>;
}) {
  const orbit = useOrbitInterface();
  if (!orbit) {
    return <AutomationDialog isOpen buddy={buddy} projectId={buddy.project_hash} initial={initial} onClose={onClose} onSubmit={onSubmit} />;
  }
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
