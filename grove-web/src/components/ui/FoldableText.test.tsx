import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FoldableText } from "./FoldableText";
import { revealFolded } from "./foldedText";

let container: HTMLDivElement;
let root: Root;
let height = 0;
const show = (id: string) => act(() => root.render(<FoldableText key={id} id={id}>text</FoldableText>));
const button = () => container.querySelector("button");
const folded = () => container.querySelector(".is-folded") !== null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("leaves short text, and text barely over the cap, whole", () => {
  height = 260;
  show("short");
  expect(folded()).toBe(false);
  expect(button()).toBeNull();
});

it("folds long text and toggles it", () => {
  height = 600;
  show("long");
  expect(folded()).toBe(true);
  expect(button()?.textContent).toBe("Show more");
  act(() => button()!.click());
  expect(folded()).toBe(false);
  expect(button()?.textContent).toBe("Show less");
  act(() => button()!.click());
  expect(folded()).toBe(true);
});

it("stays open when the list unmounts and mounts it again", () => {
  height = 600;
  show("kept");
  act(() => button()!.click());
  show("other");
  expect(folded()).toBe(true);
  show("kept");
  expect(folded()).toBe(false);
});

it("opens when search lands on hidden text", () => {
  height = 600;
  show("searched");
  const text = container.querySelector(".foldable-text-content")!.firstChild!;
  act(() => { expect(revealFolded(text)).toBe(true); });
  expect(folded()).toBe(false);
  expect(revealFolded(text)).toBe(false);
});
