import { afterEach, describe, expect, it } from "vitest";
import { attachBoardPan, readFoldedColumns, saveFoldedColumns, stepTo } from "./boardPan";

const STARTS = [16, 308, 600, 892, 1184];

describe("stepTo", () => {
  it("brings the first column cut off on the right to the front", () => {
    expect(stepTo(STARTS, 0, 900, 1)).toBe(876);
    expect(stepTo(STARTS, 0, 700, 1)).toBe(584);
  });
  it("always moves on, even when one column fills the view", () => {
    expect(stepTo(STARTS, 292, 200, 1)).toBe(584);
    expect(stepTo(STARTS, 584, 200, -1)).toBe(292);
  });
  it("goes back by a view, to a column's start", () => {
    expect(stepTo(STARTS, 876, 900, -1)).toBe(0);
    expect(stepTo(STARTS, 876, 700, -1)).toBe(292);
  });
});

function board(columnOverflows: boolean) {
  const node = document.createElement("div");
  node.innerHTML = '<div class="blitz-col-body"><article>card</article><button>answer</button></div>';
  document.body.append(node);
  const size = (el: Element, sizes: Record<string, number>) => { for (const [key, value] of Object.entries(sizes)) Object.defineProperty(el, key, { value, configurable: true }); };
  size(node, { scrollWidth: 2000, clientWidth: 900, clientHeight: 800 });
  size(node.firstElementChild!, { scrollHeight: columnOverflows ? 1200 : 300, clientHeight: 700, clientWidth: 280 });
  node.setPointerCapture = () => {};
  node.scrollTo = (() => {}) as typeof node.scrollTo;
  return node;
}
const pointer = (type: string, x: number, y = 10) => {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, buttons: 1 });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" } });
  return event;
};

describe("attachBoardPan", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  it("turns a plain wheel sideways, but leaves a long column its own scroll", () => {
    for (const [long, moved] of [[false, 120], [true, 0]] as const) {
      const node = board(long);
      const detach = attachBoardPan(node);
      node.querySelector("article")!.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true }));
      expect(node.scrollLeft).toBe(moved);
      detach();
    }
  });

  it("drags from a card without opening it, while a click still opens it", () => {
    const node = board(false);
    const detach = attachBoardPan(node);
    const card = node.querySelector("article")!;
    let opened = 0;
    card.addEventListener("click", () => { opened += 1; });
    card.dispatchEvent(pointer("pointerdown", 200));
    card.dispatchEvent(pointer("pointermove", 120));
    card.dispatchEvent(pointer("pointerup", 120));
    card.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(node.scrollLeft).toBe(80);
    expect(opened).toBe(0);
    card.dispatchEvent(pointer("pointerdown", 200));
    card.dispatchEvent(pointer("pointermove", 198));
    card.dispatchEvent(pointer("pointerup", 198));
    card.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(opened).toBe(1);
    detach();
  });

  it("never drags from a button", () => {
    const node = board(false);
    const detach = attachBoardPan(node);
    node.querySelector("button")!.dispatchEvent(pointer("pointerdown", 200));
    node.querySelector("button")!.dispatchEvent(pointer("pointermove", 100));
    expect(node.scrollLeft).toBe(0);
    detach();
  });
});

describe("folded columns", () => {
  it("are kept, and a broken value reads as none", () => {
    saveFoldedColumns(["a", "b"]);
    expect(readFoldedColumns()).toEqual(["a", "b"]);
    localStorage.setItem("grove:blitz-folded-columns", "{");
    expect(readFoldedColumns()).toEqual([]);
  });
});
