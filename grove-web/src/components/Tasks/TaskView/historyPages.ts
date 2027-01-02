import type { ChatMessage } from "./TaskChat";
import { flattenSubagentMessages, updateSubagent, type SubagentMessage } from "./subagents";

/** Which part of a Chat's history is loaded. */
export interface LoadedHistory {
  /** Number of the first loaded record; 0 when nothing comes before it. */
  start: number;
  /** Messages put in front of those loaded first. Positions count from the latter, so they never shift. */
  prepended: number;
  /** Subagents of the whole session, those of earlier turns included. */
  subagents: SubagentMessage[];
}

/**
 * Put an earlier page in front of the loaded messages. What the loaded part
 * only continues (a Subagent's card, a message to it) belongs where the
 * earlier page started it; its place stays behind, so no position shifts.
 */
export function prependPage(page: ChatMessage[], loaded: ChatMessage[]): ChatMessage[] {
  let earlier = page;
  const cards = new Set(flattenSubagentMessages(page).flatMap((message) => message.type === "subagent" ? [message.sessionId] : []));
  const merge = (card: SubagentMessage) => {
    // What it already has nested may be known to the page as well.
    const nested = card.messages.filter((message): message is SubagentMessage => message.type === "subagent" && cards.has(message.sessionId));
    for (const child of nested) merge(child);
    const own = card.messages.filter((message) => !nested.includes(message as SubagentMessage));
    earlier = updateSubagent(earlier, card.sessionId, (before) => {
      const exchanges = new Set(own.flatMap((message) => message.type === "session_exchange" ? [message.id] : []));
      return {
        ...before,
        ...Object.fromEntries(Object.entries(card).filter(([, value]) => value !== undefined)),
        activity: card.activity ?? (own.some((message) => message.type === "assistant" || message.type === "tool") ? undefined : before.activity),
        messages: [...before.messages.filter((message) => message.type !== "session_exchange" || !exchanges.has(message.id)), ...own],
      };
    });
  };
  const rest = loaded.map((message): ChatMessage => {
    if (message.type === "subagent") {
      if (cards.has(message.sessionId)) merge(message);
      else if (cards.has(message.parentSessionId)) {
        earlier = updateSubagent(earlier, message.parentSessionId, (parent) => ({ ...parent, messages: [...parent.messages, message] }));
        cards.add(message.sessionId);
      } else return message;
      return { type: "moved" };
    }
    if (message.type === "session_exchange") {
      const card = [message.recipient, message.sender].find((id) => id !== undefined && cards.has(id));
      if (!card) return message;
      earlier = updateSubagent(earlier, card, (child) => ({ ...child, messages: [...child.messages, message] }));
      return { type: "moved" };
    }
    return message;
  });
  // A plan of an earlier turn shows only while nothing later replaced it.
  const plans = new Set(rest.flatMap((message) => message.type === "plan_document" ? [message.plan.plan_id] : []));
  return [
    ...earlier.map((message): ChatMessage => message.type === "plan_document" && plans.has(message.plan.plan_id) ? { type: "moved" } : message),
    ...rest,
  ];
}
