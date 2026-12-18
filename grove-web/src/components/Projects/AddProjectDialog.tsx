import { useState, useRef, useEffect } from "react";
import { motion } from "framer-motion";
import { Plus, FolderOpen, Sparkles, Code2, Globe } from "lucide-react";
import { DialogShell } from "../ui/DialogShell";
import { useBrowseFolder } from "./useBrowseFolder";
import { useIsMobile } from "../../hooks";
import { filesystemBasename, isAbsoluteFilesystemPath, joinFilesystemPath } from "../../utils/filesystemPath";
import { useCommand, useKeyboardScope } from "../../keyboard";
import { Button as OrbitButton } from "../../orbit/ui/Button";
import { DialogBody, DialogField, DialogFoot, DialogHead, DialogPanel } from "../../orbit/ui/Dialog";
import { Segmented } from "../../orbit/ui/Segmented";
import { Toggle } from "../../orbit/ui/Toggle";

type ProjectMode = "coding" | "studio";
export type CodingTab = "existing" | "new" | "git";

// Smart-parse a user-pasted string into a canonical git URL.
// Handles standard https URLs, SSH URLs, bare owner/repo shortcuts, and
// web UI URLs from GitHub/GitLab (tree, blob, pulls, merge_requests, etc.).
// Mirrors the logic in Skills/AddSourceDialog.tsx.
function parseGitInput(raw: string): { url: string; name?: string } {
  const input = raw.trim();
  if (!input) return { url: "" };
  if (input.length > 2000) return { url: "" };

  // HTTP/HTTPS URLs
  if (/^https?:\/\//i.test(input)) {
    try {
      const urlObj = new URL(input);
      let pathname = urlObj.pathname;

      // Look for web UI markers to split the repo URL from the rest of the path.
      // Matches: tree, blob, pulls, pull, issues, merge_requests, actions, etc.
      const markerMatch = pathname.match(
        /\/(?:-\/)?(?:tree|blob|pulls|pull|issues|issue|merge_requests|actions|projects|wiki|releases|tags|commits|commit|branches|milestones|settings)(?:\/|$)/i
      );

      if (markerMatch && markerMatch.index !== undefined && markerMatch.index > 0) {
        pathname = pathname.slice(0, markerMatch.index);
      }

      // Clean up trailing slash and any trailing .git (handling duplicate .git too)
      const cleanPathname = pathname.replace(/\/+$/, "").replace(/(?:\.git)+$/i, "");

      if (cleanPathname && cleanPathname !== "/") {
        urlObj.pathname = cleanPathname + ".git";
      } else {
        urlObj.pathname = cleanPathname;
      }

      // Clear out query parameters and hashes
      urlObj.search = "";
      urlObj.hash = "";

      // Derive repo name from the cleaned pathname
      const segments = cleanPathname.split("/").filter(Boolean);
      const name = segments.length > 0 ? segments[segments.length - 1] : undefined;

      return { url: urlObj.toString(), name };
    } catch {
      // Fallback if URL parsing fails
    }
  }

  // SSH form — leave as-is (already canonical, but clean up duplicate .git)
  if (/^git@[^:]+:[^/]+\/.+/.test(input)) {
    const cleanedSsh = input.replace(/\/+$/, "").replace(/(?:\.git)+$/i, "");
    const segments = cleanedSsh.split(/[/:]/).filter(Boolean);
    const name = segments.length > 0 ? segments[segments.length - 1].replace(/\.git$/, "") : undefined;
    return { url: `${cleanedSsh}.git`, name };
  }

  // Bare owner/repo shortcut
  const shortMatch = input.match(/^([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9][\w.-]*?)(?:\.git)?$/);
  if (shortMatch) {
    return {
      url: `https://github.com/${shortMatch[1]}/${shortMatch[2]}.git`,
      name: shortMatch[2],
    };
  }

  return { url: input };
}

interface AddProjectDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onAdd: (path: string, name?: string) => void | Promise<void>;
  onCreateNew: (parentDir: string, name: string, initGit: boolean, projectType?: string) => void | Promise<void>;
  onClone: (url: string, name?: string) => void | Promise<void>;
  isLoading?: boolean;
  externalError?: string | null;
  initialMode?: ProjectMode;
  /** Coding tab to open on; defaults to adding an existing folder. */
  initialCodingTab?: CodingTab;
}

