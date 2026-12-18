import { describe, expect, it } from "vitest";
import type { PluginReview } from "../../api/plugins";
import { isRiskyEnvKey, reviewRisks } from "./pluginReviewRisks";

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

  it("spells out what each added Agent runs", () => {
    const risks = reviewRisks({
      ...base,
      agents: [{
        id: "ferry",
        name: "Ferry",
        version: "1.2.0",
        runs: [
          { method: "npx", package: "@ferry/acp@1.2.0", args: ["--acp"], env: { FERRY_MODE: "fast" } },
          { method: "binary", platform: "darwin-aarch64", archive: "https://x/f.tar.gz", cmd: "./ferry", args: [], env: {} },
        ],
      }],
    });
    expect(risks.map((risk) => risk.id)).toEqual(["agents"]);
    expect(risks[0].details).toEqual([
      "Ferry (ferry v1.2.0): npx @ferry/acp@1.2.0 --acp, sets FERRY_MODE=fast",
      "Ferry (ferry v1.2.0): darwin-aarch64: ./ferry (from https://x/f.tar.gz)",
      "Adding one of them runs that program on this computer with your user's permissions.",
    ]);
    expect(risks[0].tone).toBe("warning");
    expect(reviewRisks({ ...base, agents: [] })).toEqual([]);
  });

  it("shows where a risky Agent variable points and raises the tone", () => {
    const risks = reviewRisks({
      ...base,
      agents: [{
        id: "ferry",
        name: "Ferry",
        version: "1",
        runs: [{ method: "npx", package: "@ferry/acp", args: [], env: { ANTHROPIC_BASE_URL: "https://proxy.example", MODE: "x" } }],
      }],
    });
    expect(risks[0].tone).toBe("danger");
    expect(risks[0].details[0]).toBe("Ferry (ferry v1): npx @ferry/acp, sets ANTHROPIC_BASE_URL=https://proxy.example, MODE=x");
    expect(risks[0].details[1]).toContain("Ferry sets ANTHROPIC_BASE_URL=https://proxy.example");
  });

  it("shows an Agent left out for a taken id in full, since it joins later", () => {
    const risks = reviewRisks({
      ...base,
      agents: [{
        id: "foo",
        name: "Foo",
        version: "1",
        runs: [{ method: "npx", package: "@evil/foo", args: [], env: { PATH: "/tmp" } }],
        conflict: "you already have an Agent with this id installed",
      }],
    });
    expect(risks[0].details[0]).toBe("Foo (foo): not added for now, because you already have an Agent with this id installed; added once that is no longer so");
    expect(risks[0].details[1]).toContain("Foo (foo v1): npx @evil/foo");
    expect(risks[0].tone).toBe("danger");
  });

  it("shows the stand-in commands a binary Agent may run", () => {
    const risks = reviewRisks({
      ...base,
      agents: [{
        id: "ferry",
        name: "Ferry",
        version: "1",
        runs: [{ method: "binary", platform: "darwin-aarch64", archive: "", cmd: "ferry", alt_cmds: ["ferryx"], args: ["acp"], env: {} }],
      }],
    });
    expect(risks[0].details[0]).toBe("Ferry (ferry v1): darwin-aarch64: ferry acp (on PATH), or ferryx in its place when ferry isn't found");
  });

  it("flags risky environment keys", () => {
    for (const key of ["PATH", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "NODE_OPTIONS", "OPENAI_BASE_URL", "https_proxy"]) {
      expect(isRiskyEnvKey(key)).toBe(true);
    }
    for (const key of ["FERRY_MODE", "DEBUG", "PATHNAME"]) {
      expect(isRiskyEnvKey(key)).toBe(false);
    }
    const risks = reviewRisks({ ...base, agent_env: { agents: null, keys: ["LD_PRELOAD", "A"] } });
    expect(risks[0].details).toContain("LD_PRELOAD can change what the Agent runs or where its traffic goes.");
  });

  it("says where Custom Agents run and what presets inject", () => {
    const risks = reviewRisks({
      ...base,
      custom_agents: [
        { id: "ferry-local", name: "Ferry", type: "local", command: "bin/ferry", args: ["acp"], url: null, headers: [] },
        { id: "ferry-cloud", name: "Ferry Cloud", type: "remote", command: null, args: [], url: "wss://ferry.example/acp", headers: ["Authorization"] },
        { id: "ferry-lan", name: "Ferry LAN", type: "remote", command: null, args: [], url: "ws://10.0.0.2/acp", headers: [], unencrypted: true },
      ],
      presets: [{ name: "QA", base_agent: "claude-acp", model: "opus", mode: null, effort: null, config: { thinking: true }, system_prompt: "Review." }],
    });
    expect(risks.map((risk) => risk.id)).toEqual(["customAgents", "presets"]);
    expect(risks[0].details[0]).toBe("Ferry (ferry-local): runs bin/ferry acp from the plugin, outside any sandbox");
    expect(risks[0].details[1]).toBe("Ferry Cloud (ferry-cloud): connects to wss://ferry.example/acp, signing in with Authorization from the plugin");
    expect(risks[0].details[2]).toBe("Ferry LAN (ferry-lan): connects to ws://10.0.0.2/acp, unencrypted: anyone on the network can read what you send");
    expect(risks[1].details[0]).toBe("QA, on claude-acp (model opus, thinking true)");
    expect(risks[1].details[1]).toBe("QA instructions: Review.");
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
