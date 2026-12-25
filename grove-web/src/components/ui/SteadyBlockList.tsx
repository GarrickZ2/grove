import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";

/**
 * A long scrolling list that draws only the blocks near the view.
 *
 * Every block keeps its own element in the list for good. Away from the view
 * its content gives way to an empty box of the height it had, so scrolling
 * never changes how tall the list is.
 *
 * A height changes only when a block is drawn for the first time, its content
 * loads or the text is rewritten. The reader's place is then held by the first
 * block in view that is still there.
 */
export interface SteadyBlock {
  /** The same for as long as the block reads the same; unique in the list. */
  key: string;
  /** Height to reserve until the block has been drawn once. */
  estimate: number;
}

export interface SteadyRange {
  start: number;
  /** Exclusive. */
  end: number;
}

export interface SteadyBlockListHandle {
  scrollToIndex: (index: number, align: "start" | "center") => void;
}

interface SteadyBlockListProps<T extends SteadyBlock> {
  blocks: readonly T[];
  renderBlock: (block: T, index: number) => ReactNode;
  /** Stays in the document while the block's content does not. */
  renderAnchor?: (index: number) => ReactNode;
  onRangeChange?: (range: SteadyRange) => void;
  scrollerRef?: (element: HTMLElement | null) => void;
  className?: string;
  style?: CSSProperties;
}

/** How far beyond the view blocks are drawn, in pixels. */
const OVERSCAN = 1200;

/** First of `count` rows whose bottom is below `y`. */
function firstRowBelow(count: number, bottomOf: (index: number) => number, y: number): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (bottomOf(middle) > y) high = middle;
    else low = middle + 1;
  }
  return low;
}

interface RowProps {
  index: number;
  drawn: boolean;
  height: number;
  anchor: ReactNode;
  render: (index: number) => ReactNode;
}

const Row = memo(function Row({ index, drawn, height, anchor, render }: RowProps) {
  return (
    // flow-root keeps the block's own margins inside its box, so the box is
    // all the space the block takes.
    <div data-virt-block={index} className="flow-root" style={drawn ? undefined : { height }}>
      {anchor}
      {drawn && render(index)}
    </div>
  );
});

