import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BuddyDelegation } from "../../../api/buddies";
import { connectBuddySession } from "../../../api/buddySessionConnection";
import { MarkdownRenderer } from "../../ui/MarkdownRenderer";
import { progressRows } from "./progressRows";
import { restoreBuddyHistory } from "../timeline/buddySegmentHistory";
import { emptyBuddyTimeline, reduceBuddyEvent, type BuddyTimelineState } from "../timeline/buddyTimelineState";
import { useBuddyAt } from "../buddyMachine";

/** Turns loaded from the subagent's session: enough to follow the work without the whole history. */
const RECENT_TURNS = 3;

/** Watches the delegated session read-only while the card is open. */
function useDelegationTimeline(delegation: BuddyDelegation): { timeline: BuddyTimelineState; loaded: boolean; error: string | null } {
  const [state, setState] = useState<{ key: string; timeline: BuddyTimelineState; loaded: boolean; error: string | null }>({ key: "", timeline: emptyBuddyTimeline(), loaded: false, error: null });
  const at = useBuddyAt();
  const key = `${at ?? ""}|${delegation.target_project}|${delegation.target_task}|${delegation.target_session}`;
  useEffect(() => {
    const update = (change: (value: typeof state) => typeof state) => setState(previous => change(previous.key === key ? previous : { key, timeline: emptyBuddyTimeline(), loaded: false, error: null }));
    const dispose = connectBuddySession({ project_hash: delegation.target_project, local_task_id: delegation.target_task, active_session_id: delegation.target_session, at }, {
      history: (events, busy) => update(value => ({ ...value, loaded: true, error: null, timeline: { ...restoreBuddyHistory(events), busy } })),
      event: event => update(value => ({ ...value, timeline: reduceBuddyEvent(value.timeline, event) })),
      ready: () => {},
      error: message => update(value => ({ ...value, loaded: true, error: message })),
    }, { compact: false, recentTurns: RECENT_TURNS });
    return () => { dispose(); };
  }, [key, at, delegation.target_project, delegation.target_task, delegation.target_session]);
  return state.key === key ? state : { timeline: emptyBuddyTimeline(), loaded: false, error: null };
}

export function DelegationProgress({ delegation }: { delegation: BuddyDelegation }) {
  const { timeline, loaded, error } = useDelegationTimeline(delegation);
  const rows = progressRows(timeline, delegation.last_result);
  const scroller = useRef<HTMLDivElement>(null);
  const last = rows.at(-1);
  const tail = last ? (last.kind === "text" ? last.content.length : last.label) : null;
  // Follow the newest work, like a chat.
  useLayoutEffect(() => { const node = scroller.current; if (node) node.scrollTop = node.scrollHeight; }, [rows.length, tail]);
  if (!loaded) return <p className="buddy-muted buddy-working">Loading progress…</p>;
  if (error && !rows.length) return <p className="buddy-muted">{error}</p>;
  if (!rows.length) return <p className="buddy-muted">{timeline.busy ? <span className="buddy-working">Starting…</span> : "Nothing yet."}</p>;
  return <div ref={scroller} className="buddy-delegation-progress" role="log" aria-live="polite">
    {rows.map(row => row.kind === "text"
      ? <div key={row.id} className="buddy-delegation-md"><MarkdownRenderer content={row.content} /></div>
      : <p key={row.id} className={`buddy-delegation-step${row.live ? " buddy-working" : ""}`}>{row.label}</p>)}
  </div>;
}
