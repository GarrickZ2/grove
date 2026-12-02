import { buildGroveMetaTag, parseGroveMetaSegments } from "../../utils/groveMeta";

/** Envelope type carrying the Buddy message a user's message answers. */
export const BUDDY_REPLY_TO = "buddy_reply_to";

export interface QuotedMessage { id: string; text: string }

const excerpt = (text: string, limit = 160) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

/** The prompt for a reply to one of the Buddy's messages: the quote rides ahead in an envelope. */
export function withReply(text: string, quote: QuotedMessage | null): string {
  if (!quote) return text;
  const quoted = excerpt(quote.text);
  return `${buildGroveMetaTag(BUDDY_REPLY_TO, { id: quote.id, text: quoted }, `The user is replying to your message: "${quoted}"`)}\n${text}`;
}

/** A sent message's text without the reply envelope, and what it quoted. */
export function readReply(content: string): { text: string; quote: string | null } {
  let quote: string | null = null;
  const text = parseGroveMetaSegments(content).map((segment) => {
    if (segment.kind === "text") return segment.content;
    if (segment.envelope.type !== BUDDY_REPLY_TO) return segment.raw;
    const value = (segment.envelope.data as { text?: unknown }).text;
    quote = typeof value === "string" ? value : "";
    return "";
  }).join("");
  return { text: quote === null ? content : text.replace(/^\n+/, ""), quote };
}
