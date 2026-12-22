/** The floating workspace's width: what the user dragged it to, and the nearest one that cuts no column. */
const WIDTH_KEY = "grove:orbit-blitz-sheet-width";
export const SHEET_RESIZED = "grove:blitz-sheet-resized";
export const SHEET_MIN = 520;
/** Space around the board's columns and between them, as in blitz.css. */
const EDGE = 16;
const GAP = 12;

export function readSheetWidth(): number | null {
  try { const width = Number(localStorage.getItem(WIDTH_KEY)); return width > 0 ? width : null; } catch { return null; }
}
export function saveSheetWidth(width: number) {
  try { localStorage.setItem(WIDTH_KEY, String(width)); } catch { /* not remembered */ }
}

export interface Span { left: number; right: number }

/**
 * Where the board scrolls to and how wide the workspace is, so that it starts
 * in the gap after a whole column and the open card's column stays in view.
 * Close to the width wanted, and moving the board as little as it can; null
 * when the window has no room for that.
 */
export function fitSheet({ columns, open, board, scroll, want }: { columns: Span[]; open: number; board: number; scroll: number; want: number }): { width: number; scroll: number } | null {
  let best: { width: number; scroll: number; cost: number } | null = null;
  for (let first = 0; first < columns.length; first++) {
    if (open >= 0 && first > open) break;
    for (let last = Math.max(first, open); last < columns.length; last++) {
      const width = board - EDGE - GAP - (columns[last].right - columns[first].left + EDGE);
      if (width < SHEET_MIN) break;
      const to = Math.max(0, columns[first].left - EDGE);
      const cost = Math.abs(width - want) + Math.abs(to - scroll) * 1.5;
      if (!best || cost < best.cost) best = { width, scroll: to, cost };
    }
  }
  return best && { width: best.width, scroll: best.scroll };
}
