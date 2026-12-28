import { parseGroveMetaSegments } from "../../../utils/groveMeta";

/*
 * Who sent a user message that the user didn't type. Read from the envelope
 * the message arrived in, else from its `sender` id; the id itself is never
 * shown.
 */

export type MessageSenderKind = "session" | "reminder" | "buddy" | "group" | "app" | "automation" | "plugin" | "im" | "unknown";

export interface MessageSender {
  kind: MessageSenderKind;
  name: string;
  /** What kind of sender it is, unless the name already says so. */
  type?: string;
  /** The sending Session, for its own icon and current title. */
  chatId?: string;
  agent?: string;
  buddy?: { id: string; avatar: string | null };
}

/** Envelopes that only say who sent the message: the sender line shows them. */
export const SENDER_ENVELOPES: ReadonlySet<string> = new Set([
  "agent_inject_send", "agent_inject_reply", "user_remind", "buddy_message", "group_message", "mcp_message", "plugin_inject",
]);

const str = (value: unknown): string => typeof value === "string" ? value : "";

const named = (kind: MessageSenderKind, name: string, type: string): MessageSender =>
  name ? { kind, name, type } : { kind, name: type };

function fromEnvelope(content: string): MessageSender | null {
  for (const segment of parseGroveMetaSegments(content)) {
    if (segment.kind !== "meta" || segment.envelope.v !== 1) continue;
    const { type, data, source } = segment.envelope;
    const session = { chatId: str(data.sid) || undefined, agent: str(data.agent) || undefined };
    switch (type) {
      case "agent_inject_send":
        return { ...named("session", str(data.name), "Session"), ...session };
      case "agent_inject_reply":
        return { ...named("session", str(data.name), "Reply"), ...session };
      case "user_remind":
        return { ...named("reminder", str(data.name), "Reminder"), ...session };
      case "buddy_message":
        return { ...named("buddy", str(data.name), "Buddy"), buddy: { id: str(data.buddy_id), avatar: str(data.avatar) || null } };
      case "group_message":
        return named("group", str(data.name), "Buddy Group");
      case "mcp_message":
        return named("app", str(data.app), "MCP");
      case "plugin_inject":
        return named("plugin", source?.plugin_name || str(data.plugin_name), "Plugin");
    }
  }
  return null;
}

/** The sender of a user message, or null when the user sent it. `senderName` is Grove's name for the id. */
export function messageSender(sender: string | undefined, content: string, senderName?: string): MessageSender | null {
  const found = fromEnvelope(content);
  // An envelope without a name leaves only the kind; Grove may know the name.
  if (found) return found.type || !senderName ? found : { ...found, name: senderName, type: found.name };
  if (!sender || sender === "user") return null;
  const [scheme, id] = sender.split(":", 2);
  switch (scheme) {
    case "agent": return { ...named("session", senderName ?? "", "Session"), chatId: id };
    case "user": return { kind: "reminder", name: "Reminder" };
    case "buddy": return named("buddy", senderName ?? "", "Buddy");
    case "group": return named("group", senderName ?? "", "Buddy Group");
    case "mcp": return named("app", senderName ?? "", "MCP");
    case "automation": return named("automation", senderName ?? "", "Automation");
    case "plugin": return named("plugin", senderName ?? "", "Plugin");
    case "connect": return { kind: "im", name: "IM Connect" };
    default: return { kind: "unknown", name: "Unknown Sender" };
  }
}
