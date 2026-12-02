import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const WIDTH = 352;
const HEIGHT = 435;
const GAP = 6;

/** Light or dark from the page's own background, since Grove's theme need not follow the system's. */
function pageTheme(): "light" | "dark" {
  const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g)?.map(Number) ?? [255, 255, 255];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128 ? "dark" : "light";
}

/** Above the anchor when there is room, else below; always inside the window. */
function place(anchor: DOMRect) {
  const left = Math.min(Math.max(8, anchor.right - WIDTH), window.innerWidth - WIDTH - 8);
  const above = anchor.top - GAP - HEIGHT >= 8;
  const top = above ? anchor.top - GAP - HEIGHT : Math.min(anchor.bottom + GAP, window.innerHeight - HEIGHT - 8);
  return { left, top: Math.max(8, top) };
}

/**
 * Every emoji, with search, categories and skin tones. The picker and its
 * data load the first time it opens, so the quick row costs nothing.
 */
export function EmojiPicker({ anchor, onPick, onClose }: { anchor: HTMLElement; onPick: (emoji: string) => void; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(() => place(anchor.getBoundingClientRect()));
  const pick = useRef(onPick);
  const close = useRef(onClose);
  useLayoutEffect(() => { pick.current = onPick; close.current = onClose; });

  useEffect(() => {
    let live = true;
    void Promise.all([import("emoji-mart"), import("@emoji-mart/data")]).then(([{ Picker }, { default: data }]) => {
      if (!live || !host.current) return;
      const picker = new Picker({
        data, theme: pageTheme(), previewPosition: "none", skinTonePosition: "search", autoFocus: true, maxFrequentRows: 2,
        onEmojiSelect: (emoji: { native: string }) => pick.current(emoji.native),
      }) as unknown as HTMLElement;
      host.current.replaceChildren(picker);
    });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") close.current(); };
    const outside = (event: PointerEvent) => { if (!host.current?.contains(event.target as Node) && !anchor.contains(event.target as Node)) close.current(); };
    const move = () => setPosition(place(anchor.getBoundingClientRect()));
    // Capture: the picker's search box keeps Escape to itself otherwise.
    window.addEventListener("keydown", key, true);
    window.addEventListener("pointerdown", outside);
    window.addEventListener("resize", move);
    return () => { window.removeEventListener("keydown", key, true); window.removeEventListener("pointerdown", outside); window.removeEventListener("resize", move); };
  }, [anchor]);

  return createPortal(<div ref={host} className="buddy-emoji-picker" role="dialog" aria-label="All reactions" style={{ left: position.left, top: position.top }} />, document.body);
}
