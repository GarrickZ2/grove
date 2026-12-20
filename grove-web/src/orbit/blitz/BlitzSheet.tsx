import { useEffect, useState, type PointerEvent } from "react";
import { motion } from "framer-motion";
import { Loader2, Maximize2, Minimize2, X } from "lucide-react";
import { HOME_MACHINE, type BlitzItem } from "./blitzModel";
import { SessionMark } from "./blitzParts";

const EASE = [0.25, 1, 0.5, 1] as const;
const WIDTH_KEY = "grove:orbit-blitz-sheet-width";

function readWidth(): number | null {
  try { const width = Number(localStorage.getItem(WIDTH_KEY)); return width > 0 ? width : null; } catch { return null; }
}

/**
 * What the workspace floats on over the board: its shadow, close and widen
 * controls, a draggable edge, and the Session's name until the workspace has
 * arrived. The page in it is the workspace itself, placed by blitz.css.
 */
export function BlitzSheet({ item, title, arrived, unreachable, wide, onWide, onClose }: { item: BlitzItem | null; title: string; arrived: boolean; unreachable: boolean; wide: boolean; onWide: () => void; onClose: () => void }) {
  const [width, setWidth] = useState(readWidth);
  const away = item !== null && item.machineId !== HOME_MACHINE;
  useEffect(() => {
    if (width) document.documentElement.style.setProperty("--blitz-sheet-w", `${width}px`);
  }, [width]);

  const drag = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const grip = event.currentTarget;
    grip.setPointerCapture(event.pointerId);
    const right = grip.parentElement?.getBoundingClientRect().right ?? window.innerWidth;
    let next = width;
    const move = (e: globalThis.PointerEvent) => {
      next = Math.round(Math.min(Math.max(right - 10 - e.clientX, 560), window.innerWidth - 340));
      setWidth(next);
    };
    const end = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("lostpointercapture", end);
      try { if (next) localStorage.setItem(WIDTH_KEY, String(next)); } catch { /* not remembered */ }
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("lostpointercapture", end);
  };

  return (
    <>
      <motion.div
        className="blitz-sheet orbit-ui"
        aria-hidden={arrived || undefined}
        initial={{ opacity: 0, x: 24 }}
        animate={{ opacity: 1, x: 0 }}
        exit={{ opacity: 0, transition: { duration: 0.14 } }}
        transition={{ duration: 0.22, ease: EASE }}
      >
        <header className="blitz-sheet-head">{item && <SessionMark item={item} size={18} />}<span className="orbit-truncate">{item?.title ?? title}</span></header>
        {!arrived && (
          <p className="blitz-sheet-wait" role="status">
            {unreachable ? `Couldn't reach ${item?.machineName}` : <><Loader2 size={14} className="animate-spin" aria-hidden="true" />{away ? `Opening on ${item?.machineName}` : "Opening"}</>}
          </p>
        )}
      </motion.div>
      <div className="blitz-sheet-tools orbit-ui">
        <button type="button" className="orbit-icon-button" title={wide ? "Make it smaller" : "Make it larger"} aria-label={wide ? "Make it smaller" : "Make it larger"} onClick={onWide}>{wide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>
        <button type="button" className="orbit-icon-button" title="Back to the board (Esc)" aria-label="Back to the board" onClick={onClose}><X size={16} /></button>
      </div>
      {!wide && <div className="blitz-sheet-grip" role="separator" aria-orientation="vertical" aria-label="Resize the workspace" onPointerDown={drag} />}
    </>
  );
}
