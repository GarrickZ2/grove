import { lastPlace, rememberPlace } from "../DesignPage/boardMemory";

interface Box {
  x: number;
  y: number;
  width?: number;
  height?: number;
}

/** The view a sketch was left at, for Excalidraw to open with; nothing when its drawing is no longer there. */
export function lastSketchView(sketchId: string, elements: unknown[]) {
  const boxes = (elements as Box[]).filter((box) => Number.isFinite(box?.x) && Number.isFinite(box?.y));
  const place = lastPlace(`sketch/${sketchId}`, boxes.length === 0 ? null : {
    left: Math.min(...boxes.map((box) => box.x)),
    top: Math.min(...boxes.map((box) => box.y)),
    right: Math.max(...boxes.map((box) => box.x + (box.width ?? 0))),
    bottom: Math.max(...boxes.map((box) => box.y + (box.height ?? 0))),
  });
  return place ? { scrollX: -place.x, scrollY: -place.y, zoom: { value: place.k } } : {};
}

/** The point kept is the canvas's top left corner. */
export function rememberSketchView(sketchId: string, view: { scrollX: number; scrollY: number; zoom: number }) {
  rememberPlace(`sketch/${sketchId}`, { x: -view.scrollX, y: -view.scrollY, k: view.zoom });
}
