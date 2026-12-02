import type { InstallMethod, MarketplaceAgent, MarketplaceResponse } from "../../api/marketplace";

/** Agents the user has: found on this computer, installed by Grove, or on their way. */
export function isOwned(agent: MarketplaceAgent): boolean {
  return agent.install_state !== "not-installed";
}

export function activeInstallation(agent: MarketplaceAgent) {
  const installed = agent.installed;
  if (!installed) return null;
  return installed.installations.find(install => install.method === installed.selected_install_method) ?? installed.installations[0] ?? null;
}

/** Grove put a version on disk and the registry has a different one. */
export function hasUpdate(agent: MarketplaceAgent): boolean {
  if (agent.install_state !== "grove-installed") return false;
  const installed = activeInstallation(agent)?.version;
  return Boolean(installed && agent.version && installed !== agent.version);
}

const METHOD_LABEL: Record<InstallMethod, string> = { npx: "npx", binary: "Download", uvx: "uvx", external: "Local" };
export const methodLabel = (method: InstallMethod) => METHOD_LABEL[method];

/** The way Grove installs an agent when the user just says "Add". */
export function preferredMethod(agent: MarketplaceAgent, data: Pick<MarketplaceResponse, "npx_available" | "uvx_available">): InstallMethod | null {
  const methods = agent.available_install_methods.filter(method => method !== "external");
  const runnable = methods.filter(method => (method !== "npx" || data.npx_available) && (method !== "uvx" || data.uvx_available));
  return (["binary", "npx", "uvx"] as const).find(method => runnable.includes(method))
    ?? (["npx", "binary", "uvx"] as const).find(method => methods.includes(method))
    ?? null;
}

/** What a method still needs on this machine, if anything. */
export function missingRuntime(method: InstallMethod | null, data: Pick<MarketplaceResponse, "npx_available" | "uvx_available">): string | null {
  if (method === "npx" && !data.npx_available) return "Needs Node.js";
  if (method === "uvx" && !data.uvx_available) return "Needs uv";
  return null;
}

export function matchesQuery(agent: MarketplaceAgent, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return agent.id.toLowerCase().includes(q) || agent.name.toLowerCase().includes(q) || agent.description.toLowerCase().includes(q);
}

/** Agents the user can still add, best known first: ones Grove can install before ones the user installs by hand. */
export function addableAgents(data: MarketplaceResponse, query: string): MarketplaceAgent[] {
  return data.agents
    .filter(agent => !isOwned(agent) && matchesQuery(agent, query))
    .sort((a, b) => Number(b.available_install_methods.length > 0) - Number(a.available_install_methods.length > 0) || a.name.localeCompare(b.name));
}

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0) out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

export const formatEnv = (env: Record<string, string>) => Object.entries(env).map(([key, value]) => `${key}=${value}`).join("\n");
