import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SteadyBlockList, type SteadyBlockListHandle } from "./SteadyBlockList";

// jsdom has no layout: every block is as tall as `real` says once drawn, and as
// tall as its empty box otherwise.
const VIEW = 500;
let real: (key: string) => number;
let resized: (() => void)[];
let host: HTMLDivElement;
let root: Root;
const texts = (count: number, from = 0) => Array.from({ length: count }, (_, i) => `t${i + from}`);
const scroller = () => host.querySelector<HTMLElement>("[data-steady-scroller]")!;
const rows = () => [...host.querySelectorAll<HTMLElement>("[data-virt-block]")];
const heightOf = (row: HTMLElement) => row.style.height ? parseFloat(row.style.height) : real(row.textContent!);
const total = () => rows().reduce((sum, row) => sum + heightOf(row), 0);
const topOf = (key: string) => {
  const index = rows().findIndex((row) => row.textContent === key);
  return rows().slice(0, index).reduce((sum, row) => sum + heightOf(row), 0) - scroller().scrollTop;
};
/** Let heights settle the way a browser's ResizeObserver would. */
const settle = () => { for (let i = 0; i < 5; i++) act(() => resized.forEach((run) => run())); };
const scrollTo = (top: number) => {
  act(() => {
    scroller().dispatchEvent(new Event("wheel"));
    scroller().scrollTop = Math.min(top, total() - VIEW);
    scroller().dispatchEvent(new Event("scroll"));
  });
  settle();
};

describe("SteadyBlockList", () => {
  const ref = createRef<SteadyBlockListHandle>();
  const show = (keys: string[]) => {
    act(() => root.render(
      <SteadyBlockList ref={ref} blocks={keys.map((key) => ({ key, estimate: 40 }))} renderBlock={(block) => block.key} />,
    ));
    settle();
  };

  beforeEach(() => {
    real = () => 100;
    resized = [];
    vi.stubGlobal("ResizeObserver", class {
      seen = new Set<Element>();
      constructor(run: (entries: unknown[]) => void) {
        resized.push(() => run([...this.seen].map((target) => ({
          target, contentRect: { height: target.hasAttribute("data-virt-block") ? heightOf(target as HTMLElement) : VIEW },
        }))));
      }
      observe(element: Element) { this.seen.add(element); }
      unobserve(element: Element) { this.seen.delete(element); }
      disconnect() { this.seen.clear(); }
    });
    const layout = (name: string, get: (element: HTMLElement) => number) =>
      vi.spyOn(HTMLElement.prototype, name as "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return get(this); });
    layout("offsetHeight", heightOf);
    layout("offsetTop", (row) => {
      let top = 0;
      for (let e = row.previousElementSibling; e; e = e.previousElementSibling) top += heightOf(e as HTMLElement);
      return top;
    });
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(VIEW);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => {
      // Laying out a shorter list cuts the scroll position to it.
      const height = total();
      if (scroller().scrollTop > height - VIEW) scroller().scrollTop = Math.max(0, height - VIEW);
      return height;
    });
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps every block's place while drawing only those near the view", () => {
    show(texts(200));
    for (let top = 0; top < 20_000; top += 400) scrollTo(top);
    const height = total();
    expect(height).toBe(20_000);
    scrollTo(height - VIEW);
    expect(scroller().scrollTop).toBe(height - VIEW);
    expect(total()).toBe(height);
    expect(rows()).toHaveLength(200);
    expect(rows().filter((row) => row.textContent).length).toBeLessThan(40);
    expect(rows()[199].textContent).toBe("t199");
    // Back up over blocks drawn before: nothing changes height.
    scrollTo(3_000);
    expect(total()).toBe(height);
  });

  it("lands on the block asked for though those around it were never drawn", () => {
    show(texts(200));
    act(() => ref.current!.scrollToIndex(120, "start"));
    settle();
    expect(topOf("t120")).toBe(0);
    // Reading back up from there, blocks taller than guessed don't push the view.
    act(() => { scroller().dispatchEvent(new Event("wheel")); });
    scrollTo(scroller().scrollTop - 300);
    expect(topOf("t117")).toBe(0);
  });

  it("lands there too when the blocks drawn are much shorter than guessed", () => {
    real = () => 10;
    show(texts(200));
    act(() => ref.current!.scrollToIndex(180, "center"));
    act(() => { scroller().dispatchEvent(new Event("scroll")); });
    real = () => 100;
    settle();
    expect(topOf("t180")).toBeGreaterThanOrEqual(0);
    expect(topOf("t180")).toBeLessThan(VIEW);
  });

  it("keeps the reader's place when the text changes above, and gets it back after a cut", () => {
    show(texts(200));
    for (let top = 0; top <= 9_000; top += 500) scrollTo(top);
    scrollTo(9_030);
    expect(topOf("t90")).toBe(-30);
    show([...texts(20, 1000), ...texts(200)]);
    expect(topOf("t90")).toBe(-30);
    // Cut before the block, then just after it.
    for (const left of [30, 92]) {
      show(texts(left));
      act(() => { scroller().dispatchEvent(new Event("scroll")); });
      show(texts(200));
      expect(topOf("t90")).toBe(-30);
    }
  });

  it("lays the list out in the same step as it changes it", () => {
    show(texts(200));
    const read = vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(total);
    act(() => { scroller().scrollTop = 5_000; scroller().dispatchEvent(new Event("scroll")); });
    expect(read).toHaveBeenCalled();
  });
});
