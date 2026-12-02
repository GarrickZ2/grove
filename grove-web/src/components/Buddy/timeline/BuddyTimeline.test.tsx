import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createBuddiesMock } from "../../../api/buddies.mock";
import { buildGroveMetaTag } from "../../../utils/groveMeta";
import { BuddyTimeline } from "./BuddyTimeline";
import { emptyBuddyTimeline, reduceBuddyEvent, type BuddyEvent, type BuddyTimelineState } from "./buddyTimelineState";

vi.mock("../../ui/MarkdownRenderer", () => ({ MarkdownRenderer: ({ content }: { content: string }) => <div>{content}</div> }));

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const init = buildGroveMetaTag("grove_session_init", { kind: "buddy" }, "Internal instructions\nPersona instructions");
const render = (state: BuddyTimelineState) => act(() => root.render(<BuddyTimeline buddy={createBuddiesMock().get("mock-release")} state={state} connected onRespond={vi.fn()} onAnswer={vi.fn()} onSkip={vi.fn()} onOpenQuestion={vi.fn()} />));
const fromEvents = (events: BuddyEvent[]) => events.reduce((state, event) => reduceBuddyEvent(state, event), emptyBuddyTimeline());

it.each(["user_message", "v2_message_update"])("hides bootstrap metadata in %s, including replayed history, without changing the transcript", (type) => {
  const text = `${init}\n\nhi\n  keep indentation`;
  const event = type === "user_message"
    ? { type, text, message_id: "user-1" }
    : { type, update: { messageId: "user-1", sessionUpdate: "user_message", content: [{ type: "text", text }] } };
  const state = fromEvents([event]);
  render(state);
  expect(host.querySelector(".buddy-user-message")?.textContent).toBe("hi\n  keep indentation");
  expect(host.textContent).not.toContain("Internal instructions");
  expect(state.messages[0]).toMatchObject({ type: "user", content: text });
  render(fromEvents([event]));
  expect(host.querySelector(".buddy-user-message")?.textContent).toBe("hi\n  keep indentation");
});

it("does not render an empty bootstrap bubble, but retains attachments and the IM badge", () => {
  render(fromEvents([{ type: "user_message", text: init }]));
  expect(host.querySelector(".buddy-user-message")).toBeNull();
  render(fromEvents([{ type: "user_message", text: init, sender: "connect", attachments: [{ type: "resource", name: "notes.txt", uri: "file:///notes.txt" }] }]));
  expect(host.querySelector(".buddy-user-message")?.textContent).toBe("notes.txt");
  expect(host.querySelector(".buddy-user-via")?.textContent).toBe("via IM");
});

it("shows sent images inline and opens them full size", () => {
  render(fromEvents([{ type: "user_message", text: "this bug", attachments: [{ type: "image", name: "shot.png", mime_type: "image/png", data: "aW1n" }, { type: "image", name: "old.png", mime_type: "image/png" }] }]));
  const image = host.querySelector<HTMLImageElement>(".buddy-image img");
  expect(image?.src).toBe("data:image/png;base64,aW1n");
  // History trimmed of media data falls back to the file chip.
  expect(host.querySelector(".buddy-file")?.textContent).toBe("old.png");
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Open shot.png"]')!.click());
  expect(document.body.querySelectorAll('img[src="data:image/png;base64,aW1n"]').length).toBeGreaterThan(1);
});

it("shows a message from another Buddy as a header whose hover holds the original text", () => {
  const envelope = buildGroveMetaTag("buddy_message", { chat: true, buddy_id: "bob", name: "Bob", avatar: null, hop: 1, reply_to: "m1" }, "Bob replied");
  render(fromEvents([{ type: "user_message", text: `${envelope}\nThe branch is cut.\nShip it.`, sender: "buddy:bob" }]));
  expect(host.querySelector(".buddy-user-message")).toBeNull();
  const notice = host.querySelector(".buddy-notice.has-detail")!;
  expect(notice.textContent).toContain("Reply from");
  expect(notice.textContent).toContain("Bob");
  expect(notice.querySelector('[role="tooltip"]')?.textContent).toBe("The branch is cut.\nShip it.");
});

it("shows @-mentioned Buddies as chips and hides the envelope", () => {
  const envelope = buildGroveMetaTag("buddy_mentions", { buddies: [{ id: "bob", name: "Bob", avatar: null, role: "Reviewer" }] }, "The user mentioned another Buddy");
  render(fromEvents([{ type: "user_message", text: `${envelope}\nAsk @Bob to review` }]));
  const bubble = host.querySelector(".buddy-user-message")!;
  expect(bubble.textContent).toBe("Ask Bob to review");
  expect(bubble.querySelector(".buddy-mention-chip")?.getAttribute("title")).toBe("Reviewer");
});

it("preserves literal malformed tags and shows other metadata by its fallback text", () => {
  const literal = "Explain <grove-meta>{invalid}</grove-meta>";
  const text = `${literal}\n${buildGroveMetaTag("example", {}, "Keep this example")}`;
  render(fromEvents([{ type: "user_message", text }]));
  expect(host.querySelector(".buddy-user-message")?.textContent).toBe(`${literal}\nKeep this example`);
});

