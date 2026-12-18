import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { getAgentUsage } from "../../api/agentUsage";
import type { Buddy } from "../../api/buddies";
import { buddyModel } from "./buddyAgentSelection";
import { BuddyUsageRing } from "./BuddyUsageRing";
vi.mock("../../api/agentUsage", () => ({ getAgentUsage: vi.fn() }));
vi.mock("../../hooks", () => ({ useIsMobile: () => ({ isMobile: false, isTablet: false }) }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

type Target = Pick<Buddy, "agent" | "model" | "agent_config">;

it("reads the Buddy's model from its own field or its Agent's model setting", () => {
  expect(buddyModel({ model: "sonnet", agent_config: { source: "default" } } as unknown as Target)).toBe("sonnet");
  expect(buddyModel({ model: null, agent_config: { source: "config_options", values: { model: "Ferry-pro", mode: "auto" } } } as unknown as Target)).toBe("Ferry-pro");
  expect(buddyModel({ model: null, agent_config: { source: "default" } } as unknown as Target)).toBeUndefined();
});

it("asks with the model the session reports, only once it is ready and in sight", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(getAgentUsage).mockImplementation(async (agent) => ({ agent, plan: "Pro", percentage_remaining: 40, windows: [], outdated: false, fetched_at: null, source: "live" }));
  const buddy = { agent: "claude-acp", model: null, agent_config: { source: "config_options", values: { model: "Ferry-pro" } } } as Target;
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<BuddyUsageRing buddy={buddy} ready busy={false} open={false} />));
  expect(getAgentUsage).not.toHaveBeenCalled();
  // Connecting: nothing yet, so the plugin is never asked without a model.
  await act(async () => root.render(<BuddyUsageRing buddy={buddy} ready={false} busy={false} open />));
  expect(getAgentUsage).not.toHaveBeenCalled();
  await act(async () => root.render(<BuddyUsageRing buddy={buddy} ready busy={false} open />));
  expect(getAgentUsage).toHaveBeenLastCalledWith("claude-acp", false, "Ferry-pro");
  // The session's own report wins over the Buddy's saved setting.
  await act(async () => root.render(<BuddyUsageRing buddy={buddy} sessionModel="sonnet" ready busy={false} open />));
  expect(getAgentUsage).toHaveBeenLastCalledWith("claude-acp", false, "sonnet");
  expect(host.querySelector(".oc-ring")).not.toBeNull();
  act(() => root.unmount());
});

it("keeps the model the session reports, from session_ready, a config update or a model change", async () => {
  const { reduceBuddyEvent, emptyBuddyTimeline } = await import("./timeline/buddyTimelineState");
  let state = reduceBuddyEvent(emptyBuddyTimeline(), { type: "session_ready", current_model_id: "default" });
  expect(state.model).toBe("default");
  state = reduceBuddyEvent(state, { type: "config_options_update", config_options: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "opus", options: [] }] });
  expect(state.model).toBe("opus");
  state = reduceBuddyEvent(state, { type: "model_changed", model_id: "haiku" });
  expect(state.model).toBe("haiku");
  state = reduceBuddyEvent(emptyBuddyTimeline(), { type: "session_snapshot", current_model_id: "sonnet" });
  expect(state.model).toBe("sonnet");
});

it("keeps the session's context fill and whether it offers /compact", async () => {
  const { reduceBuddyEvent, emptyBuddyTimeline } = await import("./timeline/buddyTimelineState");
  let state = reduceBuddyEvent(emptyBuddyTimeline(), { type: "session_snapshot", current_model_id: "sonnet", current_usage: { used: 50000, size: 200000 }, available_commands: [{ name: "compact" }] });
  expect(state.context).toEqual({ used: 50000, size: 200000, cost: null });
  expect(state.canCompact).toBe(true);
  state = reduceBuddyEvent(state, { type: "usage_update", used: 150000, size: 200000, cost: { amount: 1.5, currency: "USD" } });
  expect(state.context).toEqual({ used: 150000, size: 200000, cost: { amount: 1.5, currency: "USD" } });
  state = reduceBuddyEvent(state, { type: "available_commands", commands: [{ name: "review" }] });
  expect(state.canCompact).toBe(false);
});

it("shows the context fill in the ring, with Compact when the Agent offers it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(getAgentUsage).mockResolvedValue(null);
  const compact = vi.fn();
  const buddy = { agent: "claude-acp", model: "sonnet", agent_config: { source: "default" } } as unknown as Target;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<BuddyUsageRing buddy={buddy} context={{ used: 150000, size: 200000, cost: null }} onCompact={compact} ready busy={false} open />));
  const ring = host.querySelector<HTMLElement>(".oc-ring")!;
  expect(ring).not.toBeNull();
  expect(ring.getAttribute("aria-label") ?? ring.textContent ?? "").toMatch(/75%/);
  await act(async () => ring.click());
  const button = [...document.querySelectorAll("button")].find((element) => /compact/i.test(element.textContent ?? ""));
  expect(button).toBeDefined();
  await act(async () => button!.click());
  expect(compact).toHaveBeenCalled();
  act(() => root.unmount());
  host.remove();
});
