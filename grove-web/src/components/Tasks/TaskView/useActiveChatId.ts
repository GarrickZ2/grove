import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { newSessionShown } from "../../Orbit/newSessionDrafts";

interface Result {
  activeChatId: string | null;
  /** Synchronously read the latest active chat id, even before React flushes. */
  getActiveChatId: () => string | null;
  /** Imperative setter that updates state AND the latest-id mirror in one go. */
  setActiveChatId: (id: string | null) => void;
}

/**
 * Co-locates `activeChatId` state with a synchronously-mirrored ref so async
 * code paths (WS callbacks, history loaders) can compare against the *latest*
 * id without waiting for React to flush the state update.
 *
 * Returns a getter rather than exposing the ref directly — that way
 * callers don't trigger React Compiler's "manual memoization could not be
 * preserved" bailout when they include `getActiveChatId` in deps.
 */
export function useActiveChatId(initial: string | null = null): Result {
  const [activeChatId, setActiveChatIdState] = useState<string | null>(initial);
  const ref = useRef<string | null>(initial);

  const setActiveChatId = useCallback((id: string | null) => {
    ref.current = id;
    setActiveChatIdState(id);
    if (typeof window !== "undefined") {
      (window as Window & { __groveActiveChatId?: string | null }).__groveActiveChatId = id;
      window.dispatchEvent(new CustomEvent("grove-active-chat-changed", { detail: id }));
    }
  }, []);

  const getActiveChatId = useCallback(() => ref.current, []);

  return { activeChatId, getActiveChatId, setActiveChatId };
}

// ─── Shared store for useGlobalActiveChatId ──────────────────────────────
// Many components read it (one per comment card), so they share one value. It
// is read from the DOM again whenever something it depends on changes: a chat
// panel mounts, unmounts, shows another chat, or is shown or hidden
// (`useTrackedChatPanel`), or a new Session's composer opens or closes.
let globalActiveChatId: string | null = null;
const activeChatSubscribers = new Set<() => void>();

/**
 * The chat that comments are sent to: the one on screen, or, when the chat is
 * put away to give a panel the whole window, the one that is still open
 * behind it.
 */
export function visibleChatPanel(): HTMLElement | null {
  // A new Session being written has none yet; the one behind it is not the target.
  if (typeof document === "undefined" || newSessionShown()) return null;
  const panels = Array.from(document.querySelectorAll<HTMLElement>('[data-grove-chat-panel="true"][data-grove-chat-id]'));
  return panels.find((panel) => panel.offsetParent !== null) ?? panels[0] ?? null;
}

// Read from the panel itself, not from `__groveActiveChatId`: that one is
// cleared whenever any chat unmounts, also when another has become the
// active one in the meantime.
function computeActiveAndVisible(): string | null {
  return visibleChatPanel()?.dataset.groveChatId || null;
}

function recomputeActiveChat() {
  const next = computeActiveAndVisible();
  if (next !== globalActiveChatId) {
    globalActiveChatId = next;
    activeChatSubscribers.forEach((fn) => fn());
  }
}

function subscribeActiveChat(onStoreChange: () => void): () => void {
  if (activeChatSubscribers.size === 0) {
    window.addEventListener("grove-active-chat-changed", recomputeActiveChat);
    recomputeActiveChat(); // may have changed while nobody was listening
  }
  activeChatSubscribers.add(onStoreChange);
  return () => {
    activeChatSubscribers.delete(onStoreChange);
    if (activeChatSubscribers.size === 0) {
      window.removeEventListener("grove-active-chat-changed", recomputeActiveChat);
    }
  };
}

let panelObserver: ResizeObserver | null = null;

/** Hiding a panel, itself or anything around it, takes its size to zero. */
function observePanel(panel: Element): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  panelObserver ??= new ResizeObserver(recomputeActiveChat);
  panelObserver.observe(panel);
  return () => panelObserver?.unobserve(panel);
}

/** Keeps `useGlobalActiveChatId` right about the chat panel in `ref`, which shows `chatId`. */
export function useTrackedChatPanel(ref: RefObject<HTMLElement | null>, chatId: string | null): void {
  const tracked = useRef<{ panel: HTMLElement; stop: () => void } | null>(null);

  // On every render: the panel is not there until its chats have loaded.
  useLayoutEffect(() => {
    const panel = ref.current;
    if (panel === (tracked.current?.panel ?? null)) return;
    tracked.current?.stop();
    tracked.current = panel && { panel, stop: observePanel(panel) };
    recomputeActiveChat();
  });

  useLayoutEffect(recomputeActiveChat, [chatId]);

  // Not a layout effect: by now the panel is out of the page.
  useEffect(() => () => {
    tracked.current?.stop();
    tracked.current = null;
    recomputeActiveChat();
  }, []);
}

export function useGlobalActiveChatId(): string | null {
  return useSyncExternalStore(
    subscribeActiveChat,
    () => globalActiveChatId,
    () => null,
  );
}
