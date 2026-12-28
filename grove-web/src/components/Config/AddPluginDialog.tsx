import { useEffect, useRef, useState, type DragEvent } from "react";
import { Check, CheckCircle2, Code, Copy, FileArchive, FolderOpen, GitBranch, Sparkles, Terminal } from "lucide-react";
import { DialogShell } from "../ui";
import {
  installLocalPlugin,
  installGitPlugin,
  installZipPlugin,
  registerDevPlugin,
  scaffoldPlugin,
} from "../../api/plugins";
import { parseGitInput } from "../../utils/gitUrl";
import { useBrowseFolder } from "../Projects/useBrowseFolder";
import { Button as OrbitButton } from "../../orbit/ui/Button";
import { DialogBody, DialogField, DialogFoot, DialogHead, DialogPanel } from "../../orbit/ui/Dialog";
import { errorMessage } from "../../utils/errorMessage";
import { copyText } from "../Share/shareFormat";

/** A command shown in full, wrapped, with a button that copies it. */
function CopyableCommand({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <div className="oui-dlg-cmd">
      <code>{text}</code>
      <button
        type="button"
        className={`oui-dlg-cmd-copy${copied ? " is-done" : ""}`}
        onClick={() => void copyText(text).then(setCopied)}
        aria-label={copied ? "Copied" : "Copy command"}
        title={copied ? "Copied" : "Copy"}
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </button>
    </div>
  );
}

type Mode = "local" | "git" | "dev" | "create";

const MODE_META: Record<Mode, { label: string; icon: typeof Terminal }> = {
  local: { label: "Local package", icon: Terminal },
  git: { label: "Git repository", icon: GitBranch },
  dev: { label: "Development folder", icon: Code },
  create: { label: "Create new", icon: Sparkles },
};

/**
 * Unified Plugin entry point:
 *   - local: drop a .zip (auto-extracted) or pick a folder — copied into Grove
 *   - git:   clone any git repo (optional subpath) into Grove's storage
 *   - dev:   register an existing folder in place (referenced, hot-reload)
 *   - create: scaffold a new plugin and register it as development source
 */
/** `onReview` opens the review for a just-installed plugin: plugins only take
 *  effect once the user has approved what they can do. */
