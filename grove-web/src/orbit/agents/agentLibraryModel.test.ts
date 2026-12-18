import { describe, expect, it } from "vitest";
import type { MarketplaceAgent, MarketplaceResponse } from "../../api/marketplace";
import { addableAgents, joinArgs, preferredMethod, splitArgs } from "./agentLibraryModel";

const agent = (over: Partial<MarketplaceAgent>): MarketplaceAgent => ({
  id: "a", name: "A", description: "", version: null, repository: null, website: null, authors: [], license: null,
  icon_url: null, available_install_methods: [], install_state: "not-installed", installed: null, binary: null, ...over,
});
const catalog = (agents: MarketplaceAgent[], npx = true): MarketplaceResponse => ({ agents, registry_fetched_at: null, registry_stale: false, curated: [], npx_available: npx, uvx_available: true });

describe("agent library", () => {
  it("leaves out agents the user already has", () => {
    const data = catalog([agent({ id: "c", install_state: "auto-detected" }), agent({ id: "n" })]);
    expect(addableAgents(data, "").map(a => a.id)).toEqual(["n"]);
  });

  it("puts installable agents before ones the user installs by hand, and searches descriptions", () => {
    const data = catalog([agent({ id: "x", name: "Apex" }), agent({ id: "y", name: "Bolt", description: "Fast CLI", available_install_methods: ["npx"] })]);
    expect(addableAgents(data, "").map(a => a.id)).toEqual(["y", "x"]);
    expect(addableAgents(data, "fast").map(a => a.id)).toEqual(["y"]);
  });

  it("picks a way to install that this computer can run", () => {
    const both = agent({ available_install_methods: ["npx", "binary"] });
    expect(preferredMethod(both, catalog([], false))).toBe("binary");
    expect(preferredMethod(agent({ available_install_methods: ["npx"] }), catalog([], false))).toBe("npx");
    expect(preferredMethod(agent({}), catalog([]))).toBeNull();
  });

  it("splits arguments like a shell and joins them back unchanged", () => {
    expect(splitArgs("--add-dir '/Users/me/My Notes' --name \"a b\" c\\ d  ")).toEqual(["--add-dir", "/Users/me/My Notes", "--name", "a b", "c d"]);
    expect(splitArgs("--empty '' x")).toEqual(["--empty", "", "x"]);
    expect(splitArgs("--add-dir C:\\Users\\me")).toEqual(["--add-dir", "C:\\Users\\me"]);
    expect(splitArgs(joinArgs(["C:\\Program Files\\x"]))).toEqual(["C:\\Program Files\\x"]);
    expect(splitArgs("  ")).toEqual([]);
    const args = ["--add-dir", "/Users/me/My Notes", "it's", "say \"hi\"", "", "~/notes", "a\\b"];
    expect(splitArgs(joinArgs(args))).toEqual(args);
    expect(joinArgs(["--model", "opus"])).toBe("--model opus");
    expect(joinArgs(["/a b"])).toBe("'/a b'");
  });
});
