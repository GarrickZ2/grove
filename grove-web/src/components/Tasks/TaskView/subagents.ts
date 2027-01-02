import type { ChatMessage, ServerEvent } from "./TaskChat";
import { appendTextContentBlock, type AgentContentBlock } from "./agentContentBlocks";
import { interruptCompactions } from "./compactionReducer";

export interface SubagentMessage {
  type: "subagent";
  sessionId: string;
  parentSessionId: string;
  title?: string;
  description?: string;
  capabilities?: { cancel?: object | null };
  state?: { state: string };
  cwd?: string;
  messages: ChatMessage[];
  /** What it did last, when its work itself is not loaded. */
  activity?: { text: string; tool: boolean };
}

export interface SessionExchangeMessage {
  type: "session_exchange";
  id: string;
  sender?: string;
  recipient?: string;
  senderTitle?: string;
  recipientTitle?: string;
  blocks: AgentContentBlock[];
}

export function flattenSubagentMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.flatMap((message) => message.type === "subagent"
    ? [message, ...flattenSubagentMessages(message.messages)] : [message]);
}

export function mapSubagentMessages(messages: ChatMessage[], map: (message: ChatMessage) => ChatMessage): ChatMessage[] {
  return messages.map((message) => map(message.type === "subagent"
    ? { ...message, messages: mapSubagentMessages(message.messages, map) } : message));
}

/** Reconnect starts with unconfirmed activity. Live child snapshots restore it;
 * a restarted Agent must never resurrect historical spinners or controls.
 * Settled states (finished, or idle after a turn) have neither, so they stay. */
export function resetSubagentActivity(messages: ChatMessage[]): ChatMessage[] {
  return mapSubagentMessages(messages, (message) => {
    if (message.type !== "subagent") return message;
    const settled = ["idle", "_completed", "_failed", "_cancelled"].includes(message.state?.state ?? "");
    return { ...message, capabilities: undefined, state: settled ? message.state : { state: "unknown" } };
  });
}

function updateChild(messages: ChatMessage[], id: string, update: (child: SubagentMessage) => SubagentMessage): ChatMessage[] {
  return messages.map((message) => {
    if (message.type !== "subagent") return message;
    if (message.sessionId === id) return update(message);
    const children = updateChild(message.messages, id, update);
    return { ...message, messages: children };
  });
}

const REQUEST_EVENTS = new Set(["permission_request", "permission_response", "ask_form", "elicitation_request", "elicitation_resolved", "elicitation_validation_error", "elicitation_complete"]);

/** Whether a Subagent's own work is here, not only messages and requests. */
export function hasSubagentWork(child: SubagentMessage): boolean {
  return child.messages.some((message) => message.type === "assistant" || message.type === "tool" || message.type === "thinking" || message.type === "child_plan");
}

/** Show what the server reports each Subagent did last. */
export function withSubagentActivity(messages: ChatMessage[], activity: Record<string, string> | undefined): ChatMessage[] {
  if (!activity || Object.keys(activity).length === 0) return messages;
  return mapSubagentMessages(messages, (message) => message.type === "subagent" && activity[message.sessionId] && !hasSubagentWork(message)
    // Live text starts over from here: where this text ends is unknown.
    ? { ...message, activity: { text: activity[message.sessionId], tool: true } } : message);
}

/** A reloaded history has no Subagent work; keep what was already opened. */
export function keepSubagentWork(previous: ChatMessage[], next: ChatMessage[]): ChatMessage[] {
  const opened = new Map(flattenSubagentMessages(previous).flatMap((message) =>
    message.type === "subagent" && hasSubagentWork(message) ? [[message.sessionId, message] as const] : []));
  if (opened.size === 0) return next;
  return mapSubagentMessages(next, (message) => {
    const before = message.type === "subagent" && !hasSubagentWork(message) ? opened.get(message.sessionId) : undefined;
    return before && message.type === "subagent" ? { ...message, messages: withMissing(before.messages, message.messages) } : message;
  });
}

const messageIdentity = (message: ChatMessage): string | undefined => {
  switch (message.type) {
    case "subagent": return `subagent:${message.sessionId}`;
    case "session_exchange": case "permission": case "ask_form": case "elicitation": return `${message.type}:${message.id}`;
    default: return undefined;
  }
};

/** `messages`, and those of `others` it does not have yet. */
function withMissing(messages: ChatMessage[], others: ChatMessage[]): ChatMessage[] {
  const known = new Set(messages.map(messageIdentity));
  return [...messages, ...others.filter((message) => {
    const id = messageIdentity(message);
    return id !== undefined && !known.has(id);
  })];
}

