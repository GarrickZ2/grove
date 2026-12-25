import { useEffect, useImperativeHandle, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from "react";
import { ArrowUpRight, ChevronDown, Circle, Download, Frame, Hand, Maximize, MessageSquare, Minus, MousePointer2, Pencil, Play, Plus, Redo2, SlidersHorizontal, Square, StickyNote, Type, Undo2, X } from "lucide-react";
import { createDesignPage, designFilesBase, getDesignPage, isChangedSince, removeDesignPage, updateDesignPage, updateDesignStyle, type Design, type DesignMark, type DesignComment, type DesignPage, type LabelChange, type NewDesignPage, type PageChange } from "../../../api/designs";
import { usePopover } from "../../../orbit/ui";
import { MarkdownRenderer } from "../../ui/MarkdownRenderer";
import { isTouchClient } from "../../../hooks/useIsMobile";
import { DesignFrame, type AnchorBoxes, type DesignFrameHandle, type DesignVariable, type FrameTouch, type FrameWheel, type PickedElement, type TreeNode } from "./DesignFrame";
import { DesignMarks } from "./DesignMarks";
import { CommentList } from "./CommentList";
import { useRightDragPan } from "../../../hooks/useRightDragPan";
import type { ThreadChanges } from "./threadChanges";
import { DesignInspector } from "./DesignInspector";
import { shortcutOf, type BoardShortcut } from "./boardKeys";
import { applyEdits, checkOf, elementHtml, setCssVariable, setPageVariable, type DesignEdit } from "./designEdit";
import { DesignSelectBar } from "./DesignSelectBar";
import { AgentAvatar } from "../../Review/AgentAvatar";
import { commentAuthor } from "../../Review/commentAuthor";
import { BoardRefresh } from "./BoardRefresh";
import { lastPlace, placeOf, rememberPlace, viewAt } from "./boardMemory";
import {
  GUIDE_WIDTH, LABEL_SIZE, boardBounds, fitView, guidePosition, pageComments, pageHeight, pinPosition, zoomAt,
  type BoardView,
} from "./designModel";
import { usePageHtml, type LoadedPage } from "./useDesignData";

interface Props {
  projectId: string;
  taskId: string;
  token: string;
  design: Design;
  /** The design system's DESIGN.md, shown as a card on its board. */
  guide: string | null;
  comments: DesignComment[];
  /** A page the board opens on, as a `design://` link to it asks. */
  focusPage?: string | null;
  onMove: (changes: { pages?: PageChange[]; labels?: LabelChange[] }) => void;
  onOpenThread: (comment: DesignComment, at: { x: number; y: number }) => void;
  /** A link in a page that leads to another design. */
  onOpenDesign: (design: string) => void;
  /** Start a comment on an element; `at` is a viewport point beside it. */
  onComment: (file: string, element: PickedElement, at: { x: number; y: number }, done: () => void) => void;
  /** The agent is working on the files: pages can be looked at, not changed. */
  readOnly: boolean;
  /** A page's file was rewritten; the designs should be read again. */
  onSaved: () => void;
  onNotice: (message: string) => void;
  /** The user wrote, drew, moved or removed something on the board. */
  onMarks: (marks: DesignMark[]) => void;
  /** A page came out at another height than the one kept for it. */
  onMeasured?: (file: string, height: number) => void;
  /** Someone else's board, opened from a share link: it can be looked at and, where allowed, commented on. */
  viewer?: { canComment: boolean };
  /** Save a page as a file; absent where that is not offered. */
  onExportPage?: (file: string, format: "html" | "png") => void;
  /** The chat's agent, and whether a chat is open to send comments to. */
  agent?: string | null;
  canSend?: boolean;
  onSendComments?: (comments: DesignComment[]) => void;
  onCommentStatus?: (comments: DesignComment[], status: "open" | "resolved") => void;
  onReplyComment?: (comment: DesignComment, text: string) => Promise<void>;
  commentChanges: ThreadChanges<DesignComment>;
  /** Read the designs, their pages and comments again. */
  onRefresh?: () => Promise<void>;
  /** Times the board was refreshed; each loads every page and its files again. */
  refreshes?: number;
}

/** Room left around a fitted board: the controls float over its top and bottom edges. */
const FIT_MARGIN = 64;

/** What the pointer does on the board. */
type DrawTool = "text" | "frame" | "note" | "pen" | "rect" | "ellipse" | "arrow";
type Tool = "select" | "hand" | "play" | DrawTool;

const TOOLS: Array<[Tool, typeof Hand, string] | null> = [
  ["select", MousePointer2, "Select: point at an element to change it or comment on it"],
  ["hand", Hand, "Hand: move around the board"],
  null,
  ["text", Type, "Text: click to write on the board"],
  ["frame", Frame, "Frame: drag out an empty page"],
  ["note", StickyNote, "Note: click to leave a sticky note"],
  ["pen", Pencil, "Pen: draw on the board"],
  ["rect", Square, "Rectangle"],
  ["ellipse", Circle, "Ellipse"],
  ["arrow", ArrowUpRight, "Arrow"],
];

function isDrawTool(tool: Tool): tool is DrawTool {
  return tool !== "select" && tool !== "hand" && tool !== "play";
}

/** The mark a drag has drawn so far, from where it began to where the pointer is. */
function drawn(tool: DrawTool, from: Point, to: Point, points: number[]): DesignMark {
  if (tool === "pen") {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (let index = 0; index + 1 < points.length; index += 2) {
      left = Math.min(left, points[index]);
      right = Math.max(right, points[index]);
      top = Math.min(top, points[index + 1]);
      bottom = Math.max(bottom, points[index + 1]);
    }
    return {
      id: "draft", kind: "pen", x: Math.round(left), y: Math.round(top), width: Math.round(right - left), height: Math.round(bottom - top),
      points: points.map((value, index) => Math.round((value - (index % 2 === 0 ? left : top)) * 10) / 10),
    };
  }
  const x = Math.round(Math.min(from.x, to.x));
  const y = Math.round(Math.min(from.y, to.y));
  const box = { id: "draft", x, y, width: Math.round(Math.abs(to.x - from.x)), height: Math.round(Math.abs(to.y - from.y)) };
  if (tool === "arrow") return { ...box, kind: "arrow", points: [from.x - x, from.y - y, to.x - x, to.y - y].map(Math.round) };
  return { ...box, kind: tool === "ellipse" ? "ellipse" : "rect" };
}

const NO_MARKS: DesignMark[] = [];

/** Something done on the board that can be taken back: what was there before, and after. */
type Step =
  | { kind: "page"; file: string; before: string; after: string }
  | { kind: "style"; path: string; before: string; after: string }
  | { kind: "marks"; before: DesignMark[]; after: DesignMark[] }
  | { kind: "layout"; before: LayoutChange; after: LayoutChange }
  /** A page added or taken away; null where there is none. */
  | { kind: "file"; file: string; before: WholePage | null; after: WholePage | null };

interface LayoutChange {
  pages?: PageChange[];
  labels?: LabelChange[];
}

type WholePage = NewDesignPage & { file: string; html: string };

/** What was copied or cut, for every board of this window. */
type Clip =
  | { kind: "element"; html: string; file: string }
  | { kind: "mark"; mark: DesignMark }
  | { kind: "page"; page: WholePage };

const clipboard: { held: Clip | null } = { held: null };
function hold(clip: Clip) {
  clipboard.held = clip;
}

/** Between a page and its copy, and between a mark and its copy. */
const PAGE_GAP = 120;
const MARK_SHIFT = 24;
/** Paths of the page itself, which cannot be cut out of it. */
const WHOLE_PAGE = /^\/html\[1\](\/body\[1\])?$/;
const BODY = "/html[1]/body[1]";

/** A name for a page's copy that no page of the design has. */
function copyName(file: string, taken: string[]): string {
  const stem = file.replace(/\.html$/i, "").replace(/-copy(-\d+)?$/, "");
  for (let number = 1; ; number += 1) {
    const name = `${stem}-copy${number > 1 ? `-${number}` : ""}.html`;
    if (!taken.includes(name)) return name;
  }
}

const HISTORY_LIMIT = 60;

function newMarkId(): string {
  return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// A touch screen keeps its own choice: the inspector takes half a phone, so it
// starts closed there, and opening it on a phone says nothing about a desktop.
const INSPECTOR_PREF = isTouchClient() ? "grove:design-inspector:touch" : "grove:design-inspector";
/** How long edits wait for more before the file is written. */
const SAVE_DELAY_MS = 350;

function inspectorPref(): boolean {
  try {
    const stored = localStorage.getItem(INSPECTOR_PREF);
    return stored ? stored !== "closed" : !isTouchClient();
  } catch {
    return !isTouchClient();
  }
}

type Drag =
  | { kind: "pan"; startX: number; startY: number; view: BoardView }
  | { kind: "page"; file: string; startX: number; startY: number; x: number; y: number; at: Point | null }
  | { kind: "label"; index: number; startX: number; startY: number; x: number; y: number; at: Point | null }
  | { kind: "mark"; id: string; startX: number; startY: number; x: number; y: number; at: Point | null }
  /** `x`, `y` and `points` are board pixels. */
  | { kind: "draw"; tool: DrawTool; startX: number; startY: number; x: number; y: number; points: number[]; moved: boolean };

interface Point {
  x: number;
  y: number;
}

/** A dragged position, shown until design.json moves on from where the drag began. */
interface Override extends Point {
  fromX: number;
  fromY: number;
}

function withOverride<T extends Point>(item: T, override: Override | undefined): T {
  return override && override.fromX === item.x && override.fromY === item.y ? { ...item, x: override.x, y: override.y } : item;
}

/** Height of an artboard's title row, in screen pixels. */
const HEAD_HEIGHT = 30;
/** Board pixels a label normally keeps above the artboards under it. */
const LABEL_CLEARANCE = 44;
/** A press that travels less than this is a click, not a drag. */
const DRAG_THRESHOLD = 4;

/** Where a right press belongs to the text (paste, spelling), not to the board. */
function isTextField(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest("input, textarea, [contenteditable='true']"));
}

/** Whether keys pressed here are typing. Color wells and checkboxes are inputs too, but take no text. */
function isTyping(target: EventTarget | null): boolean {
  if (!isTextField(target)) return false;
  return !(target instanceof HTMLInputElement && /^(color|checkbox|radio|range|button)$/.test(target.type));
}

/** Board pixels kept above an artboard the board moves to. */
const FOCUS_TOP = 72;

/** A scroll at a point of the board: pan, or zoom about that point. */
function wheelView(view: BoardView, deltaX: number, deltaY: number, zoom: boolean, x: number, y: number): BoardView {
  return zoom ? zoomAt(view, Math.exp(-deltaY * 0.01), x, y) : { ...view, x: view.x - deltaX, y: view.y - deltaY };
}

/**
 * The board: every page of a design as an artboard, where `design.json` puts
 * it. Scroll or drag the background to pan, or drag anywhere with the right
 * button whatever the tool; pinch or ⌘-scroll to zoom, drag an artboard by its
 * title, or a label, to move it.
 *
 * The tool decides what the pointer does. Select chooses an element: the
 * inspector beside the board shows its layers and properties, and a bar by the
 * element holds the quick edits and comments. Hand only moves the board. Play
 * makes the pages work in place: controls respond, and a link to another page
 * moves the board there. The rest write and draw on the board itself (text,
 * notes, shapes, pen) or drag out a frame for a new page.
 */
export function DesignBoard({
  projectId, taskId, token, design, guide, comments, focusPage, onMove, onOpenThread, onOpenDesign, onComment,
  readOnly, onSaved, onNotice, onMarks, onMeasured, viewer, onExportPage, agent, canSend, onSendComments, onCommentStatus, onReplyComment, commentChanges, onRefresh, refreshes = 0,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Null until the user pans or zooms: the board is then where it was left,
  // or fits itself to the panel. A link to a page goes to that page.
  const [userView, setUserView] = useState<BoardView | null>(null);
  const boardKey = `${projectId}/${taskId}/${design.slug}`;
  const [left, setLeft] = useState(() => (focusPage ? null : lastPlace(boardKey, boardBounds(design))));
  const [selected, setSelected] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>(viewer && !viewer.canComment ? "play" : "select");
  // The one page being used where it sits, whatever the tool: its PLAY button turns this on and off.
  const [playing, setPlaying] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ file: string; element: PickedElement } | null>(null);
  const [trees, setTrees] = useState<Record<string, TreeNode[]>>({});
  const [inspector, setInspector] = useState(inspectorPref);
  const [variables, setVariables] = useState<Record<string, DesignVariable[]>>({});
  const [draft, setDraft] = useState<DesignMark | null>(null);
  const [markChosen, setMarkChosen] = useState<string | null>(null);
  const [markEditing, setMarkEditing] = useState<string | null>(null);
  const [markAt, setMarkAt] = useState<{ id: string; x: number; y: number } | null>(null);
  const artboards = useRef(new Map<string, ArtboardHandle>());
  const tweaks = useRef(new Map<string, { timer: number; write: () => Promise<void> }>());
  // Writes of variables, one after another, and what the keys ask for, in the order they were pressed.
  const tweaking = useRef(Promise.resolve());
  const asked = useRef(Promise.resolve());
  const history = useRef<{ done: Step[]; undone: Step[] }>({ done: [], undone: [] });
  const [depth, setDepth] = useState({ undo: 0, redo: 0 });
  const stored = design.marks ?? NO_MARKS;
  const marks = useMemo(
    () => stored.map((mark) => (markAt?.id === mark.id ? { ...mark, x: markAt.x, y: markAt.y } : mark)),
    [stored, markAt],
  );
  const [moved, setMoved] = useState<{ pages: Record<string, Override>; labels: Record<string, Override> }>({ pages: {}, labels: {} });
  const drag = useRef<Drag | null>(null);

  const placed = useMemo<Design>(() => ({
    ...design,
    pages: design.pages.map((page) => withOverride(page, moved.pages[page.file])),
    labels: design.labels.map((label, index) => withOverride(label, moved.labels[`${index}:${label.text}`])),
  }), [design, moved]);

  const guideAt = useMemo(() => (guide ? guidePosition(design) : null), [guide, design]);
  const fitted = useMemo(() => {
    const asked = focusPage ? design.pages.find((page) => page.file === focusPage) : null;
    if (asked) return fitView({ left: asked.x, top: asked.y - 60, right: asked.x + asked.width, bottom: asked.y + pageHeight(asked) }, size, FIT_MARGIN);
    const extra = guideAt ? [{ left: guideAt.x, top: guideAt.y, right: guideAt.x + GUIDE_WIDTH, bottom: guideAt.y + 900 }] : [];
    return fitView(boardBounds(design, extra), size, FIT_MARGIN);
  }, [design, guideAt, size, focusPage]);
  const view = userView ?? (left && size.width > 0 ? viewAt(left, size) : fitted);
  const viewRef = useRef(view);
  useEffect(() => { viewRef.current = view; });

  // The place is kept once the board rests, and at once when the panel goes away.
  const resting = useRef<{ timer: number; save: () => void } | null>(null);
  useEffect(() => {
    if (!userView || size.width <= 0) return;
    const save = () => {
      resting.current = null;
      rememberPlace(boardKey, placeOf(userView, size));
    };
    window.clearTimeout(resting.current?.timer);
    resting.current = { timer: window.setTimeout(save, SAVE_DELAY_MS), save };
  }, [userView, size, boardKey]);
  useEffect(() => () => {
    window.clearTimeout(resting.current?.timer);
    resting.current?.save();
  }, []);
  const fit = () => {
    window.clearTimeout(resting.current?.timer);
    resting.current = null;
    rememberPlace(boardKey, null);
    setLeft(null);
    setUserView(null);
  };

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new ResizeObserver(([entry]) => {
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(root);
    // Wheel must be able to cancel the browser's own zoom and scroll.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = root.getBoundingClientRect();
      setUserView(wheelView(viewRef.current, event.deltaX, event.deltaY, event.ctrlKey || event.metaKey, event.clientX - rect.left, event.clientY - rect.top));
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      observer.disconnect();
      root.removeEventListener("wheel", onWheel);
    };
  }, []);

  // Artboard titles keep their size on screen, so zoomed out they reach
  // further up the board. Labels move up by the same amount to stay clear.
  const labelLift = Math.max(0, HEAD_HEIGHT / view.k - LABEL_CLEARANCE);

  /** A scroll over a page, which the frame hands back with the point in page pixels. */
  const wheelOver = (page: DesignPage, wheel: FrameWheel) => {
    const current = viewRef.current;
    setUserView(wheelView(
      current, wheel.deltaX, wheel.deltaY, wheel.zoom,
      current.x + (page.x + wheel.x) * current.k, current.y + (page.y + wheel.y) * current.k,
    ));
  };

  // The right button pans from anywhere, over artboards and marks and in every tool.
  const rightPan = useRef(view);
  useRightDragPan(rootRef, {
    onStart: () => { rightPan.current = viewRef.current; },
    onPan: ({ dx, dy }) => setUserView({ ...rightPan.current, x: rightPan.current.x + dx, y: rightPan.current.y + dy }),
  });

  // Fingers on the board ("b:") and on its pages ("f:"), in panel pixels. Two
  // fingers zoom around their middle; one finger on a page pans (one on the
  // board itself pans through the ordinary drag).
  const fingers = useRef(new Map<string, Point>());
  const touchGesture = useRef<{ key: string; view: BoardView; points: Point[] } | null>(null);
  const runTouchGesture = () => {
    const entries = [...fingers.current.entries()];
    const points = entries.map(([, point]) => point);
    const onPage = entries.some(([id]) => id.startsWith("f:"));
    if (points.length === 0 || (points.length < 2 && !onPage)) {
      touchGesture.current = null;
      return;
    }
    const key = entries.map(([id]) => id).join(",");
    const started = touchGesture.current;
    // A finger added or lifted starts over from where the board is now.
    if (!started || started.key !== key) {
      touchGesture.current = { key, view: viewRef.current, points };
      return;
    }
    if (points.length >= 2) {
      const [a, b] = started.points;
      const [c, d] = points;
      const before = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const zoomed = zoomAt(started.view, Math.hypot(c.x - d.x, c.y - d.y) / before, middle.x, middle.y);
      setUserView({ ...zoomed, x: zoomed.x + (c.x + d.x) / 2 - middle.x, y: zoomed.y + (c.y + d.y) / 2 - middle.y });
    } else {
      setUserView({ ...started.view, x: started.view.x + points[0].x - started.points[0].x, y: started.view.y + points[0].y - started.points[0].y });
    }
  };
  // A right press that began on a page. Its frame reports the moves it gets,
  // but Chromium hands them to whatever is under the pointer, so once the pan
  // is on, the pages let the pointer through and the board follows it too.
  const endRight = useRef<(() => void) | null>(null);
  const followRight = (finger: string) => {
    const root = rootRef.current;
    if (endRight.current || !root) return;
    const end = () => {
      endRight.current = null;
      delete root.dataset.rightPanning;
      fingers.current.delete(finger);
      touchGesture.current = null;
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
      // Windows asks for the menu once the button is up.
      window.setTimeout(() => window.removeEventListener("contextmenu", noMenu, true), 0);
    };
    const move = (event: PointerEvent) => {
      if (!(event.buttons & 2)) return end();
      const rect = root.getBoundingClientRect();
      fingers.current.set(finger, { x: event.clientX - rect.left, y: event.clientY - rect.top });
      runTouchGesture();
    };
    const noMenu = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
    root.dataset.rightPanning = "";
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    window.addEventListener("contextmenu", noMenu, true);
    endRight.current = end;
  };
  useEffect(() => () => endRight.current?.(), []);
  /** The fingers on one page, which its frame hands over in page pixels. */
  const touchOver = (page: DesignPage, touches: FrameTouch) => {
    const current = viewRef.current;
    for (const id of [...fingers.current.keys()]) if (id.startsWith(`f:${page.file}:`)) fingers.current.delete(id);
    for (const touch of touches) {
      fingers.current.set(`f:${page.file}:${touch.id}`, { x: current.x + (page.x + touch.x) * current.k, y: current.y + (page.y + touch.y) * current.k });
    }
    if (touches.length > 1) drag.current = null;
    if (touches.some((touch) => touch.id === "right")) followRight(`f:${page.file}:right`);
    else endRight.current?.();
    runTouchGesture();
  };
  const boardFinger = (event: ReactPointerEvent, phase: "down" | "move" | "up") => {
    if (event.pointerType !== "touch") return false;
    const id = `b:${event.pointerId}`;
    if (phase === "up") fingers.current.delete(id);
    else if (phase === "move" && !fingers.current.has(id)) return false;
    else {
      const rect = rootRef.current?.getBoundingClientRect();
      fingers.current.set(id, { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) });
    }
    const pinching = fingers.current.size >= 2;
    if (pinching) {
      drag.current = null;
      setDraft(null);
    }
    runTouchGesture();
    return pinching;
  };

  /** Bring a point of a page near the top of the panel; with `center`, the page to the middle. */
  const focus = (page: DesignPage, y: number, center: boolean) => {
    setSelected(page.file);
    setUserView({
      k: view.k,
      x: center ? size.width / 2 - (page.x + page.width / 2) * view.k : view.x,
      y: FOCUS_TOP - (page.y + y) * view.k,
    });
  };

  const follow = (slug: string, file: string) => {
    if (slug !== design.slug) return onOpenDesign(slug);
    const target = placed.pages.find((page) => page.file === file);
    if (!target) return;
    focus(target, 0, true);
    // Following a link out of a page being played carries on in the page it leads to.
    if (playing) setPlaying(file);
  };

  const clearPicked = () => {
    if (picked) artboards.current.get(picked.file)?.clearSelection();
    setPicked(null);
  };

  const pick = (file: string, element: PickedElement | null) => {
    if (picked && picked.file !== file) artboards.current.get(picked.file)?.clearSelection();
    setPicked(element ? { file, element } : null);
    if (element) setSelected(file);
  };

  const switchTool = (next: Tool) => {
    if (next !== "select") clearPicked();
    setTool(next);
  };

  // The board's own button stops whatever is being used: every page, or the one played on its own.
  const inUse = tool === "play" || placed.pages.some((page) => page.file === playing);
  const togglePlay = () => {
    if (!inUse) return switchTool("play");
    setPlaying(null);
    if (tool === "play") switchTool(viewer && !viewer.canComment ? "hand" : "select");
  };

  // Someone looking at a shared board has the comments beside it, and nothing else.
  const [viewerComments, setViewerComments] = useState(false);
  const showInspector = (open: boolean) => {
    setInspector(open);
    try {
      localStorage.setItem(INSPECTOR_PREF, open ? "open" : "closed");
    } catch { /* the choice lasts for this visit */ }
  };

  /** Change the chosen element, in the page and in its file. */
  const edit = (change: DesignEdit) => {
    if (!picked || readOnly) return;
    artboards.current.get(picked.file)?.edit({ ...change, check: checkOf(picked.element) });
  };
  const chosenPath = picked?.element.xpath ?? "";

  /** Where the pointer is on the board, in board pixels. */
  const toBoard = (event: { clientX: number; clientY: number }): Point => {
    const rect = rootRef.current?.getBoundingClientRect();
    return { x: (event.clientX - (rect?.left ?? 0) - view.x) / view.k, y: (event.clientY - (rect?.top ?? 0) - view.y) / view.k };
  };

  const record = (step: Step) => {
    const log = history.current;
    log.done = [...log.done, step].slice(-HISTORY_LIMIT);
    log.undone = [];
    setDepth({ undo: log.done.length, redo: 0 });
  };

  /** A step that could not be put back: the file is no longer what the step left, so it leaves the history. */
  const failed = (step: Step, error: unknown) => {
    const log = history.current;
    log.done = log.done.filter((entry) => entry !== step);
    log.undone = log.undone.filter((entry) => entry !== step);
    setDepth({ undo: log.done.length, redo: log.undone.length });
    onNotice(isChangedSince(error) ? "The file was changed after that, so it can't be undone" : "Couldn't undo that");
  };

  // The marks as last set, ahead of the render that shows them.
  const latestMarks = useRef(stored);
  useEffect(() => { latestMarks.current = stored; }, [stored]);
  const putMarks = (next: DesignMark[]) => {
    latestMarks.current = next;
    onMarks(next);
  };

  /** Move artboards and labels from where they are to where `to` has them. */
  const moveTo = (to: LayoutChange, from: LayoutChange) => {
    // Shown there until design.json moves on, whatever a poll on its way still says.
    setMoved((previous) => {
      const pages = { ...previous.pages };
      const labels = { ...previous.labels };
      to.pages?.forEach((page, index) => {
        const old = from.pages?.[index];
        if (old) pages[page.file] = { x: page.x ?? 0, y: page.y ?? 0, fromX: old.x ?? 0, fromY: old.y ?? 0 };
      });
      to.labels?.forEach((label, index) => {
        const old = from.labels?.[index];
        if (old) labels[`${label.index}:${label.text}`] = { x: label.x, y: label.y, fromX: old.x, fromY: old.y };
      });
      return { pages, labels };
    });
    onMove(to);
  };

  /** Put one step's earlier or later state back, wherever it lives, when the file is still as the step left it. */
  const restore = async (step: Step, to: "before" | "after") => {
    const from = to === "before" ? "after" : "before";
    try {
      if (step.kind === "marks") {
        putMarks(step[to]);
      } else if (step.kind === "layout") {
        moveTo(step[to], step[from]);
      } else if (step.kind === "file") {
        const page = step[to];
        const there = step[from];
        if (page) await createDesignPage(projectId, taskId, design.slug, page);
        else if (there) await removeDesignPage(projectId, taskId, design.slug, step.file, there.html);
        onSaved();
      } else if (step.kind === "page") {
        const artboard = artboards.current.get(step.file);
        if (artboard) await artboard.restore(step[to], step[from]);
        else {
          await updateDesignPage(projectId, taskId, design.slug, step.file, step[to], step[from]);
          onSaved();
        }
      } else {
        await updateDesignStyle(projectId, taskId, step.path, step[to], step[from]);
        onSaved();
      }
    } catch (error) {
      failed(step, error);
    }
  };

  /** Everything still waiting to be written, written: it is in the history from then on. */
  const written = async () => {
    for (const { timer, write } of tweaks.current.values()) {
      window.clearTimeout(timer);
      tweaking.current = tweaking.current.then(write);
    }
    tweaks.current.clear();
    await Promise.all([tweaking.current, ...[...artboards.current.values()].map((artboard) => artboard.flush())]);
  };

  /** Do this once everything asked before it is done and written. */
  const inTurn = (action: () => Promise<void> | void) => {
    asked.current = asked.current.then(written).then(action).catch(() => onNotice("Couldn't do that"));
  };

  const undo = (redo = false) => {
    if (readOnly) return;
    inTurn(() => {
      const log = history.current;
      const step = redo ? log.undone[log.undone.length - 1] : log.done[log.done.length - 1];
      if (!step) return;
      if (redo) {
        log.undone = log.undone.slice(0, -1);
        log.done = [...log.done, step];
      } else {
        log.done = log.done.slice(0, -1);
        log.undone = [...log.undone, step];
      }
      setDepth({ undo: log.done.length, redo: log.undone.length });
      clearPicked();
      setMarkChosen(null);
      return restore(step, redo ? "after" : "before");
    });
  };

  const commitMarks = (next: DesignMark[]) => {
    record({ kind: "marks", before: latestMarks.current, after: next });
    putMarks(next);
  };

  const removeMark = (id: string) => {
    setMarkChosen(null);
    setMarkEditing(null);
    commitMarks(latestMarks.current.filter((mark) => mark.id !== id));
  };

  /** Add a page and keep it in the history. */
  const addPage = async (page: NewDesignPage) => {
    try {
      const { file } = await createDesignPage(projectId, taskId, design.slug, page);
      const html = page.html ?? await getDesignPage(projectId, taskId, design.slug, file);
      record({ kind: "file", file, before: null, after: { ...page, file, html, title: page.title ?? file.replace(/^untitled-(\d+)\.html$/, "Untitled $1") } });
      setSelected(file);
    } catch {
      onNotice("Couldn't add the page");
    }
    onSaved();
  };

  /** What is chosen: a mark, an element, or a whole page by its title. */
  const copyChosen = async (cut: boolean) => {
    const mark = latestMarks.current.find((entry) => entry.id === markChosen);
    if (mark) {
      hold({ kind: "mark", mark });
      if (cut) removeMark(mark.id);
      return;
    }
    const file = picked?.file ?? selected;
    const page = placed.pages.find((entry) => entry.file === file);
    if (!file || !page) return;
    const html = await getDesignPage(projectId, taskId, design.slug, file);
    const element = picked?.element;
    if (element?.xpath && !WHOLE_PAGE.test(element.xpath)) {
      const check = checkOf(element);
      const own = elementHtml(html, element.xpath, check);
      if (own === null) return onNotice("That element is drawn by the page's own script, so it can't be copied");
      hold({ kind: "element", html: own, file });
      if (cut) artboards.current.get(file)?.edit({ type: "remove", path: element.xpath, check });
      return;
    }
    const whole: WholePage = { file, title: page.title, html, x: page.x, y: page.y, width: page.width, height: page.height };
    if (!cut) {
      hold({ kind: "page", page: whole });
      return;
    }
    if (placed.pages.length < 2) return onNotice("A design keeps at least one page");
    try {
      const { entry } = await removeDesignPage(projectId, taskId, design.slug, file, html);
      hold({ kind: "page", page: whole });
      record({ kind: "file", file, before: { ...whole, entry: entry ?? undefined }, after: null });
      clearPicked();
      setSelected(null);
    } catch (error) {
      onNotice(isChangedSince(error) ? "The page was changed just now, so it wasn't cut" : "Couldn't cut the page");
    }
    onSaved();
  };

  const paste = async () => {
    const clip = clipboard.held;
    if (!clip) return;
    if (clip.kind === "mark") {
      const mark = { ...clip.mark, id: newMarkId(), x: clip.mark.x + MARK_SHIFT, y: clip.mark.y + MARK_SHIFT };
      // The next one lands beside this one, not on it.
      hold({ kind: "mark", mark });
      clearPicked();
      commitMarks([...latestMarks.current, mark]);
      setMarkChosen(mark.id);
      return;
    }
    if (clip.kind === "element") {
      // After the chosen element; else at the end of the chosen page, or of the one it came from.
      const file = picked?.file ?? [selected, clip.file].find((name) => name && artboards.current.has(name));
      if (!file) return onNotice("Choose a page to paste into");
      const after = picked?.element.xpath;
      artboards.current.get(file)?.edit(after && !WHOLE_PAGE.test(after) && picked
        ? { type: "insert", path: after, html: clip.html, place: "after", check: checkOf(picked.element) }
        : { type: "insert", path: BODY, html: clip.html, place: "inside" });
      return;
    }
    const { page } = clip;
    // To the right of the page, past whatever is there already.
    const tall = pageHeight(placed.pages.find((entry) => entry.file === page.file) ?? { ...page, title: "", placed: true, version: "" });
    let x = page.x + page.width + PAGE_GAP;
    for (let blocked = true; blocked;) {
      const other = placed.pages.find((entry) => x < entry.x + entry.width && entry.x < x + page.width && page.y < entry.y + pageHeight(entry) && entry.y < page.y + tall);
      blocked = Boolean(other);
      if (other) x = other.x + other.width + PAGE_GAP;
    }
        clearPicked();
    await addPage({ ...page, x, file: copyName(page.file, design.pages.map((entry) => entry.file)), title: `${(page.title ?? page.file).replace(/ copy$/, "")} copy` });
  };

  const removeChosen = () => {
    if (markChosen) return removeMark(markChosen);
    if (picked?.element.xpath && !WHOLE_PAGE.test(picked.element.xpath)) edit({ type: "remove", path: picked.element.xpath });
  };

  /** Do what a key asks for. */
  const runShortcut = (name: BoardShortcut) => {
    if (viewer) return;
    if (name === "copy") return inTurn(() => latestActions.current.copyChosen(false));
    if (readOnly) return;
    if (name === "undo" || name === "redo") undo(name === "redo");
    else if (name === "cut") inTurn(() => latestActions.current.copyChosen(true));
    else if (name === "paste") inTurn(() => latestActions.current.paste());
    else removeChosen();
  };
  // A key pressed while an earlier one is still at work acts on what that one leaves.
  const latestActions = useRef({ copyChosen, paste });

  // The board has the keys while it was the last thing used, wherever the
  // focus went since: a page that loads again and a closed field drop it.
  const inHand = useRef(false);
  // Choosing an element on a page does not move the focus there, so the chat
  // or a field being typed in would go on getting the keys.
  const takeKeys = () => {
    inHand.current = true;
    const active = document.activeElement;
    if (!wrapRef.current?.contains(active) || isTyping(active)) rootRef.current?.focus({ preventScroll: true });
  };
  const onKey = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    latestActions.current = { copyChosen, paste };
    onKey.current = (event) => {
      if (event.defaultPrevented || !inHand.current || markEditing || isTyping(event.target)) return;
      const name = shortcutOf(event);
      if (!name || viewer) return;
      // Text selected in the panel is copied as text.
      if (name === "copy" && String(window.getSelection() ?? "")) return;
      event.preventDefault();
      runShortcut(name);
    };
  });
  useEffect(() => {
    const within = (target: EventTarget | null) => target instanceof Node && Boolean(wrapRef.current?.contains(target));
    const onPress = (event: Event) => { inHand.current = within(event.target); };
    const onFocus = (event: FocusEvent) => { if (event.target instanceof Element) inHand.current = within(event.target); };
    // A press inside a page is not seen here; the page's frame gets the focus.
    const onBlur = () => window.setTimeout(() => {
      if (document.activeElement instanceof HTMLIFrameElement) inHand.current = within(document.activeElement);
    }, 0);
    const onKeyDown = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("focusin", onFocus);
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("focusin", onFocus);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  /** Show a CSS variable at a new value everywhere, then write it where it is defined. */
  const tweak = (page: string, variable: DesignVariable, value: string) => {
    if (readOnly) return;
    artboards.current.forEach((artboard) => artboard.setVariable(variable.name, value));
    const write = async () => {
      try {
        if (variable.file) {
          const root = designFilesBase(token, projectId, taskId, design.slug).replace(/[^/]+\/$/, "");
          const css = await (await fetch(new URL(variable.file, root).href)).text();
          const next = setCssVariable(css, variable.name, value);
          if (next === null) throw new Error("not defined there");
          await updateDesignStyle(projectId, taskId, variable.file, next, css);
          record({ kind: "style", path: variable.file, before: css, after: next });
        } else {
          const html = await getDesignPage(projectId, taskId, design.slug, page);
          const next = setPageVariable(html, variable.index, variable.name, value);
          if (next === null) throw new Error("not defined there");
          await updateDesignPage(projectId, taskId, design.slug, page, next, html);
          record({ kind: "page", file: page, before: html, after: next });
        }
        onSaved();
      } catch {
        onNotice(`Couldn't save ${variable.name}`);
      }
    };
    window.clearTimeout(tweaks.current.get(variable.name)?.timer);
    const timer = window.setTimeout(() => {
      tweaks.current.delete(variable.name);
      tweaking.current = tweaking.current.then(write);
    }, SAVE_DELAY_MS);
    tweaks.current.set(variable.name, { timer, write });
  };

  const zoomBy = (factor: number) => setUserView(zoomAt(view, factor, size.width / 2, size.height / 2));

  const begin = (event: ReactPointerEvent, next: Drag) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    rootRef.current?.focus({ preventScroll: true });
    drag.current = next;
  };

  const onPointerMove = (event: ReactPointerEvent) => {
    const current = drag.current;
    if (!current) return;
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    if (current.kind === "pan") {
      setUserView({ ...current.view, x: current.view.x + dx, y: current.view.y + dy });
      return;
    }
    if (current.kind === "draw") {
      if (!current.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      current.moved = true;
      if (current.tool === "note" || current.tool === "text") return;
      const to = toBoard(event);
      if (current.tool === "pen") current.points.push(to.x, to.y);
      setDraft(drawn(current.tool, current, to, current.points));
      return;
    }
    if (viewer || (!current.at && Math.hypot(dx, dy) < DRAG_THRESHOLD)) return;
    const at = { x: Math.round(current.x + dx / view.k), y: Math.round(current.y + dy / view.k) };
    current.at = at;
    if (current.kind === "mark") {
      setMarkAt({ id: current.id, ...at });
      return;
    }
    const override = { ...at, fromX: current.x, fromY: current.y };
    setMoved((previous) => current.kind === "page"
      ? { ...previous, pages: { ...previous.pages, [current.file]: override } }
      : { ...previous, labels: { ...previous.labels, [`${current.index}:${design.labels[current.index]?.text}`]: override } });
  };

  const dropped = (before: LayoutChange, after: LayoutChange) => {
    record({ kind: "layout", before, after });
    onMove(after);
  };

  const onPointerUp = () => {
    const current = drag.current;
    drag.current = null;
    if (!current || current.kind === "pan") return;
    if (current.kind === "draw") {
      const shape = draft;
      setDraft(null);
      const id = newMarkId();
      const at = { x: Math.round(current.x), y: Math.round(current.y) };
      if (current.tool === "note" || current.tool === "text") {
        commitMarks([...stored, current.tool === "note" ? { id, kind: "note", ...at, width: 200, height: 120, text: "" } : { id, kind: "text", ...at, width: 0, height: 0, text: "" }]);
        setMarkChosen(id);
        setMarkEditing(id);
        setTool("select");
      } else if (current.tool === "frame") {
        void addPage(shape && shape.width > 40 && shape.height > 40 ? { x: shape.x, y: shape.y, width: shape.width, height: shape.height } : { ...at, width: 1280, height: 800 });
        setTool("select");
      } else if (shape && (shape.width > 6 || shape.height > 6)) {
        commitMarks([...stored, { ...shape, id }]);
        if (current.tool !== "pen") setTool("select");
      }
      return;
    }
    if (current.kind === "mark") {
      setMarkAt(null);
      if (current.at) commitMarks(stored.map((mark) => (mark.id === current.id ? { ...mark, ...current.at } : mark)));
      else setMarkChosen(current.id);
      return;
    }
    if (current.kind === "page") {
      if (current.at) dropped({ pages: [{ file: current.file, x: current.x, y: current.y }] }, { pages: [{ file: current.file, ...current.at }] });
      else setSelected(current.file);
    } else if (current.at) {
      const label = design.labels[current.index];
      const which = { index: current.index, text: label?.text };
      if (label) dropped({ labels: [{ ...which, x: current.x, y: current.y }] }, { labels: [{ ...which, ...current.at }] });
    }
  };

  return (
    <div className="design-board-wrap" ref={wrapRef}>
    <div
      ref={rootRef}
      className={`design-board is-${isDrawTool(tool) ? "draw" : tool}`}
      onContextMenu={(event) => { if (!isTextField(event.target)) event.preventDefault(); }}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (markEditing) return;
        if (event.key === "Escape") {
          setMarkChosen(null);
          if (isDrawTool(tool)) setTool("select");
        }
      }}
      onPointerDownCapture={(event) => {
        if (boardFinger(event, "down")) {
          event.stopPropagation();
          return;
        }
        if (!isDrawTool(tool) || event.button !== 0 || (event.target as HTMLElement).closest(".design-tools, .design-zoom")) return;
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        const at = toBoard(event);
        drag.current = { kind: "draw", tool, startX: event.clientX, startY: event.clientY, x: at.x, y: at.y, points: [at.x, at.y], moved: false };
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        setSelected(null);
        setMarkChosen(null);
        begin(event, { kind: "pan", startX: event.clientX, startY: event.clientY, view });
      }}
      onPointerMoveCapture={(event) => {
        if (boardFinger(event, "move")) event.stopPropagation();
      }}
      onPointerMove={onPointerMove}
      onPointerUpCapture={(event) => { boardFinger(event, "up"); }}
      onPointerCancelCapture={(event) => { boardFinger(event, "up"); }}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <div className="design-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
        {placed.labels.map((label, index) => (
          <div
            key={`${index}:${label.text}`}
            className={`design-label is-${label.size}`}
            style={{ left: label.x, top: label.y, fontSize: LABEL_SIZE[label.size], transform: `translateY(${-labelLift}px)` }}
            onPointerDown={(event) => begin(event, { kind: "label", index, startX: event.clientX, startY: event.clientY, x: label.x, y: label.y, at: null })}
          >
            {label.text}
          </div>
        ))}
        {placed.pages.map((page) => (
          <Artboard
            key={page.file}
            projectId={projectId}
            taskId={taskId}
            filesBase={designFilesBase(token, projectId, taskId, design.slug)}
            design={design.slug}
            page={page}
            refreshes={refreshes}
            zoom={view.k}
            selected={selected === page.file}
            ref={(handle) => {
              if (handle) artboards.current.set(page.file, handle);
              else artboards.current.delete(page.file);
            }}
            tool={tool}
            readOnly={readOnly}
            selection={picked?.file === page.file ? picked.element : null}
            onSelected={(element) => {
              takeKeys();
              pick(page.file, element);
            }}
            onClearSelection={clearPicked}
            onEscape={clearPicked}
            onTree={(tree) => setTrees((previous) => ({ ...previous, [page.file]: tree }))}
            onVariables={(list) => setVariables((previous) => ({ ...previous, [page.file]: list }))}
            onMoved={(move) => edit({ type: "move", path: move.path, target: move.target, place: move.place })}
            onStyle={(props) => edit({ type: "style", path: chosenPath, props })}
            onDuplicate={() => edit({ type: "duplicate", path: chosenPath })}
            onRemove={() => edit({ type: "remove", path: chosenPath })}
            onSaved={onSaved}
            onNotice={onNotice}
            onWrote={(before, after) => record({ kind: "page", file: page.file, before, after })}
            onShortcut={runShortcut}
            onMeasured={onMeasured ? (height) => onMeasured(page.file, height) : undefined}
            onWheel={(wheel) => wheelOver(page, wheel)}
            onTouch={(touches) => touchOver(page, touches)}
            onNavigate={follow}
            onScrollTo={(y) => focus(page, y, false)}
            onComment={(element, at) => onComment(page.file, element, at, () => {})}
            comments={pageComments(comments, design.slug, page.file)}
            onPointerDown={(event) => begin(event, { kind: "page", file: page.file, startX: event.clientX, startY: event.clientY, x: page.x, y: page.y, at: null })}
            playing={playing === page.file}
            onExport={onExportPage ? (format) => onExportPage(page.file, format) : undefined}
            onPlay={() => {
              if (picked?.file === page.file) clearPicked();
              setPlaying(playing === page.file ? null : page.file);
            }}
            onOpenThread={onOpenThread}
          />
        ))}
        <DesignMarks
          marks={draft ? [...marks, draft] : marks}
          zoom={view.k}
          active={tool === "select" && !viewer}
          selected={markChosen}
          editing={markEditing}
          onPointerDown={(mark, event) => {
            clearPicked();
            begin(event, { kind: "mark", id: mark.id, startX: event.clientX, startY: event.clientY, x: mark.x, y: mark.y, at: null });
          }}
          onEdit={(id) => {
            setMarkChosen(id);
            setMarkEditing(id);
          }}
          onText={(id, text) => {
            setMarkEditing(null);
            if (!text.trim()) removeMark(id);
            else if (stored.find((mark) => mark.id === id)?.text !== text) commitMarks(stored.map((mark) => (mark.id === id ? { ...mark, text } : mark)));
          }}
          onRemove={removeMark}
          onColor={(id, color) => commitMarks(stored.map((mark) => (mark.id === id ? { ...mark, color } : mark)))}
          onStroke={(id, stroke) => commitMarks(stored.map((mark) => (mark.id === id ? { ...mark, stroke } : mark)))}
        />
        {guide && guideAt ? (
          <div className="design-guide" style={{ left: guideAt.x, top: guideAt.y, width: GUIDE_WIDTH }} onPointerDown={(event) => event.stopPropagation()}>
            <div className="design-artboard-head" style={{ transform: `scale(${1 / view.k})`, width: GUIDE_WIDTH * view.k }}>
              <span className="design-artboard-title">DESIGN.md</span>
            </div>
            <div className="design-guide-body">
              <MarkdownRenderer content={guide} renderMode="document" />
            </div>
          </div>
        ) : null}
      </div>
      <div className="design-zoom" onPointerDown={(event) => event.stopPropagation()}>
        <button
          type="button"
          className={`design-icon-btn${inUse ? " is-on" : ""}`}
          aria-pressed={inUse}
          onClick={togglePlay}
          title={inUse ? "Stop using the pages" : "Play: use the pages where they are"}
          aria-label={inUse ? "Stop" : "Play"}
        >
          {inUse ? <Square size={12} fill="currentColor" /> : <Play size={14} />}
        </button>
        {viewer ? (
          <button
            type="button"
            className={`design-icon-btn${viewerComments ? " is-on" : ""}`}
            aria-pressed={viewerComments}
            onClick={() => setViewerComments((shown) => !shown)}
            title="Comments"
            aria-label={viewerComments ? "Hide the comments" : "Show the comments"}
          >
            <MessageSquare size={14} />
          </button>
        ) : (
          <button
            type="button"
            className={`design-icon-btn${inspector ? " is-on" : ""}`}
            aria-pressed={inspector}
            onClick={() => showInspector(!inspector)}
            title="Layers, properties and comments"
            aria-label={inspector ? "Hide the inspector" : "Show the inspector"}
          >
            <SlidersHorizontal size={14} />
          </button>
        )}
        {onRefresh ? <BoardRefresh onRefresh={onRefresh} /> : null}
        <ZoomMenu percent={Math.round(view.k * 100)} onZoom={zoomBy} onFit={fit} />
      </div>
      <div className="design-tools" role="toolbar" aria-label="Tools" onPointerDown={(event) => event.stopPropagation()}>
        {(viewer ? TOOLS.slice(viewer.canComment ? 0 : 1, 2) : TOOLS).map((entry, index) => {
          if (!entry) return <span key={`rule-${index}`} className="design-select-rule" />;
          const [name, Icon, title] = entry;
          return (
            <button key={name} type="button" className={tool === name ? "is-on" : ""} aria-pressed={tool === name} onClick={() => switchTool(name)} title={title} aria-label={title}>
              <Icon size={15} />
            </button>
          );
        })}
        {viewer ? null : (
          <>
            <span className="design-select-rule" />
            <button type="button" disabled={readOnly || depth.undo === 0} onClick={() => undo()} title="Undo" aria-label="Undo"><Undo2 size={15} /></button>
            <button type="button" disabled={readOnly || depth.redo === 0} onClick={() => undo(true)} title="Redo" aria-label="Redo"><Redo2 size={15} /></button>
          </>
        )}
      </div>
    </div>
    {viewer && viewerComments ? (
      <aside className="design-inspector" onPointerDown={(event) => event.stopPropagation()}>
        <div className="design-inspector-tabs">
          <span className="design-tab is-active">Comments</span>
          <span className="design-play-gap" />
          <button type="button" className="design-icon-btn" onClick={() => setViewerComments(false)} title="Hide" aria-label="Hide the comments"><X size={14} /></button>
        </div>
        <CommentList
          placeOf={(comment) => design.pages.find((page) => page.file === comment.page)?.title ?? comment.page}
          comments={comments.filter((comment) => comment.design === design.slug)}
          onReply={onReplyComment}
          changes={commentChanges}
          onOpen={(comment, at) => {
            const target = placed.pages.find((page) => page.file === comment.page);
            if (target) focus(target, 0, true);
            onOpenThread(comment, at);
          }}
        />
      </aside>
    ) : null}
    {inspector && !viewer ? (
      <DesignInspector
        projectId={projectId}
        taskId={taskId}
        design={design}
        trees={trees}
        variables={variables}
        onTweak={tweak}
        selected={selected}
        picked={picked}
        readOnly={readOnly}
        onSelectPage={(file) => {
          const target = placed.pages.find((page) => page.file === file);
          if (target) focus(target, 0, true);
        }}
        onSelectNode={(file, path) => {
          if (tool !== "select") setTool("select");
          artboards.current.get(file)?.select(path);
        }}
        onStyle={(props) => edit({ type: "style", path: chosenPath, props })}
        onText={(value) => edit({ type: "text", path: chosenPath, value })}
        onDuplicate={() => edit({ type: "duplicate", path: chosenPath })}
        onRemove={() => edit({ type: "remove", path: chosenPath })}
        onMove={(file, path, target, place) => {
          if (!readOnly) artboards.current.get(file)?.edit({ type: "move", path, target, place });
        }}
        comments={comments}
        agent={agent ?? null}
        canSend={Boolean(canSend)}
        onSendComments={(list) => onSendComments?.(list)}
        onCommentStatus={(list, status) => onCommentStatus?.(list, status)}
        onReplyComment={async (comment, text) => { await onReplyComment?.(comment, text); }}
        commentChanges={commentChanges}
        onOpenThread={onOpenThread}
        onClose={() => showInspector(false)}
      />
    ) : null}
    </div>
  );
}

