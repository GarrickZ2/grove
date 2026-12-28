// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setMachineApiBase } from "../api/client";
import { useRadioEvents } from "./useRadioEvents";

/** Like a browser's: `close()` reports back later, not on the spot. */
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 1;
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  send() {}
  close() {
    this.closed = true;
    setTimeout(() => this.onclose?.(), 10);
  }
}

const live = () => FakeSocket.all.filter((socket) => !socket.closed);
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

function Probe({ onHookAdded }: { onHookAdded: () => void }) {
  useRadioEvents({ onHookAdded });
  return null;
}

let root: Root;
const show = (key: string, onHookAdded: () => void) => act(async () => root.render(<Probe key={key} onHookAdded={onHookAdded} />));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  vi.useFakeTimers();
  FakeSocket.all = [];
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterEach(async () => {
  await act(async () => root.unmount());
  await vi.advanceTimersByTimeAsync(60_000);
  setMachineApiBase(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps one socket and delivers a hook once after switching machines", async () => {
  const onHookAdded = vi.fn();
  await show("home", onHookAdded);
  await settle();

  for (const base of ["http://localhost:4567", null, "http://localhost:4567", null]) {
    setMachineApiBase(base);
    // App keys everything by machine, so a switch remounts the subscribers.
    await show(base ?? "home", onHookAdded);
    await settle();
  }

  expect(live()).toHaveLength(1);
  expect(live()[0].url).not.toContain("4567");
  for (const socket of live()) {
    socket.onmessage?.({ data: JSON.stringify({ type: "hook_added", project_id: "p", task_id: "t" }) });
  }
  expect(onHookAdded).toHaveBeenCalledTimes(1);
});

it("reconnects after the server drops the socket", async () => {
  await show("home", () => {});
  await settle();
  const first = FakeSocket.all[0];
  first.closed = true;
  first.onclose?.();
  await settle();
  expect(FakeSocket.all).toHaveLength(2);
  expect(live()).toHaveLength(1);
});