it("keeps non-human prompts hidden and does not filter assistant answers", () => {
  render(fromEvents([{ type: "user_message", text: `${init}\nRoutine`, sender: "automation" }, { type: "message_chunk", text: "Here is your summary" }]));
  expect(host.querySelector(".buddy-user-message")).toBeNull();
  expect(host.querySelector(".buddy-assistant-message")?.textContent).toBe("Here is your summary");
});

it("renders an assistant reply as one bubble per paragraph, with receipts", () => {
  render(fromEvents([{ type: "message_chunk", text: "✓ **Report** → filed\n\nAll clear.\n\nAnything else?" }]));
  const bubbles = host.querySelectorAll(".buddy-assistant-message .buddy-bubble");
  expect([...bubbles].map(node => node.textContent)).toEqual(["Report → filed", "All clear.", "Anything else?"]);
  expect(bubbles[0].classList.contains("buddy-receipt")).toBe(true);
});

it("keeps a long reply in one bubble, as a person's long message", () => {
  render(fromEvents([{ type: "message_chunk", text: "one\n\ntwo\n\nthree\n\nfour\n\nfive" }]));
  expect(host.querySelectorAll(".buddy-bubble")).toHaveLength(1);
  expect(host.querySelector(".buddy-assistant-message")?.textContent).toContain("five");
});

it("shows only the answer of a finished turn, with copy, time and duration on hover instead of a Worked-for line", () => {
  const at = (event: BuddyEvent, ms: number) => [event, ms] as const;
  const state = ([
    at({ type: "user_message", text: "Check my repo" }, 1_000),
    at({ type: "prompt_started" }, 2_000),
    at({ type: "tool_call", id: "t", title: "Read" }, 3_000),
    at({ type: "message_chunk", text: "Interim note" }, 4_000),
    at({ type: "tool_call", id: "u", title: "Bash" }, 5_000),
    at({ type: "message_chunk", text: "Final answer" }, 6_000),
    at({ type: "complete" }, 74_000),
  ] as const).reduce((value, [event, ms]) => reduceBuddyEvent(value, event, ms), emptyBuddyTimeline());
  render(state);
  expect(host.textContent).not.toContain("Worked for");
  expect(host.textContent).not.toContain("Interim note");
  const answer = host.querySelector(".buddy-assistant-message")!;
  expect(answer.textContent).toContain("Final answer");
  expect(answer.querySelector('[aria-label="Copy message"]')).not.toBeNull();
  expect(answer.textContent).toContain("1m12s");
  expect(host.querySelector('.buddy-user-turn [aria-label="Copy message"]')).not.toBeNull();
});

it("marks where a subagent reported back, between two answers", () => {
  const followUp = `${buildGroveMetaTag("buddy_message", { buddy_id: "b", name: "Jack", delegation_id: "d1", status: "done" }, "")}\nFollow-up Plan: design doc: "done"\nAll eight sections written.`;
  render(fromEvents([
    { type: "user_message", text: "Plan it" }, { type: "message_chunk", text: "On it." }, { type: "complete" },
    { type: "user_message", text: followUp, sender: "buddy:b", message_id: "f1" }, { type: "message_chunk", text: "Read it, looks good." }, { type: "complete" },
    { type: "user_message", text: "Daily check", sender: "automation:r1", message_id: "r1" },
  ]));
  const events = [...host.querySelectorAll(".buddy-notice")].map(node => [...node.children].map(child => child.textContent));
  expect(events).toEqual([["Subagent finished", "Plan: design doc"], ["Routine ran"]]);
  expect(host.textContent).not.toContain("All eight sections");
});

it("under Orbit pops a just-sent bubble once (real sequence: buddy_input, then the echo), never history", async () => {
  const { SentPopContext, createSentPopRegistry } = await import("../../Tasks/TaskView/conversation/sentPop");
  const registry = createSentPopRegistry();
  registry.record("fresh");
  const draw = (state: BuddyTimelineState) => act(() => root.render(<SentPopContext.Provider value={registry}><BuddyTimeline buddy={createBuddiesMock().get("mock-release")} state={state} connected onRespond={vi.fn()} onAnswer={vi.fn()} onSkip={vi.fn()} onOpenQuestion={vi.fn()} /></SentPopContext.Provider>));
  const history = fromEvents([{ type: "user_message", text: "Earlier", client_message_id: "old" }]);
  draw(history);
  expect(host.querySelector(".buddy-user-message")!.className).toBe("buddy-user-message");
  // What useBuddyComposer + the backend produce for a send.
  const sent = [
    { type: "buddy_input", client_message_id: "fresh", text: "Now" },
    { type: "user_message", text: "Now", client_message_id: "fresh" },
    { type: "input_accepted", client_message_id: "fresh" },
  ].reduce((state, event) => reduceBuddyEvent(state, event), history);
  draw(sent);
  const bubbles = [...host.querySelectorAll<HTMLElement>(".buddy-user-message")];
  expect(bubbles.map((bubble) => bubble.dataset.sentPop)).toEqual([undefined, expect.stringMatching(/pop|wait/)]);
  // Re-rendering the same state does not replay it.
  draw({ ...sent });
  expect(registry.claim("fresh")).toBe(false);
});
