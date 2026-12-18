import { useContext, useEffect, useRef, useState } from "react";
import { DialogLayerContext } from "./dialogLayerContext";
import { InteractionContext } from "../../keyboard/InteractionContext";
import { createPortal } from "react-dom";
import { useIsMobile } from "../../hooks";
import { OrbitDialogLayer } from "../../orbit/ui/Dialog";

/** Track the visualViewport so a dialog can be positioned exactly inside it
 *  (above any virtual keyboard, below the iOS top bar, etc). Returns the
 *  fixed-position rectangle the visualViewport currently occupies in layout
 *  viewport coordinates. */
function useVisualViewportRect(enabled: boolean) {
  const [rect, setRect] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    if (!enabled || typeof window === "undefined" || !window.visualViewport) return;
    const vv = window.visualViewport;
    const update = () => setRect({ top: vv.offsetTop, height: vv.height });
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    update();
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, [enabled]);
  return rect;
}

interface DialogShellProps {
  isOpen: boolean;
  onClose: () => void;
  children: React.ReactNode;
  /** Max width class for desktop mode, default "max-w-md" */
  maxWidth?: string;
  /**
   * Stacking level for this dialog. Raise when nesting one DialogShell inside
   * another (e.g. a confirmation on top of a list) so the inner backdrop
   * reliably sits above the outer backdrop and clicks hit the inner onClose.
   * Defaults to 50 (Tailwind `z-50`).
   */
  zIndex?: number;
  /**
   * Presentation variant. `"responsive"` (default) is a centered modal on
   * desktop and a bottom sheet on narrow viewports. `"centered"` always renders
   * the centered modal — use it inside small fixed-size webviews (e.g. the
   * menubar tray popover) where the width-based mobile breakpoint would wrongly
   * trigger the bottom sheet and clip against the tiny window.
   */
  variant?: "responsive" | "centered";
  /** Allow a downward swipe on the mobile drag indicator to dismiss. */
  swipeToClose?: boolean;
}

/**
 * Shared dialog wrapper: renders the Orbit dialog layer (frosted scrim,
 * spring motion) as a centered modal on desktop and as a bottom sheet on
 * mobile, with stacking, scroll lock and swipe-to-close.
 */
export function DialogShell({
  isOpen: requestedOpen,
  onClose,
  children,
  maxWidth = "max-w-md",
  zIndex: requestedLayer,
  variant = "responsive",
  swipeToClose = false,
}: DialogShellProps) {
  const active = useContext(InteractionContext);
  const parentLayer = useContext(DialogLayerContext);
  const zIndex = requestedLayer ?? parentLayer;
  const isOpen = requestedOpen && active;
  const swipeStartRef = useRef<number | null>(null);
  const { isMobile: isNarrow } = useIsMobile();
  // `centered` callers opt out of the width-based bottom-sheet entirely.
  const isMobile = variant === "responsive" && isNarrow;
  const vvRect = useVisualViewportRect(isMobile && isOpen);

  // iOS-safe body scroll lock for mobile dialogs. The naive
  // `overflow:hidden` on body breaks touch-scroll inside the dialog on
  // iOS Safari, so we instead pin the document with `position:fixed`
  // and a negative top offset matching the current scroll. On unmount
  // we restore both. Desktop dialogs don't need this — the page can
  // scroll behind a centered modal without ill effect.
  useEffect(() => {
    if (!isOpen || !isMobile) return;
    const scrollY = window.scrollY;
    const body = document.body;
    const prev = {
      position: body.style.position,
      top: body.style.top,
      width: body.style.width,
      overflowY: body.style.overflowY,
    };
    body.style.position = "fixed";
    body.style.top = `-${scrollY}px`;
    body.style.width = "100%";
    body.style.overflowY = "scroll"; // preserve scrollbar gutter
    return () => {
      body.style.position = prev.position;
      body.style.top = prev.top;
      body.style.width = prev.width;
      body.style.overflowY = prev.overflowY;
      window.scrollTo(0, scrollY);
    };
  }, [isOpen, isMobile]);

  // Render the dialog into document.body so it escapes any ancestor with
  // `display: none` (e.g. TasksPage is display:none while a different nav
  // tab is active, so without portal a "Cmd+N from anywhere → open New
  // Task" path wouldn't actually show the dialog). Portal also dodges any
  // ancestor stacking context / overflow:hidden / transform that would
  // otherwise clip a centered modal.
  const handleSwipeStart = (event: React.PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    swipeStartRef.current = event.clientY;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const handleSwipeEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (start !== null && event.clientY - start > 48) onClose();
  };
  const handleSwipeCancel = () => { swipeStartRef.current = null; };

  if (typeof document === "undefined") return null;
  return createPortal(
    <OrbitDialogLayer
      open={isOpen}
      onClose={onClose}
      zIndex={zIndex}
      maxWidth={maxWidth}
      sheet={isMobile}
      sheetRect={vvRect}
      swipeable={swipeToClose}
      handleProps={{
        onPointerDown: swipeToClose ? handleSwipeStart : undefined,
        onPointerUp: swipeToClose ? handleSwipeEnd : undefined,
        onPointerCancel: handleSwipeCancel,
      }}
    >
      <DialogLayerContext.Provider value={zIndex + 10}>{children}</DialogLayerContext.Provider>
    </OrbitDialogLayer>,
    document.body,
  );
}
