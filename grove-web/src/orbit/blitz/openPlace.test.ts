import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ base: "/dev" as string | null, switchHome: vi.fn(), switchMachine: vi.fn(async () => undefined) }));
vi.mock("../../api/client", async (original) => ({
  ...await original<typeof import("../../api/client")>(),
  getHomeApiBase: () => "", getApiBaseUrl: () => mocks.base ?? "", getMachineApiBase: () => mocks.base,
}));
vi.mock("../../api/machines", async (original) => ({
  ...await original<typeof import("../../api/machines")>(),
  getMachines: async () => ({ current: mocks.base ? "dev" : null, this: { id: "home", name: "MacBook" }, machines: [{ id: "dev", name: "Dev box", status: "online" }] }),
  openMachine: async () => "/dev",
}));
vi.mock("../../api/machineSwitch", () => ({ switchHome: mocks.switchHome, switchMachine: mocks.switchMachine, machineSwitchFailure: () => null }));

const place = (machineId: string | null) => ({ machineId, projectId: "p", taskId: "t", chatId: null });
beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); mocks.base = "/dev"; });

it("goes back to the window's own machine, by its id or none, before Blitz has read it", async () => {
  const { openPlace } = await import("./blitzStore");
  expect(await openPlace(place("home"))).toBe("opening");
  expect(await openPlace(place(null))).toBe("opening");
  expect(mocks.switchHome).toHaveBeenCalledTimes(2);
  expect(mocks.switchMachine).not.toHaveBeenCalled();
});

it("leaves what is on the machine shown to the caller, and says when a machine is gone", async () => {
  const { openPlace } = await import("./blitzStore");
  expect(await openPlace(place("dev"))).toBe("here");
  await expect(openPlace(place("other"))).rejects.toThrow("no longer paired");
  mocks.base = null;
  expect(await openPlace(place(null))).toBe("here");
});

it("connects to a paired machine", async () => {
  mocks.base = null;
  const { openPlace } = await import("./blitzStore");
  expect(await openPlace(place("dev"))).toBe("opening");
  expect(mocks.switchMachine).toHaveBeenCalledTimes(1);
});
