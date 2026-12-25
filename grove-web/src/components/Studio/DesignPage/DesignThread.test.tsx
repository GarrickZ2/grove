// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reviewEntry } from "./CommentList";
import { DesignThread } from "./DesignThread";

const showBanner = vi.fn();
vi.mock("../../../context", () => ({ useBanner: () => ({ showBanner }), useTheme: () => ({ theme: {} }) }));
vi.mock("../../ui", () => ({ MarkdownRenderer: ({ content }: { content: string }) => <p>{content}</p>, FileMentionDropdown: () => null }));

const said = (status: "open" | "resolved") => reviewEntry({
  id: 1, author: "Ada", content: "Rename it", timestamp: "", status, mine: true,
  replies: [
    { id: 1, author: "Codex", content: "Renamed", timestamp: "", mine: false },
    { id: 2, author: "Ada", content: "Not yet", timestamp: "", mine: true },
  ],
}, () => true);

let host: HTMLDivElement;
let root: Root;
const props = {
  at: { x: 0, y: 0 }, target: "Home", canSend: true, comment: said("open"),
  onSubmit: vi.fn(async () => {}), onSend: vi.fn(), onResolve: vi.fn(), onClose: vi.fn(), onEdit: vi.fn(async () => {}), onDelete: vi.fn(async () => {}),
} satisfies ComponentProps<typeof DesignThread>;
const show = (over: Partial<ComponentProps<typeof DesignThread>> = {}) => act(async () => root.render(<DesignThread {...props} {...over} />));
const titles = (selector: string) => [...document.querySelectorAll(`${selector} button`)].map((button) => button.getAttribute("title"));
const box = () => document.querySelector<HTMLTextAreaElement>(".design-thread-compose textarea");
const write = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), value);
  box()!.dispatchEvent(new Event("input", { bubbles: true }));
});
const escape = () => act(async () => { box()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("keeps the thread's actions in its head and only an entry's own on the entry", async () => {
  await show();
  expect(titles(".design-thread-head")).toEqual(["Send to active Agent Chat Session", "Resolve", "Close"]);
  expect(titles(".design-thread-list")).toEqual(["Edit comment", "Delete comment", "Delete reply", "Edit reply", "Delete reply"]);
});

it("shows a resolved thread in its head, to reopen", async () => {
  await show({ comment: said("resolved") });
  expect(document.querySelector(".design-thread-status")?.textContent).toBe("Resolved");
  expect(titles(".design-thread-head")).toContain("Reopen");
});

it("replies from the box at the foot, and empties it", async () => {
  await show();
  expect(document.querySelector(".design-thread-foot")).toBeNull();
  await write("Still Task");
  await act(async () => document.querySelector<HTMLButtonElement>(".design-thread-foot button")!.click());
  expect(props.onSubmit).toHaveBeenCalledWith("Still Task");
  expect(box()!.value).toBe("");
});

it("closes on Escape only when no reply is being written", async () => {
  await show();
  await write("Half a thought");
  await escape();
  expect(props.onClose).not.toHaveBeenCalled();
  expect(box()!.value).toBe("Half a thought");
  await write("");
  await escape();
  expect(props.onClose).toHaveBeenCalledOnce();
});

it("offers a reader who may only read nothing to write in or act on", async () => {
  await show({ compose: false, onSend: undefined, onResolve: undefined, onEdit: undefined, onDelete: undefined });
  expect(box()).toBeNull();
  expect(titles(".design-thread")).toEqual(["Close"]);
});
