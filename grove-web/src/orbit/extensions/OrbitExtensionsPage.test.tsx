import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionArtifact } from "../../api/extensions";
import type { Plugin } from "../../api/plugins";

const artifact = (kind: "mcp" | "plugin" | "skill", name: string): ExtensionArtifact => ({
  kind, name, description: "", version: null, source: name, repo_key: name, repo_path: "", relative_path: "", manifest: {}, install_status: "not_installed", installed_agents: [],
}) as unknown as ExtensionArtifact;

const records = [
  { item: artifact("skill", "first") },
  { item: artifact("mcp", "new-server") },
  { item: artifact("plugin", "new-plugin"), plugin: { id: "plugin-id", name: "new-plugin" } as Plugin },
];
const source = (name: string) => ({ name, source_type: "local", management_mode: "referenced", url: `/tmp/${name}`, subpath: null, repo_key: name, skill_count: 1, plugin_count: 0, mcp_count: 0, last_synced: null, has_remote_updates: false });
const noop = vi.fn(async () => {});
const data = { sources: [source("old"), source("new-source")], agents: [], enabledAgents: [], installed: [], isLoading: false, refreshToken: 0, refreshSources: noop, refreshAfterInstall: noop, refreshAgents: noop, bumpCatalog: vi.fn() };
const catalog = { records, agentOptions: [], sourcesByName: new Map(), loading: false, error: null, busyKey: null, reload: noop, installPlugin: vi.fn() };

vi.mock("../../context", () => ({ useProject: () => ({ selectedProject: null }) }));
vi.mock("../../keyboard", () => ({ useCommand: () => {}, useKeyboardScope: () => {} }));
vi.mock("../../api/plugins", () => ({ listPlugins: async () => [] }));
vi.mock("../../components/Skills/useExtensionsData", () => ({ useExtensionsData: () => data }));
vi.mock("../../components/Skills/useExtensionCatalog", async (original) => ({ ...(await original<object>()), useExtensionCatalog: () => catalog }));
vi.mock("../../components/Skills/useMcpBuddyTargets", () => ({ useMcpBuddyTargets: () => [] }));
vi.mock("../apps/useApps", () => ({ useApps: () => ({ apps: [], loading: false, error: null, reload: noop }) }));
vi.mock("../apps/openApp", () => ({ startApp: vi.fn() }));
vi.mock("./AppDetail", () => ({ AppDetail: () => null }));
vi.mock("./AppsIntro", () => ({ AppsIntro: () => null }));
vi.mock("./AgentsView", () => ({ AgentsView: () => null }));
vi.mock("./ExtensionDetail", () => ({ ExtensionDetail: () => null }));
vi.mock("../../components/Config/PluginDetailDialog", () => ({ PluginDetailDialog: () => null }));
vi.mock("../../components/Skills/AddSourceDialog", () => ({
  AddSourceDialog: ({ isOpen, onSaved }: { isOpen: boolean; onSaved: (name: string) => void }) => (isOpen ? <button type="button" onClick={() => onSaved("new-source")}>finish</button> : null),
}));
vi.mock("../../components/Skills/McpManagement", () => ({
  McpManagementDrawer: () => null,
  AddMcpDialog: ({ onClose }: { onClose: (server?: object) => void }) => <button type="button" onClick={() => onClose({ repo_key: "new-server", repo_path: "" })}>finish</button>,
}));
vi.mock("../../components/Config/AddPluginDialog", () => ({
  AddPluginDialog: ({ onClose }: { onClose: (id?: string) => void }) => <button type="button" onClick={() => onClose("plugin-id")}>finish</button>,
}));

import { OrbitExtensionsPage } from "./OrbitExtensionsPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const scrolled = vi.fn();

beforeEach(async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  Element.prototype.scrollIntoView = function scroll(this: Element) { scrolled(this.textContent); };
  scrolled.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<OrbitExtensionsPage />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const click = async (text: string) => {
  const target = [...document.querySelectorAll("button")].find((entry) => entry.textContent?.startsWith(text));
  if (!target) throw new Error(`No button "${text}"`);
  await act(async () => target.click());
};

describe("adding an extension", () => {
  it.each([
    ["Source", "Sources", "new-source"],
    ["MCP server", "Catalog", "new-server"],
    ["Plugin", "Catalog", "new-plugin"],
  ])("opens the %s just added in %s", async (kind, view, name) => {
    // Start on the other view, so the switch shows.
    await click(view === "Sources" ? "Catalog" : "Sources");
    await click("Add");
    await click(kind === "Source" ? "SourceScan" : kind === "Plugin" ? "PluginInstall" : "MCP serverConnect");
    await click("finish");
    expect(host.querySelector(`[aria-label="${view}"]`)).not.toBeNull();
    expect(host.querySelector(".oex-ext.is-sel")?.textContent).toContain(name);
    expect(scrolled).toHaveBeenCalledOnce();
    expect(scrolled.mock.calls[0][0]).toContain(name);
  });
});
