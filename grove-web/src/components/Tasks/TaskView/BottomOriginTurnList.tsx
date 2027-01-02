import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type WheelEvent,
} from "react";
import {
  bottomDistance,
  buildBottomOriginLayout,
  visibleBottomOriginIndexes,
} from "./bottomOriginLayout";

export type BottomOriginTurn = {
  key: string;
  messageIndex: number;
  renderStart: number;
  renderEnd: number;
};

export type BottomOriginTurnListHandle = {
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  scrollToTurn: (
    key: string,
    align?: "start" | "center" | "end",
  ) => void;
  scrollToRenderItem: (renderIndex: number) => void;
};

type Props = {
  scopeKey: string;
  turnsNewestFirst: readonly BottomOriginTurn[];
  initialTurnCount: number;
  loadBatchSize: number;
  estimatedTurnHeight?: number;
  overscan?: number;
  topContent: ReactNode;
  bottomContent: ReactNode;
  renderTurn: (turn: BottomOriginTurn) => ReactNode;
  scrollerRef: (element: HTMLDivElement | null) => void;
  onScroll: () => void;
  onVisibleTurnChange?: (turn: BottomOriginTurn | null) => void;
  onItemsRendered?: () => void;
  onLayoutChange?: () => void;
  /** The oldest turn is nearly in view: there may be more to load. */
  onReachStart?: () => void;
};

/** How far from the oldest turn the next page is asked for. */
const REACH_START_PX = 1_200;

type PendingNavigation = {
  key: string;
  align: "start" | "center" | "end";
  attempts: number;
};

type Viewport = {
  top: number;
  height: number;
  /** The turn at the top and how far into it, so that a new layout finds the same place. */
  turn: { key: string; offset: number } | null;
};

const heightCache = new Map<string, number>();
const MAX_CACHED_TURNS = 2_000;

export const BottomOriginTurnList = forwardRef<
  BottomOriginTurnListHandle,
  Props