export function AddPluginDialog({ onClose, onReview }: { onClose: (addedPluginId?: string) => void; onReview?: (pluginId: string) => void }) {
  const { browseFolder, folderPicker } = useBrowseFolder("Select Plugin Folder");
  const [mode, setMode] = useState<Mode>("local");
  const [gitUrl, setGitUrl] = useState("");
  const [subpath, setSubpath] = useState("");
  const [newPluginName, setNewPluginName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [done, setDone] = useState<{
    name: string;
    warning?: string | null;
    path?: string;
    next?: string;
    pluginId?: string;
  } | null>(null);
  const reviewNote = "It won't run until you review what it can do and enable it.";
  const zipInputRef = useRef<HTMLInputElement>(null);

  const pickFolderThen = async (
    install: (path: string) => Promise<{ plugin: { id: string; name: string }; warning?: string | null }>,
  ) => {
    setBusy(true);
    setError(null);
    try {
      const path = await browseFolder();
      if (!path) {
        setBusy(false);
        return; // cancelled
      }
      const res = await install(path);
      setDone({ name: res.plugin.name, warning: res.warning, pluginId: res.plugin.id });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleLocal = () => pickFolderThen(installLocalPlugin);
  const handleDev = () => pickFolderThen(registerDevPlugin);

  const handleCreate = async () => {
    const trimmed = newPluginName.trim();
    if (!trimmed) {
      setError("Enter a plugin name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const path = await browseFolder();
      if (!path) return;
      const result = await scaffoldPlugin(path, trimmed);
      setDone({ name: result.name, path: result.path, next: result.next });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleZipFile = async (file: File) => {
    if (!/\.zip$/i.test(file.name)) {
      setError("Please drop a .zip file.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await installZipPlugin(file);
      setDone({ name: res.plugin.name, warning: res.warning, pluginId: res.plugin.id });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setDragOver(false);
    if (busy) return;
    const file = e.dataTransfer.files?.[0];
    if (file) void handleZipFile(file);
  };

  // Normalize a pasted git URL on blur: canonicalize and auto-fill subpath from
  // a GitHub tree/blob link or owner/repo shortcut (reuses the Skills parser).
  const handleGitBlur = () => {
    const raw = gitUrl.trim();
    if (!raw) return;
    const parsed = parseGitInput(raw);
    if (parsed.url && parsed.url !== gitUrl) setGitUrl(parsed.url);
    if (parsed.subpath && !subpath.trim()) setSubpath(parsed.subpath);
  };

  const handleGit = async () => {
    const parsed = parseGitInput(gitUrl.trim());
    const url = parsed.url;
    if (!url) {
      setError("Enter a git URL.");
      return;
    }
    const finalSubpath = subpath.trim() || parsed.subpath;
    setBusy(true);
    setError(null);
    try {
      const res = await installGitPlugin(url, finalSubpath || undefined);
      setDone({ name: res.plugin.name, warning: res.warning, pluginId: res.plugin.id });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DialogShell isOpen onClose={() => onClose(done?.pluginId)} maxWidth="max-w-lg">
        <DialogPanel>
          {done ? (
            <>
              <DialogBody className="oui-dlg-done">
                <span className="oui-dlg-done-ic"><CheckCircle2 aria-hidden="true" /></span>
                <h2>Plugin added</h2>
                <p>“{done.name}” was installed. {reviewNote}</p>
                {(done.path || done.next) && (
                  <div className="oui-dlg-facts">
                    {done.path && (
                      <div>
                        <span className="oui-dlg-label">Created at</span>
                        <code>{done.path}</code>
                      </div>
                    )}
                    {done.next && (
                      <div>
                        <span className="oui-dlg-label">Next step</span>
                        <CopyableCommand text={done.next} />
                      </div>
                    )}
                  </div>
                )}
                {done.warning && <p className="oui-dlg-callout is-warn">{done.warning}</p>}
              </DialogBody>
              <DialogFoot>
                {done.pluginId && onReview ? (
                  <>
                    <OrbitButton variant="ghost" onClick={() => onClose(done.pluginId)}>Later</OrbitButton>
                    <OrbitButton variant="primary" onClick={() => onReview(done.pluginId!)}>Review &amp; enable</OrbitButton>
                  </>
                ) : <OrbitButton variant="primary" onClick={() => onClose(done.pluginId)}>Done</OrbitButton>}
              </DialogFoot>
            </>
          ) : (
            <>
              <DialogHead title="Add plugin" />
              <DialogBody>
                <div className="oui-dlg-modes" role="radiogroup" aria-label="Install from">
                  {(Object.keys(MODE_META) as Mode[]).map((m) => {
                    const Icon = MODE_META[m].icon;
                    return (
                      <button
                        key={m}
                        type="button"
                        role="radio"
                        aria-checked={mode === m}
                        onClick={() => setMode(m)}
                        className={`oui-dlg-mode${mode === m ? " is-selected" : ""}`}
                      >
                        <Icon aria-hidden="true" />
                        {MODE_META[m].label}
                      </button>
                    );
                  })}
                </div>

                {mode === "local" && (
                  <>
                    <input
                      ref={zipInputRef}
                      type="file"
                      accept=".zip,application/zip"
                      hidden
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void handleZipFile(file);
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => zipInputRef.current?.click()}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOver(true);
                      }}
                      onDragLeave={() => setDragOver(false)}
                      onDrop={handleDrop}
                      className={`oui-dlg-drop${dragOver ? " is-over" : ""}`}
                    >
                      <FileArchive aria-hidden="true" />
                      <b>{busy ? "Installing…" : "Drop a .zip here, or click to choose"}</b>
                      <span>Auto-extracted — the zip must contain a <code>plugin.json</code>.</span>
                    </button>
                    <div className="oui-dlg-or">or pick a folder</div>
                    <OrbitButton variant="secondary" onClick={() => void handleLocal()} disabled={busy} className="oui-dlg-wide">
                      <FolderOpen aria-hidden="true" />
                      {busy ? "Installing…" : "Choose folder & install"}
                    </OrbitButton>
                    <p className="oui-dlg-note">Either way, the plugin is copied into Grove; deleting it removes the copy.</p>
                  </>
                )}
                {mode === "dev" && (
                  <p className="oui-dlg-message">
                    Reference an existing plugin folder in place — edits hot-reload, and your
                    folder is left untouched on uninstall. Must contain a <code>plugin.json</code>.
                  </p>
                )}
                {mode === "git" && (
                  <>
                    <DialogField label="Git URL" note="Any git host. Paste a GitHub tree/blob link and the subpath is filled in automatically.">
                      <input
                        value={gitUrl}
                        onChange={(e) => setGitUrl(e.target.value)}
                        onBlur={handleGitBlur}
                        placeholder="URL · owner/repo · tree/blob link"
                        spellCheck={false}
                        className="oui-field oui-mono"
                      />
                    </DialogField>
                    <DialogField
                      label={<>Subpath <span className="oui-dlg-optional">(optional)</span></>}
                      note="Folder inside the repo that contains plugin.json. Leave empty if it's at the root."
                    >
                      <input
                        value={subpath}
                        onChange={(e) => setSubpath(e.target.value)}
                        placeholder="packages/my-plugin"
                        spellCheck={false}
                        className="oui-field oui-mono"
                      />
                    </DialogField>
                  </>
                )}
                {mode === "create" && (
                  <DialogField
                    label="Plugin name"
                    note="Choose a parent folder next. Grove creates a TypeScript plugin starter and registers it as a development plugin."
                  >
                    <input
                      autoFocus
                      value={newPluginName}
                      onChange={(event) => setNewPluginName(event.target.value)}
                      placeholder="my-grove-plugin"
                      spellCheck={false}
                      className="oui-field oui-mono"
                    />
                  </DialogField>
                )}
                {error && <p className="oui-dlg-error" role="alert" style={{ overflowWrap: "anywhere" }}>{error}</p>}
              </DialogBody>
              <DialogFoot>
                <OrbitButton variant="ghost" onClick={() => onClose()}>Cancel</OrbitButton>
                {mode === "git" && (
                  <OrbitButton variant="primary" onClick={() => void handleGit()} disabled={busy}>
                    <GitBranch aria-hidden="true" />
                    {busy ? "Cloning…" : "Clone & install"}
                  </OrbitButton>
                )}
                {mode === "dev" && (
                  <OrbitButton variant="primary" onClick={() => void handleDev()} disabled={busy}>
                    <FolderOpen aria-hidden="true" />
                    {busy ? "Registering…" : "Choose folder & register"}
                  </OrbitButton>
                )}
                {mode === "create" && (
                  <OrbitButton variant="primary" onClick={() => void handleCreate()} disabled={busy}>
                    <Sparkles aria-hidden="true" />
                    {busy ? "Creating…" : "Choose folder & create"}
                  </OrbitButton>
                )}
              </DialogFoot>
            </>
          )}
        </DialogPanel>
      </DialogShell>
      {folderPicker}
    </>
  );
}
