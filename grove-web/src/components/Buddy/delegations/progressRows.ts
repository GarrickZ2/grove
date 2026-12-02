import { friendlyStep } from "../timeline/activityLabels";
import type { BuddyTimelineState } from "../timeline/buddyTimelineState";

/** Rows kept in the card; older ones are a click away in the session itself. */
const SHOWN_ROWS = 12;

export type ProgressRow = { id: string; kind: "text"; content: string } | { id: string; kind: "step"; label: string; live: boolean };

function workedFor(started: number, ended: number): string {
  const seconds = Math.max(0, Math.round((ended - started) / 1000));
  return `Worked for ${seconds >= 60 ? `${Math.floor(seconds / 60)}m ` : ""}${seconds % 60}s`;
}

/** What the subagent said and did, in order. Prompts are left out (the first is the brief),
 *  and so is the text already shown as the delegation's result. */
export function progressRows(timeline: BuddyTimelineState, result: string | null = null): ProgressRow[] {
  const shown = result?.trim();
  const rows: ProgressRow[] = [];
  for (const row of timeline.rows) {
    if (row.kind === "activity") {
      const live = !row.ended && timeline.busy;
      rows.push({ id: row.id, kind: "step", live, label: live ? friendlyStep(row.steps.at(-1)?.title ?? "") : workedFor(row.started, row.ended ?? row.started) });
    } else if (row.kind === "message") {
      const message = timeline.messages[row.index];
      if (message?.type === "assistant" && message.content.trim() && message.content.trim() !== shown) rows.push({ id: row.id, kind: "text", content: message.content });
    }
  }
  return rows.slice(-SHOWN_ROWS);
}

