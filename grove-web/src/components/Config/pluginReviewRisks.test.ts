import { describe, expect, it } from "vitest";
import type { PluginReview } from "../../api/plugins";
import { reviewRisks } from "./pluginReviewRisks";

const base: PluginReview = {
  digest: "d",
  permissions: [],
  full_trust: false,
  network: false,
  processes: [],
  agent: { skills: false, mcp: false, prompt_middleware: false, chat_write: false },
  data: [],
  connect_provider: false,
};

describe("reviewRisks", () => {
  it("reports nothing for a UI-only plugin", () => {
    expect(reviewRisks(base)).toEqual([]);
  });

  it("orders risks from full trust down to data access", () => {
    const risks = reviewRisks({
      ...base,
      full_trust: true,
      network: true,
      agent: { ...base.agent, skills: true, chat_write: true },
      data: ["project:read"],
      connect_provider: true,
    });
    expect(risks.map((risk) => risk.id)).toEqual(["full-trust", "agent", "network", "data", "connect"]);
    expect(risks[2].details).toContain("Grove cannot limit this, and it includes Grove's own local API.");
    expect(risks[1].details).toContain("Adds skills to every agent");
    expect(risks[1].details).toContain("Can send prompts to agents on your behalf");
    expect(risks[3].details).toEqual(["Read the current task's files"]);
  });

  it("names the Agents a quota middleware answers for", () => {
    const scoped = reviewRisks({ ...base, quota_middleware: { agents: ["traecli"] } });
    expect(scoped.map((risk) => risk.id)).toEqual(["quota"]);
    expect(scoped[0].details[0]).toBe("Shown for: traecli");
    const all = reviewRisks({ ...base, quota_middleware: { agents: null } });
    expect(all[0].details[0]).toBe("Shown for every Agent");
  });

  it("names the Agents a model middleware shapes the list for", () => {
    const scoped = reviewRisks({ ...base, model_middleware: { agents: ["traecli", "traex"] } });
    expect(scoped.map((risk) => risk.id)).toEqual(["models"]);
    expect(scoped[0].details[0]).toBe("For: traecli, traex");
    expect(reviewRisks({ ...base, model_middleware: { agents: null } })[0].details[0]).toBe("For every Agent");
  });

  it("warns that an agent environment can route model traffic", () => {
    const risks = reviewRisks({
      ...base,
      agent_env: { agents: ["claude-acp"], keys: ["ANTHROPIC_BASE_URL"] },
    });
    expect(risks.map((risk) => risk.id)).toEqual(["agentEnv"]);
    expect(risks[0].tone).toBe("danger");
    expect(risks[0].details[0]).toBe("Sets ANTHROPIC_BASE_URL when claude-acp starts.");
    const all = reviewRisks({ ...base, agent_env: { agents: null, keys: ["A", "B"] } });
    expect(all[0].details[0]).toBe("Sets A, B when any Agent starts.");
  });

  it("lists background behavior and unenforced ports", () => {
    const risks = reviewRisks({
      ...base,
      network: true,
      service: true,
      activation: { on_startup: true, schedules: ["0 9 * * *"], unknown: [] },
      listeners: [{ id: "webhook", port: 8787 }],
    });
    expect(risks.find((risk) => risk.id === "network")?.details).toContain("Says it opens port 8787 (not enforced)");
    expect(risks.find((risk) => risk.id === "background")?.details).toEqual([
      "Stays running while Grove is open",
      "Runs on a schedule: 0 9 * * *",
    ]);
  });

  it("calls out reach beyond the current task", () => {
    const risks = reviewRisks({
      ...base,
      agent: { ...base.agent, sessions_write: true, buddies_write: true },
      data: ["sessions:read", "view:list"],
    });
    expect(risks[0].details).toContain("Can send prompts to any Session");
    expect(risks[1].details).toEqual(["Read every Session's conversation", "See what you are viewing, on every device"]);
  });
});
