import { describe, expect, it } from "vitest";
import { appendCallLog, callLogFromEvent, callMarks, clock, requestSummary, type CallRecord } from "./callLogs";
import { callTitle, speechLevels } from "./callView";

describe("callLogFromEvent", () => {
  it("reads a call_log event into a timeline card", () => {
    const log = callLogFromEvent({
      type: "call_log",
      started_at: 1000,
      ended_at: 61000,
      lines: [{ role: "user", text: "看看改了什么", at: 2000 }, { role: "agent", text: "主要是通话功能。" }, { role: "system", text: "x" }, { role: "agent", text: " " }],
      requests: [{ text: "Fix it", at: 3000, status: "declined" }, { text: "", at: 1, status: "done" }, { text: "Odd", at: 4000, status: "?" }],
      conversation_id: "conv_1",
    });
    expect(log).toEqual({
      type: "call_log",
      id: "1000",
      startedAt: 1000,
      endedAt: 61000,
      // Logs kept before lines had times put them at the end.
      lines: [{ role: "user", text: "看看改了什么", at: 2000 }, { role: "agent", text: "主要是通话功能。", at: 61000 }],
      requests: [{ text: "Fix it", at: 3000, status: "declined" }, { text: "Odd", at: 4000, status: "done" }],
      conversationId: "conv_1",
    });
  });

  it("drops a call with nothing said", () => {
    expect(callLogFromEvent({ type: "call_log", started_at: 1, ended_at: 2, lines: [] })).toBeNull();
  });

  it("closes the streamed reply before the card", () => {
    const log = callLogFromEvent({ started_at: 1, ended_at: 2, lines: [{ role: "user", text: "hi" }] })!;
    const next = appendCallLog([{ type: "assistant", complete: false }], log);
    expect(next[0]).toEqual({ type: "assistant", complete: true });
    expect(next[1]).toBe(log);
  });
});

const call = (requests: CallRecord["requests"]): CallRecord => ({
  id: "100000", startedAt: 100_000, endedAt: 400_000, lines: [{ role: "user", text: "hello", at: 101_000 }], requests, conversationId: "",
});

describe("callMarks", () => {
  it("finds each request's message by its words and when it went out", () => {
    const messages = [
      { type: "user", content: "Run the tests", sentAt: 10_000 },
      { type: "assistant", content: "ok" },
      { type: "user", content: "Run the tests", sentAt: 160_500 },
      { type: "user", content: "Also signup", sentAt: 200_100 },
    ];
    const marks = callMarks(messages, [call([
      { text: "Run the tests", at: 160_000, status: "done" },
      { text: "Also signup", at: 200_000, status: "working" },
    ])]);
    // The earlier "Run the tests" wasn't from the call.
    expect([...marks.keys()]).toEqual([2, 3]);
    expect(marks.get(2)).toEqual({ callId: "100000", number: 1, offset: 60_000, first: true, startedAt: 100_000 });
    expect(marks.get(3)?.number).toBe(2);
  });
});

describe("call display", () => {
  it("counts requests the way the card says them", () => {
    const requests = [
      { text: "a", at: 1, status: "done" as const },
      { text: "b", at: 2, status: "done" as const },
      { text: "c", at: 3, status: "declined" as const },
      { text: "d", at: 4, status: "working" as const },
    ];
    expect(requestSummary(requests)).toBe("4 requests · 2 done · 1 cut off · 1 declined");
    expect(requestSummary(requests, true)).toBe("4 requests · 2 done · 1 working · 1 declined");
    expect(requestSummary([])).toBe("No requests");
  });

  it("names a call by its summary, else by what was asked first", () => {
    const c = call([{ text: "Fix the flaky login test", at: 1, status: "done" }]);
    expect(callTitle(c, null)).toBe("Fix the flaky login test");
    expect(callTitle(c, { processing: false, title: "Fixed the tests", summary: "", hasAudio: true })).toBe("Fixed the tests");
    expect(callTitle({ lines: [], requests: [] }, null)).toBe("Call");
  });

  it("draws talking where lines were said and quiet elsewhere", () => {
    const levels = speechLevels([{ role: "user", text: "x".repeat(40), at: 0 }], 0, 100_000, 10);
    expect(levels[0]).toBeGreaterThan(0);
    expect(levels.slice(1).every((l) => l === 0)).toBe(true);
  });

  it("reads clock times into the call", () => {
    expect(clock(221_000)).toBe("03:41");
    expect(clock(3_723_000)).toBe("1:02:03");
  });
});
