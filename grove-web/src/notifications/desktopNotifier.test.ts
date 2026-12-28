import { afterEach, beforeEach, expect, it, vi } from "vitest";

const invokeQuiet = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../utils/tauriShell", () => ({ isTauriShell: true, isRemoteMode: async () => false, invokeQuiet }));
vi.mock("../api/config", () => ({
  getConfig: async () => ({
    notifications: { notification_enabled: true, notification_show_done: true },
    hooks: { response_sound_enabled: false },
  }),
}));
vi.mock("../api/version", async () => {
  const { getMachineApiBase } = await import("../api/client");
  return { getVersion: async () => ({ version: "test", notification_owner: getMachineApiBase() ? "client" : "backend" }) };
});

import { setMachineApiBase } from "../api/client";
import { renderHookNotification } from "./desktopNotifier";

const notify = async () => {
  renderHookNotification({ type: "hook_added", project_id: "p", task_id: "t", kind: "turn_complete" } as Parameters<typeof renderHookNotification>[0]);
  await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => invokeQuiet.mockClear());
afterEach(() => setMachineApiBase(null));

it("asks each machine who shows notifications, also after coming back home", async () => {
  // Headless machine: this window shows them.
  setMachineApiBase("http://localhost:4567");
  await notify();
  expect(invokeQuiet).toHaveBeenCalledTimes(1);

  // Home shows its own; this window must not show them a second time.
  setMachineApiBase(null);
  await notify();
  expect(invokeQuiet).toHaveBeenCalledTimes(1);

  setMachineApiBase("http://localhost:4567");
  await notify();
  expect(invokeQuiet).toHaveBeenCalledTimes(2);
});
