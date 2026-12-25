// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRightDragPan } from "./useRightDragPan";

const onPan = vi.fn();
const onEnd = vi.fn();
const onMenu = vi.fn();

function Canvas() {
  const ref = useRef<HTMLDivElement>(null);
  useRightDragPan(ref, { accept: (target) => !target.closest(".bar"), onPan, onEnd });
  return <div ref={ref} onContextMenu={onMenu}><i /><b className="bar" /><input /></div>;
}

let host: HTMLDivElement;
let root: Root;
const at = (selector: string) => host.querySelector(selector)!;
// jsdom has no PointerEvent.
const send = (target: Element, type: string, x: number, buttons = 2) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: type === "pointermove" ? -1 : 2, buttons, clientX: x, clientY: 0 });
  act(() => { target.dispatchEvent(Object.assign(event, { pointerId: 1, pointerType: "mouse" })); });
  return event;
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<Canvas />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("pans, and drops the menu asked for as the button went down", () => {
  send(at("i"), "pointerdown", 0);
  expect(send(at("i"), "contextmenu", 0).defaultPrevented).toBe(true);
  send(at("i"), "pointermove", 30);
  send(at("i"), "pointerup", 30, 0);
  send(at("i"), "pointermove", 60, 0);
  expect(onPan.mock.calls).toEqual([[{ dx: 30, dy: 0 }]]);
  expect(onEnd).toHaveBeenCalledOnce();
  expect(onMenu).not.toHaveBeenCalled();
});

it("drops the menu Windows asks for after the drag", () => {
  send(at("i"), "pointerdown", 0);
  send(at("i"), "pointermove", 30);
  send(at("i"), "pointerup", 30, 0);
  expect(send(at("i"), "contextmenu", 30).defaultPrevented).toBe(true);
  expect(onMenu).not.toHaveBeenCalled();
});

it("opens the menu once for a right click, when the button comes up", () => {
  send(at("i"), "pointerdown", 0);
  send(at("i"), "contextmenu", 0);
  expect(onMenu).not.toHaveBeenCalled();
  send(at("i"), "pointerup", 2, 0);
  expect(onMenu).toHaveBeenCalledOnce();
  expect(onPan).not.toHaveBeenCalled();
});

it.each([".bar", "input"])("leaves the right button to %s", (selector) => {
  send(at(selector), "pointerdown", 0);
  send(at(selector), "contextmenu", 0);
  expect(onMenu).toHaveBeenCalledOnce();
  send(at(selector), "pointermove", 30);
  expect(onPan).not.toHaveBeenCalled();
});
