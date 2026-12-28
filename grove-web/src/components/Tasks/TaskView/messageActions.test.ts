import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./TaskChat";
import { forkTarget, reduceForkPoint, reduceSessionRewound, REWIND_UNPLACED_NOTICE, showMessageActions } from "./messageActions";

const user = (content: string): ChatMessage => ({ type: "user", content });
const assistant = (content: string): ChatMessage => ({ type: "assistant", content, complete: true });
const thinking: ChatMessage = { type: "thinking", content: "working", collapsed: false, complete: false };

describe("assistant message actions", () => {
  it("hides actions on an intermediate message while the current turn is busy", () => {
    expect(showMessageActions([user("question"), assistant("progress"), thinking], 1, true)).toBe(false);
  });
  it("shows actions on the final message once the turn ends", () => {
    const messages = [user("question"), assistant("progress"), assistant("answer")];
    expect(showMessageActions(messages, 1, false)).toBe(false);
    expect(showMessageActions(messages, 2, false)).toBe(true);
  });
  it("keeps actions on previous finished turns while a later turn is busy", () => {
    const messages = [user("first"), assistant("answer"), user("second"), assistant("progress"), thinking];
    expect(showMessageActions(messages, 1, true)).toBe(true);
    expect(showMessageActions(messages, 3, true)).toBe(false);
  });
});

describe("fork from a reply", () => {
  const point = (cursor_id: string, available = true) => ({ type: "fork_point", cursor_id, available });
  it("forks the whole session at the last reply and at a cursor before that", () => {
    let messages = [user("one"), assistant("first"), user("two")];
    messages = reduceForkPoint(messages, point("c2"));
    messages = [...messages, assistant("second"), user("three"), assistant("third")];
    expect(forkTarget(messages, 1)).toBe("c2");
    expect(forkTarget(messages, 3)).toBeUndefined();
    expect(forkTarget(messages, 5)).toBeNull();
    expect(forkTarget(messages, 0)).toBeUndefined();
  });
  it("forks at the end of a reply when the next message has no cursor", () => {
    let messages = reduceForkPoint([user("one"), assistant("first")], { ...point("e1"), end: true });
    expect(forkTarget(messages, 1)).toBeNull();
    messages = [...messages, user("two"), assistant("second")];
    expect(forkTarget(messages, 1)).toBe("e1");
    expect(forkTarget(reduceForkPoint(messages, point("e1", false)), 1)).toBeUndefined();
    // A cursor right before the next message is the closer one.
    const next = reduceForkPoint(messages, point("c2"));
    expect(forkTarget(next, 1)).toBe("c2");
  });
  it("places no end where the turn has no reply", () => {
    const messages = [user("one"), assistant("first"), user("two")];
    expect(reduceForkPoint(messages, { ...point("e2"), end: true })).toBe(messages);
  });
  it("stops offering a withdrawn cursor", () => {
    const messages = reduceForkPoint([user("one"), assistant("first"), user("two")], point("c2"));
    expect(forkTarget(reduceForkPoint(messages, point("c2", false)), 1)).toBeUndefined();
  });
});

describe("rewind to a user message", () => {
  const point = (cursor_id: string, available: boolean, rewind: boolean) => ({ type: "fork_point", cursor_id, available, rewind });
  it("marks the latest user message, and updates it where it is", () => {
    let messages = reduceForkPoint([user("one"), assistant("first"), user("two")], point("c2", false, true));
    expect(messages[2]).toMatchObject({ rewindCursor: "c2", forkCursor: undefined });
    messages = [...messages, assistant("second"), user("three")];
    messages = reduceForkPoint(messages, point("c2", true, true));
    expect(messages[2]).toMatchObject({ rewindCursor: "c2", forkCursor: "c2" });
    expect(messages[4]).not.toHaveProperty("rewindCursor");
    messages = reduceForkPoint(messages, point("c2", false, false));
    expect(messages[2]).toMatchObject({ rewindCursor: undefined, forkCursor: undefined });
  });
  it("ignores a cursor that offers nothing and was never placed", () => {
    const messages = [user("one")];
    expect(reduceForkPoint(messages, point("c", false, false))).toBe(messages);
  });
  it("removes the user message and all after it", () => {
    const messages = reduceForkPoint([user("one"), assistant("first"), user("two")], point("c2", false, true));
    expect(reduceSessionRewound([...messages, assistant("second")], { type: "session_rewound", cursor_id: "c2" })).toEqual(messages.slice(0, 2));
  });
  it("cuts where a cursor was first placed, even once withdrawn, as the server does", () => {
    let messages = reduceForkPoint([user("one"), assistant("first"), user("two")], point("c2", false, true));
    messages = reduceForkPoint(messages, point("c2", false, false));
    messages = [...messages, assistant("second"), user("three")];
    expect(reduceSessionRewound(messages, { type: "session_rewound", cursor_id: "c2", placed: true })).toEqual(messages.slice(0, 2));
  });
  it("cuts nothing when the server did not place the cursor", () => {
    const messages = reduceForkPoint([user("one"), assistant("first"), user("two")], point("c2", false, true));
    const rewound = reduceSessionRewound(messages, { type: "session_rewound", cursor_id: "c2", placed: false });
    expect(rewound.slice(0, 3)).toEqual(messages);
    expect(rewound.at(-1)).toEqual({ type: "system", content: REWIND_UNPLACED_NOTICE });
  });
  it("says so when the point is not in view", () => {
    const rewound = reduceSessionRewound([user("one")], { type: "session_rewound", cursor_id: "x" });
    expect(rewound.at(-1)).toEqual({ type: "system", content: REWIND_UNPLACED_NOTICE });
  });
});
