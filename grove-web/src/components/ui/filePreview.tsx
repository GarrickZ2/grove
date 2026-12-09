import { getTauriInternals } from "../../utils/tauri";
import { isIosClient } from "../../utils/platform";
import { trackedDownload } from "../../transfers/download";
/* eslint-disable react-refresh/only-export-components */
import { useState, useEffect, useId, useLayoutEffect, useMemo, useRef } from "react";
import { hasMacWindowControls } from "../../orbit/ui/windowControls";
import { useOrbitInterface } from "../../orbit/ui/interfaceContext";
import "./file-preview.css";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import { Code, Download, Expand, Eye, List, Loader2, Maximize2, MessageSquare, MessageSquarePlus, Minimize2, RefreshCw, Shrink, X } from "lucide-react";
import { fileInfoRenderer, getPreviewRenderer, resolveFullRenderer, type PreviewCommentMarker } from "../Review/previewRenderers";
import { highlightCode, detectLanguage } from "../Review/syntaxHighlight";
import { PreviewSearchBar } from "../Review/PreviewSearchBar";
import { useDomSearch } from "../Review/useDomSearch";
import { ImageLightbox } from "./ImageLightbox";
import { TocPanel } from "./MarkdownToc";
import { extractToc } from "./extractToc";
import {
  type VirtualizedMarkdownHandle,
  type VirtualizedMarkdownHeading,
} from "./VirtualizedMarkdownRenderer";
import { FullFilePreview } from "./FullFilePreview";
import { appendHmacToUrl } from "../../api/client";
import { isVirtualizedMarkdownPreview } from "./filePreviewPolicy";
import {
  previewCommentLocatorInParentViewport,
  type PreviewCommentLocator,
} from "../../context";
import type { ReviewCommentEntry } from "../../api/tasks";
import { usePopover } from "../../orbit/ui";
import { SendOpenCommentsDialog } from "../Review/SendOpenCommentsDialog";
import { openCommentsOf, sendCommentsToChat, useActiveChatTarget } from "../Review/sendOpenComments";
import { DesignThread } from "../Studio/DesignPage/DesignThread";
import { CommentList } from "../Studio/DesignPage/CommentList";
import type { ThreadChanges } from "../Studio/DesignPage/threadChanges";
import "../Studio/DesignPage/design.css";
import { useKeyboardScope, useCommand, useContextKey } from "../../keyboard";
import type { FileLocation } from "./fileLocation";


export function getExtBadge(name: string): string {
  // `.link.json` sidecars are rendered as link items; show "LINK" instead
  // of the literal "JSON" extension.
  if (name.toLowerCase().endsWith(".link.json")) return "LINK";
  return name.split(".").pop()?.toUpperCase() || "";
}

function fallbackDownloadViaAnchor(url: string, suggestedName?: string) {
  // <a download> works in Tauri's webview for same-origin URLs, unlike
  // <iframe src>, which the webview treats as a navigation attempt.
  const a = document.createElement("a");
  a.href = url;
  if (suggestedName) a.download = suggestedName;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 1000);
}

/**
 * Save a blob to disk. In the Tauri desktop build, blob URLs aren't reachable
 * from the main process (different origin/context), so we ship the bytes
 * across the bridge into a native save dialog. In the browser/web build, fall
 * back to the standard `<a download>` anchor pattern.
 */
