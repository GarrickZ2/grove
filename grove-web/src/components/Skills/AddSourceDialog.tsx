import { useState } from "react";
import { FolderOpen } from "lucide-react";
import { DialogShell } from "../ui";
import { useIsMobile } from "../../hooks";
import { useBrowseFolder } from "../Projects/useBrowseFolder";
import { addSource, updateSource } from "../../api";
import type { SkillSource } from "../../api";
import { useCommand, useKeyboardScope } from "../../keyboard";
import { extractNameFromUrl, parseGitInput } from "../../utils/gitUrl";
import { Button as OrbitButton } from "../../orbit/ui/Button";
import { DialogBody, DialogField, DialogFoot, DialogHead, DialogPanel } from "../../orbit/ui/Dialog";
import { Segmented } from "../../orbit/ui/Segmented";

interface AddSourceDialogProps {
  isOpen: boolean;
  editingSource: SkillSource | null;
  onClose: () => void;
  onSaved: (name: string) => void;
  initialSourceType?: "git" | "local";
}

export function AddSourceDialog({ isOpen, editingSource, onClose, onSaved, initialSourceType = "git" }: AddSourceDialogProps) {
  const [name, setName] = useState("");
  const [sourceType, setSourceType] = useState<"git" | "local">("git");
  const [url, setUrl] = useState("");
  const [subpath, setSubpath] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isBrowsing, setIsBrowsing] = useState(false);
  const { browseFolder, folderPicker } = useBrowseFolder("Select Skill Source Folder");
  const [isNameAutoFilled, setIsNameAutoFilled] = useState(false);
  const { isMobile } = useIsMobile();

  const isEditing = editingSource !== null;

  // Sync form fields to (editingSource, isOpen) without setState-in-effect:
  // detect prop changes during render and reset state synchronously.
  const [prevSync, setPrevSync] = useState<{ source: SkillSource | null; open: boolean }>({ source: editingSource, open: isOpen });
  if (prevSync.source !== editingSource || prevSync.open !== isOpen) {
    setPrevSync({ source: editingSource, open: isOpen });
    if (editingSource) {
      setName(editingSource.name);
      setSourceType(editingSource.source_type);
      setUrl(editingSource.url);
      setSubpath(editingSource.subpath || "");
      setIsNameAutoFilled(false);
    } else {
      setName("");
      setSourceType(initialSourceType);
      setUrl("");
      setSubpath("");
      setIsNameAutoFilled(false);
    }
    setError(null);
  }

  // Auto-fill name from URL when name is empty or was auto-filled. Moved
  // from useEffect into the URL onChange handler to avoid setState-in-effect
  // — observable behavior is unchanged: extract & set only when not editing
  // and the name is either empty or was auto-filled previously.
  const handleUrlChange = (value: string) => {
    setUrl(value);
    if (isEditing) return;
    if (!value.trim()) return;
    if (name && !isNameAutoFilled) return;
    const extracted = extractNameFromUrl(value);
    if (extracted) {
      setName(extracted);
      setIsNameAutoFilled(true);
    }
  };

  // Normalize on blur (git mode only) so the canonical form lands in the
  // field after the user finishes pasting/typing. Idempotent — safe to re-run.
  const handleUrlBlur = () => {
    if (sourceType !== "git") return;
    if (isEditing) return;
    if (!url.trim()) return;
    const parsed = parseGitInput(url);
    if (parsed.url && parsed.url !== url) {
      setUrl(parsed.url);
      if (!name || isNameAutoFilled) {
        const extracted = extractNameFromUrl(parsed.url);
        if (extracted) {
          setName(extracted);
          setIsNameAutoFilled(true);
        }
      }
    }
    if (parsed.subpath && !subpath.trim()) {
      setSubpath(parsed.subpath);
    }
  };

  // Catalog handlers register inside <AddSourceDialogBindings> only while
  // isOpen=true. Multiple AddSourceDialog wrappers can coexist (the Skills
  // page renders one per source row, all isOpen=false at rest); a top-level
  // useCommand would otherwise overwrite each other on every re-render —
  // only the last-mounted dialog's binding would be live.
  useKeyboardScope("dialog.addSource", isOpen);

  const handleBrowse = async () => {
    setIsBrowsing(true);
    try {
      const path = await browseFolder();
      if (path) handleUrlChange(path);
    } catch {
      // ignore — picker dismissed or unavailable
    }
    setIsBrowsing(false);
  };

  const handleSubmit = async () => {
    if (!name.trim()) { setError("Name is required"); return; }
    if (!url.trim()) { setError(sourceType === "git" ? "Repository URL is required" : "Path is required"); return; }

    setIsSaving(true);
    setError(null);
    let finalUrl = url.trim();
    let finalSubpath = subpath.trim();
    if (sourceType === "git" && !isEditing) {
      const parsed = parseGitInput(finalUrl);
      if (parsed.url) finalUrl = parsed.url;
      if (parsed.subpath && !finalSubpath) finalSubpath = parsed.subpath;
    }
    const req = {
      name: name.trim(),
      source_type: sourceType,
      url: finalUrl,
      subpath: finalSubpath ? finalSubpath : undefined,
    };
    let saveErr: unknown = null;
    try {
      if (isEditing) {
        await updateSource(editingSource!.name, req);
      } else {
        await addSource(req);
      }
    } catch (err) {
      saveErr = err;
    }
    if (saveErr !== null) {
      setError(saveErr instanceof Error ? saveErr.message : "Failed to save source");
    } else {
      onSaved(req.name);
    }
    setIsSaving(false);
  };

  return (
    <>
      <DialogShell isOpen={isOpen} onClose={onClose} maxWidth="max-w-lg">
        {isOpen && (
          <AddSourceDialogBindings onClose={onClose} onSubmit={handleSubmit} />
        )}
        <DialogPanel>
          <DialogHead title={isEditing ? "Edit source" : "Add source"} />
          <DialogBody>
            <DialogField label="Type" as="div">
              <Segmented
                value={sourceType}
                options={[{ value: "git", label: "Git" }, { value: "local", label: "Local" }]}
                onChange={setSourceType}
                ariaLabel="Source type"
                block
              />
            </DialogField>
            <DialogField label={sourceType === "git" ? "Repository URL" : "Local path"} as="div">
              <span className="oui-dlg-inline">
                <input
                  type="text"
                  aria-label={sourceType === "git" ? "Repository URL" : "Local path"}
                  autoFocus={!isEditing}
                  value={url}
                  onChange={(e) => handleUrlChange(e.target.value)}
                  onBlur={handleUrlBlur}
                  placeholder={sourceType === "git" ? "URL · owner/repo · npx skills add ..." : "/home/user/extensions"}
                  spellCheck={false}
                  className="oui-field oui-mono"
                />
                {sourceType === "local" && !isMobile && (
                  <OrbitButton variant="secondary" iconOnly onClick={() => void handleBrowse()} disabled={isBrowsing} aria-label="Browse" title="Browse">
                    <FolderOpen />
                  </OrbitButton>
                )}
              </span>
            </DialogField>
            <DialogField label="Name">
              <input
                type="text"
                value={name}
                onChange={(e) => { setName(e.target.value); setIsNameAutoFilled(false); }}
                placeholder={sourceType === "git" ? "Auto-filled from URL" : "Auto-filled from path"}
                disabled={isEditing}
                className="oui-field"
              />
            </DialogField>
            <DialogField
              label={<>Subpath <span className="oui-dlg-optional">(optional)</span></>}
              note="Only scan extensions from this subdirectory within the repository."
            >
              <input
                type="text"
                value={subpath}
                onChange={(e) => setSubpath(e.target.value)}
                placeholder="e.g., skills/coding"
                spellCheck={false}
                className="oui-field oui-mono"
              />
            </DialogField>
            {error && <p className="oui-dlg-error" role="alert">{error}</p>}
          </DialogBody>
          <DialogFoot>
            <OrbitButton variant="ghost" onClick={onClose}>Cancel</OrbitButton>
            <OrbitButton variant="primary" onClick={() => void handleSubmit()} disabled={isSaving}>
              {isSaving ? "Saving…" : isEditing ? "Save" : "Add source"}
            </OrbitButton>
          </DialogFoot>
        </DialogPanel>
      </DialogShell>
      {folderPicker}
    </>
  );
}

// Registers the dialog.addSource.* catalog handlers only while the dialog
// is actually open. See top-of-component comment for the multi-mount rationale.
function AddSourceDialogBindings({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: () => Promise<void>;
}) {
  useCommand("dialog.addSource.close", onClose, [onClose]);
  useCommand(
    "dialog.addSource.submit",
    () => {
      void onSubmit();
    },
    [onSubmit],
  );
  return null;
}
