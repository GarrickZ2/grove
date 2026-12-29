import { beforeEach, expect, it, vi } from "vitest";

const invokeQuiet = vi.hoisted(() => vi.fn(async () => null));
const owners = vi.hoisted(() => ({ home: "backend" }));
vi.mock("../utils/tauriShell", () => ({ isTauriShell: true, isRemoteMode: async () => false, invokeQuiet }));
vi.mock("../api/config", () => ({
  getConfig: async () => ({
    notifications: { notification_enabled: true, notification_show_done: true, notification_show_permission: true },
    hooks: { response_sound_enabled: false, permission_sound_enabled: false },
  }),
}));
vi.mock("../api/client", () => ({
  getHomeApiBase: () => "",
  apiAt: (base: string) => ({ get: async () => ({ version: "test", notification_owner: base === "" ? owners.home : base.includes("headless") ? "client" : "backend" }) }),
}));

const event = { type: "hook_added", project_id: "p", task_id: "t", kind: "turn_complete" } as const;

beforeEach(() => { invokeQuiet.mockClear(); vi.resetModules(); owners.home = "backend"; });

async function notify(...args: Parameters<typeof import("./desktopNotifier").renderHookNotification>) {
  const { renderHookNotification } = await import("./desktopNotifier");
  renderHookNotification(...args);
  await new Promise((resolve) => setTimeout(resolve, 5));
}

it("leaves every machine's notifications to the window's own server where that shows them", async () => {
  await notify(event);
  await notify({ ...event, machine_id: "m", machine_name: "Dev box" });
  expect(invokeQuiet).not.toHaveBeenCalled();
});

it("shows them here where its own server has no screen, and says which machine to answer", async () => {
  owners.home = "client";
  await notify({
    ...event, kind: "permission_required", machine_id: "m", machine_name: "Dev box", project_name: "grove", label: "Permission Required",
    permission: { description: "ls", options: [{ option_id: "yes", name: "Yes", kind: "allow_once" }] },
  });
  expect(invokeQuiet).toHaveBeenCalledExactlyOnceWith("notify_banner", expect.objectContaining({
    title: "Dev box · grove - Permission Required", machineId: "m", approveOpt: "yes",
  }));
  invokeQuiet.mockClear();
  await notify(event);
  expect(invokeQuiet).toHaveBeenCalledExactlyOnceWith("notify_banner", expect.objectContaining({ machineId: null }));
});

it("asks an older machine it hears directly who shows that machine's", async () => {
  await notify({ ...event, machine_id: "m" }, "http://localhost:4567/headless");
  expect(invokeQuiet).toHaveBeenCalledTimes(1);
  await notify({ ...event, machine_id: "n" }, "http://localhost:4568");
  expect(invokeQuiet).toHaveBeenCalledTimes(1);
});
