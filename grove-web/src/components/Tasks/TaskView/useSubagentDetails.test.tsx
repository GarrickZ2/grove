import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSubagentHistory } from "../../../api/tasks";
import type { ServerEvent } from "./TaskChat";
import { useSubagentDetails } from "./useSubagentDetails";

vi.mock("../../../api/tasks", () => ({ getSubagentHistory: vi.fn() }));

type Loaded = Awaited<ReturnType<typeof getSubagentHistory>>;
const work = (text: string, seq?: number): ServerEvent => ({ type: "subagent_event", session_id: "a", seq, event: { type: "message_chunk", text } });
const send = vi.fn();
const ws = { readyState: 1, send } as unknown as WebSocket;
const onLoaded = vi.fn();
let root: Root;
let details: ReturnType<typeof useSubagentDetails>;
let finish: (value: Loaded) => void;
let fail: (error: Error) => void;

function View({ sessionId, live = true, polls = false }: { sessionId?: string; live?: boolean; polls?: boolean }) {
  // eslint-disable-next-line react-hooks/globals
  details = useSubagentDetails({ projectId: "p", taskId: "t", chatId: "c", sessionId, live, polls, version: 0, includeMedia: true, includeToolDetails: true, socket: () => ws, onLoaded });
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  send.mockClear();
  onLoaded.mockClear();
  vi.mocked(getSubagentHistory).mockReset().mockImplementation(() => new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("loads nothing until a Subagent is opened", () => {
  act(() => root.render(<View />));
  expect(getSubagentHistory).not.toHaveBeenCalled();
  expect(details.status).toBeUndefined();
});

it("joins the stored work with what arrives while it loads, each event once", async () => {
  act(() => root.render(<View sessionId="a" />));
  expect(JSON.parse(send.mock.calls[0][0])).toEqual({ type: "watch_subagent", session_id: "a" });
  expect(getSubagentHistory).not.toHaveBeenCalled();
  act(() => { details.receive({ type: "subagent_watching", session_id: "a" }); });
  expect(details.receive(work("two", 2))).toBe(true);
  expect(details.receive(work("three", 3))).toBe(true);
  await act(async () => finish({ events: [work("one"), work("two")], total: 2 }));
  expect(onLoaded).toHaveBeenCalledWith("a", [work("one"), work("two"), work("three", 3)], true);
  expect(details.status).toBe("ready");
  expect(details.receive(work("two", 2))).toBe(true);
  expect(details.receive(work("four", 4))).toBe(false);
  act(() => root.render(<View />));
  expect(JSON.parse(send.mock.lastCall![0])).toEqual({ type: "unwatch_subagent", session_id: "a" });
});

it("lets a permission request through while loading", () => {
  act(() => root.render(<View sessionId="a" />));
  expect(details.receive({ type: "subagent_event", session_id: "a", event: { type: "permission_request", id: "p" } })).toBe(false);
});

it("loads without an acknowledgement, and says when it cannot", async () => {
  act(() => root.render(<View sessionId="a" />));
  act(() => { vi.advanceTimersByTime(3000); });
  expect(getSubagentHistory).toHaveBeenCalledOnce();
  await act(async () => fail(new Error("offline")));
  expect(details.status).toBe("failed");
});

it("asks again regularly for a session another Grove runs", async () => {
  act(() => root.render(<View sessionId="a" live={false} polls />));
  await act(async () => finish({ events: [], total: 0 }));
  await act(async () => { vi.advanceTimersByTime(5000); });
  expect(getSubagentHistory).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
});
