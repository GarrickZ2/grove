import type { FrontmatterEntry, FrontmatterValue } from "./frontmatter";

function Value({ value }: { value: FrontmatterValue }) {
  if (typeof value === "string") {
    return <span className="whitespace-pre-wrap break-words">{value}</span>;
  }
  if (value.length === 0) return null;
  if (typeof value[0] === "string") {
    return (
      <span className="flex flex-wrap gap-1">
        {(value as string[]).map((item, i) => (
          <span
            key={i}
            className="rounded px-1.5 py-px text-[12px]"
            style={{ background: "color-mix(in srgb, var(--color-text) 7%, transparent)" }}
          >
            {item}
          </span>
        ))}
      </span>
    );
  }
  return <Rows entries={value as FrontmatterEntry[]} />;
}

function Rows({ entries }: { entries: FrontmatterEntry[] }) {
  return (
    <div className="grid grid-cols-[minmax(80px,max-content)_1fr] gap-x-4 gap-y-1.5">
      {entries.map((entry, i) => (
        <div key={i} className="contents">
          <div className="font-mono text-[12px] leading-5" style={{ color: "var(--color-text-muted)" }}>
            {entry.key}
          </div>
          <div className="min-w-0 text-[13px] leading-5" style={{ color: "var(--color-text)" }}>
            <Value value={entry.value} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** The frontmatter of a Markdown file, shown as properties above the body. */
export function MarkdownFrontmatter({ entries }: { entries: FrontmatterEntry[] }) {
  return (
    <div
      className="mx-auto mb-5 max-w-[78rem]"
      data-grove-frontmatter
    >
      <div
        className="rounded-lg px-4 py-3"
        style={{
          background: "color-mix(in srgb, var(--color-text) 3%, transparent)",
          border: "1px solid var(--color-border)",
        }}
      >
        <Rows entries={entries} />
      </div>
    </div>
  );
}