/** Put a Subagent's loaded work on its card. The card's own state stays: it can be newer. */
export function withSubagentHistory(card: SubagentMessage, events: ServerEvent[], reduce: (messages: ChatMessage[], event: ServerEvent) => ChatMessage[]): SubagentMessage {
  let loaded: ChatMessage[] = [{ ...card, messages: [], activity: undefined }];
  for (const event of events) loaded = reduce(loaded, event);
  const fresh = loaded.find((message): message is SubagentMessage => message.type === "subagent" && message.sessionId === card.sessionId);
  if (!fresh) return card;
  const present = new Map(card.messages.map((message) => [messageIdentity(message), message]));
  const named = (message: SessionExchangeMessage): SessionExchangeMessage => ({
    ...message,
    senderTitle: message.senderTitle ?? (message.sender === card.sessionId ? card.title : undefined),
    recipientTitle: message.recipientTitle ?? (message.recipient === card.sessionId ? card.title : undefined),
  });
  const messages = fresh.messages.map((message): ChatMessage => {
    const before = present.get(messageIdentity(message));
    if (message.type === "subagent" && before?.type === "subagent") return before;
    if (message.type === "session_exchange" && before?.type === "session_exchange") {
      return named({ ...message, senderTitle: message.senderTitle ?? before.senderTitle, recipientTitle: message.recipientTitle ?? before.recipientTitle });
    }
    return message.type === "session_exchange" ? named(message) : message;
  });
  return { ...card, activity: undefined, messages: withMissing(messages, card.messages) };
}

/** Change one Subagent's card, wherever it is. */
export function updateSubagent(messages: ChatMessage[], id: string, update: (child: SubagentMessage) => SubagentMessage): ChatMessage[] {
  return updateChild(messages, id, update);
}

export function reduceSubagentEvent(messages: ChatMessage[], event: ServerEvent, reduce: (messages: ChatMessage[], event: ServerEvent) => ChatMessage[]): ChatMessage[] {
  if (event.type === "subagent_activity") {
    if (typeof event.session_id !== "string" || typeof event.text !== "string") return messages;
    return updateChild(messages, event.session_id, (child) => ({
      ...child,
      activity: event.append
        ? { text: ((child.activity && !child.activity.tool ? child.activity.text : "") + event.text).slice(0, 400), tool: false }
        : { text: event.text, tool: true },
    }));
  }
  if (event.type === "subagent_event") {
    if (typeof event.session_id !== "string" || !event.event || event.event.type === "subagent_event") return messages;
    return updateChild(messages, event.session_id, (child) => {
      // Only child Todos belong in the activity transcript. Root Todos are
      // restored separately into the composer panel by TaskChat.
      if (event.event.type === "plan_update") {
        const entry: ChatMessage = { type: "child_plan", entries: event.event.entries ?? [] };
        const index = child.messages.findIndex((message) => message.type === "child_plan");
        return { ...child, messages: index < 0 ? [...child.messages, entry] : child.messages.map((message, i) => i === index ? entry : message) };
      }
      return { ...child, ...(REQUEST_EVENTS.has(event.event.type) ? {} : { activity: undefined }), messages: reduce(child.messages, event.event) };
    });
  }
  if (event.type === "subagent_update") {
    if (typeof event.session_id !== "string" || typeof event.parent_session_id !== "string" || event.session_id === event.parent_session_id) return messages;
    const patch = (child: SubagentMessage): SubagentMessage => {
      const next = { ...child };
      for (const key of ["title", "description", "capabilities", "state", "cwd"] as const) {
        if (Object.prototype.hasOwnProperty.call(event, key)) Object.assign(next, { [key]: event[key] ?? undefined });
      }
      if (next.state?.state && next.state.state !== "running" && next.state.state !== "requires_action") {
        next.messages = next.messages.map((message) => message.type === "assistant" || message.type === "thinking" ? { ...message, complete: true } : message);
      }
      if (["idle", "_completed", "_failed", "_cancelled"].includes(next.state?.state ?? "")) {
        next.messages = interruptCompactions(next.messages);
      }
      return next;
    };
    if (flattenSubagentMessages(messages).some((message) => message.type === "subagent" && message.sessionId === event.session_id)) {
      return updateChild(messages, event.session_id, patch);
    }
    // A reconnect snapshot can update a visible card, but cannot move an old
    // finished/idle child into the current turn. Active work keeps its controls.
    if (event.snapshot && !["running", "requires_action"].includes(event.state?.state)) return messages;
    // Split parent text at delegation, preserving chronology during streaming.
    let before = messages.map((message) => (message.type === "assistant" || message.type === "thinking") ? { ...message, complete: true } : message);
    // A message to it that arrived before the card moves onto the card.
    const early = (message: ChatMessage) => message.type === "session_exchange" && (message.recipient === event.session_id || message.sender === event.session_id);
    const child = patch({ type: "subagent", sessionId: event.session_id, parentSessionId: event.parent_session_id, messages: before.filter(early) });
    if (child.messages.length) before = before.filter((message) => !early(message));
    if (flattenSubagentMessages(before).some((message) => message.type === "subagent" && message.sessionId === event.parent_session_id)) {
      return updateChild(before, event.parent_session_id, (parent) => ({ ...parent, messages: [...parent.messages, child] }));
    }
    return [...before, child];
  }
  if (event.type === "session_message") {
    if (typeof event.id !== "string") return messages;
    const all = flattenSubagentMessages(messages);
    const previous = all.find((message): message is SessionExchangeMessage => message.type === "session_exchange" && message.id === event.id);
    const blocks = Object.prototype.hasOwnProperty.call(event, "content")
      ? (Array.isArray(event.content) ? event.content as AgentContentBlock[] : []) : undefined;
    const sender = event.sender ?? previous?.sender;
    const recipient = event.recipient ?? previous?.recipient;
    const titleOf = (sessionId: string | undefined) => all.find((message): message is SubagentMessage => message.type === "subagent" && message.sessionId === sessionId)?.title;
    const next: SessionExchangeMessage = {
      type: "session_exchange", id: event.id, sender, recipient,
      senderTitle: titleOf(sender) ?? previous?.senderTitle, recipientTitle: titleOf(recipient) ?? previous?.recipientTitle,
      blocks: blocks === undefined ? previous?.blocks ?? [] : event.append ? blocks.reduce((content, block) => block.type === "text" ? appendTextContentBlock(content, "", block.text) : [...content, block], previous?.blocks ?? []) : blocks,
    };
    if (previous) return mapSubagentMessages(messages, (message) => message === previous ? next : message);
    const settled = messages.map((message) => message.type === "assistant" || message.type === "thinking" ? { ...message, complete: true } : message);
    // A message to or from a Subagent belongs on its card, not in the timeline.
    const child = exchangeChild(next, all);
    return child ? updateChild(settled, child, (card) => ({ ...card, messages: [...card.messages, next] })) : [...settled, next];
  }
  return messages;
}

