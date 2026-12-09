import { useCallback, useEffect, useState } from "react";
import { type AutomationRun, listAutomationRuns } from "../../api/automations";
import { type MemoryConfig, getMemoryConfig } from "../../api/memory";
import { type MemoryRunStreamUpdate, useMemoryRunUpdates } from "../Memory/useMemoryProject";

export type MemoryNavStatus = "loading" | "off" | "on" | "organizing" | "waiting" | "failed";

const FAILED = new Set(["failed", "timeout", "interrupted"]);
const ORGANIZING = new Set(["queued", "running", "cancelling"]);
const seenKey = (projectId: string) => `grove:memory-seen-failed-run:${projectId}`;

/**
 * The Memory entry's state in the sidebar: off, on, organizing, waiting on the
 * user, or the last organization failed. A failure shows until the Memory page
 * is opened.
 */
export function useMemoryNavStatus(projectId: string | undefined, onMemoryPage: boolean): MemoryNavStatus {
  const [config, setConfig] = useState<MemoryConfig | null | undefined>(undefined);
  const [latest, setLatest] = useState<AutomationRun | null>(null);
  const [seenFailed, setSeenFailed] = useState<string | null>(null);

  // Reload on project change and whenever the Memory page is left (settings may have changed there).
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(async () => {
      if (!active) return;
      if (!projectId) { setConfig(null); setLatest(null); return; }
      setSeenFailed(localStorage.getItem(seenKey(projectId)));
      try {
        const next = await getMemoryConfig(projectId);
        if (!active) return;
        setConfig(next);
        const runs = next?.enabled ? await listAutomationRuns(projectId, next.organization.id) : [];
        if (active) setLatest(runs[0] ?? null);
      } catch {
        if (active) { setConfig(null); setLatest(null); }
      }
    });
    return () => { active = false; };
  }, [projectId, onMemoryPage]);

  const onUpdate = useCallback((update: Omit<MemoryRunStreamUpdate, "sequence">) => {
    const run = update.run;
    if (!run) return;
    setLatest((current) => (!current || current.id === run.id || run.triggered_at >= current.triggered_at ? run : current));
  }, []);
  useMemoryRunUpdates(config?.enabled ? projectId ?? null : null, config?.organization.id, onUpdate);

  // Opening the Memory page counts as having seen the failure.
  const failedId = latest && FAILED.has(latest.status) ? latest.id : null;
  useEffect(() => {
    if (!onMemoryPage || !failedId || !projectId) return;
    localStorage.setItem(seenKey(projectId), failedId);
    void Promise.resolve().then(() => setSeenFailed(failedId));
  }, [onMemoryPage, failedId, projectId]);

  if (config === undefined) return "loading";
  if (!config?.enabled) return "off";
  if (latest && ORGANIZING.has(latest.status)) return "organizing";
  if (latest?.status === "waiting") return "waiting";
  if (failedId && failedId !== seenFailed && !onMemoryPage) return "failed";
  return "on";
}
