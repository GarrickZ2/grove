import { Fragment, type ReactNode } from "react";
import { FileText, MessageSquareText, Puzzle, type LucideIcon } from "lucide-react";
import type { GroveMetaEnvelope } from "../../../utils/groveMeta";
import { resolvePluginMeta, type ResolvedPluginMeta } from "../../../utils/pluginMeta";
import { envelopeLabel, mentionChipSpec, promptPieces, promptPieceSpec, type PromptTokens } from "./chipSpec";
import { isSilentEnvelope, messageBodySegments } from "./conversationPreview";
import { MessageChip } from "./MessageChip";

/** The one card a message can hold: a comment, or what a plugin attached. */
function MessageCard({ Icon, emoji, title, note, end, children }: {
  Icon?: LucideIcon;
  emoji?: string;
  title: ReactNode;
  note?: string;
  end?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="message-card">
      <div className="message-card-head">
        {emoji ? <span>{emoji}</span> : Icon && <Icon size={13} aria-hidden="true" />}
        <span className="message-card-title">{title}</span>
        {note && <span className="message-card-note" title={note}>{note}</span>}
        {end && <span className="message-card-end">{end}</span>}
      </div>
      {children && <div className="message-card-body">{children}</div>}
    </div>
  );
}

function splitPath(path: string, name = path.split("/").pop() || ""): { name: string; dir: string } {
  return { name, dir: name && path.endsWith(`/${name}`) ? path.slice(0, -name.length - 1) : "" };
}

const str = (value: unknown): string => typeof value === "string" ? value : "";

function PreviewCommentCard({ data }: { data: Record<string, unknown> }) {
  const { name, dir } = splitPath(str(data.filePath), str(data.fileName) || undefined);
  const locator = (data.locator ?? {}) as { selector?: string; tagName?: string; text?: string };
  const element = locator.selector || locator.tagName || str(data.rendererId);
  const count = typeof data.index === "number" && typeof data.total === "number" && data.total > 1 ? ` ${data.index}/${data.total}` : "";
  return (
    <MessageCard Icon={MessageSquareText} title={name || "Preview"} note={dir} end={`Comment${count}`}>
      {str(data.comment)}
      {(locator.text || element) && <div className="message-card-meta truncate" title={element}>{locator.text || element}</div>}
    </MessageCard>
  );
}

function ReviewCommentCard({ data }: { data: Record<string, unknown> }) {
  const { name, dir } = splitPath(str(data.filePath));
  const { startLine, endLine } = data as { startLine?: number; endLine?: number };
  const lines = !startLine ? "" : !endLine || startLine === endLine ? `:L${startLine}` : `:L${startLine}-L${endLine}`;
  const inFile = !!name && data.commentType !== "project";
  return (
    <MessageCard Icon={MessageSquareText} title={inFile ? `${name}${lines}` : "Project"} note={inFile ? dir : undefined} end={`Comment #${String(data.id)}`}>
      {str(data.content)}
    </MessageCard>
  );
}

const META_TONE: Record<NonNullable<ResolvedPluginMeta["badge"]>["tone"], string> = {
  neutral: "var(--color-text-muted)",
  success: "var(--color-success)",
  warning: "var(--color-warning)",
  error: "var(--color-error)",
  info: "var(--color-info)",
};

function PluginCard({ meta }: { meta: ResolvedPluginMeta }) {
  const badge = meta.badge && <span style={{ color: META_TONE[meta.badge.tone] }}>{meta.badge.text}</span>;
  return (
    <MessageCard Icon={Puzzle} emoji={meta.icon} title={meta.title} end={badge || meta.pluginName}>
      {(meta.subtitle || meta.fields.length > 0) && <>
        {meta.subtitle}
        {meta.fields.length > 0 && (
          <dl className="message-card-fields">
            {meta.fields.map((field) => (
              <div key={field.label} className="contents"><dt>{field.label}</dt><dd>{field.value}</dd></div>
            ))}
          </dl>
        )}
      </>}
    </MessageCard>
  );
}

/** An envelope as a card on its own lines, or inline in the text. Null shows nothing. */
function envelopeNode(envelope: GroveMetaEnvelope): { block: boolean; node: ReactNode } | null {
  if (isSilentEnvelope(envelope)) return null;
  const { type, data } = envelope;
  const chip = mentionChipSpec(envelope);
  if (chip) return { block: false, node: <MessageChip spec={chip} /> };
  if (envelope.v === 1 && type === "preview_comment") return { block: true, node: <PreviewCommentCard data={data} /> };
  if (envelope.v === 1 && type === "review_comment") return { block: true, node: <ReviewCommentCard data={data} /> };
  if (type.startsWith("plugin:")) {
    const meta = envelope.v === 1 ? resolvePluginMeta(envelope) : null;
    if (meta?.display === "hidden") return null;
    if (meta?.display === "card") return { block: true, node: <PluginCard meta={meta} /> };
    if (meta) {
      const label = [meta.icon, meta.title, meta.badge?.text].filter(Boolean).join(" ");
      return { block: false, node: <MessageChip spec={{ label, title: meta.pluginName }} /> };
    }
    // Without a template, a plugin's own text is what its docs promise to show.
    if (envelope.systemPrompt) return { block: false, node: envelope.systemPrompt };
  }
  return { block: true, node: <MessageCard Icon={FileText} title={envelopeLabel(envelope)} /> };
}

/** A sent message's text, with its mentions, commands and attachment references as chips and its comments as cards. */
export function UserMessageBody({ content, tokens }: { content: string; tokens: PromptTokens }) {
  const nodes: ReactNode[] = [];
  let inline: ReactNode[] = [];
  const flush = () => {
    // Line breaks around a card or a hidden envelope separate nothing.
    while (typeof inline.at(-1) === "string") {
      const text = (inline.pop() as string).trimEnd();
      if (text) { inline.push(text); break; }
    }
    if (inline.length) nodes.push(<div key={`text-${nodes.length}`} className="whitespace-pre-wrap break-words">{inline}</div>);
    inline = [];
  };
  messageBodySegments(content).forEach((segment, index) => {
    if (segment.kind === "text") {
      const text = inline.length ? segment.content : segment.content.replace(/^\s*\n/, "");
      promptPieces(text, tokens).forEach((piece, at) => {
        if (piece.kind === "text") inline.push(piece.text);
        else inline.push(<MessageChip key={`${index}-${at}`} spec={promptPieceSpec(piece)} />);
      });
      return;
    }
    const shown = envelopeNode(segment.envelope);
    if (!shown) return;
    if (!shown.block) {
      inline.push(<span key={index}>{shown.node}</span>);
      return;
    }
    flush();
    nodes.push(<Fragment key={index}>{shown.node}</Fragment>);
  });
  flush();
  return <>{nodes}</>;
}
