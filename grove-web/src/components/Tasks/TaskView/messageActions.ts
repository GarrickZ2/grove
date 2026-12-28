import type { ChatMessage } from "./TaskChat";

/** Show actions only on the final assistant message of a finished turn. */
export function showMessageActions(messages: ChatMessage[], index: number, isBusy: boolean): boolean {
  if (messages[index]?.type !== "assistant") return true;
  const nextUser = messages.findIndex((message, i) => i > index && message.type === "user");
  if (isBusy && nextUser < 0) return false;
  return !messages.slice(index + 1, nextUser < 0 ? undefined : nextUser).some(
    (message) => message.type === "assistant" && (message.content.trim() || message.blocks?.some((block) => block.type !== "text")),
  );
}

/**
 * Where a fork that ends with the reply at `index` starts from: `null` for the
 * whole session, a session cursor for an earlier reply, `undefined` when the
 * Agent offers no fork there.
 */
export function forkTarget(messages: ChatMessage[], index: number): string | null | undefined {
  if (messages[index]?.type !== "assistant") return undefined;
  const next = messages.slice(index + 1).find((message) => message.type === "user");
  if (next?.type !== "user") return null;
  const reply = messages[index];
  return next.forkCursor ?? (reply.type === "assistant" ? reply.endCursor : undefined);
}

/** The reply that ends the latest turn, or -1 when it has none. */
function latestReply(messages: ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.type === "user") return -1;
    if (message.type === "assistant" && (message.content.trim() || message.blocks?.some((block) => block.type !== "text"))) return i;
  }
  return -1;
}

/**
 * Apply a `fork_point` event: the Agent can fork (`available`) or rewind
 * (`rewind`) right before the latest user message. A cursor already placed is
 * updated where it is; one that offers neither is withdrawn. With `end` the
 * cursor lies after the latest reply instead, for when the message that
 * follows gets none of its own.
 */
export function reduceForkPoint(messages: ChatMessage[], event: { type: string; cursor_id?: unknown; available?: unknown; rewind?: unknown; end?: unknown }): ChatMessage[] {
  const cursor = typeof event.cursor_id === "string" ? event.cursor_id : undefined;
  if (!cursor) return messages;
  const fork = event.available === true;
  const rewind = event.rewind === true;
  const ended = messages.findIndex((message) => message.type === "assistant" && message.endCursor === cursor);
  if (event.end === true || ended >= 0) {
    const reply = ended >= 0 ? ended : latestReply(messages);
    if (reply < 0 || (ended < 0 && !fork)) return messages;
    return messages.map((message, i) => i === reply && message.type === "assistant" ? { ...message, endCursor: fork ? cursor : undefined } : message);
  }
  const placed = messages.findIndex((message) => message.type === "user" && (message.forkCursor === cursor || message.rewindCursor === cursor));
  const index = placed >= 0 ? placed : messages.map((message) => message.type).lastIndexOf("user");
  if (index < 0 || (placed < 0 && !fork && !rewind)) return messages;
  return messages.map((message, i) => {
    if (i !== index || message.type !== "user") return message;
    const forkCursor = fork ? cursor : message.forkCursor === cursor ? undefined : message.forkCursor;
    const rewindCursor = rewind ? cursor : message.rewindCursor === cursor ? undefined : message.rewindCursor;
    const known = message.placedCursors ?? [];
    const placedCursors = (fork || rewind) && !known.includes(cursor) ? [...known, cursor] : message.placedCursors;
    return { ...message, forkCursor, rewindCursor, placedCursors };
  });
}

export const REWIND_UNPLACED_NOTICE = "The Agent rewound this session to a point Grove can't show here. Reopen the session to see it as the Agent has it.";

/**
 * Apply a `session_rewound` event: the Agent removed the user message its
 * cursor lies before and everything after it. `placed`: the server cut the
 * history at the first message the cursor was placed before, withdrawn or
 * not, and the Chat drops the same; otherwise nothing is cut.
 */
export function reduceSessionRewound(messages: ChatMessage[], event: { type: string; cursor_id?: unknown; placed?: unknown }): ChatMessage[] {
  const cursor = typeof event.cursor_id === "string" ? event.cursor_id : undefined;
  const index = cursor && event.placed !== false
    ? messages.findIndex((message) => message.type === "user" && (message.placedCursors?.includes(cursor) || message.forkCursor === cursor || message.rewindCursor === cursor))
    : -1;
  if (index >= 0) return messages.slice(0, index);
  return [...messages, { type: "system", content: REWIND_UNPLACED_NOTICE }];
}