interface ArtboardProps {
  projectId: string;
  taskId: string;
  filesBase: string;
  design: string;
  page: DesignPage;
  /** Times the board was refreshed: each one loads the page and its files again. */
  refreshes: number;
  zoom: number;
  selected: boolean;
  ref?: Ref<ArtboardHandle>;
  tool: Tool;
  readOnly: boolean;
  /** The element chosen on this page, if the board's selection is here. */
  selection: PickedElement | null;
  comments: DesignComment[];
  /** A press on the title row: the handle the artboard is dragged by. */
  onPointerDown: (event: ReactPointerEvent) => void;
  /** This page is being used where it sits. */
  playing: boolean;
  onPlay: () => void;
  /** Save the page as a file; absent where that is not offered. */
  onExport?: (format: "html" | "png") => void;
  onOpenThread: (comment: DesignComment, at: { x: number; y: number }) => void;
  onSelected: (element: PickedElement) => void;
  onClearSelection: () => void;
  onEscape: () => void;
  onWheel: (wheel: FrameWheel) => void;
  onTouch: (touches: FrameTouch) => void;
  onNavigate: (design: string, file: string) => void;
  onScrollTo: (y: number) => void;
  onComment: (element: PickedElement, at: { x: number; y: number }) => void;
  onTree: (tree: TreeNode[]) => void;
  onVariables: (variables: DesignVariable[]) => void;
  onMoved: (move: { path: string; target: string; place: "before" | "after" | "inside" }) => void;
  /** An edit reached the file: what the file held before, and holds now. */
  onWrote: (before: string, after: string) => void;
  onShortcut: (name: BoardShortcut) => void;
  /** The page came out at another height than the one kept for it. */
  onMeasured?: (height: number) => void;
  onStyle: (props: Record<string, string>) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onSaved: () => void;
  onNotice: (message: string) => void;
}

