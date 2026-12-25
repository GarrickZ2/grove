import { useEffect, useRef, type RefObject } from "react";

export interface RightDragHandlers {
  /** False where the right button is not the canvas's, such as a toolbar. Text fields never are. */
  accept?: (target: Element) => boolean;
  /** The press became a drag; the point is where the button went down, in client pixels. */
  onStart?: (point: { x: number; y: number; pointerId: number }) => void;
  /** Moved by (dx, dy) since the button went down. */
  onPan: (pan: { dx: number; dy: number }) => void;
  onEnd?: () => void;
}

/** A press that travels less than this is a click, and opens the context menu. */
const THRESHOLD = 4;
const TEXT_FIELD = "input, textarea, [contenteditable]:not([contenteditable='false'])";

/**
 * Dragging with the right button pans a canvas; a right click still opens its
 * context menu. macOS and Linux ask for that menu as the button goes down, so
 * it is held back until the button comes up without a drag.
 */
export function useRightDragPan(ref: RefObject<HTMLElement | null>, handlers: RightDragHandlers, enabled: unknown = true) {
  const latest = useRef(handlers);
  useEffect(() => { latest.current = handlers; });

  useEffect(() => {
    const element = ref.current;
    if (!element || !enabled) return;
    let press: { id: number; x: number; y: number; moved: boolean; menu: { target: EventTarget; event: MouseEvent } | null } | null = null;
    let replaying = false;

    const stopListening = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("contextmenu", menu, true);
    };
    const finish = () => {
      const ended = press;
      press = null;
      stopListening();
      if (!ended?.moved) return ended;
      delete element.dataset.rightPanning;
      latest.current.onEnd?.();
      // Windows asks for the menu once the button is up.
      const noMenu = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
      window.addEventListener("contextmenu", noMenu, true);
      window.setTimeout(() => window.removeEventListener("contextmenu", noMenu, true), 0);
      return ended;
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 2 || event.pointerType === "touch") return;
      const target = event.target as Element;
      if (target.closest(TEXT_FIELD) || latest.current.accept?.(target) === false) return;
      finish();
      press = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, menu: null };
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", cancel, true);
      window.addEventListener("contextmenu", menu, true);
    };
    const move = (event: PointerEvent) => {
      if (!press || event.pointerId !== press.id) return;
      // The button came up where no one could tell us.
      if (!(event.buttons & 2)) { finish(); return; }
      const dx = event.clientX - press.x;
      const dy = event.clientY - press.y;
      if (!press.moved) {
        if (Math.hypot(dx, dy) < THRESHOLD) return;
        press.moved = true;
        element.dataset.rightPanning = "";
        try { element.setPointerCapture(event.pointerId); } catch { /* the pointer is already gone */ }
        latest.current.onStart?.({ x: press.x, y: press.y, pointerId: press.id });
      }
      event.stopPropagation();
      latest.current.onPan({ dx, dy });
    };
    const up = (event: PointerEvent) => {
      if (!press || event.pointerId !== press.id) return;
      const ended = finish();
      if (ended?.moved) event.stopPropagation();
      if (!ended || ended.moved || !ended.menu) return;
      const { target, event: asked } = ended.menu;
      replaying = true;
      target.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, button: 2,
        clientX: asked.clientX, clientY: asked.clientY, screenX: asked.screenX, screenY: asked.screenY,
        ctrlKey: asked.ctrlKey, shiftKey: asked.shiftKey, altKey: asked.altKey, metaKey: asked.metaKey,
      }));
      replaying = false;
    };
    const cancel = (event: PointerEvent) => { if (press && event.pointerId === press.id) finish(); };
    const menu = (event: MouseEvent) => {
      if (!press || replaying) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.target) press.menu = { target: event.target, event };
    };

    element.addEventListener("pointerdown", down, true);
    return () => {
      element.removeEventListener("pointerdown", down, true);
      finish();
    };
  }, [ref, enabled]);
}
