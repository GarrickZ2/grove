import { useCallback, useEffect, useRef } from "react";

/** Avatars watching the pointer, all served by one listener. */
const watching = new Set<HTMLElement>();
let frame = 0;
let pointer: { x: number; y: number } | null = null;

function update() {
  frame = 0;
  if (!pointer) return;
  for (const node of watching) {
    const box = node.getBoundingClientRect();
    if (!box.width) continue;
    const dx = pointer.x - (box.left + box.width / 2), dy = pointer.y - (box.top + box.height / 2);
    const distance = Math.hypot(dx, dy) || 1;
    // Eyes travel at most a twentieth of the face, easing in as the pointer comes near.
    const reach = Math.min(1, distance / (box.width * 2)) * 0.05;
    node.style.setProperty("--buddy-gaze-x", `${(dx / distance) * reach}em`);
    node.style.setProperty("--buddy-gaze-y", `${(dy / distance) * reach}em`);
  }
}

function move(event: PointerEvent) {
  pointer = { x: event.clientX, y: event.clientY };
  if (!frame) frame = requestAnimationFrame(update);
}

/** A ref that makes the avatar's eyes follow the pointer while `active`. */
export function useEyesFollow(active: boolean) {
  const node = useRef<HTMLElement | null>(null);
  const attach = useCallback((element: HTMLElement | null) => { node.current = element; }, []);
  useEffect(() => {
    const element = node.current;
    if (!active || !element || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    watching.add(element);
    if (watching.size === 1) window.addEventListener("pointermove", move, { passive: true });
    return () => {
      watching.delete(element);
      element.style.removeProperty("--buddy-gaze-x");
      element.style.removeProperty("--buddy-gaze-y");
      if (!watching.size) window.removeEventListener("pointermove", move);
    };
  }, [active]);
  return attach;
}
