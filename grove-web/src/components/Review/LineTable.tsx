import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  DIRECT_LINES,
  chunkLines,
  estimateHeight,
  linePinned,
  type LineInfo,
  type LineMetrics,
  type LinePins,
} from './lineChunks';

/** How far outside the view rows are drawn ahead of scrolling. */
const MARGIN = 1200;
const DEFAULT_LINE_HEIGHT = 20;

/** The ancestor that really scrolls: some only could, but grow with their content. */
function scrollParent(element: Element): Element | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.scrollHeight > parent.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

/** Whether the browser itself keeps the view in place when content above it changes height. */
function anchorsScroll(element: Element, root: Element): boolean {
  if (!CSS.supports('overflow-anchor', 'auto')) return false;
  for (let node: Element | null = element; node; node = node === root ? null : node.parentElement) {
    if (getComputedStyle(node).getPropertyValue('overflow-anchor') === 'none') return false;
  }
  return true;
}

function measure(table: HTMLTableElement): LineMetrics | null {
  const cell = table.querySelector<HTMLElement>('td.diff-code');
  const context = document.createElement('canvas').getContext('2d');
  if (!cell || !context) return null;
  const style = getComputedStyle(cell);
  context.font = `${style.fontSize} ${style.fontFamily}`;
  const width = cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const charWidth = context.measureText('0'.repeat(100)).width / 100;
  if (!(width > 0) || !(charWidth > 0)) return null;
  return {
    width,
    charWidth,
    wideCharWidth: context.measureText('中'.repeat(100)).width / 100,
    lineHeight: parseFloat(style.lineHeight) || DEFAULT_LINE_HEIGHT,
  };
}

function sameMetrics(a: LineMetrics | null, b: LineMetrics): boolean {
  return !!a && a.width === b.width && a.charWidth === b.charWidth
    && a.wideCharWidth === b.wideCharWidth && a.lineHeight === b.lineHeight;
}

type SetNear = (near: boolean) => void;

/** Tells chunks when they come near the view, leave it, or are selected. */
class ChunkWatcher {
  private readonly chunks = new Map<Element, SetNear>();
  private observer: IntersectionObserver | null = null;
  private root: Element | null = null;
  private browserKeepsPlace = false;

  observe(element: Element, setNear: SetNear): () => void {
    if (!this.observer) this.start(element);
    this.chunks.set(element, setNear);
    this.observer?.observe(element);
    return () => {
      this.chunks.delete(element);
      this.observer?.unobserve(element);
      if (this.chunks.size === 0) this.stop();
    };
  }

  /** The scrolling element changes, as when the preview drawer opens. */
  refresh() {
    const [element] = this.chunks.keys();
    if (!element || scrollParent(element) === this.root) return;
    this.stop();
    this.start(element);
    this.chunks.forEach((_, chunk) => this.observer?.observe(chunk));
  }

  isNear(element: Element): boolean {
    const root = this.root ?? scrollParent(element);
    const view = root?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    const box = element.getBoundingClientRect();
    return box.bottom >= view.top - MARGIN && box.top <= view.bottom + MARGIN;
  }

  /** Keeps what is being read in place when a chunk above it changes height. */
  keepPlace(element: Element, heightBefore: number) {
    if (!this.root || this.browserKeepsPlace) return;
    const box = element.getBoundingClientRect();
    const change = box.height - heightBefore;
    if (Math.abs(change) >= 1 && box.top + heightBefore <= this.root.getBoundingClientRect().top) {
      this.root.scrollTop += change;
    }
  }

  /** Notes the first row in view; the returned function scrolls it back to where it was. */
  holdPlace(table: HTMLTableElement): () => void {
    const { root } = this;
    if (!root) return () => {};
    const viewTop = root.getBoundingClientRect().top;
    const firstInView = (rows: Iterable<Element>) => {
      for (const row of rows) if (row.getBoundingClientRect().bottom > viewTop) return row;
      return null;
    };
    const section = firstInView(table.tBodies);
    const row = section && firstInView(section.children);
    if (!row || table.getBoundingClientRect().top > viewTop) return () => {};
    const { top } = row.getBoundingClientRect();
    return () => {
      const change = row.isConnected ? row.getBoundingClientRect().top - top : 0;
      if (Math.abs(change) >= 1) root.scrollTop += change;
    };
  }

  private start(element: Element) {
    this.root = scrollParent(element);
    this.browserKeepsPlace = !!this.root && anchorsScroll(element, this.root);
    this.observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting || !this.selected(target)) this.chunks.get(target)?.(isIntersecting);
      }
    }, { root: this.root, rootMargin: `${MARGIN}px 0px` });
    document.addEventListener('selectionchange', this.onSelectionChange);
  }

  private stop() {
    this.observer?.disconnect();
    this.observer = null;
    document.removeEventListener('selectionchange', this.onSelectionChange);
  }

  private selected(element: Element): boolean {
    const selection = window.getSelection();
    return !!selection && !selection.isCollapsed && selection.rangeCount > 0
      && selection.getRangeAt(0).intersectsNode(element);
  }

  // Copying takes what is in the page, so a selection draws all it spans.
  private readonly onSelectionChange = () => {
    if (window.getSelection()?.isCollapsed !== false) return;
    this.chunks.forEach((setNear, element) => { if (this.selected(element)) setNear(true); });
  };
}