export function AddProjectDialog({
  isOpen,
  onClose,
  onAdd,
  onCreateNew,
  onClone,
  isLoading,
  externalError,
  initialMode = "coding",
  initialCodingTab = "existing",
}: AddProjectDialogProps) {
  const [mode, setMode] = useState<ProjectMode>(initialMode);
  const [codingTab, setCodingTab] = useState<CodingTab>("existing");

  // Existing-tab state. `existingNameTouched` flips to true once the user
  // edits the name field; until then, we keep auto-syncing it from the path.
  const [path, setPath] = useState("");
  const [existingName, setExistingName] = useState("");
  const [existingNameTouched, setExistingNameTouched] = useState(false);

  // New-tab state
  const [parentDir, setParentDir] = useState("");
  const [name, setName] = useState("");
  const [initGit, setInitGit] = useState(true);

  // Studio-tab state
  const [studioName, setStudioName] = useState("");

  // Git clone tab state. Same touched-pattern as existing tab.
  const [gitUrl, setGitUrl] = useState("");
  const [gitName, setGitName] = useState("");
  const [gitNameTouched, setGitNameTouched] = useState(false);

  const [error, setError] = useState("");
  const { isMobile } = useIsMobile();
  const { browseFolder, folderPicker } = useBrowseFolder();

  const prevIsOpenRef = useRef(isOpen);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (isOpen && !prevIsOpenRef.current) {
      setMode(initialMode);
      setCodingTab(initialCodingTab);
      setPath("");
      setExistingName("");
      setExistingNameTouched(false);
      setParentDir("");
      setName("");
      setInitGit(true);
      setStudioName("");
      setGitUrl("");
      setGitName("");
      setGitNameTouched(false);
      setError("");
    }
    prevIsOpenRef.current = isOpen;
  }, [isOpen, initialMode, initialCodingTab]);

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setError("");
    }
  }, [initialMode, isOpen]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const resetAndClose = () => {
    setMode(initialMode);
    setCodingTab("existing");
    setPath("");
    setExistingName("");
    setExistingNameTouched(false);
    setParentDir("");
    setName("");
    setInitGit(true);
    setStudioName("");
    setGitUrl("");
    setGitName("");
    setGitNameTouched(false);
    setError("");
    onClose();
  };

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!isOpen) return;
    setMode(initialMode);
    setCodingTab(initialCodingTab);
    setError("");
  }, [initialMode, initialCodingTab, isOpen]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Auto-derive a project name from a filesystem path (last segment).
  const deriveNameFromPath = filesystemBasename;

  // Auto-derive a project name from a git URL — uses parseGitInput to
  // handle web UI URLs (merge_requests, pulls, tree, etc.) properly.
  const deriveNameFromGitUrl = (u: string): string => {
    const parsed = parseGitInput(u);
    if (parsed.name) return parsed.name;
    // Fallback: last path segment
    const trimmed = (parsed.url || u).trim().replace(/\/+$/, "").replace(/(?:\.git)+$/i, "");
    const last = trimmed.split(/[/:]/).pop() ?? trimmed;
    return last;
  };

  const displayedExistingName = existingNameTouched ? existingName : deriveNameFromPath(path);
  const displayedGitName = gitNameTouched ? gitName : deriveNameFromGitUrl(gitUrl);

  const handleBrowseExisting = async () => {
    const selected = await browseFolder("Select Project Folder");
    if (!selected) return;
    setPath(selected);
    if (!existingNameTouched) setExistingName(deriveNameFromPath(selected));
    setError("");
  };

  const handleBrowseParent = async () => {
    const selected = await browseFolder("Select Parent Directory");
    if (!selected) return;
    setParentDir(selected);
    setError("");
  };

  const handleSubmitExisting = async () => {
    if (!path.trim()) {
      setError("Project path is required");
      return;
    }
    if (!isAbsoluteFilesystemPath(path)) {
      setError("Please enter an absolute path");
      return;
    }
    setError("");
    const finalName = displayedExistingName.trim();
    await onAdd(path.trim(), finalName || undefined);
  };

  const trimmedParent = parentDir.trim();
  const trimmedName = name.trim();
  const fullPath = trimmedParent && trimmedName ? joinFilesystemPath(trimmedParent, trimmedName) : "";

  const handleSubmitNew = async () => {
    if (!trimmedParent) {
      setError("Parent directory is required");
      return;
    }
    if (!isAbsoluteFilesystemPath(trimmedParent)) {
      setError("Parent directory must be an absolute path");
      return;
    }
    if (!trimmedName) {
      setError("Project name is required");
      return;
    }
    if (/[/\\]/.test(trimmedName) || trimmedName.startsWith(".")) {
      setError("Invalid project name (no slashes or leading dots)");
      return;
    }
    setError("");
    await onCreateNew(trimmedParent, trimmedName, initGit);
  };

  const handleSubmitStudio = async () => {
    const trimmed = studioName.trim();
    if (!trimmed) {
      setError("Studio name is required");
      return;
    }
    setError("");
    await onCreateNew("", trimmed, false, "studio");
  };

  const handleSubmitGit = async () => {
    if (!gitUrl.trim()) {
      setError("Git URL is required");
      return;
    }
    // Normalize the URL before submitting — strip web UI paths, add .git suffix
    const parsed = parseGitInput(gitUrl);
    const finalUrl = parsed.url || gitUrl.trim();
    setError("");
    const finalName = (gitNameTouched ? gitName : parsed.name || deriveNameFromGitUrl(gitUrl)).trim();
    await onClone(finalUrl, finalName || undefined);
  };

  // Normalize git URL on blur so merge_requests/pulls/tree URLs become clone URLs
  const handleGitUrlBlur = () => {
    if (!gitUrl.trim()) return;
    const parsed = parseGitInput(gitUrl);
    if (parsed.url && parsed.url !== gitUrl.trim()) {
      setGitUrl(parsed.url);
      if (!gitNameTouched && parsed.name) {
        setGitName(parsed.name);
      }
    }
  };

  const handleSubmit = () => {
    if (mode === "studio") return handleSubmitStudio();
    if (codingTab === "existing") return handleSubmitExisting();
    if (codingTab === "git") return handleSubmitGit();
    return handleSubmitNew();
  };

  const submitLabel = () => {
    if (isLoading) {
      if (mode === "studio") return "Creating...";
      if (codingTab === "git") return "Cloning...";
      if (codingTab === "existing") return "Adding...";
      return "Creating...";
    }
    if (mode === "studio") return "Create Studio";
    if (codingTab === "git") return "Clone Project";
    if (codingTab === "existing") return "Add Project";
    return "Create Project";
  };

  // Catalog handlers register inside <AddProjectDialogBindings> only while
  // isOpen=true. Multiple AddProjectDialog wrappers can coexist (Workspace +
  // Projects pane); a top-level useCommand would otherwise overwrite each
  // other on every re-render — only the last-mounted dialog's binding
  // would be live.
  useKeyboardScope("dialog.addProject", isOpen);

  const shownError = error || externalError;
  const browse = (onClick: () => void) => !isMobile && (
    <OrbitButton variant="secondary" onClick={onClick}>
      <FolderOpen aria-hidden="true" />
      Browse
    </OrbitButton>
  );
  return (
    <>
      <DialogShell isOpen={isOpen} onClose={resetAndClose} maxWidth="max-w-[500px]">
        {isOpen && (
          <AddProjectDialogBindings onClose={resetAndClose} onSubmit={handleSubmit} />
        )}
        <DialogPanel>
          <DialogHead title="New project" />
          <DialogBody>
            <div className="oui-dlg-modes is-cards" role="radiogroup" aria-label="Project type">
              {([
                { id: "coding", icon: Code2, title: "Coding", description: "Git repos & local folders" },
                { id: "studio", icon: Sparkles, title: "Studio", description: "AI agent workspace" },
              ] as const).map((card) => (
                <button
                  key={card.id}
                  type="button"
                  role="radio"
                  aria-checked={mode === card.id}
                  onClick={() => { setMode(card.id); setError(""); }}
                  className={`oui-dlg-mode${mode === card.id ? " is-selected" : ""}`}
                >
                  <span className={`oui-dlg-mode-ic is-${card.id}`}><card.icon aria-hidden="true" /></span>
                  <span>
                    <b>{card.title}</b>
                    <small>{card.description}</small>
                  </span>
                </button>
              ))}
            </div>
          </DialogBody>
          <FormArea mode={mode} codingTab={codingTab}>
            <DialogBody>
              {mode === "studio" ? (
                <DialogField label="Studio name">
                  <input
                    type="text"
                    value={studioName}
                    onChange={(e) => { setStudioName(e.target.value); setError(""); }}
                    placeholder="My AI Workspace"
                    className={`oui-field${error ? " is-invalid" : ""}`}
                  />
                </DialogField>
              ) : (
                <>
                  <Segmented
                    value={codingTab}
                    options={[
                      { value: "existing", label: "Add existing" },
                      { value: "new", label: "Create new" },
                      { value: "git", label: "From Git" },
                    ]}
                    onChange={(tab) => { setCodingTab(tab); setError(""); }}
                    ariaLabel="How to add the project"
                    block
                  />
                  {codingTab === "git" ? (
                    <>
                      <DialogField label="Git URL">
                        <input
                          type="text"
                          value={gitUrl}
                          onChange={(e) => { setGitUrl(e.target.value); setError(""); }}
                          onBlur={handleGitUrlBlur}
                          placeholder="https://github.com/user/repo.git"
                          spellCheck={false}
                          className={`oui-field oui-mono${error ? " is-invalid" : ""}`}
                        />
                      </DialogField>
                      <DialogField label="Project name">
                        <input
                          type="text"
                          value={displayedGitName}
                          onChange={(e) => {
                            setGitName(e.target.value);
                            setGitNameTouched(true);
                            setError("");
                          }}
                          placeholder="Auto-derived from URL"
                          className="oui-field"
                        />
                      </DialogField>
                      <p className="oui-dlg-callout">
                        <Globe aria-hidden="true" />
                        <span>
                          Clones into <code>~/.grove/cloned/</code>. SSH URLs need the key
                          loaded in <code>ssh-agent</code>.
                        </span>
                      </p>
                    </>
                  ) : codingTab === "existing" ? (
                    <>
                      <DialogField label="Project path" as="div">
                        <span className="oui-dlg-inline">
                          <input
                            type="text"
                            aria-label="Project path"
                            value={path}
                            onChange={(e) => { setPath(e.target.value); setError(""); }}
                            placeholder="/path/to/your/project"
                            spellCheck={false}
                            className={`oui-field oui-mono${error ? " is-invalid" : ""}`}
                          />
                          {browse(handleBrowseExisting)}
                        </span>
                      </DialogField>
                      <DialogField label="Project name">
                        <input
                          type="text"
                          value={displayedExistingName}
                          onChange={(e) => {
                            setExistingName(e.target.value);
                            setExistingNameTouched(true);
                            setError("");
                          }}
                          placeholder="Auto-derived from path"
                          className="oui-field"
                        />
                      </DialogField>
                    </>
                  ) : (
                    <>
                      <DialogField label="Parent directory" as="div">
                        <span className="oui-dlg-inline">
                          <input
                            type="text"
                            aria-label="Parent directory"
                            value={parentDir}
                            onChange={(e) => { setParentDir(e.target.value); setError(""); }}
                            placeholder="/Users/you/code"
                            spellCheck={false}
                            className="oui-field oui-mono"
                          />
                          {browse(handleBrowseParent)}
                        </span>
                      </DialogField>
                      <DialogField label="Project name">
                        <input
                          type="text"
                          value={name}
                          onChange={(e) => { setName(e.target.value); setError(""); }}
                          placeholder="my-new-project"
                          className="oui-field"
                        />
                      </DialogField>
                      {fullPath && (
                        <div className="oui-dlg-facts">
                          <div>
                            <span className="oui-dlg-label">Full path</span>
                            <code>{fullPath}</code>
                          </div>
                        </div>
                      )}
                      <div className="oui-dlg-opt">
                        <div>
                          Initialize as Git repository
                          <span>Runs <code>git init</code> with an empty initial commit.</span>
                        </div>
                        <Toggle checked={initGit} onChange={setInitGit} label="Initialize as Git repository" />
                      </div>
                    </>
                  )}
                </>
              )}
              {shownError && <p className="oui-dlg-error" role="alert">{shownError}</p>}
            </DialogBody>
          </FormArea>
          <DialogFoot>
            <OrbitButton variant="ghost" onClick={resetAndClose} disabled={isLoading}>Cancel</OrbitButton>
            <OrbitButton variant="primary" onClick={() => void handleSubmit()} disabled={isLoading}>
              <Plus aria-hidden="true" />
              {submitLabel()}
            </OrbitButton>
          </DialogFoot>
        </DialogPanel>
      </DialogShell>
      {folderPicker}
    </>
  );
}

// Registers the dialog.addProject.* catalog handlers only while the dialog
// is actually open. See top-of-component comment for the multi-mount rationale.
function AddProjectDialogBindings({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: () => void | Promise<void>;
}) {
  useCommand("dialog.addProject.close", onClose, [onClose]);
  useCommand(
    "dialog.addProject.submit",
    () => {
      void onSubmit();
    },
    [onSubmit],
  );
  return null;
}

/** Wrapper that animates height changes smoothly and enforces a min-height */
function FormArea({
  mode,
  codingTab,
  children,
}: {
  mode: string;
  codingTab: string;
  children: React.ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | "auto">("auto");

  // Re-measure whenever content size changes (typing, errors, full-path
  // reveal, etc.) — not just on mode/tab change. Without this the
  // overflow-hidden wrapper clips newly-revealed fields like the
  // "Initialize as Git repository" checkbox.
  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const update = () => setHeight(el.scrollHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [mode, codingTab]);

  return (
    <motion.div
      animate={{ height: typeof height === "number" ? height : "auto" }}
      transition={{ duration: 0.2, ease: "easeInOut" }}
      className="overflow-hidden"
    >
      <div ref={contentRef}>
        {children}
      </div>
    </motion.div>
  );
}
