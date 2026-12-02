import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CallBar } from "./CallBar";
import { CallsPanel } from "./CallsPanel";
import { callsKey, openCalls, readCalls, SHOW_CALL_TURN_EVENT, updateCalls } from "./callStore";
import type { CallState } from "./useAgentCall";

vi.mock("../../../../api/call", () => ({
  getCallSummary: vi.fn(async () => ({ processing: false, title: "", summary: "", hasAudio: false })),
  getCallAudioUrl: vi.fn(),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.scrollIntoView = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  updateCalls(callsKey("p", "t"), { live: null, calls: [] });
});

const startedAt = Date.now() - 221_000;
const live: CallState = {
  phase: "live",
  speaking: true,
  muted: false,
  startedAt,
  lines: [
    { role: "user", text: "OK, use a proper wait and run it twenty times.", at: startedAt + 200_000 },
    { role: "agent", text: "On it. I'll swap the sleep for a wait on the cookie.", at: startedAt + 209_000 },
  ],
  requests: [{ text: "Use a proper wait, then run it twenty times.", at: startedAt + 206_000, status: "working" }],
};

const click = (el: Element | null | undefined) => act(() => { (el as HTMLElement).click(); });
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(label) || b.getAttribute("aria-label") === label);

describe("CallBar", () => {
  it("shows what was just said and what the Agent is doing", () => {
    const onTranscript = vi.fn();
    const onSay = vi.fn(() => true);
    act(() => root.render(
      <CallBar call={live} busy activity="Editing tests/login.spec.ts" permissionPending={false} transcriptOpen={false}
        onTranscript={onTranscript} onStopAgent={vi.fn()} onToggleMute={vi.fn()} onSay={onSay} onHangUp={vi.fn()} />,
    ));
    expect(container.querySelector(".ocall-heard")?.textContent).toBe("You: OK, use a proper wait and run it twenty times.");
    expect(container.querySelector(".ocall-said")?.textContent).toContain("On it.");
    expect(container.querySelector(".ocall-status-text")?.textContent).toBe("Editing tests/login.spec.ts");
    expect(container.querySelector(".ocall-time")?.textContent).toMatch(/^03:4\d$/);
    click(button("Transcript"));
    expect(onTranscript).toHaveBeenCalled();

    // Typing goes to the call.
    click(button("Type"));
    const input = container.querySelector<HTMLInputElement>(".ocall-type")!;
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, "also check signup");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(onSay).toHaveBeenCalledWith("also check signup");
    expect(container.querySelector(".ocall-type")).toBeNull();
  });
});

describe("CallsPanel", () => {
  it("lists the call on now and the Session's calls, and opens either", () => {
    const key = callsKey("p", "t");
    updateCalls(key, {
      live: { ...live, activity: "Editing tests/login.spec.ts" },
      calls: [{
        id: "1", startedAt: 1, endedAt: 1_934_001, conversationId: "",
        lines: [{ role: "user", text: "Find out why the login test is flaky.", at: 12_001 }],
        requests: [{ text: "Find out why the login test is flaky.", at: 75_001, status: "done" }],
      }],
    });
    act(() => root.render(<CallsPanel projectId="p" taskId="t" />));
    expect(container.textContent).toContain("On a call");
    expect(container.textContent).toContain("1 request · 1 working");
    expect(container.textContent).toContain("1 request · 1 done");

    click(button("On a call"));
    expect(container.querySelector(".ocalls-live")).not.toBeNull();
    expect(container.querySelector(".ocalls-line.is-current")?.textContent).toContain("On it.");
    expect(container.querySelector(".ocall-req-status")?.textContent).toBe("Working · Editing tests/login.spec.ts");
    expect(readCalls(key).liveShown).toBe(true);

    const turns = vi.fn();
    window.addEventListener(SHOW_CALL_TURN_EVENT, turns);
    click(button("Turn ›"));
    window.removeEventListener(SHOW_CALL_TURN_EVENT, turns);
    expect((turns.mock.calls[0][0] as CustomEvent).detail).toEqual({ projectId: "p", taskId: "t", callId: String(startedAt), number: 1 });

    // A card in the chat opens its call.
    act(() => openCalls("p", "t", { kind: "call", id: "1" }));
    expect(readCalls(key).liveShown).toBe(false);
    expect(container.querySelector(".ocalls-title")?.textContent).toBe("Find out why the login test is flaky.");
    expect(container.textContent).toContain("Requests 1");
  });
});
