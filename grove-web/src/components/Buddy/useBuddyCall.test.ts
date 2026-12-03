import { describe, expect, it } from "vitest";
import { buddyCallSnapshot } from "./useBuddyCall";
import { emptyBuddyTimeline, reduceBuddyEvent, type BuddyEvent } from "./timeline/buddyTimelineState";
import { visibleRows } from "./timeline/visibleRows";

const play = (events: BuddyEvent[]) => events.reduce((state, event) => reduceBuddyEvent(state, event, 1_000), emptyBuddyTimeline());

describe("buddyCallSnapshot", () => {
  it("answers with what the Buddy said, not its working notes", () => {
    const state = play([
      { type: "user_message", text: "Check the release", message_id: "u1" },
      { type: "prompt_started" },
      { type: "message_chunk", text: "Let me look at the tags." },
      { type: "buddy_say", id: "s1", text: "The release is tagged." },
      { type: "buddy_say", id: "s2", text: "CI passed too." },
      { type: "complete" },
    ]);
    expect(buddyCallSnapshot(state)).toEqual({ busy: false, activity: null, permission: null, reply: "The release is tagged.\n\nCI passed too." });
  });

  it("passes on a request waiting for the user", () => {
    const state = play([
      { type: "user_message", text: "Deploy", message_id: "u1" },
      { type: "prompt_started" },
      { type: "permission_request", id: "p1", title: "Run deploy.sh", options: [{ option_id: "allow", name: "Allow", kind: "allow_once" }] },
    ]);
    const snapshot = buddyCallSnapshot(state);
    expect(snapshot.busy).toBe(true);
    expect(snapshot.permission).toEqual({ id: "p1", description: "Run deploy.sh", options: [{ option_id: "allow", name: "Allow", kind: "allow_once" }] });
  });
});

describe("call cards in a Buddy's timeline", () => {
  it("shows a finished call once, even inside a quiet turn", () => {
    const log = { type: "call_log", started_at: 10_000, ended_at: 70_000, lines: [{ role: "user", text: "hi", at: 11_000 }] };
    const state = play([
      { type: "user_message", text: "[Grove] routine", message_id: "u1" },
      { type: "quiet_turn", reason: "Nothing to say" },
      log,
      log,
    ]);
    const calls = state.rows.filter((row) => row.kind === "call");
    expect(calls).toHaveLength(1);
    expect(visibleRows(state).some((row) => row.kind === "call")).toBe(true);
  });
});
