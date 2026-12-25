// @vitest-environment jsdom
import { act, useEffect, useImperativeHandle, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDesignPage, removeDesignPage } from "../../../api/designs";
import { DesignBoard } from "./DesignBoard";
import type { DesignFrame, PickedElement } from "./DesignFrame";

type DesignFrameProps = ComponentProps<typeof DesignFrame>;

vi.mock("../../../api/designs", async (original) => ({
  ...(await original<object>()),
  getDesignPage: vi.fn(async () => files.page),
  updateDesignPage: vi.fn(async (_p: string, _t: string, _d: string, _f: string, html: string) => { files.page = html; }),
  createDesignPage: vi.fn(async (_p: string, _t: string, _d: string, page: { file?: string }) => ({ file: page.file ?? "untitled-1.html" })),
  removeDesignPage: vi.fn(async () => ({ entry: { file: "a.html", mine: true } })),
}));
const files = vi.hoisted(() => ({ page: "" }));
const frames = vi.hoisted(() => new Map<string, DesignFrameProps>());
vi.mock("./DesignFrame", () => ({
  DesignFrame: (props: DesignFrameProps) => {
    useImperativeHandle(props.ref, () => ({ capture: vi.fn(), clearSelection() {}, select() {}, edit() {}, setVariable() {} }));
    useEffect(() => { frames.set(props.title, props); });
    return null;
  },
}));
vi.mock("./DesignInspector", () => ({ DesignInspector: () => null }));

const page = (file: string, x: number) => ({ file, title: file, version: "v1", capture_version: null, x, y: 0, width: 100, height: 100 });
const design = { slug: "app", name: "App", is_system: false, pages: [page("a.html", 0), page("b.html", 200)], labels: [], marks: [] };

const PAGE = "<!DOCTYPE html>\n<html><head></head><body><h1>Title</h1><p>Text</p></body></html>\n";
const onMove = vi.fn();
const onMarks = vi.fn();
let host: HTMLDivElement;
let root: Root;
const all = () => host.querySelector<HTMLButtonElement>(".design-zoom button")!;
const pages = () => [...host.querySelectorAll<HTMLButtonElement>(".design-play")];
const labels = () => pages().map((button) => button.textContent);
const tool = (title: string) => host.querySelector<HTMLButtonElement>(`.design-tools button[title^="${title}"]`)!;
const click = (button: HTMLButtonElement) => act(async () => button.click());

const open = (taskId: string, more: object = {}) => act(async () => {
  const props = {
    projectId: "p", taskId, token: "token", design, guide: null, comments: [], readOnly: false, onMove, onMarks, onSaved() {}, onNotice() {}, ...more,
  } as unknown as ComponentProps<typeof DesignBoard>;
  root.render(<DesignBoard key={taskId + JSON.stringify(more)} {...props} />);
});

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    tell: (entries: unknown[]) => void;
    constructor(tell: (entries: unknown[]) => void) { this.tell = tell; }
    observe() { this.tell([{ contentRect: { width: 800, height: 600 } }]); }
    disconnect() {}
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  localStorage.clear();
  files.page = PAGE;
  onMove.mockClear();
  onMarks.mockClear();
  await open("t");
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("offers Stop for the board while one page is played, and stops that page", async () => {
  expect(all().getAttribute("aria-label")).toBe("Play");
  await click(pages()[0]);
  expect(labels()).toEqual(["Stop", "Play"]);
  expect(all().getAttribute("aria-label")).toBe("Stop");
  await click(all());
  expect(labels()).toEqual(["Play", "Play"]);
  expect(all().getAttribute("aria-label")).toBe("Play");
});

it("goes back to Play when the page is stopped from its own button", async () => {
  await click(pages()[0]);
  await click(pages()[0]);
  expect(all().getAttribute("aria-label")).toBe("Play");
});

it("keeps the tool in hand when it stops a page", async () => {
  await click(tool("Hand"));
  await click(pages()[0]);
  await click(all());
  expect(tool("Hand").getAttribute("aria-pressed")).toBe("true");
});

const world = () => host.querySelector<HTMLElement>(".design-world")!.style.transform;
const pointer = (target: Element, type: string, button: number, x: number, y: number) => act(async () => {
  // jsdom has no PointerEvent.
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button, buttons: button === -1 ? 2 : 0, clientX: x, clientY: y });
  target.dispatchEvent(Object.assign(event, { pointerId: 1, pointerType: "mouse" }));
});
const place = () => world().match(/translate\((.+?)px, (.+?)px\)/)!.slice(1).map(Number);

it.each(["Select", "Hand", "Pen"])("pans with the right button over an artboard's title in the %s tool", async (name) => {
  const board = host.querySelector<HTMLElement>(".design-board")!;
  board.setPointerCapture = vi.fn();
  await click(tool(name));
  const [x, y] = place();
  await pointer(host.querySelector(".design-artboard-title")!, "pointerdown", 2, 10, 10);
  await pointer(board, "pointermove", -1, 60, 40);
  expect(place()).toEqual([x + 50, y + 30]);
  await pointer(board, "pointerup", 2, 60, 40);
  await pointer(board, "pointermove", -1, 200, 200);
  expect(place()).toEqual([x + 50, y + 30]);
  expect(tool(name).getAttribute("aria-pressed")).toBe("true");
});

