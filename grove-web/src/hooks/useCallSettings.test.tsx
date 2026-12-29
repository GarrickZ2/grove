import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { CallSettings } from "../api/call";

const server = vi.hoisted(() => ({ saves: [] as Array<{ next: { agentId: string }; done: (ok: boolean) => void }> }));
vi.mock("../api/call", () => ({
  getCallSettings: async () => ({ enabled: true, providerId: "p", agentId: "a" }),
  saveCallSettings: (next: CallSettings) => new Promise((resolve, reject) => server.saves.push({ next, done: (ok) => (ok ? resolve(next) : reject(new Error("offline"))) })),
}));
import { callSettingsSaved, useCallSettings } from "./useCallSettings";

it("saves one after another and stays on the last choice", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let call!: ReturnType<typeof useCallSettings>;
  function Probe() { call = useCallSettings(); return null; }
  const root = createRoot(document.createElement("div"));
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
  await act(async () => root.render(<Probe />));
  await settle();
  const seen: string[] = [];
  let saved = false;
  await act(async () => { void call.save({ ...call.settings!, agentId: "b" }); void call.save({ ...call.settings!, agentId: "c" }); });
  void callSettingsSaved().then(() => { saved = true; });
  await settle();
  // The second waits for the first, whose answer doesn't bring "b" back.
  expect(server.saves.map((item) => item.next.agentId)).toEqual(["b"]);
  server.saves[0].done(false);
  await settle();
  seen.push(call.settings!.agentId);
  expect(server.saves.map((item) => item.next.agentId)).toEqual(["b", "c"]);
  expect(saved).toBe(false);
  server.saves[1].done(true);
  await settle();
  seen.push(call.settings!.agentId);
  expect(seen).toEqual(["c", "c"]);
  expect(saved).toBe(true);
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
