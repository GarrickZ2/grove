import type { BoardView, Bounds } from "./designModel";

/** Where a board was left: the board point in the middle of the panel, so it holds in a panel of another size. */
export interface Place {
  x: number;
  y: number;
  k: number;
}

const KEY = "grove:design-places";
/** Boards remembered; the ones left longest ago go first. */
const LIMIT = 200;
/** How far off the pages, in screen pixels, a place still counts as on the board. */
const OFF_BOARD = 600;

/** `project/task/design` → where its board was left, longest ago first. */
function read(): Record<string, Place> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return stored && typeof stored === "object" ? stored as Record<string, Place> : {};
  } catch {
    return {};
  }
}

/** Where the board was left, unless its pages have since moved away from there. */
export function lastPlace(board: string, bounds: Bounds | null): Place | null {
  const place = read()[board];
  if (!place || !bounds || ![place.x, place.y, place.k].every(Number.isFinite) || place.k <= 0) return null;
  const slack = OFF_BOARD / place.k;
  const on = place.x > bounds.left - slack && place.x < bounds.right + slack && place.y > bounds.top - slack && place.y < bounds.bottom + slack;
  return on ? place : null;
}

/** Null forgets the place: the board fits itself to the panel again. */
export function rememberPlace(board: string, place: Place | null) {
  const places = Object.entries(read()).filter(([entry]) => entry !== board);
  if (place) places.push([board, place]);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(places.slice(-LIMIT))));
  } catch { /* the board fits itself next time */ }
}

export function placeOf(view: BoardView, size: { width: number; height: number }): Place {
  return { x: (size.width / 2 - view.x) / view.k, y: (size.height / 2 - view.y) / view.k, k: view.k };
}

export function viewAt(place: Place, size: { width: number; height: number }): BoardView {
  return { x: size.width / 2 - place.x * place.k, y: size.height / 2 - place.y * place.k, k: place.k };
}
