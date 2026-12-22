// @vitest-environment jsdom
import { act, Component, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lazyPart, preloadParts } from "./lazyPart";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

class Outer extends Component<{ children: ReactNode }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() { return this.state.error ? <p>outer: {this.state.error.message}</p> : this.props.children; }
}

const show = (node: ReactNode) => act(async () => root.render(<Outer>{node}</Outer>));

it("reads a part when it is shown, and passes its props on", async () => {
  const load = vi.fn(async () => ({ name }: { name: string }) => <b>{name}</b>);
  const Part = lazyPart(load);
  expect(load).not.toHaveBeenCalled();
  await show(<Part name="Settings" />);
  expect(host.textContent).toBe("Settings");
});

it("offers to reload when a part's file is gone, or shows nothing for a quiet one", async () => {
  // As WebKit, Chromium and Firefox say it.
  for (const message of ["Importing a module script failed.", "Failed to fetch dynamically imported module: x", "error loading dynamically imported module: x"]) {
    const Page = lazyPart(async () => { throw new TypeError(message); });
    await show(<Page key={message} />);
    expect(host.textContent).toContain("Couldn't load this part of Grove");
  }
  const Dialog = lazyPart(async () => { throw new TypeError("Importing a module script failed."); }, true);
  await show(<Dialog key="quiet" />);
  expect(host.textContent).toBe("");
});

it("leaves a part's own errors to the app", async () => {
  const Broken = lazyPart(async () => () => { throw new Error("a bug"); });
  await show(<Broken />);
  expect(host.textContent).toBe("outer: a bug");
});

it("reads the parts ahead once, past one that fails", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  const failing = vi.fn(async () => { throw new Error("offline"); });
  const last = vi.fn(async () => () => <i>Ready</i>);
  lazyPart(failing);
  const Last = lazyPart(last);
  preloadParts();
  preloadParts();
  expect(last).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  expect(failing).toHaveBeenCalledTimes(1);
  expect(last).toHaveBeenCalledTimes(1);
  // Read ahead, it is there in the first drawing.
  act(() => root.render(<Last />));
  expect(host.textContent).toBe("Ready");
});
