import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import { moveGroup, type BlitzOrdered } from "./blitzOrder";

/**
 * Dragging a group by its heading to another place among its own kind: a line
 * shows where it would go, and nothing moves until it is let go. The group's
 * element carries MOVE_KEY; its siblings that do are the places to go.
 */
export const MOVE_KEY = "data-blitz-move";

const DRAG_FROM = 5;
const EDGE = 48;

type Axis = "x" | "y";
const places = (group: Element) => [...(group.parentElement?.children ?? [])].filter((el): el is HTMLElement => el instanceof HTMLElement && el.hasAttribute(MOVE_KEY));
const keyOf = (el: Element) => el.getAttribute(MOVE_KEY)!;

function scrollerOf(el: Element, axis: Axis): Element | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (/auto|scroll/.test(axis === "x" ? style.overflowX : style.overflowY)) return node;
  }
  return null;
}

/** Moves it, and lets those that changed place glide there. Cards on the board do so by themselves. */
function drop(by: BlitzOrdered, group: HTMLElement, target: HTMLElement, side: "before" | "after", glide: boolean) {
  const from = new Map(places(group).map((el) => [el, el.getBoundingClientRect()]));
  flushSync(() => moveGroup(by, keyOf(group), keyOf(target), side));
  if (!glide || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const [el, rect] of from) {
    const now = el.getBoundingClientRect();
    const dy = rect.top - now.top;
    if (el.isConnected && Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
}

function start(event: ReactPointerEvent<HTMLElement>, by: BlitzOrdered, axis: Axis, glide: boolean) {
  if (event.button !== 0 || event.pointerType === "touch") return;
  const handle = event.currentTarget;
  const group = handle.closest<HTMLElement>(`[${MOVE_KEY}]`);
  if (!group || places(group).length < 2) return;
  const origin = { x: event.clientX, y: event.clientY };
  const pointer = event.pointerId;
  let at = origin;
  let going = false;
  let target: { el: HTMLElement; side: "before" | "after" } | null = null;
  let frame = 0;
  const line = document.createElement("div");
  const ghost = document.createElement("div");
  const scroller = scrollerOf(group, axis);

  const place = () => {
    ghost.style.transform = `translate(${at.x + 10}px, ${at.y + 6}px)`;
    const all = places(group);
    const mine = all.indexOf(group);
    const p = axis === "x" ? at.x : at.y;
    const rects = all.map((el) => el.getBoundingClientRect());
    const before = rects.findIndex((r) => p < (axis === "x" ? r.left + r.width / 2 : r.top + r.height / 2));
    const to = before < 0 ? all.length : before;
    target = mine < 0 || to === mine || to === mine + 1 ? null : to < all.length ? { el: all[to], side: "before" } : { el: all[all.length - 1], side: "after" };
    line.hidden = !target;
    if (!target) return;
    const r = target.el.getBoundingClientRect();
    const box = scroller?.getBoundingClientRect() ?? r;
    if (axis === "x") {
      const x = target.side === "before" ? r.left - 6 : r.right + 4;
      line.hidden = x < box.left - 2 || x > box.right;
      Object.assign(line.style, { left: `${x}px`, top: `${r.top}px`, width: "2px", height: `${r.height}px` });
    } else {
      const y = target.side === "before" ? r.top - 2 : r.bottom;
      line.hidden = y < box.top - 2 || y > box.bottom;
      Object.assign(line.style, { left: `${r.left + 8}px`, top: `${y}px`, width: `${r.width - 16}px`, height: "2px" });
    }
  };
  // Held near an edge, the list goes on that way.
  const tick = () => {
    if (scroller) {
      const box = scroller.getBoundingClientRect();
      const [p, low, high] = axis === "x" ? [at.x, box.left, box.right] : [at.y, box.top, box.bottom];
      const by = p < low + EDGE ? -(low + EDGE - p) : p > high - EDGE ? p - (high - EDGE) : 0;
      if (by) {
        const step = Math.max(-14, Math.min(14, by / 3));
        if (axis === "x") scroller.scrollLeft += step; else scroller.scrollTop += step;
        place();
      }
    }
    frame = requestAnimationFrame(tick);
  };
  const begin = () => {
    going = true;
    line.className = "blitz-move-line";
    ghost.className = "blitz-move-ghost orbit-ui";
    ghost.append(...[...handle.childNodes].map((node) => node.cloneNode(true)));
    document.body.append(line, ghost);
    document.documentElement.classList.add("is-blitz-moving");
    group.classList.add("is-moving");
    frame = requestAnimationFrame(tick);
  };
  const end = () => {
    cancelAnimationFrame(frame);
    line.remove();
    ghost.remove();
    document.documentElement.classList.remove("is-blitz-moving");
    group.classList.remove("is-moving");
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", end);
    window.removeEventListener("blur", end);
    window.removeEventListener("keydown", onKey, true);
  };
  const onMove = (move: PointerEvent) => {
    if (move.pointerId !== pointer) return;
    if (!(move.buttons & 1)) { end(); return; }
    at = { x: move.clientX, y: move.clientY };
    if (!going) {
      if (Math.hypot(at.x - origin.x, at.y - origin.y) < DRAG_FROM) return;
      begin();
    }
    move.preventDefault();
    place();
  };
  const swallowClick = () => {
    // Letting go must not fold the group.
    const swallow = (click: Event) => { click.stopPropagation(); click.preventDefault(); };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
  };
  const onUp = (up: PointerEvent) => {
    if (up.pointerId !== pointer) return;
    const to = target;
    if (going) swallowClick();
    end();
    if (to && group.isConnected && to.el.isConnected) drop(by, group, to.el, to.side, glide);
  };
  const onKey = (key: globalThis.KeyboardEvent) => {
    if (key.key !== "Escape" || !going) return;
    key.preventDefault();
    key.stopPropagation();
    end();
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", end);
  window.addEventListener("blur", end);
  window.addEventListener("keydown", onKey, true);
}

/** Option with an arrow does the same from the keyboard. */
function step(event: KeyboardEvent<HTMLElement>, by: BlitzOrdered, axis: Axis, glide: boolean) {
  const [back, on] = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  if (!event.altKey || (event.key !== back && event.key !== on)) return;
  const handle = event.currentTarget;
  const group = handle.closest<HTMLElement>(`[${MOVE_KEY}]`);
  if (!group) return;
  event.preventDefault();
  event.stopPropagation();
  const all = places(group);
  const next = all[all.indexOf(group) + (event.key === on ? 1 : -1)];
  if (!next) return;
  drop(by, group, next, event.key === on ? "after" : "before", glide);
  handle.focus();
}

/** For a group's heading, when groups of its kind can be put in order. */
export const moveHandle = (by: BlitzOrdered, axis: Axis = "y", glide = true) => ({
  title: "Drag to reorder",
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => start(event, by, axis, glide),
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => step(event, by, axis, glide),
});
