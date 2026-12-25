import { useState, useRef, useCallback, useEffect } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { X, Minimize2, Copy, Download } from "lucide-react";
import { useEscapeScope } from "../../keyboard/useEscapeScope";
import { wheelZoomFactor } from "./wheelZoom";
import { usePinchZoom } from "../../hooks/usePinchZoom";
import { useRightDragPan } from "../../hooks/useRightDragPan";
import { ContextMenu } from "./ContextMenu";
import { copyImage, imageBlob, imageFileName, type ImageSource } from "./imageExport";
import { saveBlobAsFile } from "./filePreview";

interface ImageLightboxProps {
  imageUrl?: string | null;
  svgContent?: string | null;
  onClose: () => void;
}

export function ImageLightbox({ imageUrl, svgContent, onClose }: ImageLightboxProps) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  // Only Reset eases. Dragging and wheel gestures must track the input exactly:
  // a transition restarted by every wheel event trails behind and shudders.
  const [easing, setEasing] = useState(false);
  const isResetVisible = zoom !== 1 || pan.x !== 0 || pan.y !== 0;
  const panningRef = useRef(false);
  const panMovedRef = useRef(false);
  const panStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // The webview's own image menu does nothing here: this one copies and saves.
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  // Keep zoom in a ref so the wheel handler (registered imperatively) always reads the latest value
  const zoomRef = useRef(zoom);
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);

  // Reset view when image/svg changes
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setIsPanning(false);
    setMenuAt(null);
    /* eslint-enable react-hooks/set-state-in-effect */
    panningRef.current = false;
    panMovedRef.current = false;
  }, [imageUrl, svgContent]);

  const reset = useCallback(() => { setEasing(true); setZoom(1); setPan({ x: 0, y: 0 }); }, []);

  const handleClose = useCallback(() => { onClose(); reset(); }, [onClose, reset]);

  // Each preview needs its own Escape scope and command: closed/keep-alive
  // instances must not overwrite or unregister the visible preview's handler.
  const lightboxOpen = !!(imageUrl || svgContent);
  useEscapeScope(lightboxOpen, handleClose);

  // Wheel zoom/pan — registered imperatively with { passive: false } so preventDefault works.
  // Re-registers when imageUrl/svgContent changes because containerRef.current is null until content renders.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handler = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setEasing(false);
      if (e.metaKey || e.ctrlKey) {
        const factor = wheelZoomFactor(e.deltaY, e.ctrlKey);
        setZoom((z) => Math.min(10, Math.max(0.2, z * factor)));
      } else if (zoomRef.current > 1) {
        // Only pan when zoomed in — at zoom 1 there's nothing to reveal,
        // and accidental two-finger swipes shouldn't push the image away.
        setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
      }
    };
    el.addEventListener("wheel", handler, { passive: false });
    return () => el.removeEventListener("wheel", handler);
  }, [imageUrl, svgContent]);

  // A touch screen: two fingers zoom, one moves the image once it is zoomed in.
  usePinchZoom(containerRef, {
    onPinch: ({ factor, dx, dy }) => {
      setEasing(false);
      panMovedRef.current = true;
      setZoom((z) => Math.min(10, Math.max(0.2, z * factor)));
      setPan((p) => ({ x: p.x + dx, y: p.y + dy }));
    },
    onPan: ({ dx, dy }) => {
      if (zoomRef.current <= 1) return false;
      setEasing(false);
      panMovedRef.current = true;
      setPan((p) => ({ x: p.x + dx, y: p.y + dy }));
      return true;
    },
  }, lightboxOpen);

  // The right button moves it as the left one does; a right click opens the menu.
  const rightPanFrom = useRef(pan);
  useRightDragPan(containerRef, {
    accept: (target) => !target.closest("button"),
    onStart: () => {
      rightPanFrom.current = pan;
      setMenuAt(null);
      setEasing(false);
    },
    onPan: ({ dx, dy }) => setPan({ x: rightPanFrom.current.x + dx, y: rightPanFrom.current.y + dy }),
  }, lightboxOpen);

  const source: ImageSource | null = imageUrl ? { url: imageUrl } : svgContent ? { svg: svgContent } : null;
  // The size it is shown at, before zoom: an SVG is drawn from it.
  const shownSize = () => {
    const el = contentRef.current?.querySelector("img, svg");
    if (!el) return undefined;
    const rect = el.getBoundingClientRect();
    return { width: rect.width / zoom, height: rect.height / zoom };
  };
  const menuItems = source ? [
    { id: "copy", label: "Copy image", icon: Copy, onClick: () => {
      copyImage(source, shownSize()).catch((err) => console.error("[ImageLightbox] Copy failed:", err));
    } },
    { id: "download", label: "Download image", icon: Download, onClick: () => {
      void imageBlob(source)
        .then((blob) => saveBlobAsFile(blob, imageFileName(source, blob)))
        .catch((err) => console.error("[ImageLightbox] Download failed:", err));
    } },
  ] : [];

  const lightbox = (
    <AnimatePresence>
      {(imageUrl || svgContent) && (
        <motion.div
          ref={containerRef}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          data-lightbox-active="true"
          data-hotkeys-dialog="true"
          className={`fixed inset-0 z-[9999] flex touch-none items-center justify-center bg-black/70 backdrop-blur-sm select-none ${isPanning ? "cursor-grabbing" : "cursor-grab"}`}
          onClick={(e) => {
            if (panMovedRef.current) {
              e.preventDefault();
              e.stopPropagation();
              panMovedRef.current = false;
              return;
            }
            handleClose();
          }}
          onMouseDown={(e) => {
            if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
            e.preventDefault();
            panningRef.current = true;
            panMovedRef.current = false;
            setEasing(false);
            setIsPanning(true);
            panStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
          }}
          onMouseMove={(e) => {
            if (!panningRef.current) return;
            const dx = e.clientX - panStartRef.current.x;
            const dy = e.clientY - panStartRef.current.y;
            if (Math.hypot(dx, dy) > 3) panMovedRef.current = true;
            setPan({ x: panStartRef.current.panX + dx, y: panStartRef.current.panY + dy });
          }}
          onMouseUp={() => { panningRef.current = false; setIsPanning(false); }}
          onMouseLeave={() => { panningRef.current = false; setIsPanning(false); }}
        >
          {/* Close button */}
          <button
            onClick={(e) => { e.stopPropagation(); handleClose(); }}
            className="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 w-9 h-9 rounded-full bg-black/50 text-white/80 hover:text-white hover:bg-black/70 flex items-center justify-center transition-colors z-10"
          >
            <X className="w-5 h-5" />
          </button>

          {/* Zoom reset button */}
          {isResetVisible && (
            <button
              onClick={(e) => { e.stopPropagation(); reset(); }}
              className="absolute top-[max(1rem,env(safe-area-inset-top))] left-4 h-9 px-3 rounded-full bg-black/50 text-white/80 hover:text-white hover:bg-black/70 flex items-center justify-center gap-1.5 text-xs font-medium transition-colors z-10"
            >
              <Minimize2 className="w-3.5 h-3.5" />
              {Math.round(zoom * 100)}%
            </button>
          )}

          {/* Content */}
          <div
            ref={contentRef}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenuAt({ x: e.clientX, y: e.clientY });
            }}
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transition: easing ? "transform 0.15s ease-out" : "none",
            }}
            onClick={(e) => {
              e.stopPropagation();
            }}
          >
            {imageUrl ? (
              <motion.img
                key={imageUrl}
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.9, opacity: 0 }}
                transition={{ duration: 0.15 }}
                src={imageUrl}
                className={`max-w-[90vw] max-h-[90vh] object-contain rounded-lg shadow-2xl ${isPanning ? "cursor-grabbing" : "cursor-grab"}`}
                alt=""
              />
            ) : svgContent ? (
              <motion.div
                key="svg"
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.9, opacity: 0 }}
                transition={{ duration: 0.15 }}
                className={`w-[90vw] h-[90vh] flex items-center justify-center rounded-lg bg-[var(--color-bg-secondary)] shadow-2xl ${isPanning ? "cursor-grabbing" : "cursor-grab"} [&_svg]:max-w-[88vw] [&_svg]:max-h-[88vh]`}
                dangerouslySetInnerHTML={{ __html: svgContent }}
              />
            ) : null}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  // Render outside page-level stacking contexts so the lightbox always sits
  // above fixed navigation such as the app sidebar.
  // The menu sits beside the lightbox, not in it: its clicks must not close or pan it.
  return typeof document !== "undefined" ? createPortal(<>
    {lightbox}
    {lightboxOpen && menuAt && <ContextMenu items={menuItems} position={menuAt} onClose={() => setMenuAt(null)} />}
  </>, document.body) : null;
}