/** The Subagent card a message belongs on: the one it went to, else the one that sent it. */
function exchangeChild(message: SessionExchangeMessage, all: ChatMessage[]): string | undefined {
  const cards = new Set(all.flatMap((m) => m.type === "subagent" ? [m.sessionId] : []));
  return [message.recipient, message.sender].find((id): id is string => !!id && cards.has(id));
}

export function subagentStatus(child: SubagentMessage, connected: boolean): string {
  const pending = flattenSubagentMessages(child.messages).some((message) => (message.type === "permission" || (message.type === "elicitation" && !message.snapshot.opened)) && !message.resolved);
  if (["_completed", "_failed", "_cancelled"].includes(child.state?.state ?? "")) {
    return child.state!.state === "_completed" ? "Completed" : child.state!.state === "_failed" ? "Failed" : "Cancelled";
  }
  if (!connected) return child.state?.state === "idle" ? "Idle" : "Status unknown";
  if (pending) return "Needs your input";
  switch (child.state?.state) {
    case "running": return "Running";
    case "idle": return "Idle";
    case "requires_action": return "Needs your input";
    case "_completed": return "Completed";
    case "_failed": return "Failed";
    case "_cancelled": return "Cancelled";
    default: return "Status unknown";
  }
}

/** One short, plain-text activity line; full Markdown belongs in the detail view. */
export function subagentPreview(child: SubagentMessage): string {
  if (child.activity?.text.trim()) return plainPreview(child.activity.text);
  const latest = [...child.messages].reverse().find((message) => (message.type === "assistant" && message.content.trim()) || message.type === "tool");
  const text = latest?.type === "assistant" ? latest.content
    : latest?.type === "tool" ? latest.name || latest.title : child.description?.startsWith("Delegated task for ") ? "Waiting for activity" : child.description || "Waiting for activity";
  return plainPreview(text);
}

function plainPreview(text: string): string {
  return text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[`*~]/g, "").replace(/(^|\s)#{1,6}\s+/g, "$1").replace(/\s+/g, " ").trim().slice(0, 180);
}

export function sessionExchangeText(message: SessionExchangeMessage): string {
  return message.blocks.map((block) => block.type === "text" ? block.text : "").join("\n");
}

export function sessionExchangePreview(message: SessionExchangeMessage): string {
  return plainPreview(sessionExchangeText(message));
}

/** Names the other side of the exchange; session ids mean nothing to a reader. */
export function sessionExchangeLabel(message: SessionExchangeMessage): string {
  const { senderTitle, recipientTitle } = message;
  if (senderTitle && recipientTitle) return `${senderTitle} → ${recipientTitle}`;
  if (senderTitle) return `From ${senderTitle}`;
  if (recipientTitle) return `To ${recipientTitle}`;
  return "Agent communication";
}

export const sessionExchangeExpansionKey = (id: string) => `exchange:${id}`;
