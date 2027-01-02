import { useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";

const GAP = 8;
const MARGIN = 12;
const PREFERRED = 480;

/** The area a popover can actually show in: the viewport cut by any clipping ancestor. */
export function visibleBounds(element: HTMLElement): { left: number; right: number; top: number; bottom: number } {
  const bounds = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    const clipX = style.overflowX && style.overflowX !== "visible";
    const clipY = style.overflowY && style.overflowY !== "visible";
    if (!clipX && !clipY) continue;
    const rect = node.getBoundingClientRect();
    if (clipX) { bounds.left = Math.max(bounds.left, rect.left); bounds.right = Math.min(bounds.right, rect.right); }
    if (clipY) { bounds.top = Math.max(bounds.top, rect.top); bounds.bottom = Math.min(bounds.bottom, rect.bottom); }
  }
  return bounds;
}

/**
 * Open a composer popover upward (the docked composer) unless there's more
 * room below (the New page's centred composer), and cap it to that room.
 */
export function usePopPlacement(anchorRef: RefObject<HTMLElement | null>, open: boolean, width: number): CSSProperties | undefined {
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = anchorRef.current;
    if (!anchor) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const bounds = visibleBounds(anchor);
      const available = Math.max(0, bounds.right - bounds.left - MARGIN * 2);
      const maxWidth = Math.min(width, available);
      const minRight = bounds.left + MARGIN + maxWidth;
      const right = Math.max(minRight, Math.min(rect.right, bounds.right - MARGIN));
      const above = rect.top - bounds.top - GAP - MARGIN;
      const below = bounds.bottom - rect.bottom - GAP - MARGIN;
      const up = above >= Math.min(PREFERRED, 320) || above >= below;
      const maxHeight = Math.max(0, Math.min(PREFERRED, up ? above : below));
      setStyle({
        maxWidth,
        maxHeight,
        right: rect.right - right,
        ...(!up && { top: `calc(100% + ${GAP}px)`, bottom: "auto" }),
      });
    };
    place();
    window.addEventListener("resize", place);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    for (let node: HTMLElement | null = anchor; node && node !== document.body; node = node.parentElement) {
      observer?.observe(node);
    }
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchorRef, open, width]);
  return open ? style : undefined;
}
