import { ArrowUpCircle, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  checkUpdate,
  getAppUpdateProgress,
  installAppUpdate,
  startAppUpdate,
  type AppUpdateProgress,
  type UpdateCheckResponse,
} from "../../api";
import { isRemoteMode } from "../../utils/tauriShell";

/** The server caches the answer, so asking often costs nothing. */
const CHECK_EVERY_MS = 60 * 60 * 1000;

type Phase =
  | { kind: "idle" }
  | { kind: "restarting" }
  | { kind: "downloading"; progress: AppUpdateProgress | null }
  | { kind: "ready" }
  | { kind: "copied" }
  | { kind: "error"; message: string };

const megabytes = (bytes: number) => (bytes / 1_048_576).toFixed(0);

/**
 * "Restart to update" at the foot of the sidebar, shown only when a newer
 * Grove is out. Homebrew and install.sh installs quit, update through their
 * channel and reopen (`update_mode: restart`); the DMG build downloads first;
 * anything else copies the update command.
 */
export function OrbitUpdateEntry() {
  const [info, setInfo] = useState<UpdateCheckResponse | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    let cancelled = false;
    const check = () => {
      // A window on another machine would update that machine.
      void isRemoteMode()
        .then((remote) => (remote ? null : checkUpdate()))
        .then((next) => { if (!cancelled && next) setInfo(next); })
        .catch(() => {});
    };
    check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
      if (poll.current) clearInterval(poll.current);
    };
  }, []);

  const followDownload = useCallback(() => {
    poll.current = setInterval(() => {
      void getAppUpdateProgress().then((progress) => {
        if (progress.stage === "ready") {
          if (poll.current) clearInterval(poll.current);
          setPhase({ kind: "ready" });
        } else if (progress.stage === "error") {
          if (poll.current) clearInterval(poll.current);
          setPhase({ kind: "error", message: progress.error ?? "Download failed" });
        } else {
          setPhase({ kind: "downloading", progress });
        }
      }).catch(() => {});
    }, 500);
  }, []);

  const onClick = useCallback(async () => {
    if (!info) return;
    if (info.update_mode === "manual") {
      await navigator.clipboard.writeText(info.update_command).catch(() => {});
      setPhase({ kind: "copied" });
      setTimeout(() => setPhase({ kind: "idle" }), 2500);
      return;
    }
    if (phase.kind === "ready") {
      setPhase({ kind: "restarting" });
      // Grove quits; the dropped connection is expected.
      await installAppUpdate().catch(() => {});
      return;
    }
    try {
      const result = await startAppUpdate();
      if (result.ok === false) {
        setPhase({ kind: "error", message: result.error ?? "Could not start the update" });
      } else if (info.update_mode === "restart") {
        setPhase({ kind: "restarting" });
      } else {
        setPhase({ kind: "downloading", progress: null });
        followDownload();
      }
    } catch (error) {
      setPhase({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }, [info, phase.kind, followDownload]);

  if (!info?.has_update) return null;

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
    `Grove ${info.latest_version} is available (you have ${info.current_version}).`,
    info.update_mode === "manual" ? `Click to copy: ${info.update_command}` : null,
    info.update_mode === "restart" ? "Grove closes, updates and opens again." : null,
    failure ? `Last attempt failed: ${failure}` : null,
  ].filter(Boolean).join("\n");

  return (
    <button
      type="button"
      className={`orbit-row orbit-nav-row orbit-update-entry${failure ? " has-error" : ""}`}
      title={title}
      disabled={busy}
      onClick={() => void onClick()}
    >
      {busy
        ? <LoaderCircle className="orbit-update-spin" size={16} strokeWidth={1.8} />
        : <ArrowUpCircle size={16} strokeWidth={1.8} />}
      <span>{label}</span>
      {!busy && phase.kind !== "copied" && <span className="orbit-update-version">{info.latest_version}</span>}
    </button>
  );
}
