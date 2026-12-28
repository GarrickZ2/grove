import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { REVEAL_FOLDED } from "./foldedText";
import "./foldable-text.css";

/** Height of a folded message: about ten lines. */
const FOLDED_HEIGHT = 224;
/** Text only a little longer stays whole: folding it would hide a line or two. */
const FOLD_FROM = FOLDED_HEIGHT + 64;

/** Messages opened with "Show more". Outside the component because the chat
 * list unmounts rows that scroll out of view. */
const opened = new Set<string>();

/** Caps long text at a set height, with "Show more" / "Show less" below it. */
export function FoldableText({ id, children }: { id: string; children: ReactNode }) {
  const root = useRef<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement | null>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(() => opened.has(id));
  const justClosed = useRef(false);

  // Before paint, so a long message never shows whole first; again when its width changes.
  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    const measure = () => {
      // Hidden panes measure 0: keep what is known.
      if (element.offsetHeight > 0) setLong(element.offsetHeight > FOLD_FROM);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Search landed on a part that isn't shown.
  useEffect(() => {
    const element = root.current;
    const reveal = () => { opened.add(id); setOpen(true); };
    element?.addEventListener(REVEAL_FOLDED, reveal);
    return () => element?.removeEventListener(REVEAL_FOLDED, reveal);
  }, [id]);

  // Closed from its far end, the message would be left above the view.
  useLayoutEffect(() => {
    if (open || !justClosed.current) return;
    justClosed.current = false;
    root.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);

  const toggle = () => {
    if (open) opened.delete(id); else opened.add(id);
    justClosed.current = open;
    setOpen(!open);
  };
  const folded = long && !open;

  return (
    <div ref={root}>
      <div className={`foldable-text-body${folded ? " is-folded" : ""}`} style={folded ? { maxHeight: FOLDED_HEIGHT } : undefined}>
        <div ref={content} className="foldable-text-content">{children}</div>
      </div>
      {long && <button type="button" className="foldable-text-toggle" data-grove-search-skip aria-expanded={open} onClick={toggle}>{open ? "Show less" : "Show more"}</button>}
    </div>
  );
}