interface TableState {
  watcher: ChunkWatcher;
  metrics: LineMetrics | null;
  /** Whether the file is long enough to leave rows out. */
  long: boolean;
}

const TableContext = createContext<TableState | null>(null);

/** The table around a file's `LineChunks`; its other rows need a `<tbody>` of their own. */
export function LineTable({ className, lineCount, children }: {
  className: string;
  lineCount: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLTableElement>(null);
  const [watcher] = useState(() => new ChunkWatcher());
  const [metrics, setMetrics] = useState<LineMetrics | null>(null);
  const restorePlace = useRef<(() => void) | null>(null);
  const long = lineCount > DIRECT_LINES;

  useLayoutEffect(() => {
    restorePlace.current?.();
    restorePlace.current = null;
  }, [metrics]);

  useLayoutEffect(() => {
    const table = ref.current;
    if (!long || !table) return;
    let current: LineMetrics | null = null;
    const update = () => {
      const next = measure(table);
      if (next && !sameMetrics(current, next)) {
        // The empty rows are about to get their height for the new width.
        if (current) restorePlace.current = watcher.holdPlace(table);
        current = next;
        setMetrics(next);
      }
      watcher.refresh();
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(table);
    return () => observer.disconnect();
  }, [long, watcher]);

  const state = useMemo(() => ({ watcher, metrics, long }), [watcher, metrics, long]);
  return (
    <table ref={ref} className={className}>
      <TableContext.Provider value={state}>{children}</TableContext.Provider>
    </table>
  );
}

function LineChunk({ watcher, long, pinned, estimate, columns, children }: {
  watcher: ChunkWatcher;
  long: boolean;
  pinned: boolean;
  estimate: number;
  columns: number;
  children: () => ReactNode;
}) {
  const ref = useRef<HTMLTableSectionElement>(null);
  const [near, setNear] = useState(!long);
  // Good for as long as the estimate it replaces.
  const [measured, setMeasured] = useState<{ height: number; estimate: number } | null>(null);
  // Stays drawn after the pin goes, until it has been in view and left it.
  if (pinned && !near) setNear(true);
  const drawn = !long || near || pinned;
  const height = measured?.estimate === estimate ? measured.height : estimate;

  const latest = useRef({ estimate, pinned });
  useLayoutEffect(() => { latest.current = { estimate, pinned }; }, [estimate, pinned]);

  useLayoutEffect(() => {
    if (!long) return;
    const element = ref.current!;
    if (watcher.isNear(element)) setNear(true);
    return watcher.observe(element, (next) => {
      if (!next) {
        const box = element.getBoundingClientRect();
        // Hidden with its panel, not scrolled away.
        if (box.height === 0) return;
        if (!latest.current.pinned) setMeasured({ height: box.height, estimate: latest.current.estimate });
      }
      setNear(next);
    });
  }, [long, watcher]);

  const emptyHeight = useRef<number | null>(null);
  useLayoutEffect(() => {
    const before = emptyHeight.current;
    emptyHeight.current = drawn ? null : ref.current!.getBoundingClientRect().height;
    if (drawn && before !== null) watcher.keepPlace(ref.current!, before);
  }, [drawn, height, watcher]);

  return (
    <tbody ref={ref}>
      {drawn ? children() : <tr aria-hidden="true"><td colSpan={columns} style={{ height, boxSizing: 'content-box' }} /></tr>}
    </tbody>
  );
}

/**
 * Rows for a run of code lines, in chunks. In a long file the chunks far from
 * the view are left as one empty row of the same height.
 */
export function LineChunks<T>({ items, describe, firstLine = 0, columns, pins, children }: {
  items: readonly T[];
  /** Must keep its identity between renders. */
  describe: (item: T) => LineInfo;
  /** Line number of the first item, where a run can grow at its start. */
  firstLine?: number;
  columns: number;
  pins: LinePins;
  children: (item: T, index: number) => ReactNode;
}) {
  const { watcher, metrics, long } = useContext(TableContext)!;
  const chunks = useMemo(() => chunkLines(items.length, firstLine), [items.length, firstLine]);
  const lines = useMemo(() => (long ? items.map(describe) : []), [long, items, describe]);
  const estimates = useMemo(
    () => chunks.map(({ start, end }) => (long && metrics
      ? estimateHeight(lines.slice(start, end), metrics)
      : (end - start) * DEFAULT_LINE_HEIGHT)),
    [long, chunks, lines, metrics],
  );
  const isPinned = long ? linePinned(pins) : null;

  return chunks.map(({ key, start, end }, index) => (
    <LineChunk
      key={key}
      watcher={watcher}
      long={long}
      pinned={!!isPinned && lines.slice(start, end).some(isPinned)}
      estimate={estimates[index]}
      columns={columns}
    >
      {() => items.slice(start, end).map((item, offset) => children(item, start + offset))}
    </LineChunk>
  ));
}
