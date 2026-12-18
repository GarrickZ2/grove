import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { getAgentUsage, type AgentUsage } from "../api/agentUsage";
import { useAgentQuota } from "./useAgentQuota";
vi.mock("../api/agentUsage", () => ({ getAgentUsage: vi.fn() }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

const usage = (agent: string, plan: string): AgentUsage => ({
  agent, plan, percentage_remaining: 50, windows: [], outdated: false, fetched_at: null, source: "live",
});

it("forwards the session's model for every Agent, so a quota plugin can answer per model", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(getAgentUsage).mockImplementation(async (agent, _force, model) => usage(agent, `plan for ${model}`));
  let result!: ReturnType<typeof useAgentQuota>;
  function Harness({ model }: { model?: string }) { result = useAgentQuota("claude-acp", false, model); return null; }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness model="Ferry-pro" />));
  expect(getAgentUsage).toHaveBeenLastCalledWith("claude-acp", false, "Ferry-pro");
  expect(result.usage?.plan).toBe("plan for Ferry-pro");

  // Switching model asks again and never shows the previous model's numbers meanwhile.
  vi.mocked(getAgentUsage).mockImplementation(() => new Promise(() => {}));
  await act(async () => root.render(<Harness model="sonnet" />));
  expect(getAgentUsage).toHaveBeenLastCalledWith("claude-acp", false, "sonnet");
  expect(result.usage).toBeNull();
  act(() => root.unmount());
});
