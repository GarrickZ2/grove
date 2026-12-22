// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { showNewSession } from "../../Orbit/newSessionDrafts";
import { useGlobalActiveChatId, useTrackedChatPanel } from "./useActiveChatId";

let host: HTMLDivElement;
let root: Root;
let resized: () => void;
const observed = new Set<Element>();

// One observer serves every panel for as long as the page lives.
vi.stubGlobal("ResizeObserver", class {
  constructor(callback: () => void) { resized = callback; }
  observe(element: Element) { observed.add(element); }
  unobserve(element: Element) { observed.delete(element); }
  disconnect() {}
});
// jsdom has no layout.
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get(this: HTMLElement) { return this.closest('[style*="display: none"]') ? null : this.parentElement; },
});

function Panel({ chatId, ready = true, hidden = false }: { chatId: string; ready?: boolean; hidden?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useTrackedChatPanel(ref, chatId);
  if (!ready) return <p>Loading</p>;
  return (
    <div style={{ display: hidden ? "none" : "block" }}>
      <div ref={ref} data-grove-chat-panel="true" data-grove-chat-id={chatId} />
    </div>
  );
}
const Reader = () => <output>{useGlobalActiveChatId() ?? "none"}</output>;
const read = () => host.querySelector("output")!.textContent;
const render = (panels: React.ReactNode) => act(async () => root.render(<><Reader />{panels}</>));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  expect(observed.size).toBe(0);
});

it("follows a panel that loads late, switches chats and goes away", async () => {
  await render(<Panel chatId="a" ready={false} />);
  expect(read()).toBe("none");
  await render(<Panel chatId="a" />);
  expect(read()).toBe("a");
  await render(<Panel chatId="b" />);
  expect(read()).toBe("b");
  await render(<Panel chatId="b" ready={false} />);
  expect(read()).toBe("none");
  await render(<Panel chatId="b" />);
  await render(null);
  expect(read()).toBe("none");
});

it("follows which of two panels is shown", async () => {
  await render(<><Panel key="a" chatId="a" /><Panel key="b" chatId="b" hidden /></>);
  expect(read()).toBe("a");
  await render(<><Panel key="a" chatId="a" hidden /><Panel key="b" chatId="b" /></>);
  await act(async () => resized());
  expect(read()).toBe("b");
  await render(<Panel key="a" chatId="a" hidden />);
  expect(read()).toBe("a");
});

it("has no chat while a new Session is being written", async () => {
  await render(<Panel chatId="a" />);
  let close = () => {};
  await act(async () => { close = showNewSession("p", "t"); });
  expect(read()).toBe("none");
  await act(async () => close());
  expect(read()).toBe("a");
});

it("sets no timer", async () => {
  const interval = vi.spyOn(globalThis, "setInterval");
  await render(<Panel chatId="a" />);
  expect(interval).not.toHaveBeenCalled();
  interval.mockRestore();
});
