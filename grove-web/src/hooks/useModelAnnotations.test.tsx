import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { annotateAgentModels } from "../api/agentModels";
import { useModelAnnotations } from "./useModelAnnotations";
vi.mock("../api/agentModels", () => ({ annotateAgentModels: vi.fn() }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const options = [{ value: "seed", label: "Seed" }];

it("asks once the session is ready, then on the plugin's cadence only while the picker shows", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.mocked(annotateAgentModels).mockResolvedValue({ plugin_id: "p", models: { seed: { name: "Seed Pro" } }, ttl_seconds: 5 });
  let result!: ReturnType<typeof useModelAnnotations>;
  function Harness({ ready }: { ready: boolean }) { result = useModelAnnotations("traecli", "seed", options, ready); return null; }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness ready={false} />));
  expect(annotateAgentModels).not.toHaveBeenCalled();

  await act(async () => root.render(<Harness ready />));
  expect(annotateAgentModels).toHaveBeenCalledTimes(1);
  expect(annotateAgentModels).toHaveBeenLastCalledWith("traecli", "seed", [{ id: "seed", name: "Seed" }]);
  expect(result.annotations?.models.seed.name).toBe("Seed Pro");

  // Closed picker: no polling.
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(annotateAgentModels).toHaveBeenCalledTimes(1);

  // Open: asks right away, then every ttl_seconds.
  await act(async () => result.setShown(true));
  expect(annotateAgentModels).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(annotateAgentModels).toHaveBeenCalledTimes(3);
  await act(async () => result.setShown(false));
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(annotateAgentModels).toHaveBeenCalledTimes(3);
  act(() => root.unmount());
});
