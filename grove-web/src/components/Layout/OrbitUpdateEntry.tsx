import { ArrowUpCircle, LoaderCircle } from "lucide-react";
import { useSyncExternalStore } from "react";
import {
  checkUpdate,
  getAppUpdateProgress,
  getVersion,
  installAppUpdate,
  startAppUpdate,
  type AppUpdateProgress,
  type UpdateCheckResponse,
} from "../../api";
import { isRemoteMode } from "../../utils/tauriShell";

/** The server caches the answer, so asking often costs nothing. */
const CHECK_EVERY_MS = 60 * 60 * 1000;
/** How long a restart may take before the page stops waiting. */
const RESTART_TIMEOUT_MS = 3 * 60 * 1000;
const RESTART_POLL_MS = 2000;

type Phase =
  | { kind: "idle" }
  | { kind: "restarting" }
  | { kind: "downloading"; progress: AppUpdateProgress | null }
  | { kind: "ready" }
  | { kind: "copied" }
  | { kind: "error"; message: string };

interface UpdateState {
  info: UpdateCheckResponse | null;
  phase: Phase;
}

// The state lives outside the component: collapsing the sidebar swaps the
// full row for an icon, and a download keeps going across that.
let state: UpdateState = { info: null, phase: { kind: "idle" } };
const listeners = new Set<() => void>();
let checkTimer: ReturnType<typeof setInterval> | null = null;
let downloadTimer: ReturnType<typeof setInterval> | null = null;
let resumed = false;

function setState(next: Partial<UpdateState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

function setPhase(phase: Phase) {
  setState({ phase });
}

function check() {
  // A window on another machine would update that machine.
  void isRemoteMode()
    .then((remote) => (remote ? null : checkUpdate()))
    .then((info) => {
      if (!info) return;
      setState({ info });
      if (!resumed) {
        resumed = true;
        resumeDownload();
      }
    })
    .catch(() => {});
}

/** Pick up a download started before this page (re)mounted. */
function resumeDownload() {
  if (state.info?.update_mode !== "download") return;
  void getAppUpdateProgress().then((progress) => {
    if (progress.stage === "downloading") {
      setPhase({ kind: "downloading", progress });
      followDownload();
    } else if (progress.stage === "ready") {
      setPhase({ kind: "ready" });
    }
  }).catch(() => {});
}

function followDownload() {
  if (downloadTimer) return;
  downloadTimer = setInterval(() => {
    void getAppUpdateProgress().then((progress) => {
      if (progress.stage === "ready") {
        stopDownload();
        setPhase({ kind: "ready" });
      } else if (progress.stage === "error") {
        stopDownload();
        setPhase({ kind: "error", message: progress.error ?? "Download failed" });
      } else {
        setPhase({ kind: "downloading", progress });
      }
    }).catch(() => {});
  }, 500);
}

function stopDownload() {
  if (downloadTimer) clearInterval(downloadTimer);
  downloadTimer = null;
}

/**
 * In a browser the page outlives the server: wait for Grove to go away and
 * come back (or come back as another version), then reload. The desktop
 * window closes with Grove, so this only matters for `grove web`.
 */
function reloadWhenBack() {
  const started = Date.now();
  const before = state.info?.current_version;
  let wentAway = false;
  const timer = setInterval(() => {
    if (Date.now() - started > RESTART_TIMEOUT_MS) {
      clearInterval(timer);
      setPhase({
        kind: "error",
        message: "Grove did not come back. See ~/.grove/update.log, then start Grove again.",
      });
      return;
    }
    void getVersion().then((version) => {
      if (wentAway || (before && version.version !== before)) {
        clearInterval(timer);
        window.location.reload();
      }
    }).catch(() => { wentAway = true; });
  }, RESTART_POLL_MS);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!checkTimer) {
    check();
    checkTimer = setInterval(check, CHECK_EVERY_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && checkTimer) {
      clearInterval(checkTimer);
      checkTimer = null;
    }
  };
}

const snapshot = () => state;

async function runUpdate() {
  const { info, phase } = state;
  if (!info) return;
  if (info.update_mode === "manual") {
    await navigator.clipboard.writeText(info.update_command).catch(() => {});
    setPhase({ kind: "copied" });
    setTimeout(() => { if (state.phase.kind === "copied") setPhase({ kind: "idle" }); }, 2500);
    return;
  }
  if (phase.kind === "ready") {
    setPhase({ kind: "restarting" });
    // Grove quits; the dropped connection is expected.
    await installAppUpdate().catch(() => {});
    reloadWhenBack();
    return;
  }
  try {
    const result = await startAppUpdate();
    if (result.ok === false) {
      setPhase({ kind: "error", message: result.error ?? "Could not start the update" });
    } else if (info.update_mode === "restart") {
      setPhase({ kind: "restarting" });
      reloadWhenBack();
    } else {
      setPhase({ kind: "downloading", progress: null });
      followDownload();
    }
  } catch (error) {
    setPhase({ kind: "error", message: error instanceof Error ? error.message : String(error) });
  }
}

const megabytes = (bytes: number) => (bytes / 1_048_576).toFixed(0);

/**
 * "Restart to update" at the foot of the sidebar, shown only when a newer
 * Grove is out. Homebrew and install.sh installs quit, update through their
 * channel and reopen (`update_mode: restart`); the DMG build downloads first;
 * anything else copies the update command. `compact` is the icon a collapsed
 * sidebar shows instead.
 */
export function OrbitUpdateEntry({ compact = false }: { compact?: boolean }) {
  const { info, phase } = useSyncExternalStore(subscribe, snapshot);

  // A browser on another device must not restart this machine's Grove.
  if (!info?.has_update || info.remote_client) return null;

  const busy = phase.kind === "restarting" || phase.kind === "downloading";
  const failure = phase.kind === "error" ? phase.message : info.last_update_error;
  let label = info.update_mode === "manual" ? "Update available" : "Restart to update";
  if (phase.kind === "restarting") label = "Restarting…";
  if (phase.kind === "copied") label = "Command copied";
  if (phase.kind === "downloading") {
    const progress = phase.progress;
    label = progress && progress.total > 0
      ? `Downloading ${megabytes(progress.downloaded)}/${megabytes(progress.total)} MB`
      : "Downloading…";
  }
  if (phase.kind === "error") label = "Update failed · retry";

  const title = [
    compact ? label : null,
    `Grove ${info.latest_version} is available (you have ${info.current_version}).`,
    info.update_mode === "manual" ? `Click to copy: ${info.update_command}` : null,
    info.update_mode === "restart" ? "Grove closes, updates and opens again." : null,
    failure ? `Last attempt failed: ${failure}` : null,
  ].filter(Boolean).join("\n");
  const icon = busy
    ? <LoaderCircle className="orbit-update-spin" size={compact ? 17 : 16} strokeWidth={1.8} />
    : <ArrowUpCircle size={compact ? 17 : 16} strokeWidth={1.8} />;

  if (compact) {
    return (
      <button
        type="button"
        className={`orbit-icon-button orbit-update-compact${failure ? " has-error" : ""}`}
        title={title}
        aria-label={label}
        disabled={busy}
        onClick={() => void runUpdate()}
      >
        {icon}
      </button>
    );
  }

  return (
    <button
      type="button"
      className={`orbit-row orbit-nav-row orbit-update-entry${failure ? " has-error" : ""}`}
      title={title}
      disabled={busy}
      onClick={() => void runUpdate()}
    >
      {icon}
      <span>{label}</span>
      {!busy && phase.kind !== "copied" && <span className="orbit-update-version">{info.latest_version}</span>}
    </button>
  );
}