export async function saveBlobAsFile(blob: Blob, suggestedName: string): Promise<void> {
  const tauri = getTauriInternals();
  if (tauri) {
    const buf = await blob.arrayBuffer();
    try {
      await tauri.invoke("save_bytes_dialog", {
        bytes: Array.from(new Uint8Array(buf)),
        suggestedName,
      });
      return;
    } catch (err) {
      console.error("[saveBlobAsFile] Tauri save dialog failed:", err);
      // fall through to anchor fallback below
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    fallbackDownloadViaAnchor(url, suggestedName);
  } finally {
    // Anchor click is sync; the browser has already snapshotted the URL by
    // the time we revoke. Delay slightly anyway to be safe across webviews.
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}

export function downloadViaIframe(url: string, suggestedName?: string) {
  const name = suggestedName ?? inferNameFromUrl(url);
  if (isIosClient) {
    // The iOS webview hands signed links to the system's own download sheet.
    void appendHmacToUrl(url)
      .then((signedUrl) => fallbackDownloadViaAnchor(signedUrl, name))
      .catch((err) => console.error("[downloadFile] Could not sign download URL:", err));
    return;
  }
  void trackedDownload(url, name, getTauriInternals()).catch((err) =>
    console.error("[downloadFile] Download failed:", err));
}

function inferNameFromUrl(url: string): string {
  try {
    const u = new URL(url, window.location.origin);
    const parts = u.pathname.split("/").filter(Boolean);
    return decodeURIComponent(parts[parts.length - 1] ?? "download");
  } catch {
    return "download";
  }
}

export function getPreviewType(fileName: string): "image" | "text" | "binary" | null {
  const renderer = getPreviewRenderer(fileName, 'full');
  if (!renderer) return null;
  // Map contentType to the "preview kind" the parent uses to decide how to
  // fetch. 'url' renderers receive a file URL and fetch it through the signed
  // API, so we surface that as 'image' for the parent; text/binary pass through.
  if (renderer.contentType === 'url') return 'image';
  return renderer.contentType;
}

/** Use this in Resource/Artifacts contexts where plain text files should also be previewable. */
export function canPreviewFile(fileName: string): boolean {
  return fileName.length > 0;
}

interface FilePreviewDrawerProps {
  fileName: string;
  content: string;
  /** Download URL for the source file. Required for binary previews (xlsx);
   *  for text/image previews the renderer either doesn't need it (text) or
   *  uses `content` directly (image/pdf iframes). */
  downloadUrl?: string;
  loading?: boolean;
  error?: string | null;
  isLive?: boolean;
  onClose: () => void;
  onDownload: () => void;
  onRefresh?: () => void;
  onCreatePreviewComment?: (locator: PreviewCommentLocator, comment: string, rendererId: string) => void;
  previewCommentMarkers?: PreviewCommentMarker[];
  /** The file's open comments: threads kept with the task. */
  previewComments?: ReviewCommentEntry[];
  onReplyPreviewComment?: (id: number, text: string) => Promise<void>;
  /** Resolve a comment, or reopen a resolved one. */
  onResolvePreviewComment?: (id: number, status: "open" | "resolved") => void;
  /** Editing and deleting comments and replies; absent where none can be. */
  previewCommentChanges?: ThreadChanges<ReviewCommentEntry>;
  /** Whether the reader has an agent to send comments to; a visitor has none. */
  previewCommentsToAgent?: boolean;
  /** When provided, markdown previews resolve `sketch://<uuid>` refs to the
   *  scoped task's sketch render (image inline, lightbox on click). Omit on
   *  surfaces that aren't task-scoped (e.g. project-level shared resources)
   *  — those refs then stay as plain text. */
  sketchContext?: { projectId: string; taskId: string };
  /** Storage namespace and path of the previewed file. */
  location?: FileLocation;
  /** The file could not be read as text; show its info page. */
  unpreviewable?: boolean;
  fileSize?: number;
  /** Open with the default app of the machine hosting Grove. */
  onOpenFile?: () => void;
  /** The preview is a panel of its own (the task's File panel, the Buddy
   *  side panel): it fills its container, with no backdrop and no slide. */
  fill?: boolean;
  /** Where the file is, shown muted after its name. */
  filePath?: string;
}

/** The file's open comments, and the way to hand them all to the agent. */
function PreviewCommentList({ comments, agent, canSend, sendable, onOpen, onStatus, onReply, changes }: {
  /** Open and resolved: the list folds the resolved ones under the open ones. */
  comments: ReviewCommentEntry[];
  agent: string | null;
  canSend: boolean;
  /** False for a reader with no agent of their own. */
  sendable: boolean;
  onOpen: (comment: ReviewCommentEntry, at: { x: number; y: number }) => void;
  onStatus?: (id: number, status: "open" | "resolved") => void;
  onReply?: (id: number, text: string) => Promise<void>;
  changes?: ThreadChanges<ReviewCommentEntry>;
}) {
  const { open, close, toggle, rootRef } = usePopover();
  const [sendingAll, setSendingAll] = useState(false);
  const rows = comments.map((entry) => ({ ...threadOf(entry), id: entry.id, entry }));
  const openCount = rows.filter((row) => row.status === "open").length;
  return (
    <span ref={rootRef} className="comment-pop-anchor">
      <button
        type="button"
        onClick={toggle}
        className="inline-flex items-center gap-1 rounded-md p-1.5 text-xs transition-colors hover:bg-[var(--color-bg-tertiary)]"
        style={{ color: open ? "var(--color-highlight)" : "var(--color-text-muted)" }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Comments, ${openCount} open`}
        title="Comments"
      >
        <MessageSquare className="w-4 h-4" />
        {openCount}
      </button>
      {open ? (
        <div className="comment-pop" role="dialog" aria-label="Comments">
          <CommentList
            comments={rows}
            placeOf={() => ""}
            agent={agent}
            canSend={canSend}
            onSend={sendable ? (list) => { close(); sendCommentsToChat(list.map((row) => row.entry)); } : undefined}
            onOpen={(row, at) => { close(); onOpen(row.entry, at); }}
            onStatus={onStatus ? (list, status) => list.forEach((row) => onStatus(row.id, status)) : undefined}
            onReply={onReply ? (row, text) => onReply(row.id, text) : undefined}
            changes={changes ? {
              canChange: (row, replyId) => changes.canChange(row.entry, replyId),
              edit: (row, text, replyId) => changes.edit(row.entry, text, replyId),
              remove: (row, replyId) => changes.remove(row.entry, replyId),
            } : undefined}
            entryOf={(row) => cardOf(row.entry, changes)}
            onSendAll={() => { close(); setSendingAll(true); }}
          />
        </div>
      ) : null}
      {sendingAll ? (
        <SendOpenCommentsDialog comments={openCommentsOf(comments)} agent={agent} onClose={() => setSendingAll(false)} />
      ) : null}
    </span>
  );
}

/** The file's comment as a card shows it: open or resolved, and only what the reader may change is theirs. */
function cardOf(comment: ReviewCommentEntry, changes?: ThreadChanges<ReviewCommentEntry>): ReviewCommentEntry {
  return {
    ...comment,
    status: comment.status === "resolved" ? "resolved" : "open",
    mine: changes?.canChange(comment) ?? false,
    replies: comment.replies.map((reply) => ({ ...reply, mine: changes?.canChange(comment, reply.id) ?? false })),
  };
}

function authorOf({ agent, role }: { agent: string; role: string }): string {
  if (!agent) return "You";
  return role ? `${agent} (${role})` : agent;
}

/** A file comment as a thread shows it. Outdated reads as open. */
function threadOf(comment: ReviewCommentEntry) {
  return {
    author: authorOf(comment),
    content: comment.content,
    timestamp: comment.timestamp,
    status: comment.status === "resolved" ? "resolved" as const : "open" as const,
    replies: comment.replies.map((reply) => ({ id: reply.id, author: authorOf(reply), content: reply.content, timestamp: reply.timestamp })),
  };
}

/** The folder a file is in, with the home folder written as ~. */
function folderOf(path: string): string {
  const folder = path.replace(/[\\/][^\\/]*$/, "") || path;
  return folder.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=$|[\\/])/, "~");
}

export function FilePreviewDrawer({
  fileName,
  content,
  downloadUrl,
  loading = false,
  error,
  isLive,
  onClose,
  onDownload,
  onRefresh,
  onCreatePreviewComment,
  previewCommentMarkers,
  previewComments,
  onReplyPreviewComment,
  onResolvePreviewComment,
  previewCommentChanges,
  previewCommentsToAgent = true,
  sketchContext,
  location,
  unpreviewable = false,
  fileSize,
  onOpenFile,
  fill = false,
  filePath,
}: FilePreviewDrawerProps) {
  const renderer = unpreviewable ? fileInfoRenderer : resolveFullRenderer(fileName, content);
  const wide = renderer?.id === 'html';
  const canToggleSource = renderer?.contentType === 'text';
  const commentable = !!onCreatePreviewComment && !!renderer && renderer.supportsComments !== false;
  const previewId = useId().replace(/:/g, "");
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [lightboxSvg, setLightboxSvg] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [groveFullscreen, setGroveFullscreen] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [commentMode, setCommentMode] = useState(false);
  // Stabilize markers by value-hash so iframe postMessage effect doesn't fire on
  // each render due to a new array reference from the parent.
  const markerKey = useMemo(() => JSON.stringify(previewCommentMarkers ?? []), [previewCommentMarkers]);
  const stableMarkers = useMemo<PreviewCommentMarker[]>(() => JSON.parse(markerKey), [markerKey]);
  const [pendingLocator, setPendingLocator] = useState<PreviewCommentLocator | null>(null);
  const [commentText, setCommentText] = useState("");
  // The thread that is open, and where on screen it opens.
  const [thread, setThread] = useState<{ id: number; at: { x: number; y: number } } | null>(null);
  const chat = useActiveChatTarget();
  const openThread = previewComments?.find((comment) => comment.id === thread?.id);

  const isMarkdown = fileName.endsWith(".md") || fileName.endsWith(".markdown");
  const isLargeMarkdown = !showSource && isVirtualizedMarkdownPreview(fileName, content);
  const tocEntries = useMemo(
    // Skip the regex pass when virtualization is in charge — it builds its
    // own heading list during mdast parsing.
    () => (isMarkdown && !isLargeMarkdown ? extractToc(content) : []),
    [isMarkdown, isLargeMarkdown, content],
  );
  const [virtHeadings, setVirtHeadings] = useState<VirtualizedMarkdownHeading[]>([]);
  const effectiveTocEntries = isLargeMarkdown ? virtHeadings : tocEntries;
  const [showToc, setShowToc] = useState(false);

  // ── Search ─────────────────────────────────────────────────────────────
  const drawerRef = useRef<HTMLDivElement>(null);
  // In Orbit the header matches the panel header above it.
  const orbitLook = useOrbitInterface();
  // A full-screen preview that reaches the window's top-left corner keeps
  // its header clear of the macOS traffic lights. Grove fullscreen always
  // covers the window; panel fullscreen is measured once it has slid in,
  // since the drawer starts its slide off to the right.
  const [panelAtCorner, setPanelAtCorner] = useState(false);
  const measureCorner = () => {
    const box = fullscreen ? drawerRef.current?.getBoundingClientRect() : undefined;
    setPanelAtCorner(Boolean(box && box.left < 80 && box.top < 40));
  };
  useLayoutEffect(measureCorner, [fullscreen]);
  const clearsMacControls = hasMacWindowControls && (groveFullscreen || (fullscreen && panelAtCorner));
  const searchRootRef = useRef<HTMLDivElement>(null);
  // Where the reader left the preview. An update (an agent rewriting the
  // file) can shorten the page for a moment and pull the view up; the view
  // goes back to the reader's place, as far as the new page allows.
  // Only the reader moves it: a scroll counts when it follows their own wheel,
  // touch, key or click in the preview, not when a shorter page clamps it.
  const readerTopRef = useRef({ file: fileName, top: 0 });
  const readerActiveUntilRef = useRef(0);
  const markReaderActive = () => { readerActiveUntilRef.current = performance.now() + 1000; };
  // A held pointer (dragging the scrollbar) counts until it is let go.
  const holdReaderActive = () => {
    readerActiveUntilRef.current = Infinity;
    window.addEventListener("pointerup", markReaderActive, { once: true });
    window.addEventListener("pointercancel", markReaderActive, { once: true });
  };
  useLayoutEffect(() => {
    const root = searchRootRef.current;
    if (!root) return;
    if (readerTopRef.current.file !== fileName) readerTopRef.current = { file: fileName, top: 0 };
    root.scrollTop = readerTopRef.current.top;
  }, [fileName, content]);
  const virtRef = useRef<VirtualizedMarkdownHandle>(null);
  // Tracked as state (not a ref) so consumers like TocPanel re-render when
  // Virtuoso's internal scroller mounts — a plain ref mutation would never
  // trigger the effects that depend on the scroll element.
  const [virtScroller, setVirtScroller] = useState<HTMLElement | null>(null);
  // Stable RefObject wrapper around `virtScroller` for the TocPanel API,
  // which expects `RefObject<HTMLElement | null>`. The object identity stays
  // the same across renders; only its `.current` changes.
  const virtScrollerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    virtScrollerRef.current = virtScroller;
  }, [virtScroller]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  // Iframe (HTML/JSX) renderers route search through the bridge; for those
  // we rely on bridge-reported counts instead of running TreeWalker locally.
  const isIframeRenderer = renderer?.id === "html";
  // AG Grid virtualizes rows — only ~30 rows live in the DOM at a time, so
  // a TreeWalker-based search sees only the visible window. AG Grid exposes
  // quickFilterText but routing it would mean a second search backend; the
  // simplest correct fix is to disable Cmd+F for tabular previews and let
  // users use the in-table column filter instead.
  const isTableRenderer =
    renderer?.id === "csv" || renderer?.id === "tsv" ||
    renderer?.id === "jsonl" || renderer?.id === "xlsx";
  // Three mutually-exclusive search backends. Virtualized markdown runs
  // search over its pre-parsed plaintext index (DOM-free), iframe renderers
  // forward via postMessage, and everything else uses the TreeWalker-based
  // useDomSearch hook.
  const searchEnabled = searchOpen && !isIframeRenderer && !isLargeMarkdown && !isTableRenderer;
  const dom = useDomSearch(searchRootRef, searchEnabled ? searchQuery : "", searchEnabled);
  const [iframeTotal, setIframeTotal] = useState(0);
  const [iframeCurrent, setIframeCurrent] = useState(0);
  const [virtTotal, setVirtTotal] = useState(0);
  const [virtCurrent, setVirtCurrent] = useState(0);
  const total = isIframeRenderer ? iframeTotal : isLargeMarkdown ? virtTotal : dom.total;
  const current = isIframeRenderer ? iframeCurrent : isLargeMarkdown ? virtCurrent : dom.current;
  const next = () => {
    if (isIframeRenderer) setIframeCurrent((c) => (iframeTotal === 0 ? 0 : (c + 1) % iframeTotal));
    else if (isLargeMarkdown) virtRef.current?.searchNext();
    else dom.next();
  };
  const prev = () => {
    if (isIframeRenderer) setIframeCurrent((c) => (iframeTotal === 0 ? 0 : (c - 1 + iframeTotal) % iframeTotal));
    else if (isLargeMarkdown) virtRef.current?.searchPrev();
    else dom.prev();
  };

  // Drive the virtualized renderer's internal search query when in that mode.
  useEffect(() => {
    if (!isLargeMarkdown) return;
    virtRef.current?.setSearchQuery(searchOpen ? searchQuery : "");
  }, [searchQuery, searchOpen, isLargeMarkdown]);

  // Reset iframe match state when query changes
  useEffect(() => {
    if (!isIframeRenderer) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setIframeCurrent(0);
    });
    return () => {
      cancelled = true;
    };
  }, [searchQuery, isIframeRenderer]);

  // Iframe search bridge: send query / goto / clear, listen for results
  useEffect(() => {
    if (!isIframeRenderer || !searchOpen) return;
    const iframe = drawerRef.current?.querySelector<HTMLIFrameElement>("iframe");
    if (!iframe?.contentWindow) return;
    iframe.contentWindow.postMessage(
      { type: "grove-preview-search:query", previewId, query: searchQuery },
      "*",
    );
  }, [searchQuery, searchOpen, isIframeRenderer, previewId]);

  useEffect(() => {
    if (!isIframeRenderer || !searchOpen) return;
    const iframe = drawerRef.current?.querySelector<HTMLIFrameElement>("iframe");
    if (!iframe?.contentWindow) return;
    iframe.contentWindow.postMessage(
      { type: "grove-preview-search:goto", previewId, index: iframeCurrent },
      "*",
    );
  }, [iframeCurrent, isIframeRenderer, searchOpen, previewId]);

  useEffect(() => {
    if (!isIframeRenderer) return;
    const handler = (event: MessageEvent) => {
      const data = event.data as { type?: string; previewId?: string; total?: number };
      if (!data || data.previewId !== previewId) return;
      if (data.type === "grove-preview-search:result" && typeof data.total === "number") {
        setIframeTotal(data.total);
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [isIframeRenderer, previewId]);

  useEffect(() => {
    if (!searchOpen && isIframeRenderer) {
      const iframe = drawerRef.current?.querySelector<HTMLIFrameElement>("iframe");
      iframe?.contentWindow?.postMessage(
        { type: "grove-preview-search:clear", previewId },
        "*",
      );
      let cancelled = false;
      queueMicrotask(() => {
        if (!cancelled) setIframeTotal(0);
      });
      return () => {
        cancelled = true;
      };
    }
  }, [searchOpen, isIframeRenderer, previewId]);

  // ── Keyboard scopes & commands ─────────────────────────────────────────
  // Layered scopes: deeper scope (modal > fullscreen > drawer) handles
  // Escape first via stack ordering — no priority field, no
  // stopImmediatePropagation. Cmd/Ctrl+F gated by `enabled` so it only
  // fires when focus is inside the drawer (preserving the original
  // root.contains check). Scope names match the catalog declarations in
  // src/keyboard/catalog/filePreview.ts ("preview", "preview.search",
  // "preview.fullscreen", "preview.commentMode", "preview.commentModal").
  useKeyboardScope("preview");
  useKeyboardScope("preview.search", searchOpen);
  useKeyboardScope("preview.fullscreen", fullscreen || groveFullscreen);
  useKeyboardScope("preview.commentMode", commentMode);
  useKeyboardScope("preview.commentModal", pendingLocator !== null);
  useContextKey("canToggleSource", canToggleSource);

  const drawerContainsFocus = () =>
    !!drawerRef.current?.contains(document.activeElement);

  // Escape lightbox check: when the lightbox is open it owns Escape via its
  // own scope (see ImageLightbox). Until every consumer of FilePreviewDrawer
  // mounts a lightbox-aware version, keep the data-attribute fallback so a
  // stray lightbox doesn't double-fire close handlers.
  const lightboxNotOpen = () =>
    !document.querySelector('[data-lightbox-active="true"]');

  useCommand("preview.toggleSearch", () => setSearchOpen((v) => !v), {
    enabled: drawerContainsFocus,
  });

  useCommand("preview.close", onClose, { enabled: lightboxNotOpen }, [onClose]);

  useCommand(
    "preview.exitFullscreen",
    () => {
      if (groveFullscreen) setGroveFullscreen(false);
      else if (fullscreen) setFullscreen(false);
    },
    { enabled: lightboxNotOpen },
    [fullscreen, groveFullscreen],
  );

  useCommand("preview.closeSearch", () => setSearchOpen(false));

  useCommand("preview.exitCommentMode", () => setCommentMode(false));

  useCommand("preview.closeCommentModal", () => {
    setPendingLocator(null);
    setCommentText("");
  });

  // Action commands — mirror the header button behaviour so the command
  // palette / future key bindings drive the same UI state. `toggleFullscreen`
  // targets the panel-fullscreen mode (the Maximize2 button); the Grove
  // fullscreen mode stays mouse-only since the catalog only ships one
  // "Toggle Fullscreen" entry.
  useCommand("preview.toggleFullscreen", () => setFullscreen((f) => !f));
  useCommand("preview.download", onDownload, [onDownload]);
  useCommand(
    "preview.toggleSource",
    () => setShowSource((s) => !s),
    { enabled: () => canToggleSource },
    [canToggleSource],
  );
  useCommand(
    "preview.toggleComment",
    () => setCommentMode((v) => !v),
    { enabled: () => commentable && !showSource },
    [commentable, showSource],
  );

  // Reset search state when file changes
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setSearchOpen(false);
      setSearchQuery("");
    });
    return () => {
      cancelled = true;
    };
  }, [fileName]);

  useEffect(() => {
    if (!commentable) return;
    const handler = (event: MessageEvent) => {
      const data = event.data as { type?: string; previewId?: string; payload?: PreviewCommentLocator; markerId?: string; x?: number; y?: number };
      if (!data || data.previewId !== previewId) return;
      if (data.type === "grove-preview-comment:selected" && data.payload) {
        // Keep commentMode true so the picker resumes once the modal closes,
        // letting users add multiple comments in one session. The `enabled`
        // prop below gates the overlay on `!pendingLocator` so the picker UI
        // hides while the modal is up.
        setPendingLocator(previewCommentLocatorInParentViewport(data.payload, event.source, drawerRef.current));
        setCommentText("");
      } else if (data.type === "grove-preview-comment:cancel") {
        setCommentMode(false);
      } else if (data.type === "grove-preview-comment:marker-click" && data.markerId) {
        const box = drawerRef.current?.getBoundingClientRect();
        setThread({
          id: Number(data.markerId),
          at: { x: data.x ?? (box ? box.left + box.width / 2 : window.innerWidth / 2), y: data.y ?? (box ? box.top + 120 : 160) },
        });
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [commentable, previewId]);

  const closeCommentModal = () => {
    setPendingLocator(null);
    setCommentText("");
  };

  // Reset comment state when the previewed file changes, so a pending modal
  // from the previous file doesn't submit against the new one.
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setPendingLocator(null);
      setCommentText("");
      setCommentMode(false);
    });
    return () => {
      cancelled = true;
    };
  }, [fileName]);

  const submitPreviewComment = () => {
    if (!pendingLocator || !commentText.trim() || !renderer || !onCreatePreviewComment) return;
    onCreatePreviewComment(pendingLocator, commentText.trim(), renderer.id);
    closeCommentModal();
  };

  const drawer = (
    <>
      {!fullscreen && !groveFullscreen && !fill && (
        <motion.div
          className="absolute inset-0 z-20 bg-black/20"
          onClick={onClose}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
        />
      )}
      <motion.div
        ref={drawerRef}
        data-hotkeys-dialog="true"
        tabIndex={-1}
        onWheelCapture={markReaderActive}
        onTouchMoveCapture={markReaderActive}
        onKeyDownCapture={markReaderActive}
        onPointerDownCapture={holdReaderActive}
        onPointerDown={(e) => {
          const root = drawerRef.current;
          if (!root) return;
          if (root === e.target || !(e.target as Element).closest?.("input,textarea,select,button,a,iframe,[contenteditable=true]")) {
            if (!root.contains(document.activeElement)) {
              root.focus({ preventScroll: true });
            }
          }
        }}
        className={`outline-none ${fullscreen || groveFullscreen ? 'fixed inset-0 z-[9998] flex flex-col shadow-2xl' : fill ? 'file-preview-drawer absolute inset-0 flex flex-col' : `file-preview-drawer absolute inset-y-0 right-0 z-30 ${wide ? 'w-[min(96vw,1100px)]' : 'w-[min(92vw,780px)]'} max-w-full flex flex-col shadow-2xl`}`}
        style={{
          background: "var(--color-bg)",
          ...(fullscreen || groveFullscreen || fill ? {} : { borderLeft: "1px solid var(--color-border)" }),
        }}
        initial={fill ? false : { x: "100%" }}
        animate={{ x: 0 }}
        exit={{ x: "100%" }}
        transition={{ type: "spring", damping: 30, stiffness: 300 }}
        onAnimationComplete={measureCorner}
      >
        <div
          className={orbitLook ? "file-preview-head orbit-ui" : "flex items-center justify-between px-4 py-3 shrink-0"}
          data-tauri-drag-region={clearsMacControls ? true : undefined}
          style={{
            borderBottom: "1px solid var(--color-border)",
            background: "var(--color-bg-secondary)",
            // The window's traffic lights sit over the top-left corner (gui.rs).
            ...(clearsMacControls ? { minHeight: 54, paddingLeft: 92 } : {}),
          }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {!filePath && <Eye className="w-4 h-4 shrink-0" style={{ color: "var(--color-highlight)" }} />}
            {filePath ? (
              // A file from anywhere on the machine: its name first, and under
              // it the folder, cut from the left so its nearest part shows.
              <div className="file-preview-title min-w-0 flex flex-col" title={filePath}>
                <span className="text-sm font-medium truncate">{fileName}</span>
                <span className="file-preview-dir truncate text-[11px] select-text" dir="rtl" style={{ color: "var(--color-text-muted)" }}>
                  <bdi dir="ltr">{folderOf(filePath)}</bdi>
                </span>
              </div>
            ) : (
              <span className="text-sm font-medium truncate">{fileName}</span>
            )}
            <span
              className="text-[9px] px-1.5 py-0.5 rounded font-mono shrink-0"
              style={{ background: "var(--color-bg-tertiary)", color: "var(--color-text-muted)" }}
            >
              {getExtBadge(fileName)}
            </span>
            {isLive && (
              <span className="flex items-center gap-1 text-[10px] font-medium shrink-0" style={{ color: "var(--color-success)" }}>
                <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: "var(--color-success)" }} />
                LIVE
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {isMarkdown && effectiveTocEntries.length > 1 && (
              <button
                onClick={() => setShowToc(v => !v)}
                className="hidden md:inline-flex p-1.5 rounded-md transition-colors"
                title={showToc ? "Hide outline" : "Show outline"}
                style={{
                  color: showToc ? "var(--color-highlight)" : "var(--color-text-muted)",
                  background: showToc ? "color-mix(in srgb, var(--color-highlight) 12%, transparent)" : "transparent",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = showToc ? "color-mix(in srgb, var(--color-highlight) 20%, transparent)" : "var(--color-bg-tertiary)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = showToc ? "color-mix(in srgb, var(--color-highlight) 12%, transparent)" : "transparent"; }}
              >
                <List className="w-4 h-4" />
              </button>
            )}
            {canToggleSource && (
              <button
                onClick={() => setShowSource(s => !s)}
                className="p-1.5 rounded-md transition-colors"
                title={showSource ? "Show preview" : "Show source"}
                style={{
                  color: showSource ? "var(--color-highlight)" : "var(--color-text-muted)",
                  background: showSource ? "color-mix(in srgb, var(--color-highlight) 12%, transparent)" : "transparent",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = showSource ? "color-mix(in srgb, var(--color-highlight) 20%, transparent)" : "var(--color-bg-tertiary)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = showSource ? "color-mix(in srgb, var(--color-highlight) 12%, transparent)" : "transparent"; }}
              >
                <Code className="w-4 h-4" />
              </button>
            )}
            {onRefresh && (
              <button
                onClick={onRefresh}
                className="p-1.5 rounded-md transition-colors"
                title="Refresh"
                style={{ color: "var(--color-text-muted)" }}
                onMouseEnter={(e) => e.currentTarget.style.background = "var(--color-bg-tertiary)"}
                onMouseLeave={(e) => e.currentTarget.style.background = "transparent"}
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            )}
            {commentable && !showSource && (
              <button
                onClick={() => setCommentMode((v) => !v)}
                className="p-1.5 rounded-md transition-colors"
                title={commentMode ? "Cancel comment selection" : "Comment on preview"}
                style={{
                  color: commentMode ? "var(--color-highlight)" : "var(--color-text-muted)",
                  background: commentMode ? "color-mix(in srgb, var(--color-highlight) 12%, transparent)" : "transparent",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = commentMode ? "color-mix(in srgb, var(--color-highlight) 20%, transparent)" : "var(--color-bg-tertiary)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = commentMode ? "color-mix(in srgb, var(--color-highlight) 12%, transparent)" : "transparent"; }}
              >
                <MessageSquarePlus className="w-4 h-4" />
              </button>
            )}
            {previewComments?.length ? (
              <PreviewCommentList
                comments={previewComments}
                agent={chat.agent}
                canSend={Boolean(chat.chatId)}
                sendable={previewCommentsToAgent}
                onStatus={onResolvePreviewComment}
                onReply={onReplyPreviewComment}
                changes={previewCommentChanges}
                onOpen={(comment, at) => {
                  // Open the thread beside its marker, as clicking the marker does.
                  const marker = drawerRef.current?.querySelector(`[data-grove-comment-marker="${comment.id}"]`);
                  if (!marker) return setThread({ id: comment.id, at });
                  marker.scrollIntoView({ block: "center" });
                  const box = marker.getBoundingClientRect();
                  setThread({ id: comment.id, at: { x: box.right, y: box.top + box.height / 2 } });
                }}
              />
            ) : null}
            <button
              onClick={onDownload}
              className="p-1.5 rounded-md transition-colors"
              title="Download"
              style={{ color: "var(--color-text-muted)" }}
              onMouseEnter={(e) => e.currentTarget.style.background = "var(--color-bg-tertiary)"}
              onMouseLeave={(e) => e.currentTarget.style.background = "transparent"}
            >
              <Download className="w-4 h-4" />
            </button>
            {!fill && <button
              onClick={() => setFullscreen(f => !f)}
              className="p-1.5 rounded-md transition-colors"
              title={fullscreen ? "Exit panel fullscreen" : "Panel fullscreen"}
              style={{ color: "var(--color-text-muted)" }}
              onMouseEnter={(e) => e.currentTarget.style.background = "var(--color-bg-tertiary)"}
              onMouseLeave={(e) => e.currentTarget.style.background = "transparent"}
            >
              {fullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>}
            <button
              onClick={() => setGroveFullscreen(f => !f)}
              className="p-1.5 rounded-md transition-colors"
              title={groveFullscreen ? "Exit Grove fullscreen" : "Grove fullscreen"}
              style={{ color: "var(--color-text-muted)" }}
              onMouseEnter={(e) => e.currentTarget.style.background = "var(--color-bg-tertiary)"}
              onMouseLeave={(e) => e.currentTarget.style.background = "transparent"}
            >
              {groveFullscreen ? <Shrink className="w-4 h-4" /> : <Expand className="w-4 h-4" />}
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-md transition-colors"
              style={{ color: "var(--color-text-muted)" }}
              onMouseEnter={(e) => e.currentTarget.style.background = "var(--color-bg-tertiary)"}
              onMouseLeave={(e) => e.currentTarget.style.background = "transparent"}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
        {error && (
          <div className="px-4 py-2 text-xs shrink-0 flex items-center gap-2" style={{ background: "color-mix(in srgb, var(--color-error) 8%, transparent)", color: "var(--color-error)", borderBottom: "1px solid color-mix(in srgb, var(--color-error) 20%, transparent)" }}>
            <span className="flex-1 truncate">{error}</span>
            {onRefresh && (
              <button onClick={onRefresh} className="shrink-0 underline text-[11px] font-medium hover:opacity-80">
                Retry
              </button>
            )}
          </div>
        )}
        <div className="flex-1 flex min-h-0 relative">
          <div
            ref={searchRootRef}
            className={`flex-1 relative min-w-0 min-h-0 ${isLargeMarkdown ? "overflow-hidden" : "overflow-auto"}`}
            onScroll={(e) => {
              if (performance.now() < readerActiveUntilRef.current) readerTopRef.current.top = e.currentTarget.scrollTop;
            }}
          >
          {searchOpen && (
            <PreviewSearchBar
              query={searchQuery}
              onQueryChange={setSearchQuery}
              total={total}
              current={current}
              onNext={next}
              onPrev={prev}
              onClose={() => { setSearchOpen(false); setSearchQuery(""); }}
            />
          )}
          {loading ? (
            <div className="flex items-center justify-center h-full">
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: "var(--color-text-muted)" }} />
            </div>
          ) : showSource ? (() => {
            const lang = detectLanguage(fileName);
            const highlighted = lang ? highlightCode(content, lang) : null;
            return highlighted ? (
              <pre className="markdown-code-block p-5 text-xs font-mono whitespace-pre leading-6 overflow-x-auto" style={{ color: "var(--color-text)" }}>
                <code dangerouslySetInnerHTML={{ __html: highlighted }} />
              </pre>
            ) : (
              <pre className="p-5 text-xs font-mono whitespace-pre-wrap break-words leading-relaxed" style={{ color: "var(--color-text)" }}>
                {content}
              </pre>
            );
          })() : renderer ? (
            <FullFilePreview
              renderer={renderer}
              content={content}
              fileName={fileName}
              downloadUrl={downloadUrl}
              fileSize={fileSize}
              onDownload={onDownload}
              onOpenFile={onOpenFile}
              onImageClick={setLightboxUrl}
              onSvgClick={setLightboxSvg}
              previewComment={commentable ? { enabled: commentMode && !pendingLocator, previewId, markers: stableMarkers } : undefined}
              sketchContext={sketchContext}
              location={location}
              markdownRef={virtRef}
              onMarkdownHeadingsChange={setVirtHeadings}
              onMarkdownSearchStateChange={(t, c) => {
                setVirtTotal(t);
                setVirtCurrent(c);
              }}
              onMarkdownScrollerRef={setVirtScroller}
            />
          ) : (() => {
            const lang = detectLanguage(fileName);
            const highlighted = lang ? highlightCode(content, lang) : null;
            return highlighted ? (
              <pre className="markdown-code-block p-5 text-xs font-mono whitespace-pre leading-6 overflow-x-auto" style={{ color: "var(--color-text)" }}>
                <code dangerouslySetInnerHTML={{ __html: highlighted }} />
              </pre>
            ) : (
              <pre className="p-5 text-xs font-mono whitespace-pre-wrap break-words leading-relaxed" style={{ color: "var(--color-text)" }}>
                {content}
              </pre>
            );
          })()}
          </div>
          {showToc && effectiveTocEntries.length > 1 && (
            <TocPanel
              entries={effectiveTocEntries}
              // In virtualized mode the scroll surface is Virtuoso's internal
              // scroller, not the drawer body — TocPanel's active-heading
              // tracking watches scroll on this element.
              scrollRoot={
                isLargeMarkdown
                  ? (virtScrollerRef as React.RefObject<HTMLElement | null>)
                  : searchRootRef
              }
              onEntryClick={(id) => {
                if (isLargeMarkdown) {
                  virtRef.current?.scrollToHeadingId(id);
                  return;
                }
                const el = searchRootRef.current?.querySelector(`[id="${CSS.escape(id)}"]`);
                if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
            />
          )}
        </div>
      </motion.div>
      {pendingLocator && typeof document !== "undefined" && createPortal(
        <>
          {pendingLocator.rect && (
            <div
              className="pointer-events-none fixed z-[9998] rounded-[3px] border-[1.5px] border-blue-500/70 bg-blue-500/20"
              style={{
                left: pendingLocator.rect.x,
                top: pendingLocator.rect.y,
                width: pendingLocator.rect.width,
                height: pendingLocator.rect.height,
              }}
            />
          )}
          <div
            className="fixed z-[9999] w-[min(260px,calc(100vw-20px))] rounded-xl border p-2 shadow-[0_10px_28px_rgba(0,0,0,.18)]"
            data-hotkeys-dialog="true"
            style={{
              background: "var(--color-bg)",
              borderColor: "var(--color-border)",
              left: pendingLocator.rect
                ? (window.innerWidth - (pendingLocator.rect.x + pendingLocator.rect.width) >= 280
                    ? pendingLocator.rect.x + pendingLocator.rect.width + 12
                    : Math.max(10, pendingLocator.rect.x - 272))
                : Math.max(10, window.innerWidth - 270),
              top: pendingLocator.rect
                ? (window.innerHeight - (pendingLocator.rect.y + pendingLocator.rect.height) >= 140
                    ? pendingLocator.rect.y + pendingLocator.rect.height + 8
                    : Math.max(10, pendingLocator.rect.y - 132))
                : 24,
            }}
          >
              <textarea
                autoFocus
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                rows={3}
                className="block w-full resize-none border-0 bg-transparent px-1.5 py-1 text-xs leading-4 outline-none"
                style={{ color: "var(--color-text)" }}
                placeholder="Add a comment…"
                onKeyDown={(e) => {
                  if (e.key === "Escape") { e.preventDefault(); closeCommentModal(); }
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submitPreviewComment();
                }}
              />
              <div className="mt-1 flex items-center justify-between gap-1">
                <span />
                <div className="flex gap-1">
                  <button
                    onClick={closeCommentModal}
                    className="rounded-md px-2 py-1 text-[10px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-tertiary)] hover:text-[var(--color-text)]"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={submitPreviewComment}
                    disabled={!commentText.trim()}
                    className="rounded-md px-2 py-1 text-[10px] font-semibold text-white shadow-sm transition-opacity disabled:opacity-40"
                    style={{ background: "var(--color-highlight)" }}
                  >
                    Add comment
                  </button>
                </div>
              </div>
          </div>
        </>,
        document.body,
      )}
      {thread && openThread ? (
        <DesignThread
          at={thread.at}
          comment={cardOf(openThread, previewCommentChanges)}
          target={fileName}
          canSend={Boolean(chat.chatId)}
          compose={Boolean(onReplyPreviewComment)}
          onClose={() => setThread(null)}
          onResolve={onResolvePreviewComment ? () => {
            const resolving = openThread.status !== "resolved";
            onResolvePreviewComment(openThread.id, resolving ? "resolved" : "open");
            if (resolving) setThread(null);
          } : undefined}
          onSend={onReplyPreviewComment && previewCommentsToAgent ? () => { sendCommentsToChat([openThread]); setThread(null); } : undefined}
          onSubmit={async (text) => { await onReplyPreviewComment?.(openThread.id, text); }}
          onEdit={previewCommentChanges ? (text, replyId) => previewCommentChanges.edit(openThread, text, replyId) : undefined}
          onDelete={previewCommentChanges ? (replyId) => previewCommentChanges.remove(openThread, replyId) : undefined}
        />
      ) : null}
      <ImageLightbox
        imageUrl={lightboxUrl}
        svgContent={lightboxSvg}
        onClose={() => { setLightboxUrl(null); setLightboxSvg(null); }}
      />
    </>
  );

  return groveFullscreen && typeof document !== "undefined"
    ? createPortal(drawer, document.body)
    : drawer;
}