const wheel = (deltaX: number, deltaY: number, metaKey = false) => act(async () => {
  host.querySelector(".design-board")!.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX, deltaY, metaKey }));
});

it("comes back to where each task's board was left", async () => {
  const fitted = world();
  await wheel(0, -80, true);
  await wheel(30, 40);
  const left = world();
  expect(left).not.toBe(fitted);
  await open("other");
  expect(world()).toBe(fitted);
  await open("t");
  expect(world()).toBe(left);
});

it("goes to the page a link asks for, not to where the board was left", async () => {
  await wheel(30, 40);
  const left = world();
  await open("t", { focusPage: "b.html" });
  expect(world()).not.toBe(left);
});

it("forgets the place when the board is fitted", async () => {
  const fitted = world();
  await wheel(30, 40);
  await click(host.querySelector<HTMLButtonElement>(".design-zoom-value")!);
  await click([...host.querySelectorAll<HTMLButtonElement>("[role=menuitem]")].at(-1)!);
  expect(world()).toBe(fitted);
  await open("other");
  await open("t");
  expect(world()).toBe(fitted);
});

it("shows no context menu on the board", () => {
  const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  host.querySelector(".design-artboard-title")!.dispatchEvent(menu);
  expect(menu.defaultPrevented).toBe(true);
});

it("stops the whole board and a page played on its own together", async () => {
  await click(pages()[0]);
  await click(all());
  await click(all());
  await click(pages()[1]);
  await click(all());
  expect(labels()).toEqual(["Play", "Play"]);
  expect(all().getAttribute("aria-label")).toBe("Play");
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const press = async (key: string, more: KeyboardEventInit = {}, target: Element = document.body) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more });
  await act(async () => { target.dispatchEvent(event); });
  await settle();
  return event;
};
const mod = { metaKey: true };
const choose = async (path: string, tagName: string) => {
  await act(async () => frames.get("a.html")!.onSelected!({ xpath: path, tagName, styles: { color: "", backgroundColor: "" }, x: 0, y: 0, width: 1, height: 1 } as unknown as PickedElement));
};
const move = async (title: Element, dx: number) => {
  (title.closest(".design-artboard-head") as HTMLElement).setPointerCapture = vi.fn();
  await pointer(title, "pointerdown", 0, 0, 0);
  await pointer(title, "pointermove", 0, dx, 0);
  await pointer(title, "pointerup", 0, dx, 0);
};

it("takes the keys from the chat's box once an element is chosen, and gives them back", async () => {
  const chat = document.body.appendChild(document.createElement("textarea"));
  chat.focus();
  expect((await press("z", mod, chat)).defaultPrevented).toBe(false);
  await choose("/html[1]/body[1]/h1[1]", "H1");
  expect(document.activeElement).not.toBe(chat);
  expect((await press("z", mod)).defaultPrevented).toBe(true);
  await act(async () => chat.focus());
  expect((await press("z", mod, chat)).defaultPrevented).toBe(false);
  chat.remove();
});

it("copies, cuts and pastes an element, and takes each back even before it is saved", async () => {
  await choose("/html[1]/body[1]/h1[1]", "H1");
  await press("c", mod);
  await choose("/html[1]/body[1]/p[1]", "P");
  await press("v", mod);
  await press("z", mod);
  expect(files.page).toBe(PAGE);
  await press("z", { ...mod, shiftKey: true });
  expect(files.page).toContain("<p>Text</p><h1>Title</h1>");
  await press("z", mod);
  await choose("/html[1]/body[1]/p[1]", "P");
  await press("x", mod);
  await press("z", mod);
  expect(files.page).toBe(PAGE);
  await press("y", { ctrlKey: true });
  expect(files.page).not.toContain("Text");
});

it("puts a dragged page back", async () => {
  await move(host.querySelector(".design-artboard-title")!, 50);
  const there = onMove.mock.calls[0][0].pages[0];
  await press("z", mod);
  expect(onMove).toHaveBeenLastCalledWith({ pages: [{ file: "a.html", x: 0, y: 0 }] });
  await press("z", { ...mod, shiftKey: true });
  expect(onMove).toHaveBeenLastCalledWith({ pages: [there] });
});

it("cuts a page, brings it back as it was, and pastes a copy beside the others", async () => {
  await move(host.querySelector(".design-artboard-title")!, 0);
  await press("x", mod);
  expect(removeDesignPage).toHaveBeenLastCalledWith("p", "t", "app", "a.html", PAGE);
  await press("z", mod);
  expect(createDesignPage).toHaveBeenLastCalledWith("p", "t", "app", expect.objectContaining({ file: "a.html", x: 0, html: PAGE, entry: { file: "a.html", mine: true } }));
  await press("v", mod);
  expect(createDesignPage).toHaveBeenLastCalledWith("p", "t", "app", expect.objectContaining({ file: "a-copy.html", title: "a.html copy", x: 420, html: PAGE }));
});

it("leaves the keys alone in a read-only board, except for copying", async () => {
  await open("t", { readOnly: true });
  await choose("/html[1]/body[1]/h1[1]", "H1");
  await press("x", mod);
  await press("Backspace");
  await press("v", mod);
  await settle();
  expect(files.page).toBe(PAGE);
});
