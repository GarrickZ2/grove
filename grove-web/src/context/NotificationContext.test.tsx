import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InboxMachine } from "../api/inbox";

const mocks = vi.hoisted(() => ({
  away: false,
  getInbox: vi.fn(),
  removeFromInbox: vi.fn(async () => undefined),
  render: vi.fn(),
  showBanner: vi.fn(),
  radio: {} as { onEvent?: (event: unknown) => void; onConnected?: () => void },
  home: {} as { onEvent?: (event: unknown) => void; onConnected?: () => void },
}));
vi.mock("../api/client", () => ({ getApiBaseUrl: () => "/b", getHomeApiBase: () => "", getMachineApiBase: () => (mocks.away ? "/b" : null) }));
vi.mock("../api/inbox", () => ({ getInbox: mocks.getInbox, removeFromInbox: mocks.removeFromInbox }));
vi.mock("../api/machines", () => ({ getMachines: async () => ({ current: "b", this: { id: "a" }, machines: [{ id: "b", name: "Dev box" }] }) }));
vi.mock("../api/homeEvents", () => ({ listenAtHome: (onEvent: () => void, onConnected: () => void) => { mocks.home = { onEvent, onConnected }; return () => undefined; } }));
vi.mock("../hooks/useRadioEvents", () => ({ useRadioEvents: (callbacks: typeof mocks.radio) => { mocks.radio = callbacks; } }));
vi.mock("../notifications/desktopNotifier", () => ({ renderHookNotification: mocks.render }));
vi.mock("./BannerContext", () => ({ useBanner: () => ({ showBanner: mocks.showBanner }) }));

import { NotificationProvider, useNotifications } from "./NotificationContext";

const hook = (task: string) => ({ project_id: "p", project_name: "grove", task_id: task, task_name: task, chat_id: "c", level: "notice", timestamp: "2026-12-29T01:00:00Z", message: null, kind: "turn_complete" });
const machine = (id: string, tasks: string[], live = true): InboxMachine => ({ id, name: id, icon: "laptop", status: "online", live, error: null, hooks: tasks.map(hook) });
let lists: InboxMachine[];
let seen: ReturnType<typeof useNotifications>;
function Probe({ onSeen }: { onSeen: (value: typeof seen) => void }) {
  const value = useNotifications();
  useEffect(() => onSeen(value), [onSeen, value]);
  return null;
}
let root: Root;
const keep = (value: typeof seen) => { seen = value; };
const show = () => {
  root = createRoot(document.createElement("div"));
  act(() => root.render(<NotificationProvider><Probe onSeen={keep} /></NotificationProvider>));
};
const waitFor = (check: () => void) => act(async () => { await vi.waitFor(check); });
afterEach(() => act(() => root.unmount()));
const tasks = () => seen.inbox.map((item) => `${item.machineId}:${item.task_id}`).sort();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  mocks.away = false;
  lists = [machine("a", ["one"]), machine("b", ["two"])];
  mocks.getInbox.mockImplementation(async (id?: string) => ({ this: "a", machines: lists.filter((m) => !id || m.id === id) }));
});

it("holds every machine's, and reads only the one something happened on", async () => {
  show();
  await act(async () => mocks.radio.onConnected?.());
  await waitFor(() => expect(tasks()).toEqual(["a:one", "b:two"]));
  expect(seen.unreadCount).toBe(2);
  // Pages about this machine's Projects get only its own.
  expect(seen.notifications.map((item) => item.task_id)).toEqual(["one"]);

  lists[1] = machine("b", ["two", "three"]);
  const event = { type: "machine_hook_added", machine_id: "b", machine_name: "Dev box", project_id: "p", task_id: "three" };
  await act(async () => mocks.radio.onEvent?.(event));
  expect(mocks.getInbox).toHaveBeenLastCalledWith("b");
  await waitFor(() => expect(tasks()).toEqual(["a:one", "b:three", "b:two"]));
  expect(mocks.render).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "hook_added", machine_id: "b", machine_name: "Dev box" }), "");
});

it("removes notifications on the machine they are on, at once here", async () => {
  show();
  await act(async () => mocks.radio.onConnected?.());
  await waitFor(() => expect(seen.inbox).toHaveLength(2));
  const theirs = seen.inbox.find((item) => item.machineId === "b")!;
  // Refused: as it was, and said so.
  mocks.removeFromInbox.mockRejectedValueOnce(new Error("That machine is offline"));
  await act(async () => seen.removeNotifications([theirs]));
  await waitFor(() => expect(seen.inbox).toHaveLength(2));
  expect(mocks.showBanner).toHaveBeenCalledWith("b: That machine is offline", "error");

  lists[1] = machine("b", []);
  await act(async () => seen.removeNotifications([theirs]));
  expect(mocks.removeFromInbox).toHaveBeenLastCalledWith("b", [theirs]);
  expect(seen.unreadCount).toBe(1);
});

it("hears each notification once while the window shows another machine", async () => {
  mocks.away = true;
  show();
  await act(async () => mocks.home.onConnected?.());
  await waitFor(() => expect(seen.shownMachine).toBe("b"));
  expect(seen.notifications.map((item) => item.task_id)).toEqual(["two"]);
  // Its own connection says it too; the window's server already did.
  await act(async () => mocks.radio.onEvent?.({ type: "hook_added", project_id: "p", task_id: "two" }));
  await act(async () => mocks.home.onEvent?.({ type: "machine_hook_added", machine_id: "b", machine_name: "Dev box", project_id: "p", task_id: "two" }));
  expect(mocks.render).toHaveBeenCalledTimes(1);
  await act(async () => mocks.home.onEvent?.({ type: "hook_added", project_id: "p", task_id: "one" }));
  expect(mocks.render).toHaveBeenLastCalledWith(expect.objectContaining({ task_id: "one" }), "");
});

it("still hears an older machine while showing it", async () => {
  mocks.away = true;
  lists[1] = machine("b", ["two"], false);
  show();
  await act(async () => mocks.home.onConnected?.());
  await waitFor(() => expect(seen.inbox).toHaveLength(2));
  await waitFor(() => expect(seen.shownMachine).toBe("b"));
  await act(async () => mocks.radio.onEvent?.({ type: "hook_added", project_id: "p", task_id: "two" }));
  expect(mocks.render).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ machine_id: "b", machine_name: "Dev box" }), "/b");
});
