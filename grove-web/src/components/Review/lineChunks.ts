import type { CommentAnchor } from './DiffReviewPage';

/** Rows drawn or left out together. */
export const CHUNK_LINES = 100;
/** A file with up to this many lines is always drawn in full. */
export const DIRECT_LINES = 300;

/** What is known about one row without drawing it. */
export interface LineInfo {
  oldLine?: number | null;
  newLine?: number | null;
  /** The row's code cells; the tallest one sets its height. */
  texts: readonly string[];
}

/** What keeps a row drawn however far away it is. */
export interface LinePins {
  filePath: string;
  commentsByKey?: ReadonlyMap<string, readonly unknown[]>;
  commentFormAnchor?: CommentAnchor | null;
  /** A line about to be scrolled to. */
  revealLine?: number;
  codeSearchQuery?: string;
  codeSearchCaseSensitive?: boolean;
}

export interface LineRange {
  /** Stays the same when lines are added before or after. */
  key: number;
  start: number;
  end: number;
}

/** Cuts at round line numbers, so expanding more context keeps rows in their chunk. */
export function chunkLines(count: number, firstLine: number): LineRange[] {
  const chunks: LineRange[] = [];
  for (let start = 0; start < count;) {
    const key = Math.floor((firstLine + start) / CHUNK_LINES);
    const end = Math.min(count, (key + 1) * CHUNK_LINES - firstLine);
    chunks.push({ key, start, end });
    start = end;
  }
  return chunks;
}

/** Tests whether a row must stay drawn, or null when nothing can require it. */
export function linePinned(pins: LinePins): ((line: LineInfo) => boolean) | null {
  const { commentsByKey, revealLine, codeSearchCaseSensitive } = pins;
  const form = pins.commentFormAnchor?.filePath === pins.filePath ? pins.commentFormAnchor : null;
  const query = codeSearchCaseSensitive ? pins.codeSearchQuery : pins.codeSearchQuery?.toLowerCase();
  const hasComments = !!commentsByKey && commentsByKey.size > 0;
  if (!hasComments && !form && !query && revealLine === undefined) return null;

  const onSide = (side: 'ADD' | 'DELETE', line: number | null | undefined) =>
    line != null
    && (line === revealLine
      || (form?.side === side && form.endLine === line)
      || (hasComments && commentsByKey.has(`${side}:${line}`)));
  return ({ oldLine, newLine, texts }) =>
    onSide('DELETE', oldLine)
    || onSide('ADD', newLine)
    || (!!query && texts.some((text) => (codeSearchCaseSensitive ? text : text.toLowerCase()).includes(query)));
}

export interface LineMetrics {
  /** Width of a code cell's text. */
  width: number;
  /** Width of a Latin character, all the same in a code font. */
  charWidth: number;
  wideCharWidth: number;
  lineHeight: number;
}

const NOT_PLAIN = /[^\x20-\x7e]/;
const TAB_SIZE = 8;

function wrappedRows(text: string, { width, charWidth, wideCharWidth }: LineMetrics): number {
  if (!NOT_PLAIN.test(text)) {
    return Math.max(1, Math.ceil(text.length / Math.max(1, Math.floor(width / charWidth))));
  }
  let rows = 1;
  let x = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    let advance = code >= 0x1100 ? wideCharWidth : charWidth;
    if (char === '\t') advance = (TAB_SIZE - (Math.round(x / charWidth) % TAB_SIZE)) * charWidth;
    if (x + advance > width && x > 0) {
      rows += 1;
      x = 0;
    }
    x += advance;
  }
  return rows;
}

/** The height rows will have once drawn, from their text and the code font. */
export function estimateHeight(lines: readonly LineInfo[], metrics: LineMetrics): number {
  let rows = 0;
  for (const { texts } of lines) rows += Math.max(1, ...texts.map((text) => wrappedRows(text, metrics)));
  return rows * metrics.lineHeight;
}
