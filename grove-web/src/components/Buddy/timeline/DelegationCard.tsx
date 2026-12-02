import { ChevronRight } from "lucide-react";
import type { BuddyDelegation } from "../../../api/buddies";
import { delegationStatusLabel, useNow } from "../delegations/delegationFormat";
import type { DelegationRow } from "./buddyTimelineState";
import { DelegationChanges } from "./DelegationChanges";

/** `home` is the Buddy's own Project: work done there has no branch to review or merge. */
export function DelegationCard({ row, delegation, onOpen, home }: { row: DelegationRow; delegation?: BuddyDelegation; onOpen: (id: string) => void; home?: string }) {
  const now = useNow(delegation?.status === "running");
  const status = delegation?.status ?? (row.failed ? "failed" : "running");
  const label = delegation ? delegationStatusLabel(delegation, now) : row.failed ? "Could not start" : "Starting subagent…";
  const content = <><span className={`buddy-delegation-dot is-${status}`} aria-hidden="true" /><span className="buddy-delegation-title">{delegation?.title || row.title}</span><span className={`buddy-delegation-status is-${status}${status === "running" ? " buddy-working" : ""}`}>{label}</span>{delegation && <ChevronRight size={14} aria-hidden="true" />}</>;
  const changes = delegation?.status === "done" && delegation.target_project !== home && delegation.target_task !== "_local";
  if (!delegation) return <div className="buddy-card buddy-delegation-card" role="status">{content}</div>;
  const open = <button type="button" className={changes ? "buddy-delegation-card" : "buddy-card buddy-delegation-card"} aria-label={`${delegation.title}: ${label}. Show delegation`} onClick={() => onOpen(delegation.id)}>{content}</button>;
  return changes ? <div className="buddy-card buddy-delegation-done">{open}<DelegationChanges delegation={delegation} /></div> : open;
}