>(function BottomOriginTurnList(
  {
    scopeKey,
    turnsNewestFirst,
    initialTurnCount,
    loadBatchSize,
    estimatedTurnHeight = 640,
    overscan = 1_600,
    topContent,
    bottomContent,
    renderTurn,
    scrollerRef,
    onScroll,
    onVisibleTurnChange,
    onItemsRendered,
    onLayoutChange,
    onReachStart,
  },
  forwardedRef,
) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [oldestLoaded, setOldestLoaded] = useState<{ key: string; count: number } | null>(() => {
    const count = Math.min(initialTurnCount, turnsNewestFirst.length);
    return count > 0 ? { key: turnsNewestFirst[count - 1].key, count } : null;
  });
  const [measurementState, setMeasurementState] = useState<{
    scope: string;
    heights: Map<string, number>;
  }>(() => ({ scope: scopeKey, heights: new Map() }));
  const measuredHeights = useMemo(
    () =>
      measurementState.scope === scopeKey
        ? measurementState.heights
        : new Map<string, number>(),
    [measurementState, scopeKey],
  );
  const [viewport, setViewport] = useState<Viewport>({ top: 0, height: 0, turn: null });
  const pendingAnchorRef = useRef<{ key: string; offset: number } | null>(null);
  /** Heights measured since the last layout: the next one moves things again. */
  const measuredSinceRef = useRef(false);
  const pendingNavigationRef = useRef<PendingNavigation | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const observedKeysRef = useRef(new WeakMap<Element, string>());

  const oldestLoadedIndex = useMemo(() => {
    if (turnsNewestFirst.length === 0) return -1;
    const index = oldestLoaded === null ? -1 : turnsNewestFirst.findIndex((turn) => turn.key === oldestLoaded.key);
    // Its key can go when the history is loaded again; keep as many turns then.
    return index < 0
      ? Math.min(oldestLoaded?.count ?? initialTurnCount, turnsNewestFirst.length) - 1
      : index;
  }, [initialTurnCount, oldestLoaded, turnsNewestFirst]);
  useLayoutEffect(() => {
    if (oldestLoaded !== null || oldestLoadedIndex < 0) return;
    setOldestLoaded({ key: turnsNewestFirst[oldestLoadedIndex].key, count: oldestLoadedIndex + 1 });
  }, [oldestLoaded, oldestLoadedIndex, turnsNewestFirst]);
  const loadedTurns = useMemo(
    () => turnsNewestFirst.slice(0, oldestLoadedIndex + 1),
    [oldestLoadedIndex, turnsNewestFirst],
  );
  const layout = useMemo(
    () =>
      buildBottomOriginLayout(
        loadedTurns.map((turn) => ({
          key: turn.key,
          height:
            measuredHeights.get(turn.key) ??
            heightCache.get(`${scopeKey}:${turn.key}`) ??
            estimatedTurnHeight,
        })),
      ),
    [estimatedTurnHeight, loadedTurns, measuredHeights, scopeKey],
  );
  const positionByKey = useMemo(
    () => new Map(layout.positions.map((position) => [position.key, position])),
    [layout.positions],
  );

  const layoutRef = useRef<ReturnType<typeof buildBottomOriginLayout> | null>(null);
  const updateViewport = useCallback((element: HTMLDivElement) => {
    const { scrollTop: top, clientHeight: height } = element;
    const at = layoutRef.current?.positions
      .filter((position) => position.top <= top)
      .reduce<{ key: string; top: number } | null>((found, position) => found && found.top >= position.top ? found : position, null);
    const turn = at ? { key: at.key, offset: top - at.top } : null;
    setViewport((current) =>
      current.top === top && current.height === height && current.turn?.key === turn?.key && current.turn?.offset === turn?.offset
        ? current
        : { top, height, turn });
  }, []);

  /** Keep what is being read in place through the next layout. `again`: the reader moved since. */
  const captureAnchor = useCallback((again = false) => {
    const viewportElement = viewportRef.current;
    if (!viewportElement) return;
    // Turns that mount with the new layout must not replace what was in view before it.
    if (pendingAnchorRef.current && !again) return;
    if (
      bottomDistance(
        viewportElement.scrollHeight,
        viewportElement.scrollTop,
        viewportElement.clientHeight,
      ) <= 48
    ) {
      pendingAnchorRef.current = null;
      return;
    }
    const viewportTop = viewportElement.getBoundingClientRect().top;
    const viewportBottom = viewportElement.getBoundingClientRect().bottom;
    const turns = Array.from(
      viewportElement.querySelectorAll<HTMLElement>("[data-turn-key]"),
    )
      .map((element) => ({ element, rect: element.getBoundingClientRect() }))
      .filter(({ rect }) => rect.bottom >= viewportTop && rect.top <= viewportBottom)
      .sort((a, b) => a.rect.top - b.rect.top);
    // A turn that just mounted can be taller than its place and reach over the next one.
    const visible = turns.filter(({ rect }) => rect.top <= viewportTop).at(-1) ?? turns[0];
    if (!visible?.element.dataset.turnKey) return;
    pendingAnchorRef.current = {
      key: visible.element.dataset.turnKey,
      offset: visible.rect.top - viewportTop,
    };
  }, []);
  const mountedIndexes = useMemo(() => {
    if (viewport.height <= 0) {
      return loadedTurns.length === 0 ? [] : [0];
    }
    const turn = viewport.turn && positionByKey.get(viewport.turn.key);
    const top = turn && viewport.turn ? turn.top + viewport.turn.offset : viewport.top;
    return visibleBottomOriginIndexes(
      layout.positions,
      top,
      top + viewport.height,
      overscan,
    );
  }, [layout.positions, loadedTurns.length, overscan, positionByKey, viewport]);

  useLayoutEffect(() => {
    if (measurementState.scope === scopeKey) return;
    captureAnchor();
    setMeasurementState({ scope: scopeKey, heights: new Map() });
  }, [captureAnchor, measurementState.scope, scopeKey]);

  const assignScroller = useCallback(
    (element: HTMLDivElement | null) => {
      viewportRef.current = element;
      scrollerRef(element);
      if (element) updateViewport(element);
    },
    [scrollerRef, updateViewport],
  );

  const alignTurn = useCallback(
    (key: string, align: "start" | "center" | "end") => {
      const element = viewportRef.current;
      const position = positionByKey.get(key);
      const canvas = canvasRef.current;
      if (!element || !position || !canvas) return false;
      let top = canvas.offsetTop + position.top;
      if (align === "center") {
        top -= (element.clientHeight - position.height) / 2;
      } else if (align === "end") {
        top -= element.clientHeight - position.height;
      }
      element.scrollTop = Math.max(
        0,
        Math.min(top, element.scrollHeight - element.clientHeight),
      );
      updateViewport(element);
      return true;
    },
    [positionByKey, updateViewport],
  );

  const requestTurnNavigation = useCallback(
    (key: string, align: "start" | "center" | "end" = "start") => {
      const targetIndex = turnsNewestFirst.findIndex((turn) => turn.key === key);
      if (targetIndex < 0) return;
      if (targetIndex > oldestLoadedIndex) {
        setOldestLoaded({ key: turnsNewestFirst[targetIndex].key, count: targetIndex + 1 });
      }
      pendingNavigationRef.current = { key, align, attempts: 0 };
      if (targetIndex <= oldestLoadedIndex) alignTurn(key, align);
    },
    [alignTurn, oldestLoadedIndex, turnsNewestFirst],
  );

  useImperativeHandle(
    forwardedRef,
    () => ({
      scrollToBottom(behavior = "auto") {
        const element = viewportRef.current;
        if (!element) return;
        element.scrollTo({ top: element.scrollHeight, behavior });
      },
      scrollToTurn: requestTurnNavigation,
      scrollToRenderItem(renderIndex) {
        const turn = turnsNewestFirst.find(
          (candidate) =>
            renderIndex >= candidate.renderStart &&
            renderIndex < candidate.renderEnd,
        );
        if (!turn) return;
        requestTurnNavigation(turn.key, "center");
        requestAnimationFrame(() => {
          viewportRef.current
            ?.querySelector<HTMLElement>(`[data-item-index="${renderIndex}"]`)
            ?.scrollIntoView({ block: "center", behavior: "auto" });
        });
      },
    }),
    [requestTurnNavigation, turnsNewestFirst],
  );

  useLayoutEffect(() => {
    layoutRef.current = layout;
    const element = viewportRef.current;
    if (!element) return;
    const anchor = pendingAnchorRef.current;
    const anchoredElement = anchor
      ? element.querySelector<HTMLElement>(`[data-turn-key="${anchor.key}"]`)
      : null;
    const position = anchor ? layout.positions.find((item) => item.key === anchor.key) : undefined;
    if (anchor && anchoredElement) {
      element.scrollTop +=
        anchoredElement.getBoundingClientRect().top -
        element.getBoundingClientRect().top -
        anchor.offset;
    } else if (anchor && position) {
      // So much came before it that it isn't mounted any more.
      element.scrollTop = (canvasRef.current?.offsetTop ?? 0) + position.top - anchor.offset;
    }
    if (!measuredSinceRef.current) pendingAnchorRef.current = null;
    measuredSinceRef.current = false;
    updateViewport(element);
  }, [layout, updateViewport]);

  useLayoutEffect(() => {
    const pending = pendingNavigationRef.current;
    if (!pending) return;
    if (!alignTurn(pending.key, pending.align)) return;
    if (pending.attempts >= 2) {
      pendingNavigationRef.current = null;
      return;
    }
    pending.attempts += 1;
    const frame = requestAnimationFrame(() => {
      alignTurn(pending.key, pending.align);
      if (pending.attempts >= 2) pendingNavigationRef.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [alignTurn, measuredHeights, oldestLoadedIndex]);

  const observeTurn = useCallback(
    (element: HTMLDivElement | null, key: string) => {
      if (!element) return;
      observedKeysRef.current.set(element, key);
      const measure = (target: Element) => {
        const observedKey = observedKeysRef.current.get(target);
        if (!observedKey) return;
        const height = Math.ceil(target.getBoundingClientRect().height);
        if (height <= 0) return;
        const cacheKey = `${scopeKey}:${observedKey}`;
        if (heightCache.get(cacheKey) === height) return;
        captureAnchor();
        measuredSinceRef.current = true;
        heightCache.set(cacheKey, height);
        while (heightCache.size > MAX_CACHED_TURNS) {
          const oldest = heightCache.keys().next().value;
          if (oldest === undefined) break;
          heightCache.delete(oldest);
        }
        setMeasurementState((current) => {
          const currentHeights = current.scope === scopeKey
            ? current.heights
            : new Map<string, number>();
          if (currentHeights.get(observedKey) === height) return current;
          const next = new Map(currentHeights);
          next.set(observedKey, height);
          return { scope: scopeKey, heights: next };
        });
        onLayoutChange?.();
      };
      measure(element);
      if (typeof ResizeObserver === "undefined") return;
      if (!resizeObserverRef.current) {
        resizeObserverRef.current = new ResizeObserver((entries) => {
          for (const entry of entries) measure(entry.target);
        });
      }
      resizeObserverRef.current.observe(element);
    },
    [captureAnchor, onLayoutChange, scopeKey],
  );

  useLayoutEffect(
    () => () => {
      resizeObserverRef.current?.disconnect();
      resizeObserverRef.current = null;
    },
    [],
  );

  const loadOlderTurns = useCallback(() => {
    if (oldestLoadedIndex >= turnsNewestFirst.length - 1) return;
    captureAnchor();
    const nextIndex = Math.min(
      turnsNewestFirst.length - 1,
      oldestLoadedIndex + loadBatchSize,
    );
    setOldestLoaded({ key: turnsNewestFirst[nextIndex].key, count: nextIndex + 1 });
  }, [
    captureAnchor,
    loadBatchSize,
    oldestLoadedIndex,
    turnsNewestFirst,
  ]);

  const handleScroll = useCallback(() => {
    const element = viewportRef.current;
    if (!element) return;
    if (pendingAnchorRef.current) captureAnchor(true);
    updateViewport(element);
    const distanceFromBottom = bottomDistance(
      element.scrollHeight,
      element.scrollTop,
      element.clientHeight,
    );
    if (oldestLoadedIndex < turnsNewestFirst.length - 1) {
      if (element.scrollTop <= 240) loadOlderTurns();
    } else if (element.scrollTop <= REACH_START_PX) {
      onReachStart?.();
    }
    const viewportMiddle =
      element.scrollTop + element.clientHeight / 2 - (canvasRef.current?.offsetTop ?? 0);
    const active = distanceFromBottom <= 48
      ? loadedTurns[0] ?? null
      : layout.positions.reduce<BottomOriginTurn | null>(
          (current, position) => {
            if (
              current ||
              viewportMiddle < position.top ||
              viewportMiddle > position.bottom
            ) {
              return current;
            }
            return loadedTurns[position.index] ?? null;
          },
          null,
        );
    onVisibleTurnChange?.(active);
    onScroll();
  }, [
    captureAnchor,
    layout.positions,
    loadedTurns,
    loadOlderTurns,
    oldestLoadedIndex,
    onReachStart,
    onScroll,
    onVisibleTurnChange,
    turnsNewestFirst,
    updateViewport,
  ]);

  const handleWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    const element = viewportRef.current;
    if (!element || event.deltaY >= 0 || element.scrollTop > 240) return;
    if (oldestLoadedIndex < turnsNewestFirst.length - 1) loadOlderTurns();
    // At the very top the wheel brings no scroll event.
    else onReachStart?.();
  }, [loadOlderTurns, oldestLoadedIndex, onReachStart, turnsNewestFirst.length]);

  // Turns can arrive while the reader waits at the top, and a short page
  // can't be scrolled at all: neither brings another scroll event.
  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (!element || loadedTurns.length === 0 || element.clientHeight === 0) return;
    if (oldestLoadedIndex < turnsNewestFirst.length - 1) {
      if (element.scrollTop <= 240) loadOlderTurns();
    } else if (element.scrollHeight <= element.clientHeight + 240) {
      onReachStart?.();
    }
  }, [layout.totalHeight, loadedTurns.length, loadOlderTurns, oldestLoadedIndex, onReachStart, turnsNewestFirst]);

  useLayoutEffect(() => {
    onItemsRendered?.();
  }, [mountedIndexes, onItemsRendered]);

  return (
    <div
      ref={assignScroller}
      className="task-chat-virtual-scroller chat-selection-layout relative z-0 h-full min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-none"
      onScroll={handleScroll}
      onWheel={handleWheel}
    >
      {topContent}
      <div
        ref={canvasRef}
        className="chat-selection-layout relative min-h-full"
        style={{ height: layout.totalHeight }}
      >
        {mountedIndexes.map((index) => {
          const turn = loadedTurns[index];
          const position = layout.positions[index];
          if (!turn || !position) return null;
          return (
            <div
              key={turn.key}
              ref={(element) => observeTurn(element, turn.key)}
              data-turn-key={turn.key}
              className="chat-selection-layout absolute inset-x-0"
              style={{ top: position.top }}
            >
              {renderTurn(turn)}
            </div>
          );
        })}
      </div>
      {bottomContent}
    </div>
  );
});
