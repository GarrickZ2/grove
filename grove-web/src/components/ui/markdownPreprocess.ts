/**
 * Repair a common agent-generated strong-emphasis slip: whitespace just inside
 * the delimiters, as in `**Result: **value` or `** Result:**value`. CommonMark
 * reads neither as bold, so the whitespace moves outside the pair.
 *
 * Each line is read on its own, its `**` paired in order, with inline code
 * left out of the count; a line whose `**` don't pair up is left as it is.
 * Bold next to CJK text and punctuation needs no repair here: the parser's
 * CJK-friendly rules (remark-cjk-friendly) read it.
 */
export function normalizeStrongEmphasis(content: string): string {
  if (!content.includes("**")) return content;

  const fencedParts = content.split(/(```[\s\S]*?```)/g);
  for (let i = 0; i < fencedParts.length; i += 2) {
    fencedParts[i] = fencedParts[i].split("\n").map(normalizeLine).join("\n");
  }
  return fencedParts.join("");
}

const CODE_MARK = "\u0000";

function normalizeLine(line: string): string {
  if (!line.includes("**")) return line;
  // Inline code keeps its text, and a `**` in it is not a delimiter.
  const codes: string[] = [];
  const masked = line.replace(/`[^`\n]*`/g, (code) => {
    codes.push(code);
    return `${CODE_MARK}${codes.length - 1}${CODE_MARK}`;
  });
  const parts = masked.split("**");
  // An odd number of `**`: which ones pair is a guess, so change nothing.
  if (parts.length % 2 === 0) return line;
  let changed = false;
  for (let k = 1; k < parts.length; k += 2) {
    const inner = parts[k];
    const lead = /^[ \t]+/.exec(inner)?.[0] ?? "";
    const trail = /[ \t]+$/.exec(inner)?.[0] ?? "";
    if ((!lead && !trail) || !inner.trim()) continue;
    changed = true;
    parts[k] = inner.trim();
    // Outside, the space still separates the words, but never doubles one.
    if (lead && parts[k - 1] && !/[ \t]$/.test(parts[k - 1])) parts[k - 1] += " ";
    if (trail && parts[k + 1] && !/^[ \t]/.test(parts[k + 1])) parts[k + 1] = ` ${parts[k + 1]}`;
  }
  if (!changed) return line;
  return parts.join("**").replace(new RegExp(`${CODE_MARK}(\\d+)${CODE_MARK}`, "g"), (_, n: string) => codes[Number(n)]);
}
