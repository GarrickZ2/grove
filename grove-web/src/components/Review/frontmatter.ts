/**
 * The YAML frontmatter at the top of a Markdown file (SKILL.md, memory
 * files, MDC rules): `---` on the first line, `---` again to close it.
 * Only the shapes those files use are read: `key: value`, nested keys under
 * an indented block, `[a, b]` and `- item` lists. Anything else is kept as
 * text, so nothing is ever dropped.
 */
export type FrontmatterValue = string | string[] | FrontmatterEntry[];
export interface FrontmatterEntry {
  key: string;
  value: FrontmatterValue;
}

export function splitFrontmatter(content: string): { entries: FrontmatterEntry[]; body: string } | null {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(content);
  if (!match) return null;
  const entries = parseBlock(match[1].split(/\r?\n/));
  if (entries.length === 0) return null;
  return { entries, body: content.slice(match[0].length) };
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function unquote(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1);
  }
  return v;
}

function scalar(raw: string): string | string[] {
  const v = raw.trim();
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1).trim();
    return inner ? inner.split(",").map(unquote).filter(Boolean) : [];
  }
  return unquote(v);
}

function parseBlock(lines: string[]): FrontmatterEntry[] {
  const entries: FrontmatterEntry[] = [];
  let i = 0;
  const base = lines.find((l) => l.trim() && !l.trim().startsWith("#"));
  const baseIndent = base ? indentOf(base) : 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || indentOf(line) !== baseIndent) {
      i += 1;
      continue;
    }
    const kv = /^([^:]+?):(?:\s+(.*)|\s*)$/.exec(trimmed);
    if (!kv) {
      entries.push({ key: "", value: trimmed });
      i += 1;
      continue;
    }
    const key = kv[1].trim();
    const rest = (kv[2] ?? "").trim();
    // The lines that belong to this key: everything indented deeper.
    const child: string[] = [];
    let j = i + 1;
    while (j < lines.length && (!lines[j].trim() || indentOf(lines[j]) > baseIndent || /^\s*- /.test(lines[j]) && indentOf(lines[j]) === baseIndent && !rest)) {
      child.push(lines[j]);
      j += 1;
    }
    if (rest && rest !== "|" && rest !== ">" && rest !== "|-" && rest !== ">-") {
      entries.push({ key, value: scalar(rest) });
    } else if (child.some((l) => l.trim().startsWith("- "))) {
      entries.push({ key, value: child.filter((l) => l.trim().startsWith("- ")).map((l) => unquote(l.trim().slice(2))) });
    } else if (rest) {
      // Block scalar (`|` / `>`): keep the text, folded for `>`.
      const text = child.map((l) => l.trim());
      entries.push({ key, value: rest.startsWith(">") ? text.join(" ").trim() : text.join("\n").trim() });
    } else if (child.some((l) => l.trim())) {
      entries.push({ key, value: parseBlock(child) });
    } else {
      entries.push({ key, value: "" });
    }
    i = j;
  }
  return entries;
}
