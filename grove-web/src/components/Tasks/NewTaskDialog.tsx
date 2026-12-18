import { useState, useEffect, useRef, useCallback } from "react";
import { GitBranch, FileText, ChevronDown, Loader2, Check } from "lucide-react";
import { DialogShell } from "../ui/DialogShell";
import { useProject } from "../../context";
import { getBranches } from "../../api";
import { formatKeyDisplay, useCommand, useContextKey, useKeyboardScope } from "../../keyboard";
import { Button as OrbitButton } from "../../orbit/ui/Button";
import { DialogBody, DialogField, DialogFoot, DialogHead, DialogPanel } from "../../orbit/ui/Dialog";

interface NewTaskDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onCreate: (name: string, targetBranch: string, notes: string) => void | Promise<void>;
  isLoading?: boolean;
  externalError?: string | null;
}

export function NewTaskDialog({ isOpen, onClose, onCreate, isLoading, externalError }: NewTaskDialogProps) {
  const { selectedProject } = useProject();
  const isStudio = selectedProject?.projectType === "studio";
  const [taskName, setTaskName] = useState("");
  const [targetBranch, setTargetBranch] = useState(selectedProject?.currentBranch || "main");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [branches, setBranches] = useState<string[]>([]);
  const [showBranchDropdown, setShowBranchDropdown] = useState(false);
  const [isLoadingBranches, setIsLoadingBranches] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const [isDragging, setIsDragging] = useState(false);

  // Mirror the ACP Chat drop-handler pattern (TaskChat.tsx:5388-5403):
  // `dragover` fires continuously while the cursor hovers the target, so we
  // toggle `isDragging` from there. `dragenter` + counter is fragile across
  // browsers (some browsers strip `dataTransfer.items` on enter for security
  // reasons, so length is 0 and `isDragging` never flips true). Leave uses
  // the `currentTarget.contains(relatedTarget)` trick to ignore enters into
  // child nodes — otherwise hovering over the inner overlay would toggle.
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDragging(false);
    }
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);

    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      const file = files[0];
      const fileName = file.name.toLowerCase();
      if (
        fileName.endsWith(".md") ||
        fileName.endsWith(".markdown") ||
        fileName.endsWith(".txt") ||
        file.type === "text/markdown" ||
        file.type === "text/plain"
      ) {
        const reader = new FileReader();
        reader.onload = (event) => {
          const content = event.target?.result;
          if (typeof content !== "string") return;
          setNotes(content);
          // Auto-derive a task name from the document's first non-empty
          // line when the user hasn't typed one yet. Strips Markdown
          // heading markers from both ends (`# Title` and the rare
          // closing-`#` style `# Title #`) and surrounding whitespace.
          // We use a functional setState so we read the latest taskName
          // even though the FileReader callback closes over stale state.
          const firstMeaningful = content
            .split(/\r?\n/)
            .map((line) =>
              line
                .trim()
                .replace(/^#+\s*/, "")
                .replace(/\s*#+$/, "")
                .trim(),
            )
            .find((s) => s.length > 0);
          if (firstMeaningful) {
            setTaskName((prev) => (prev.trim() ? prev : firstMeaningful));
          }
        };
        reader.readAsText(file);
      }
    }
  }, []);


  // Load branches when dialog opens.
  // Form state (taskName / notes / error / dropdown / dragging) is reset by
  // the parent's `key={isOpen ? "open" : "closed"}` remount — useState
  // defaults take over, so no manual reset here. That also keeps the user's
  // in-progress input safe when `selectedProject` changes mid-dialog.
  useEffect(() => {
    if (!isOpen || !selectedProject || isStudio) return;
    /* eslint-disable react-hooks/set-state-in-effect --
     * setting branch and async-loading branch list on open. */
    setTargetBranch(selectedProject.currentBranch || "main");
    setIsLoadingBranches(true);
    getBranches(selectedProject.id, "local")
      .then((res) => {
        setBranches(res.branches.map((b) => b.name));
      })
      .catch(() => {
        setBranches([]);
      })
      .finally(() => {
        setIsLoadingBranches(false);
      });
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [isOpen, selectedProject, isStudio]);

  // Click outside to close dropdown
  const handleClickOutside = useCallback((e: MouseEvent) => {
    if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
      setShowBranchDropdown(false);
    }
  }, []);

  useEffect(() => {
    if (showBranchDropdown) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [showBranchDropdown, handleClickOutside]);

  const handleSubmit = async () => {
    if (!isStudio && !hasValidBranch) return;

    // Validate task name
    if (!taskName.trim()) {
      setError("Task name is required");
      return;
    }

    setError("");
    await onCreate(taskName.trim(), isStudio ? "" : targetBranch, notes.trim());
  };

  const handleClose = () => {
    setTaskName("");
    setTargetBranch(selectedProject?.currentBranch || "main");
    setNotes("");
    setError("");
    setShowBranchDropdown(false);
    setIsDragging(false);
    onClose();
  };

  // Detect empty repo (no commits → currentBranch is "unknown") — Studio always valid
  const hasValidBranch = isStudio || (!!selectedProject?.currentBranch && selectedProject.currentBranch !== "unknown");

  // Keyboard shortcuts: Escape to close (or close branch dropdown first), Cmd/Ctrl+Enter to submit.
  // The catalog binding for dialog.newTask.submit gates on `taskNameValid`. Original behavior
  // surfaced the "Task name is required" inline error on empty-name submit, so we publish the
  // context key as just "dialog is open" — handleSubmit itself does the validation + error.
  //
  // Catalog handlers register inside <NewTaskDialogBindings>, which only
  // mounts while isOpen=true. Multiple NewTaskDialog wrappers can be
  // mounted simultaneously (all but one with isOpen=false); a top-level
  // useCommand would otherwise overwrite each other on every re-render —
  // only the last-mounted dialog's binding would be live.
  useKeyboardScope("dialog.newTask", isOpen);
  useContextKey("taskNameValid", isOpen);

  const handleCancelOrCloseDropdown = () => {
    if (showBranchDropdown) {
      setShowBranchDropdown(false);
    } else {
      handleClose();
    }
  };

  const nameError = error || externalError || undefined;
  return (
    <DialogShell isOpen={isOpen} onClose={handleClose} maxWidth="max-w-[520px]">
      {isOpen && (
        <NewTaskDialogBindings onClose={handleCancelOrCloseDropdown} onSubmit={handleSubmit} />
      )}
      <DialogPanel>
        <DialogHead title="New task" />
        <DialogBody>
          <DialogField label="Task name" note={nameError ? <span className="oui-dlg-warn is-error">{nameError}</span> : undefined}>
            <input
              className={`oui-field${nameError ? " is-invalid" : ""}`}
              placeholder="fix/auth-bug or feature/new-feature"
              autoFocus
              value={taskName}
              onChange={(e) => {
                setTaskName(e.target.value);
                setError("");
              }}
            />
          </DialogField>
          <DialogField label="Notes" as="div">
            <div
              className={`oui-dlg-dropzone${isDragging ? " is-dragging" : ""}`}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
            >
              <textarea
                aria-label="Notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Describe the task, or drop a .md file"
                rows={4}
                className="oui-dlg-textarea"
              />
              {isDragging && (
                <div aria-hidden className="oui-dlg-dropzone-overlay">
                  <span><FileText aria-hidden="true" />Drop a Markdown file to fill notes</span>
                </div>
              )}
            </div>
          </DialogField>
          {!isStudio && (
            <DialogField label="Target branch" as="div">
              {hasValidBranch ? (
                <div ref={dropdownRef} className="oui-dlg-anchor">
                  <button
                    type="button"
                    aria-haspopup="listbox"
                    aria-expanded={showBranchDropdown}
                    onClick={() => setShowBranchDropdown(!showBranchDropdown)}
                    className={`oui-dlg-select${showBranchDropdown ? " is-open" : ""}`}
                  >
                    <GitBranch aria-hidden="true" />
                    <span className="oui-mono">{targetBranch}</span>
                    {isLoadingBranches ? <Loader2 className="oui-spin" aria-hidden="true" /> : <ChevronDown className="oui-chev" aria-hidden="true" />}
                  </button>
                  {showBranchDropdown && (
                    <div className="oui-pop oui-dlg-menu oui-scroll" role="listbox" aria-label="Target branch">
                      {isLoadingBranches ? (
                        <div className="oui-dlg-list-empty"><Loader2 className="oui-spin" aria-hidden="true" /> Loading branches...</div>
                      ) : branches.length > 0 ? (
                        branches.map((branch) => (
                          <button
                            key={branch}
                            type="button"
                            role="option"
                            aria-selected={branch === targetBranch}
                            onClick={() => {
                              setTargetBranch(branch);
                              setShowBranchDropdown(false);
                            }}
                            className="oui-dlg-menu-item"
                          >
                            <GitBranch aria-hidden="true" />
                            <span className="oui-mono">{branch}</span>
                            {branch === selectedProject?.currentBranch && <span className="oui-dlg-tag">current</span>}
                            {branch === targetBranch && <Check className="oui-dlg-check" aria-hidden="true" />}
                          </button>
                        ))
                      ) : (
                        <div className="oui-dlg-list-empty">No branches found</div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <p className="oui-dlg-error">This repository has no commits yet. Please create an initial commit before creating tasks.</p>
              )}
            </DialogField>
          )}
        </DialogBody>
        <DialogFoot>
          <OrbitButton variant="ghost" onClick={handleClose} disabled={isLoading}>Cancel</OrbitButton>
          <OrbitButton variant="primary" onClick={() => void handleSubmit()} disabled={isLoading || (!isStudio && !hasValidBranch)}>
            {isLoading ? "Creating…" : "Create task"}
            {!isLoading && <kbd>{formatKeyDisplay("Mod+Enter")}</kbd>}
          </OrbitButton>
        </DialogFoot>
      </DialogPanel>
    </DialogShell>
  );
}

// Registers the dialog.newTask.* catalog handlers only while the dialog is
// actually open. See top-of-component comment for the multi-mount rationale.
function NewTaskDialogBindings({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: () => Promise<void>;
}) {
  useCommand("dialog.newTask.close", onClose, [onClose]);
  useCommand(
    "dialog.newTask.submit",
    () => {
      void onSubmit();
    },
    [onSubmit],
  );
  return null;
}
