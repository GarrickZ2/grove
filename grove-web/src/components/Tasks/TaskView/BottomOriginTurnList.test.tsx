import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BottomOriginTurnList } from "./BottomOriginTurnList";

const HEIGHT = 3000;
let tall: string | undefined;
/** This turn is taller the first time it is measured. */
let settles: string | undefined;
let measured = new WeakSet<Element>();
let host: HTMLDivElement;
let root: Root;
let scroller: HTMLDivElement;
let scope = 0;
const onReachStart = vi.fn();
const turns = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => ({ key: String(to - 1 - index), messageIndex: 0, renderStart: 0, renderEnd: 1 }));
const topOf = (element: HTMLElement) => element.dataset.turnKey === undefined ? 0 : Number.parseFloat(element.style.top) - (scroller as HTMLDivElement | undefined ?? { scrollTop: 0 }).scrollTop;

function render(from: number) {
  act(() => root.render(
    <BottomOriginTurnList
      scopeKey={`test-${scope}`} turnsNewestFirst={turns(from, 4)} initialTurnCount={4} loadBatchSize={10} estimatedTurnHeight={HEIGHT}
      topContent={null} bottomContent={null} renderTurn={(turn) => turn.key} scrollerRef={(element) => { if (element) scroller = element; }}
      onScroll={() => {}} onReachStart={onReachStart}
    />,
  ));
}
const scrollTo = (top: number) => act(() => { scroller.scrollTop = top; scroller.dispatchEvent(new Event("scroll", { bubbles: true })); });

beforeEach(() => {
  scope += 1;
  tall = undefined;
  settles = undefined;
  measured = new WeakSet();
  onReachStart.mockClear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(40 * HEIGHT);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const settling = this.dataset.turnKey !== undefined && this.dataset.turnKey === settles && !measured.has(this);
    measured.add(this);
    const height = settling ? HEIGHT + 900 : this.dataset.turnKey === undefined ? 600 : this.dataset.turnKey === tall ? HEIGHT + 900 : HEIGHT;
    const top = topOf(this);
    return { top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => null };
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("asks for earlier turns near the start, not before", () => {
  render(0);
  scrollTo(5000);
  expect(onReachStart).not.toHaveBeenCalled();
  scrollTo(1000);
  expect(onReachStart).toHaveBeenCalledOnce();
});

it("asks again when the wheel turns at the very top", () => {
  render(0);
  scrollTo(0);
  onReachStart.mockClear();
  act(() => { scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true })); });
  expect(onReachStart).toHaveBeenCalledOnce();
});

it("keeps what is being read in place when many turns come before it", () => {
  render(0);
  scrollTo(100);
  const read = () => host.querySelector('[data-turn-key="0"]')!.getBoundingClientRect().top;
  expect(read()).toBe(-100);
  render(-10);
  expect(scroller.scrollTop).toBe(10 * HEIGHT + 100);
  expect(read()).toBe(-100);
});

it("keeps it in place when a turn above it turns out taller than expected", () => {
  tall = "-1";
  render(0);
  scrollTo(100);
  render(-1);
  expect(host.querySelector('[data-turn-key="0"]')!.getBoundingClientRect().top).toBe(-100);
});

it.each([4400, 4500, 4590])("settles when a turn at the edge changes its height after mounting (%i)", (top) => {
  settles = "0";
  render(0);
  scrollTo(2 * HEIGHT);
  scrollTo(top);
  expect(host.querySelectorAll("[data-turn-key]").length).toBeGreaterThan(0);
});
