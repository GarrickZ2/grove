import type { CustomAgentServer } from "../../api/config";
import type { CustomAgent } from "../../api/customAgent";
import type { InstallMethod, MarketplaceAgent, MarketplaceResponse } from "../../api/marketplace";
import { activeInstallation, hasUpdate, missingRuntime } from "./agentLibraryModel";

export type CardKind = "agent" | "detected" | "other" | "preset";

/** One card on the wall: something the user can pick in agent menus. */
export interface WallCard {
  key: string;
  kind: CardKind;
  /** The id agent menus and the default setting use. */
  id: string;
  name: string;
  /** Agent whose icon the card shows. */
  iconId: string;
  hidden: boolean;
  isDefault: boolean;
  /** Presets built on this agent, shown as tags on its card. */
  presets: CustomAgent[];
  meta: { text: string; tone: "muted" | "ok" } | null;
  agent?: MarketplaceAgent;
  server?: CustomAgentServer;
  persona?: CustomAgent;
}

/** An agent the user doesn't have yet, or can't run yet. */
export interface DiscoverItem {
  agent: MarketplaceAgent;
  /** What this computer lacks to run it, when every way needs something missing. */
  blocked: string | null;
  /** The last install attempt failed with this reason. */
  failed: string | null;
}

const OWNED = new Set(["grove-installed", "auto-detected", "installing"]);

const WAY_LABEL: Record<InstallMethod, string> = {
  binary: "Download the app",
  npx: "Run with Node.js",
  uvx: "Run with uv",
  external: "On this computer",
};
export const wayLabel = (method: InstallMethod) => WAY_LABEL[method];

/** Found on this computer rather than set up by Grove. */
export function isDetected(agent: MarketplaceAgent): boolean {
  if (agent.install_state === "auto-detected") return true;
  const installs = agent.installed?.installations ?? [];
  return installs.length > 0 && installs.every(install => install.method === "external");
}

type Runtimes = Pick<MarketplaceResponse, "npx_available" | "uvx_available">;

/** Installed, but the way it runs needs something this computer lacks. */
function runtimeGap(agent: MarketplaceAgent, data: Runtimes): string | null {
  if (agent.install_state === "installing") return null;
  return missingRuntime(activeInstallation(agent)?.method ?? null, data);
}

/** Ways Grove can add this agent here, and the first one that runs on this computer. */
export function addWays(agent: MarketplaceAgent, data: Runtimes): { method: InstallMethod; label: string; missing: string | null }[] {
  const order: InstallMethod[] = ["binary", "npx", "uvx"];
  return order
    .filter(method => agent.available_install_methods.includes(method))
    .map(method => ({ method, label: wayLabel(method), missing: missingRuntime(method, data) }));
}

function matches(text: string, query: string): boolean {
  return text.toLowerCase().includes(query);
}

export function buildWall(
  data: MarketplaceResponse | null,
  personas: CustomAgent[],
  servers: CustomAgentServer[],
  defaultId: string,
  query = "",
): { cards: WallCard[]; all: WallCard[]; discover: DiscoverItem[] } {
  const q = query.trim().toLowerCase();
  const agents = data?.agents ?? [];
  const runtimes: Runtimes = data ?? { npx_available: true, uvx_available: true };
  const usable = agents.filter(agent => OWNED.has(agent.install_state) && !runtimeGap(agent, runtimes));

  const cards: WallCard[] = usable.map(agent => {
    const detected = isDetected(agent);
    return {
      key: `agent:${agent.id}`,
      kind: detected ? "detected" : "agent",
      id: agent.id,
      name: agent.name,
      iconId: agent.id,
      hidden: agent.installed?.hidden ?? false,
      isDefault: agent.id === defaultId,
      presets: [],
      meta: agent.install_state === "installing" ? { text: "Adding…", tone: "muted" }
        : hasUpdate(agent) ? { text: "Update ready", tone: "muted" }
        : detected ? { text: "Detected", tone: "ok" }
        : null,
      agent,
    };
  });
  for (const server of servers) {
    cards.push({
      key: `other:${server.id}`,
      kind: "other",
      id: server.id,
      name: server.name,
      iconId: server.id,
      hidden: server.hidden ?? false,
      isDefault: server.id === defaultId,
      presets: [],
      meta: { text: server.type === "remote" ? hostOf(server.url) : server.command ?? "", tone: "muted" },
      server,
    });
  }
  for (const persona of personas) {
    const base = cards.find(card => card.id === persona.base_agent);
    if (base) base.presets.push(persona);
    else {
      cards.push({
        key: `preset:${persona.id}`,
        kind: "preset",
        id: persona.id,
        name: persona.name,
        iconId: persona.base_agent,
        hidden: persona.hidden ?? false,
        isDefault: persona.id === defaultId,
        presets: [],
        meta: { text: "Preset", tone: "muted" },
        persona,
      });
    }
  }

  // The default leads; the rest keep their place when turned off, so a switch never jumps away from the pointer.
  cards.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
  const shown = cards.filter(card => !q || matches([
    card.name,
    ...card.presets.map(p => p.name),
    card.agent ? `${card.agent.authors.join(" ")} ${card.agent.description}` : "",
  ].join(" "), q));

  const discover = agents
    .filter(agent => !usable.includes(agent))
    .filter(agent => !q || matches(`${agent.name} ${agent.authors.join(" ")} ${agent.description}`, q))
    .map(agent => {
      const ways = addWays(agent, runtimes);
      const gap = OWNED.has(agent.install_state) ? runtimeGap(agent, runtimes) : null;
      const blocked = gap ?? (ways.length > 0 && ways.every(way => way.missing) ? ways[0].missing : null);
      const failed = agent.install_state === "install-failed"
        ? agent.installed?.installations.find(install => install.failure_reason)?.failure_reason ?? "The last try didn't finish."
        : null;
      return { agent, blocked, failed };
    })
    .sort((a, b) => Number(!!a.blocked) - Number(!!b.blocked)
      || Number(b.agent.available_install_methods.length > 0) - Number(a.agent.available_install_methods.length > 0)
      || a.agent.name.localeCompare(b.agent.name));

  return { cards: shown, all: cards, discover };
}

export function hostOf(url: string | undefined): string {
  if (!url) return "";
  try { return new URL(url).host; } catch { return url; }
}

/** A short, readable id for a new Other agent, unique among the ones already there. */
export function slugFor(name: string, taken: string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "agent";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/** Splits what the user typed into a local command or a remote address. */
export function parseWhere(text: string): { type: "local"; command: string; args: string[] } | { type: "remote"; url: string } {
  const value = text.trim();
  if (/^(wss?|https?):\/\//i.test(value)) return { type: "remote", url: value };
  const [command = "", ...args] = value.split(/\s+/).filter(Boolean);
  return { type: "local", command, args };
}

export function whereOf(server: CustomAgentServer): string {
  return server.type === "remote" ? server.url ?? "" : [server.command ?? "", ...(server.args ?? [])].join(" ").trim();
}

/** First author, without the email some registries append. */
export function makerOf(authors: string[]): string {
  return authors[0]?.replace(/\s*<[^>]*>\s*$/, "") ?? "";
}
