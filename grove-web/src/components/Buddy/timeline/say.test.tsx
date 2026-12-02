import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createBuddiesMock } from "../../../api/buddies.mock";
import { BuddyTimeline } from "./BuddyTimeline";
import { emptyBuddyTimeline, reduceBuddyEvent, type BuddyEvent, type BuddyTimelineState } from "./buddyTimelineState";
import { quietTurnText, visibleRows } from "./visibleRows";

vi.mock("../../ui/MarkdownRenderer", () => ({ MarkdownRenderer: ({ content }: { content: string }) => <div>{content}</div> }));

const run = (events: BuddyEvent[]) => events.reduce((state, event, i) => reduceBuddyEvent(state, event, 1000 + i * 1000), emptyBuddyTimeline());
const shown = (state: BuddyTimelineState) => visibleRows(state).map(row => row.kind === "say" ? `say:${row.text}` : row.kind === "message" ? `${state.messages[row.index].type}:${"content" in state.messages[row.index] ? (state.messages[row.index] as { content: string }).content : ""}` : row.kind);

const turn: BuddyEvent[] = [
  { type: "user_message", text: "How did CI do?" },
  { type: "prompt_started" },
  { type: "message_chunk", text: "Let me look at the logs." },
  { type: "tool_call", id: "s1", title: "mcp__grove-buddy__say", status: "pending" },
  { type: "buddy_say", id: "a", text: "Two runs failed on macOS." },
  { type: "tool_call_update", id: "s1", status: "completed" },
  { type: "buddy_say", id: "b", text: "Want me to fix it?", choices: ["Yes", "Later"] },
  { type: "message_chunk", text: "I told the user." },
];

it("shows what the Buddy said, not its other text, and keeps say out of the activity line", () => {
  const live = run(turn);
  expect(shown(live)).toEqual(["user:How did CI do?", "activity", "say:Two runs failed on macOS.", "say:Want me to fix it?"]);
  const activity = live.rows.find(row => row.kind === "activity");
  expect(activity?.kind === "activity" && activity.steps.map(step => step.id)).toEqual(["working"]);
  expect(shown(run([...turn, { type: "complete" }]))).toEqual(["user:How did CI do?", "say:Two runs failed on macOS.", "say:Want me to fix it?"]);
});

it("falls back to the final text when the Buddy never used say", () => {
  const state = run([{ type: "user_message", text: "Hi" }, { type: "prompt_started" }, { type: "message_chunk", text: "Hello!" }, { type: "complete" }]);
  expect(shown(state)).toEqual(["user:Hi", "assistant:Hello!"]);
});

it("replays a said message once and opens a quiet turn on what was said", () => {
  const state = run([{ type: "user_message", text: "routine", sender: "automation:r" }, { type: "buddy_say", id: "a", text: "Nothing new." }, { type: "buddy_say", id: "a", text: "Nothing new." }, { type: "message_chunk", text: "notes" }, { type: "quiet_turn", reason: "all green" }, { type: "complete" }]);
  expect(state.rows.filter(row => row.kind === "say")).toHaveLength(1);
  const quiet = state.rows.find(row => row.kind === "quiet")!;
  expect(quietTurnText(state, quiet.id)).toBe("Nothing new.");
});

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = (state: BuddyTimelineState, onSendText = vi.fn()) => act(() => root.render(<BuddyTimeline buddy={createBuddiesMock().get("mock-release")} state={state} connected onRespond={vi.fn()} onAnswer={vi.fn()} onSkip={vi.fn()} onOpenQuestion={vi.fn()} onSendText={onSendText} />));

it("lets the user tap a choice until they reply, then marks the one they picked", () => {
  const onSendText = vi.fn();
  render(run([...turn, { type: "complete" }]), onSendText);
  const yes = [...host.querySelectorAll<HTMLButtonElement>(".buddy-choice")].find(button => button.textContent === "Yes")!;
  expect(yes.disabled).toBe(false);
  act(() => yes.click());
  expect(onSendText).toHaveBeenCalledWith("Yes");
  render(run([...turn, { type: "complete" }, { type: "user_message", text: "Yes" }]));
  const after = [...host.querySelectorAll<HTMLButtonElement>(".buddy-choice")];
  expect(after.every(button => button.disabled)).toBe(true);
  expect(after.find(button => button.textContent === "Yes")?.classList.contains("is-picked")).toBe(true);
});

it("puts a reaction on the user's message it answers, alone as the whole reply", () => {
  render(run([{ type: "user_message", text: "I picked both up" }, { type: "prompt_started" }, { type: "buddy_say", id: "r", react: "👍" }, { type: "complete" }]));
  expect(host.querySelector(".buddy-user-turn .buddy-reaction")?.textContent).toContain("👍");
  expect(host.querySelectorAll(".buddy-say")).toHaveLength(0);
});

it("draws a card in a sandboxed frame with no network", () => {
  render(run([{ type: "user_message", text: "Trend?" }, { type: "buddy_say", id: "c", text: "Down 20 points.", card: { html: "<svg></svg>", title: "Resolution rate" } }, { type: "complete" }]));
  const frame = host.querySelector<HTMLIFrameElement>(".buddy-say-card iframe")!;
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.getAttribute("srcdoc")).toContain("default-src 'none'");
  expect(frame.getAttribute("srcdoc")).toContain("<svg></svg>");
  expect(host.querySelector(".buddy-say-card-title")?.textContent).toBe("Resolution rate");
});

it("notes when the Buddy finished changing its look, once", () => {
  const state = run([{ type: "tool_call", id: "l1", title: "mcp__grove_buddy__change_look", status: "pending" }, { type: "tool_call_update", id: "l1", status: "completed" }, { type: "tool_call_update", id: "l1", status: "completed" }]);
  expect(state.looksChanged).toEqual(["l1"]);
});
