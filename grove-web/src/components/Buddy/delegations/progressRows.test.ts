import { describe, expect, it } from "vitest";
import { emptyBuddyTimeline, type BuddyTimelineState } from "../timeline/buddyTimelineState";
import { progressRows } from "./progressRows";

const timeline = (busy: boolean): BuddyTimelineState => ({
  ...emptyBuddyTimeline(),
  busy,
  messages: [
    { type: "user", content: "The brief" },
    { type: "assistant", content: "Found it.", complete: true },
    { type: "assistant", content: "All done.", complete: true },
  ],
  rows: [
    { kind: "message", id: "u", index: 0 },
    { kind: "activity", id: "a1", started: 0, ended: 75_000, steps: [{ id: "s", title: "Read" }] },
    { kind: "message", id: "m1", index: 1 },
    { kind: "message", id: "m2", index: 2 },
    { kind: "activity", id: "a2", started: 80_000, steps: [{ id: "t", title: "Edit" }] },
  ],
});

describe("progressRows", () => {
  it("lists what the subagent said and did, without the prompt or the shown result", () => {
    expect(progressRows(timeline(true), "All done.")).toEqual([
      { id: "a1", kind: "step", live: false, label: "Worked for 1m 15s" },
      { id: "m1", kind: "text", content: "Found it." },
      { id: "a2", kind: "step", live: true, label: "Editing files" },
    ]);
  });

  it("does not call an unfinished step live once the session is idle", () => {
    expect(progressRows(timeline(false)).at(-1)).toMatchObject({ kind: "step", live: false });
  });
});
