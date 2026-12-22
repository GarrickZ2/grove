/** Where the next step to a side takes a board: a column's start, never half a column. */
export function stepTo(starts: number[], scroll: number, view: number, dir: 1 | -1, inset = 16): number {
  const at = starts.map((start) => Math.max(0, start - inset));
  if (dir === 1) {
    // The first column not wholly in view leads, but a step always moves on.
    const first = at.find((start, i) => start > scroll + 1 && (at[i + 1] ?? Infinity) > scroll + view);
    return first ?? at[at.length - 1] ?? scroll;
  }
  const back = at.filter((start) => start < scroll - 1);
  return back.find((start) => start >= scroll - view + inset) ?? back[back.length - 1] ?? 0;
}

/** A wheel turned up or down moves the board sideways, unless the column under it has more to show. */
function columnTakesWheel(target: EventTarget | null): boolean {
  const body = target instanceof Element ? target.closest(".blitz-col-body") : null;
  return !!body && body.scrollHeight > body.clientHeight + 1;
}

const DRAG_FROM = 5;
const NO_DRAG = "button, a, input, textarea, select, [contenteditable], .blitz-col[data-blitz-move] > .blitz-col-head";

/** Lets the board be dragged with the mouse from anywhere, cards included, and scrolled sideways with a plain wheel. */
export function attachBoardPan(node: HTMLElement): () => void {
  let start: { id: number; x: number; y: number; scroll: number } | null = null;
  let panning = false;
  let speed = 0;
  let last = { x: 0, t: 0 };
  let wheeled = 0;

  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    if (node.scrollWidth <= node.clientWidth + 1) return;
    // One turn of the wheel stays with the board, even as columns pass under the pointer.
    if (event.timeStamp - wheeled > 180 && columnTakesWheel(event.target)) return;
    wheeled = event.timeStamp;
    event.preventDefault();
    node.scrollLeft += event.deltaMode === 1 ? event.deltaY * 32 : event.deltaY;
  };
  const onDown = (event: PointerEvent) => {
    if (event.button !== 0 || event.pointerType !== "mouse" || node.scrollWidth <= node.clientWidth + 1) return;
    const target = event.target as Element;
    if (target.closest(NO_DRAG)) return;
    // The scrollbars keep their own drag.
    const body = target.closest(".blitz-col-body");
    if (event.clientY > node.getBoundingClientRect().top + node.clientHeight) return;
    if (body && event.clientX > body.getBoundingClientRect().left + body.clientWidth) return;
    start = { id: event.pointerId, x: event.clientX, y: event.clientY, scroll: node.scrollLeft };
    last = { x: event.clientX, t: event.timeStamp };
    speed = 0;
  };
  const onMove = (event: PointerEvent) => {
    if (!start || event.pointerId !== start.id) return;
    if (!(event.buttons & 1)) { end(); return; }
    const dx = event.clientX - start.x;
    if (!panning) {
      if (Math.abs(dx) < DRAG_FROM || Math.abs(dx) < Math.abs(event.clientY - start.y)) return;
      panning = true;
      node.setPointerCapture(start.id);
      node.classList.add("is-panning");
    }
    node.scrollLeft = start.scroll - dx;
    const dt = event.timeStamp - last.t;
    if (dt > 0) speed = (last.x - event.clientX) / dt;
    last = { x: event.clientX, t: event.timeStamp };
  };
  const end = () => { start = null; panning = false; node.classList.remove("is-panning"); };
  const onUp = (event: PointerEvent) => {
    if (!start || event.pointerId !== start.id) return;
    if (panning) {
      // Letting go of the board must not open the card under the pointer.
      const swallow = (click: Event) => { click.stopPropagation(); click.preventDefault(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      if (event.type === "pointerup" && event.timeStamp - last.t < 60 && Math.abs(speed) > 0.3) node.scrollTo({ left: node.scrollLeft + speed * 180, behavior: "smooth" });
    }
    end();
  };
  const onDragStart = (event: DragEvent) => { if (start) event.preventDefault(); };

  node.addEventListener("wheel", onWheel, { passive: false });
  node.addEventListener("pointerdown", onDown);
  node.addEventListener("pointermove", onMove);
  node.addEventListener("pointerup", onUp);
  node.addEventListener("pointercancel", onUp);
  node.addEventListener("dragstart", onDragStart);
  return () => {
    end();
    node.removeEventListener("wheel", onWheel);
    node.removeEventListener("pointerdown", onDown);
    node.removeEventListener("pointermove", onMove);
    node.removeEventListener("pointerup", onUp);
    node.removeEventListener("pointercancel", onUp);
    node.removeEventListener("dragstart", onDragStart);
  };
}

const FOLDED_KEY = "grove:blitz-folded-columns";

export function readFoldedColumns(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : [];
  } catch { return []; }
}

export function saveFoldedColumns(keys: string[]): void {
  try { localStorage.setItem(FOLDED_KEY, JSON.stringify(keys)); } catch { /* Kept for this visit only. */ }
}
