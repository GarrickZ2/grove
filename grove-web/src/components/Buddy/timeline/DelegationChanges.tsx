import { useContext, useEffect, useState } from "react";
import type { BuddyDelegation } from "../../../api/buddies";
import { getDiffStats, type DiffStatsResult } from "../../../api/review";
import { mergeTask } from "../../../api/tasks";
import { errorMessage } from "../../../utils/errorMessage";
import { BuddyNavigationContext } from "../buddyNavigation";
import { useBuddyAt } from "../buddyMachine";

/** Files shown before "+N more". */
const SHOWN_FILES = 4;

/**
 * What a finished delegation changed in its Task, with the two things the user
 * does next: look at the diff, or merge it. Nothing shows when it changed no files.
 */
export function DelegationChanges({ delegation }: { delegation: BuddyDelegation }) {
  const { navigate } = useContext(BuddyNavigationContext);
  const at = useBuddyAt();
  const [stats, setStats] = useState<DiffStatsResult | null>(null);
  const [state, setState] = useState<"idle" | "merging" | "merged">("idle");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    getDiffStats(delegation.target_project, delegation.target_task, undefined, undefined, at).then(result => { if (live) setStats(result); }).catch(() => { /* no branch to compare: show nothing */ });
    return () => { live = false; };
  }, [delegation.target_project, delegation.target_task, at]);
  if (!stats?.files.length) return null;
  const name = (path: string) => path.split("/").pop() || path;
  const merge = () => {
    setState("merging"); setError(null);
    mergeTask(delegation.target_project, delegation.target_task, undefined, at).then(result => {
      if (result.success) setState("merged"); else { setState("idle"); setError(result.message || "Couldn't merge"); }
    }).catch(reason => { setState("idle"); setError(errorMessage(reason)); });
  };
  return <div className="buddy-delegation-changes">
    <ul>{stats.files.slice(0, SHOWN_FILES).map(file => <li key={file.path} title={file.path}><span>{name(file.path)}</span>{!file.is_binary && <><b className="is-add">+{file.additions}</b><b className="is-del">−{file.deletions}</b></>}</li>)}</ul>
    {stats.files.length > SHOWN_FILES && <p className="buddy-delegation-changes-more">+{stats.files.length - SHOWN_FILES} more files</p>}
    {error && <p role="alert">{error}</p>}
    <div className="buddy-delegation-changes-actions">
      <button type="button" onClick={() => { setError(null); void navigate({ projectId: delegation.target_project, taskId: delegation.target_task, chatId: delegation.target_session, review: true }).catch(reason => setError(errorMessage(reason))); }}>Review diff</button>
      <button type="button" className="is-primary" disabled={state !== "idle"} onClick={merge}>{state === "merged" ? "Merged" : state === "merging" ? "Merging…" : "Merge"}</button>
    </div>
  </div>;
}
