import { useEffect, useState, type RefObject } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { attachBoardPan, stepTo } from "./boardPan";

/** Moves the board sideways: by dragging, by the wheel, and by an arrow on each side that has more columns. */
export function BlitzBoardEdges({ cols, hidden }: { cols: RefObject<HTMLDivElement | null>; hidden: boolean }) {
  const [more, setMore] = useState({ left: false, right: false });
  useEffect(() => {
    const node = cols.current;
    if (!node) return;
    const measure = () => {
      const left = node.scrollLeft > 4;
      const right = node.scrollLeft + node.clientWidth < node.scrollWidth - 4;
      setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
    };
    measure();
    const detach = attachBoardPan(node);
    node.addEventListener("scroll", measure, { passive: true });
    const resized = new ResizeObserver(measure);
    const watch = () => { resized.disconnect(); resized.observe(node); for (const child of node.children) resized.observe(child); };
    watch();
    // Columns come and go with the grouping.
    const changed = new MutationObserver(() => { watch(); measure(); });
    changed.observe(node, { childList: true });
    return () => { detach(); node.removeEventListener("scroll", measure); resized.disconnect(); changed.disconnect(); };
  }, [cols]);

  const step = (dir: 1 | -1) => {
    const node = cols.current;
    if (!node) return;
    const starts = [...node.querySelectorAll<HTMLElement>(".blitz-col")].map((column) => column.offsetLeft);
    node.scrollTo({ left: stepTo(starts, node.scrollLeft, node.clientWidth, dir), behavior: "smooth" });
  };
  const edge = (side: "left" | "right") => {
    const on = more[side] && !hidden;
    return (
      <div className={`blitz-edge is-${side}${on ? " is-on" : ""}`}>
        <button type="button" className="blitz-edge-btn" aria-label={side === "left" ? "Columns to the left" : "Columns to the right"} tabIndex={on ? 0 : -1} aria-hidden={!on} onClick={() => step(side === "left" ? -1 : 1)}>
          {side === "left" ? <ChevronLeft size={17} aria-hidden="true" /> : <ChevronRight size={17} aria-hidden="true" />}
        </button>
      </div>
    );
  };
  return <>{edge("left")}{edge("right")}</>;
}
