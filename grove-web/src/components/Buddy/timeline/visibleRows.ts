import type { BuddyRow, BuddyTimelineState } from "./buddyTimelineState";

/**
 * Like TaskChat, a finished turn keeps only its answer: what the Buddy sent
 * with `say`, or else its last assistant message. Its activity line, intermediate assistant text and handled
 * approvals/questions drop out; the turn timing lives on the answer message.
 * The turn in progress stays whole so live work and pending requests remain
 * visible. Turns are bounded by user messages, including hidden prompts
 * (routines, delegation results), since each starts its own reply.
 */
export function visibleRows(state: BuddyTimelineState): BuddyRow[] {
  const isUser = (row: BuddyRow) => row.kind === "message" && state.messages[row.index]?.type === "user";
  const isAssistant = (row: BuddyRow) => row.kind === "message" && state.messages[row.index]?.type === "assistant";
  const turns: BuddyRow[][] = [[]];
  for (const row of state.rows) {
    if (isUser(row)) turns.push([row], []);
    else turns[turns.length - 1].push(row);
  }
  const lastTurn = turns.length - 1;
  return turns.flatMap((turn, index) => {
    // A quiet turn shows nothing of its own; only what still needs the user stays.
    if (turn.some(row => row.kind === "quiet")) return turn.filter(row => row.kind === "call" || ((row.kind === "approval" || row.kind === "question") && !row.resolved));
    // Once the Buddy speaks with `say`, its other text is working notes.
    const said = turn.some(row => row.kind === "say");
    if (index === lastTurn && state.busy) return said ? turn.filter(row => !isAssistant(row)) : turn;
    const answer = said ? undefined : [...turn].reverse().find(isAssistant);
    return turn.filter(row => row.kind === "activity" ? !row.ended : isAssistant(row) ? row === answer : (row.kind !== "approval" && row.kind !== "question") || !row.resolved);
  });
}