/** What the board asks of one artboard. */
interface ArtboardHandle {
  select: (path: string) => void;
  clearSelection: () => void;
  /** Make the change in the page now, and in its file shortly after. */
  edit: (op: DesignEdit) => void;
  setVariable: (name: string, value: string) => void;
  /** Make the page's file this HTML again, and show it, when the file still holds `expect`. */
  restore: (html: string, expect: string) => Promise<void>;
  /** Write the edits still waiting; done once they are in the file. */
  flush: () => Promise<void>;
}

/** How close the board is looked at, with the ways to change it. */
function ZoomMenu({ percent, onZoom, onFit }: { percent: number; onZoom: (factor: number) => void; onFit: () => void }) {
  const { open, close, toggle, rootRef } = usePopover();
  return (
    <span ref={rootRef} className="design-zoom-menu">
      <button type="button" className="design-zoom-value" aria-haspopup="menu" aria-expanded={open} aria-label={`Zoom, ${percent}%`} onClick={toggle}>
        {percent}%
        <ChevronDown size={11} />
      </button>
      {open ? (
        <span className="design-menu is-end" role="menu" aria-label="Zoom">
          <button type="button" role="menuitem" onClick={() => onZoom(1.25)}><Plus size={13} /><span>Zoom in</span></button>
          <button type="button" role="menuitem" onClick={() => onZoom(1 / 1.25)}><Minus size={13} /><span>Zoom out</span></button>
          <button type="button" role="menuitem" onClick={() => { close(); onFit(); }}><Maximize size={13} /><span>Fit the board</span></button>
        </span>
      ) : null}
    </span>
  );
}

