import { describe, expect, it } from "vitest";
import type { CustomAgentServer } from "../../api/config";
import type { CustomAgent } from "../../api/customAgent";
import type { InstallMethod, MarketplaceAgent, MarketplaceResponse } from "../../api/marketplace";
import { addWays, buildWall, makerOf, parseWhere, slugFor } from "./agentWallModel";

const agent = (id: string, over: Partial<MarketplaceAgent> = {}): MarketplaceAgent => ({
  id, name: id[0].toUpperCase() + id.slice(1), description: "", version: "2.0.0", repository: null, website: null, authors: [], license: null,
  icon_url: null, available_install_methods: ["npx"], install_state: "not-installed", installed: null, binary: null, ...over,
});
const installed = (method: InstallMethod, hidden = false, version = "2.0.0") => ({
  installations: [{ method, version, install_path: null, status: "installed" as const, failure_reason: null, installed_at: "" }],
  selected_install_method: method, args_override: [], env_override: {}, acp_protocol_version: 1 as const,
  auto_update: false, capability_snapshot: null, capability_updated_at: null, hidden,
});
const catalog = (agents: MarketplaceAgent[], npx = true): MarketplaceResponse => ({ agents, registry_fetched_at: null, registry_stale: false, curated: [], npx_available: npx, uvx_available: true });
const persona = (id: string, base: string, hidden = false): CustomAgent => ({ id, name: id, base_agent: base, agent_config: { source: "default" }, system_prompt: "", hidden, created_at: "", updated_at: "" });
const server = (id: string, over: Partial<CustomAgentServer> = {}): CustomAgentServer => ({ id, name: id, type: "remote", url: "wss://agent.acme.dev/acp", ...over });

describe("agent wall", () => {
  const data = catalog([
    agent("claude", { install_state: "grove-installed", installed: installed("npx") }),
    agent("openclaw", { install_state: "auto-detected", installed: installed("external") }),
    agent("copilot", { install_state: "grove-installed", installed: installed("npx", true) }),
    agent("gemini", { authors: ["Google <g@google.com>"], description: "Google's CLI" }),
  ]);

  it("puts the default first, keeps turned-off agents in place, and leaves the rest to Discover", () => {
    const { cards, discover } = buildWall(data, [], [server("acme")], "openclaw");
    expect(cards.map(card => card.id)).toEqual(["openclaw", "acme", "claude", "copilot"]);
    expect(cards.find(card => card.id === "copilot")?.hidden).toBe(true);
    expect(cards[0]).toMatchObject({ kind: "detected", isDefault: true, meta: { text: "Detected" } });
    expect(cards.find(card => card.id === "acme")).toMatchObject({ kind: "other", meta: { text: "agent.acme.dev" } });
    expect(discover.map(item => item.agent.id)).toEqual(["gemini"]);
  });

  it("hangs presets on their agent's card, and gives one with no card its own", () => {
    const { cards } = buildWall(data, [persona("reviewer", "claude"), persona("lonely", "gone")], [], "claude");
    expect(cards.find(card => card.id === "claude")?.presets.map(p => p.id)).toEqual(["reviewer"]);
    expect(cards.find(card => card.id === "lonely")).toMatchObject({ kind: "preset", iconId: "gone" });
  });

  it("keeps an agent that can't run here off the wall and says why in Discover", () => {
    const { cards, discover } = buildWall(catalog(data.agents, false), [], [], "");
    expect(cards.map(card => card.id)).toEqual(["openclaw"]);
    expect(discover.find(item => item.agent.id === "claude")?.blocked).toBe("Needs Node.js");
  });

  it("searches names and presets on the wall, and makers and descriptions in Discover", () => {
    expect(buildWall(data, [persona("Reviewer", "claude")], [], "", "review").cards.map(card => card.id)).toEqual(["claude"]);
    expect(buildWall(data, [], [], "", "google").discover.map(item => item.agent.id)).toEqual(["gemini"]);
    const added = catalog([agent("gemini", { authors: ["Google"], install_state: "grove-installed", installed: installed("npx") })]);
    expect(buildWall(added, [], [], "", "google").cards.map(card => card.id)).toEqual(["gemini"]);
  });

  it("lists the ways to add an agent, download first, marking what this computer lacks", () => {
    expect(addWays(agent("x", { available_install_methods: ["npx", "binary"] }), catalog([], false))).toEqual([
      { method: "binary", label: "Download the app", missing: null },
      { method: "npx", label: "Run with Node.js", missing: "Needs Node.js" },
    ]);
  });
});

describe("other agents", () => {
  it("reads a URL as remote and anything else as a command with arguments", () => {
    expect(parseWhere(" wss://a.dev/acp ")).toEqual({ type: "remote", url: "wss://a.dev/acp" });
    expect(parseWhere("my-agent --acp  -v")).toEqual({ type: "local", command: "my-agent", args: ["--acp", "-v"] });
  });

  it("makes a readable id that doesn't clash", () => {
    expect(slugFor("Acme Internal!", ["acme-internal"])).toBe("acme-internal-2");
    expect(slugFor("***", [])).toBe("agent");
  });

  it("drops the email from an author", () => {
    expect(makerOf(["Poolside <feedback@poolside.ai>"])).toBe("Poolside");
  });
});