function SteadyBlockListInner<T extends SteadyBlock>(
  { blocks, renderBlock, renderAnchor, onRangeChange, scrollerRef, className, style }: SteadyBlockListProps<T>,
  ref: React.ForwardedRef<SteadyBlockListHandle>,
) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<SteadyRange>({ start: 0, end: 20 });
  const [heights] = useState(() => new Map<string, number>());

  const indexByKey = useMemo(() => new Map(blocks.map((block, index) => [block.key, index])), [blocks]);
  const latest = useRef({ blocks, indexByKey });
  // Where the drawn blocks were when the view last came to rest, the first
  // one in view first, then those after it, then those before it.
  const places = useRef<{ key: string; top: number }[]>([]);
  const restedAt = useRef(0);
  // A block to keep in place until the reader moves on: one the view was sent
  // to, or the one they were reading when the text changed. A file being
  // rewritten can lose that block, or be too short to show it there, and get
  // it back. `at` is where the view was last put for it.
  const held = useRef<{ key: string; offset: number; at?: number } | null>(null);

  const row = useCallback((index: number) => list.current?.children[index] as HTMLElement | undefined, []);
  const bottomOf = useCallback((index: number) => {
    const element = row(index);
    return element ? element.offsetTop + element.offsetHeight : 0;
  }, [row]);

  const measureRange = useCallback((): SteadyRange => {
    const root = scroller.current!;
    const count = list.current!.children.length;
    const start = firstRowBelow(count, bottomOf, root.scrollTop - OVERSCAN);
    const end = firstRowBelow(count, bottomOf, root.scrollTop + root.clientHeight + OVERSCAN);
    return { start: Math.min(start, Math.max(0, count - 1)), end: Math.min(count, end + 1) };
  }, [bottomOf]);

  const notePlaces = useCallback(() => {
    const root = scroller.current;
    if (!root || !root.clientHeight) return;
    const { blocks } = latest.current;
    const first = firstRowBelow(blocks.length, bottomOf, root.scrollTop);
    const { start, end } = measureRange();
    const order: number[] = [];
    for (let index = first; index < end; index++) order.push(index);
    for (let index = first - 1; index >= start; index--) order.push(index);
    restedAt.current = root.scrollTop;
    places.current = order.map((index) => ({ key: blocks[index].key, top: row(index)?.offsetTop ?? 0 }));
  }, [bottomOf, measureRange, row]);

  /** Put the reader back where they were after heights or blocks changed. */
  const holdPlace = useCallback(() => {
    const root = scroller.current;
    if (!root || !root.clientHeight) return;
    const { indexByKey } = latest.current;
    const hold = held.current;
    const element = hold && row(indexByKey.get(hold.key) ?? -1);
    if (hold && element) {
      const top = element.offsetTop + hold.offset;
      if (Math.abs(root.scrollTop - top) >= 1) root.scrollTop = top;
      hold.at = root.scrollTop;
    } else {
      if (hold) hold.at = undefined;
      const place = places.current.find(({ key }) => indexByKey.has(key));
      const now = place && row(indexByKey.get(place.key)!)?.offsetTop;
      // At the end of the list the browser has already moved the view up.
      const atEnd = root.scrollTop > 0 && root.scrollTop + root.clientHeight >= root.scrollHeight - 1;
      const moved = place && now !== undefined ? now - place.top : 0;
      if (Math.abs(moved) >= 1 && !(atEnd && moved < 0) && root.scrollTop > 0) root.scrollTop += moved;
    }
    notePlaces();
  }, [notePlaces, row]);

  const refresh = useCallback(() => {
    if (!scroller.current?.clientHeight) return;
    const next = measureRange();
    setRange((current) => (current.start === next.start && current.end === next.end ? current : next));
  }, [measureRange]);

  useLayoutEffect(() => {
    const before = latest.current;
    latest.current = { blocks, indexByKey };
    if (before.blocks !== blocks) {
      const first = places.current[0];
      // Not the scroll position of now: a shorter text has already cut it.
      if (first) held.current ??= { key: first.key, offset: restedAt.current - first.top };
      const texts = new Set(blocks.map((block) => block.key));
      for (const key of heights.keys()) {
        // Heights of text that is gone are kept a while: a file being
        // rewritten often gets it back.
        if (heights.size <= blocks.length * 2) break;
        if (!texts.has(key)) heights.delete(key);
      }
      holdPlace();
    }
    refresh();
  }, [blocks, indexByKey, heights, holdPlace, refresh]);

  // Lay the list out and settle the view in the same step as blocks are drawn
  // or emptied, never later. Left to the browser, WebKit may first lay it out
  // for a running CSS animation without the new heights, and clamps the scroll
  // position to that shorter list: the view then springs back from the end.
  useLayoutEffect(() => {
    void scroller.current?.scrollHeight;
    holdPlace();
  }, [range, holdPlace]);

  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const onScroll = () => {
      // Moved by something other than the hold, such as a dragged scrollbar.
      const at = held.current?.at;
      if (at !== undefined && Math.abs(root.scrollTop - at) > 2) held.current = null;
      notePlaces();
      // Drawn within this frame, so a fast scroll never shows empty boxes.
      flushSync(refresh);
    };
    const moveOn = () => { held.current = null; };
    const moves = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
    root.addEventListener("scroll", onScroll, { passive: true });
    for (const type of moves) root.addEventListener(type, moveOn, { passive: true });
    return () => {
      root.removeEventListener("scroll", onScroll);
      for (const type of moves) root.removeEventListener(type, moveOn);
    };
  }, [notePlaces, refresh]);

  const sizes = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    const root = scroller.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    // Runs after layout and before paint: the view is never seen to move.
    const observer = new ResizeObserver((entries) => {
      if (!root.clientHeight) return;
      for (const { target, contentRect } of entries) {
        if (target === root) continue;
        const element = target as HTMLElement;
        const block = latest.current.blocks[Number(element.dataset.virtBlock)];
        // A set height is the empty box standing in for the block.
        if (block && !element.style.height) heights.set(block.key, contentRect.height);
      }
      holdPlace();
      refresh();
    });
    sizes.current = observer;
    observer.observe(root);
    return () => {
      observer.disconnect();
      sizes.current = null;
    };
  }, [heights, holdPlace, refresh]);

  // Watch exactly the blocks that are drawn.
  useEffect(() => {
    const observer = sizes.current;
    if (!observer) return;
    const drawn: Element[] = [];
    for (let index = range.start; index < Math.min(range.end, blocks.length); index++) {
      const element = row(index);
      if (element) drawn.push(element);
    }
    for (const element of drawn) observer.observe(element);
    return () => { for (const element of drawn) observer.unobserve(element); };
  }, [range, blocks, row]);

  useEffect(() => { onRangeChange?.(range); }, [range, blocks, onRangeChange]);

  useImperativeHandle(ref, () => ({
    scrollToIndex: (index, align) => {
      const root = scroller.current;
      const element = row(index);
      if (!root || !element) return;
      held.current = null;
      const spare = align === "center" ? Math.max(0, (root.clientHeight - element.offsetHeight) / 2) : 0;
      const top = Math.max(0, element.offsetTop - spare);
      // Gliding needs the real heights on the way there; a height corrected
      // in mid-glide would stop it short.
      const { blocks } = latest.current;
      const here = firstRowBelow(blocks.length, bottomOf, root.scrollTop);
      const known = blocks
        .slice(Math.max(0, Math.min(here, index) - 10), Math.max(here, index) + 10)
        .every((block) => heights.has(block.key));
      if (known) {
        root.scrollTo({ top, behavior: "smooth" });
        return;
      }
      held.current = { key: blocks[index].key, offset: top - element.offsetTop };
      holdPlace();
      refresh();
    },
  }), [bottomOf, heights, holdPlace, refresh, row]);

  const setScroller = useCallback((element: HTMLDivElement | null) => {
    scroller.current = element;
    scrollerRef?.(element);
  }, [scrollerRef]);

  const render = useCallback((index: number) => renderBlock(blocks[index], index), [blocks, renderBlock]);

  return (
    <div
      ref={setScroller}
      tabIndex={0}
      className={className}
      data-steady-scroller="true"
      style={{ position: "relative", overflowY: "auto", overflowAnchor: "none", outline: "none", ...style }}
    >
      <div ref={list}>
        {blocks.map((block, index) => {
          const drawn = index >= range.start && index < range.end;
          return (
            <Row
              key={block.key}
              index={index}
              drawn={drawn}
              height={drawn ? 0 : heights.get(block.key) ?? block.estimate}
              anchor={renderAnchor?.(index)}
              render={render}
            />
          );
        })}
      </div>
    </div>
  );
}

export const SteadyBlockList = memo(forwardRef(SteadyBlockListInner)) as <T extends SteadyBlock>(
  props: SteadyBlockListProps<T> & { ref?: React.Ref<SteadyBlockListHandle> },
) => React.JSX.Element;
