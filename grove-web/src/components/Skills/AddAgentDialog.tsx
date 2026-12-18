import { useState } from "react";
import { DialogShell } from "../ui/DialogShell";
import { addAgent, updateAgent } from "../../api";
import type { AgentDef } from "../../api";
import { useCommand, useKeyboardScope } from "../../keyboard";
import { Button as OrbitButton } from "../../orbit/ui/Button";
import { DialogBody, DialogField, DialogFoot, DialogHead, DialogPanel } from "../../orbit/ui/Dialog";

interface AddAgentDialogProps {
  isOpen: boolean;
  editingAgent: AgentDef | null;
  onClose: () => void;
  onSaved: () => void;
}

export function AddAgentDialog({ isOpen, editingAgent, onClose, onSaved }: AddAgentDialogProps) {
  const [displayName, setDisplayName] = useState("");
  const [globalDir, setGlobalDir] = useState("");
  const [projectDir, setProjectDir] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isEditing = editingAgent !== null;

  // Sync form fields to (editingAgent, isOpen) using the "previous prop"
  // pattern: detect changes during render and reset state synchronously
  // without spawning extra render passes from a setState-in-effect.
  const [prevSync, setPrevSync] = useState<{ agent: AgentDef | null; open: boolean }>({ agent: editingAgent, open: isOpen });
  if (prevSync.agent !== editingAgent || prevSync.open !== isOpen) {
    setPrevSync({ agent: editingAgent, open: isOpen });
    if (editingAgent) {
      setDisplayName(editingAgent.display_name);
      setGlobalDir(editingAgent.global_skills_dir);
      setProjectDir(editingAgent.project_skills_dir);
    } else {
      setDisplayName("");
      setGlobalDir("");
      setProjectDir("");
    }
    setError(null);
  }

  // Catalog handlers register inside <AddAgentDialogBindings> only while
  // isOpen=true. Multiple AddAgentDialog wrappers can coexist (Skills page
  // can render one per agent row, all isOpen=false at rest); a top-level
  // useCommand would otherwise overwrite each other on every re-render —
  // only the last-mounted dialog's binding would be live.
  useKeyboardScope("dialog.addAgent", isOpen);

  // Auto-generate directory paths from name when the user first types into
  // the (still empty) name field. Wired into onChange instead of useEffect to
  // satisfy react-hooks/set-state-in-effect — same observable behavior:
  // populates the dirs only when both are empty (i.e. user hasn't typed
  // anything custom there yet) and we aren't editing an existing agent.
  const handleDisplayNameChange = (value: string) => {
    setDisplayName(value);
    if (!isEditing && value && !globalDir && !projectDir) {
      const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
      if (slug) {
        setGlobalDir(`~/.${slug}/skills`);
        setProjectDir(`.${slug}/skills`);
      }
    }
  };

  const handleSubmit = async () => {
    if (!displayName.trim()) { setError("Name is required"); return; }
    if (!globalDir.trim()) { setError("Global skills directory is required"); return; }
    if (!projectDir.trim()) { setError("Project skills directory is required"); return; }

    setIsSaving(true);
    setError(null);
    try {
      const req = {
        display_name: displayName.trim(),
        global_skills_dir: globalDir.trim(),
        project_skills_dir: projectDir.trim(),
      };
      if (isEditing) {
        await updateAgent(editingAgent!.id, req);
      } else {
        await addAgent(req);
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save agent");
    }
    setIsSaving(false);
  };

  return (
    <DialogShell isOpen={isOpen} onClose={onClose} maxWidth="max-w-lg">
      {isOpen && (
        <AddAgentDialogBindings onClose={onClose} onSubmit={handleSubmit} />
      )}
      <DialogPanel>
        <DialogHead title={isEditing ? "Edit agent" : "Add custom agent"} />
        <DialogBody>
          <DialogField label="Name">
            <input
              type="text"
              value={displayName}
              onChange={(e) => handleDisplayNameChange(e.target.value)}
              placeholder="e.g., My Agent"
              className="oui-field"
            />
          </DialogField>
          <DialogField label="Global skills directory" note="Where skills are installed globally for this agent.">
            <input
              type="text"
              value={globalDir}
              onChange={(e) => setGlobalDir(e.target.value)}
              placeholder="~/.my-agent/skills"
              spellCheck={false}
              className="oui-field oui-mono"
            />
          </DialogField>
          <DialogField label="Project skills directory" note="Relative path from project root for project-scoped skills.">
            <input
              type="text"
              value={projectDir}
              onChange={(e) => setProjectDir(e.target.value)}
              placeholder=".my-agent/skills"
              spellCheck={false}
              className="oui-field oui-mono"
            />
          </DialogField>
          {error && <p className="oui-dlg-error" role="alert">{error}</p>}
        </DialogBody>
        <DialogFoot>
          <OrbitButton variant="ghost" onClick={onClose}>Cancel</OrbitButton>
          <OrbitButton variant="primary" onClick={() => void handleSubmit()} disabled={isSaving}>
            {isSaving ? "Saving…" : isEditing ? "Save" : "Add agent"}
          </OrbitButton>
        </DialogFoot>
      </DialogPanel>
    </DialogShell>
  );
}

// Registers the dialog.addAgent.* catalog handlers only while the dialog is
// actually open. See top-of-component comment for the multi-mount rationale.
function AddAgentDialogBindings({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: () => Promise<void>;
}) {
  useCommand("dialog.addAgent.close", onClose, [onClose]);
  useCommand(
    "dialog.addAgent.submit",
    () => {
      void onSubmit();
    },
    [onSubmit],
  );
  return null;
}