/** The page as a file: one HTML file, or the image of it. */
function PageExport({ title, hasImage, onExport }: { title: string; hasImage: boolean; onExport: (format: "html" | "png") => void }) {
  const { open, close, toggle, rootRef } = usePopover();
  return (
    <span ref={rootRef} className="design-page-export" onPointerDown={(event) => event.stopPropagation()}>
      <button type="button" className={`design-page-export-btn${open ? " is-on" : ""}`} aria-haspopup="menu" aria-expanded={open} aria-label={`Export ${title}`} title="Export" onClick={toggle}>
        <Download size={11} />
      </button>
      {open ? (
        <span className="design-page-export-menu" role="menu">
          <button type="button" role="menuitem" onClick={() => { close(); onExport("html"); }}>HTML</button>
          <button type="button" role="menuitem" disabled={!hasImage} onClick={() => { close(); onExport("png"); }}>PNG</button>
        </span>
      ) : null}
    </span>
  );
}

/** Later edits to the same thing replace earlier ones that are still waiting. */
function queueEdit(waiting: DesignEdit[], op: DesignEdit): DesignEdit[] {
  const last = waiting[waiting.length - 1];
  if (last && last.path === op.path) {
    if (last.type === "style" && op.type === "style") return [...waiting.slice(0, -1), { ...last, props: { ...last.props, ...op.props } }];
    if (last.type === "text" && op.type === "text") return [...waiting.slice(0, -1), op];
  }
  return [...waiting, op];
}

