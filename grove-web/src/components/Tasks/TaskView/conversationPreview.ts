import { parseGroveMetaSegments, type GroveMetaEnvelope, type GroveMetaSegment } from "../../../utils/groveMeta";
import { resolvePluginMeta } from "../../../utils/pluginMeta";
import { envelopeLabel, MENTION_FILE, mentionChipSpec } from "./chipSpec";
import { SENDER_ENVELOPES } from "./messageSender";

// Grove's own notes to the Agent; mentioned Buddies are already named in the text.
const HIDDEN_ENVELOPES = new Set(["grove_session_init", "buddy_mentions"]);

const str = (value: unknown): string => typeof value === "string" ? value : "";

/** True for an envelope the message body doesn't show: Grove's own, or one the sender line covers. */
export function isSilentEnvelope(envelope: GroveMetaEnvelope): boolean {
  return envelope.v === 1 && (HIDDEN_ENVELOPES.has(envelope.type) || SENDER_ENVELOPES.has(envelope.type));
}

/** What an envelope reads as in the message, in words. */
export function readableEnvelopeText(envelope: GroveMetaEnvelope): string {
  if (isSilentEnvelope(envelope)) return "";
  const chip = mentionChipSpec(envelope);
  if (chip) return [chip.verb, chip.label].filter(Boolean).join(" ");
  if (envelope.type === "preview_comment") return str(envelope.data.comment) || "Preview comment";
  if (envelope.type === "review_comment") return str(envelope.data.content) || "Review comment";
  if (envelope.type.startsWith("plugin:")) {
    const meta = resolvePluginMeta(envelope);
    if (meta?.display === "hidden") return "";
    // Without a template, a plugin's own text is what its docs promise to show.
    return meta?.title || envelope.systemPrompt || envelopeLabel(envelope);
  }
  return envelopeLabel(envelope);
}

/** Copied text names a file or page by where it is, not just by its label. */
function copiedEnvelopeText(envelope: GroveMetaEnvelope): string {
  if (envelope.v === 1 && envelope.type === MENTION_FILE) return envelope.systemPrompt;
  return (envelope.type === "browser_tab" && mentionChipSpec(envelope)?.title) || readableEnvelopeText(envelope);
}

/** The message as sent, less what a Buddy group's wake-up wraps around the
 * conversation it delivers: that part is for the Agent. */
export function messageBodySegments(value: string): GroveMetaSegment[] {
  const segments = parseGroveMetaSegments(value);
  if (!segments.some((segment) => segment.kind === "meta" && segment.envelope.type === "group_message")) return segments;
  const said = /<group-history-(\w+)>\n([\s\S]*?)\n<\/group-history-\1>/.exec(value);
  return said ? [{ kind: "text", content: said[2] }] : [];
}

function bodyText(value: string, read: (envelope: GroveMetaEnvelope) => string): string {
  return messageBodySegments(value)
    .map((segment) => segment.kind === "text" ? segment.content : read(segment.envelope))
    .join("")
    .trim();
}

/** The message body as a person reads it, for search and previews. */
export function readableConversationText(value: string): string {
  return bodyText(value, readableEnvelopeText);
}

/** The message body as plain text to use elsewhere: the clipboard, or a shell command. */
export function copyableConversationText(value: string): string {
  return bodyText(value, copiedEnvelopeText);
}

/** Plain-text counterpart of the message body for minimap previews and labels. */
export function compactConversationText(value: string, limit = 220): string {
  // Parse before clipping: bootstrap instructions can be much longer than the
  // preview, leaving no room for the actual prompt if truncated first.
  const compact = readableConversationText(value).replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length > limit ? `${compact.slice(0, limit - 1)}…` : compact;
}
