import { useMemo, type MouseEvent, type ReactNode } from "react";
import { ansiToHtml } from "../../../utils/ansi";
import { openExternalUrl } from "../../../utils/openExternal";
import type { AgentContentBlock } from "./agentContentBlocks";
import { SubagentLink } from "./SubagentLink";
import { linkUrls, terminalExitLabel, toolDetailInput, toolOutputTexts } from "./toolCallText";
import { formatToolInputValue, toolCallChipTone, type ToolCallContentData, type ToolCallInputData } from "./toolCallReducer";

const TEXT = "m-0 whitespace-pre-wrap break-words font-mono text-[11px] leading-[1.5]";

/** Every input and output sits in this one frame, which scrolls past its height. */
function DetailSection({ title, meta, failed = false, children }: { title: string; meta?: string; failed?: boolean; children: ReactNode }) {
  return (
    <section>
      <div className="mb-1.5 flex items-baseline justify-between gap-3 text-xs">
        <h4 className="font-medium">{title}</h4>
        {meta && <span className="min-w-0 truncate text-[11px] text-[var(--color-text-muted)]">{meta}</span>}
      </div>
      <div
        role="region"
        aria-label={title}
        tabIndex={0}
        className={`max-h-72 divide-y divide-[color-mix(in_srgb,var(--color-border)_55%,transparent)] overflow-auto rounded-lg border bg-[var(--color-bg)] text-[var(--color-text)] [&_img]:max-h-64 ${
          failed
            ? "border-[color-mix(in_srgb,var(--color-warning)_35%,var(--color-border))]"
            : "border-[color-mix(in_srgb,var(--color-border)_60%,transparent)]"
        }`}
      >
        {children}
      </div>
    </section>
  );
}

function InputField({ field }: { field: ToolCallInputData }) {
  const value = useMemo(() => formatToolInputValue(field.value), [field.value]);
  const multiline = value.includes("\n");
  return (
    <div className={multiline ? "px-3 py-2" : "grid grid-cols-[96px_minmax(0,1fr)] gap-3 px-3 py-2"}>
      <dt className={`min-w-0 break-words text-[11px] leading-[1.5] text-[var(--color-text-muted)] ${multiline ? "mb-1" : ""}`}>{field.label.replace(/^Parameters\s*·\s*/i, "")}</dt>
      <dd className={`min-w-0 ${TEXT}`}>{value}</dd>
    </div>
  );
}

function OutputText({ text }: { text: string }) {
  const parts = useMemo(() => toolOutputTexts(text).map((part) => linkUrls(ansiToHtml(part))), [text]);
  const openLink = (event: MouseEvent<HTMLElement>) => {
    const link = (event.target as HTMLElement).closest("a");
    if (!link) return;
    event.preventDefault();
    openExternalUrl(link.href);
  };
  return parts.map((html, index) => (
    <pre
      key={index}
      onClick={openLink}
      className={`px-3 py-2 [&_a:hover]:underline [&_a]:text-[var(--color-highlight)] ${TEXT}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  ));
}

/** Render a diff string with +/-/@@ line coloring. */
function DiffText({ diff }: { diff: string }) {
  return (
    <pre className={`px-3 py-2 ${TEXT}`}>
      {diff.split("\n").map((line, i) => {
        // File headers are muted, with no +/- coloring.
        const isHeader = /^(\+\+\+|---|diff --git|index )/.test(line);
        const cls = line.startsWith("@@")
          ? "text-[var(--color-text-muted)]"
          : isHeader
            ? "text-[var(--color-text-muted)] opacity-70"
            : line.startsWith("+")
              ? "text-[var(--color-success)] bg-[color-mix(in_srgb,var(--color-success)_8%,transparent)]"
              : line.startsWith("-")
                ? "text-[var(--color-error)] bg-[color-mix(in_srgb,var(--color-error)_8%,transparent)]"
                : "";
        return <span key={i} className={`block ${cls}`}>{line || " "}</span>;
      })}
    </pre>
  );
}

/** What a tool call was given and what it returned, the same way for every tool. */
export function ToolCallDetail({ status, input, output, content, legacyDiff, renderMedia }: {
  status: string;
  input?: ToolCallInputData[];
  output?: ToolCallContentData[];
  /** Text of history saved before outputs were structured. */
  content?: string;
  legacyDiff?: string;
  renderMedia: (block: Exclude<AgentContentBlock, { type: "text" }>) => ReactNode;
}) {
  const fields = toolDetailInput(input, output);
  const tone = toolCallChipTone(status);
  const parts: ReactNode[] = [];
  const meta: string[] = [];
  output?.forEach((item, index) => {
    if (item.type === "terminal") {
      if (item.truncated) meta.push("Earlier output truncated");
      const exit = terminalExitLabel(item);
      if (exit) meta.push(exit);
      if (item.output) parts.push(<OutputText key={index} text={item.output} />);
      else if (item.output === undefined && !item.exit_status) {
        parts.push(<div key={index} className={`px-3 py-2 text-[var(--color-text-muted)] ${TEXT}`}>Terminal output is unavailable.</div>);
      }
    } else if (item.type === "diff") {
      parts.push(<DiffText key={index} diff={item.display_text || item.path} />);
    } else if (item.type === "session") {
      parts.push(<div key={index} className="px-3 py-2"><SubagentLink sessionId={item.session_id} /></div>);
    } else if (item.content.type === "text") {
      if (item.content.text.trim()) parts.push(<OutputText key={index} text={item.content.text} />);
    } else {
      parts.push(<div key={index} className="px-3 py-2">{renderMedia(item.content)}</div>);
    }
  });
  if (legacyDiff) parts.push(<DiffText key="legacy" diff={legacyDiff} />);
  else if (!output?.length && content?.trim()) parts.push(<OutputText key="legacy" text={content} />);

  return (
    <div className="space-y-3">
      {fields.length > 0 && (
        <DetailSection title="Input">
          <dl className="m-0 divide-y divide-[color-mix(in_srgb,var(--color-border)_55%,transparent)]">
            {fields.map((field, index) => <InputField key={`${field.label}:${index}`} field={field} />)}
          </dl>
        </DetailSection>
      )}
      <DetailSection title="Output" meta={meta.join(" · ")} failed={tone === "warning"}>
        {parts.length > 0 ? parts : (
          <div className={`px-3 py-2 text-[var(--color-text-muted)] ${TEXT}`}>{tone === "running" || status === "pending" ? "Waiting for output…" : "No output"}</div>
        )}
      </DetailSection>
    </div>
  );
}