function Artboard({
  ref, projectId, taskId, filesBase, design, page, refreshes, zoom, selected, tool, readOnly, selection, comments, onPointerDown, playing, onPlay, onExport, onOpenThread,
  onSelected, onClearSelection, onEscape, onWheel, onTouch, onNavigate, onScrollTo, onComment,
  onTree, onVariables, onMoved, onWrote, onShortcut, onMeasured, onStyle, onDuplicate, onRemove, onSaved, onNotice,
}: ArtboardProps) {
  const frame = useRef<DesignFrameHandle>(null);
  const body = useRef<HTMLDivElement>(null);
  // After an edit the page in the frame already is what the file now says, so
  // the frame keeps the document it has and does not load the page again.
  const [held, setHeld] = useState<{ shown: LoadedPage; accepted: string[] } | null>(null);
  const [reloads, setReloads] = useState(0);
  const saving = useRef<{ waiting: DesignEdit[]; timer: number; chain: Promise<void> }>({ waiting: [], timer: 0, chain: Promise.resolve() });
  const latest = usePageHtml(projectId, taskId, design, page.file, page.version, refreshes);
  const loaded = latest && held?.accepted.includes(latest.html) ? held.shown : latest;
  const frameVersion = loaded ? `${loaded.version}#${reloads}#${refreshes}` : "";
  const shownRef = useRef(loaded);
  useEffect(() => { shownRef.current = loaded; });
  // As tall as the page was measured to be, and until then as it was the last time.
  const [measured, setMeasured] = useState<{ version: string; height: number } | null>(null);
  const [boxes, setBoxes] = useState<AnchorBoxes>({});
  const height = measured?.version === frameVersion ? Math.max(page.height, measured.height) : pageHeight(page);

  const save = async () => {
    const edits = saving.current.waiting;
    saving.current.waiting = [];
    const shown = shownRef.current;
    if (!edits.length || !shown) return;
    try {
      const source = await getDesignPage(projectId, taskId, design, page.file);
      const next = applyEdits(source, edits);
      if (next === null) throw new Error("not in the file");
      await updateDesignPage(projectId, taskId, design, page.file, next, source);
      setHeld((previous) => {
        const mine = previous?.shown === shown ? previous.accepted : [shown.html];
        // The file had moved on under the frame: show what is really there.
        if (!mine.includes(source)) return null;
        return { shown, accepted: [shown.html, ...mine.slice(1).slice(-8), next] };
      });
      onWrote(source, next);
      onSaved();
    } catch (error) {
      // The page shows a change its file does not have: load the file again.
      setHeld(null);
      setReloads((count) => count + 1);
      onClearSelection();
      onNotice(isChangedSince(error)
        ? "The page was changed while you were editing, so that change wasn't saved"
        : "That element is drawn by the page's own script, so it can't be changed here. Ask the agent to change it.");
    }
  };

  useImperativeHandle(ref, () => ({
    select: (path) => frame.current?.select(path),
    clearSelection: () => frame.current?.clearSelection(),
    setVariable: (name, value) => frame.current?.setVariable(name, value),
    restore: (html, expect) => {
      const restored = saving.current.chain.then(async () => {
        await updateDesignPage(projectId, taskId, design, page.file, html, expect);
        setHeld(null);
        setReloads((count) => count + 1);
        onSaved();
      });
      saving.current.chain = restored.catch(() => {});
      return restored;
    },
    flush: () => {
      const state = saving.current;
      window.clearTimeout(state.timer);
      if (state.waiting.length) state.chain = state.chain.then(save);
      return state.chain;
    },
    edit: (op) => {
      frame.current?.edit(op);
      const state = saving.current;
      state.waiting = queueEdit(state.waiting, op);
      window.clearTimeout(state.timer);
      state.timer = window.setTimeout(() => {
        state.chain = state.chain.then(save);
      }, SAVE_DELAY_MS);
    },
  }));

  const anchors = useMemo(
    () => comments.filter((comment) => comment.anchor).map((comment) => ({ id: String(comment.id), selector: comment.anchor?.selector, xpath: comment.anchor?.xpath, text: comment.anchor?.text })),
    [comments],
  );

  return (
    <div className={`design-artboard${selected ? " is-selected" : ""}${playing ? " is-playing" : ""}`} style={{ left: page.x, top: page.y, width: page.width }}>
      <div className="design-artboard-head is-handle" style={{ transform: `scale(${1 / zoom})`, width: page.width * zoom }} onPointerDown={onPointerDown}>
        <span className="design-artboard-title" title={page.file}>{page.title}</span>
        <button
          type="button"
          className={`design-play${playing ? " is-on" : ""}`}
          aria-pressed={playing}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={onPlay}
          title={playing ? `Stop using ${page.title}` : `Use ${page.title} right here`}
        >
          {playing ? <Square size={9} fill="currentColor" /> : <Play size={10} fill="currentColor" />}
          {playing ? "Stop" : "Play"}
        </button>
        {onExport ? <PageExport title={page.title} hasImage={Boolean(page.capture_version)} onExport={onExport} /> : null}
      </div>
      <div ref={body} className="design-artboard-body" style={{ height }}>
        {loaded ? (
          <DesignFrame
            ref={frame}
            html={loaded.html}
            version={frameVersion}
            filesBase={filesBase}
            title={page.title}
            width={page.width}
            height={page.height}
            interactive={playing || tool === "select" || tool === "play"}
            picking={!playing && tool === "select"}
            editable={!playing && tool === "select" && !readOnly}
            onVariables={onVariables}
            onChanged={onStyle}
            onMoved={onMoved}
            onShortcut={onShortcut}
            tree
            scale={zoom}
            onTree={onTree}
            onEdited={(element) => (element ? onSelected(element) : onClearSelection())}
            forwardWheel
            anchors={anchors}
            onReady={(report) => {
              // A page loaded again mid-gesture never says that its pointer lifted.
              onTouch([]);
              setMeasured({ version: frameVersion, height: report.height });
              // Only for the render that is kept: a page not drawn yet gets its height when it is.
              if (page.capture_version === page.version && loaded.version === page.version
                && Math.abs(Math.max(page.height, report.height) - pageHeight(page)) > 1) onMeasured?.(report.height);
            }}
            onHeight={(tall) => setMeasured({ version: frameVersion, height: tall })}
            onLocated={setBoxes}
            onSelected={onSelected}
            onNavigate={onNavigate}
            onScrollTo={onScrollTo}
            onEscape={onEscape}
            onWheel={onWheel}
            onTouch={onTouch}
          />
        ) : null}
      </div>
      {comments.map((comment, index) => {
        const located = boxes[String(comment.id)];
        const missing = located !== undefined && "missing" in located;
        const stale = missing ? "Its element is no longer on the page" : located && located.changed ? "Its element has changed since" : null;
        const at = pinPosition(comment.anchor, missing ? undefined : located, page, index);
        return (
          <button
            key={comment.id}
            type="button"
            className={`design-pin${stale ? " is-stale" : ""}`}
            style={{ left: at.x, top: at.y, transform: `translate(0, -100%) scale(${1 / zoom})` }}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => onOpenThread(comment, { x: event.clientX, y: event.clientY })}
            title={`${comment.author}: ${comment.content}${stale ? ` · ${stale}` : ""}`}
          >
            <AgentAvatar agent={commentAuthor(comment.author).agent} size={26} className="design-pin-avatar" />
          </button>
        );
      })}
      {selection ? (
        <DesignSelectBar
          selection={selection}
          scale={zoom}
          onComment={() => {
            const rect = body.current?.getBoundingClientRect();
            onComment(selection, { x: (rect?.left ?? 0) + (selection.x + selection.width) * zoom, y: (rect?.top ?? 0) + selection.y * zoom });
          }}
          onClear={onClearSelection}
          edit={readOnly ? undefined : { onStyle, onDuplicate, onRemove }}
        />
      ) : null}
    </div>
  );
}
