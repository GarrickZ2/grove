import { useCallback, useEffect, useState } from "react";
import {
  installAgent,
  listMarketplace,
  patchAgent,
  refreshRegistry,
  uninstallAgent,
  type InstallMethod,
  type MarketplaceResponse,
  type PatchAgentRequest,
} from "../../api/marketplace";
import { useAgentCatalogRevision } from "../../hooks/useAgentCatalogRevision";
import { setMarketplaceIcons } from "../../utils/agentIcon";
import { errorMessage } from "../../utils/errorMessage";

export interface AgentLibrary {
  data: MarketplaceResponse | null;
  error: string | null;
  /** The agent an action is running on. */
  busyId: string | null;
  refreshing: boolean;
  /** Resolves true once installed. */
  install: (id: string, method: InstallMethod) => Promise<boolean>;
  uninstall: (id: string, method: InstallMethod) => Promise<unknown>;
  patch: (id: string, body: PatchAgentRequest) => Promise<unknown>;
  refresh: () => Promise<void>;
}

/** The agent catalog with what the user can do to it, kept fresh by catalog events. */
export function useAgentLibrary(): AgentLibrary {
  const revision = useAgentCatalogRevision();
  const [data, setData] = useState<MarketplaceResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const accept = useCallback((response: MarketplaceResponse) => {
    setMarketplaceIcons(response.agents.map(agent => ({ id: agent.id, icon_url: agent.icon_url })));
    setData(response);
    setError(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    listMarketplace()
      .then(response => { if (!cancelled) accept(response); })
      .catch(reason => { if (!cancelled) setError(errorMessage(reason)); });
    return () => { cancelled = true; };
  }, [revision, accept]);

  // Each mutation invalidates the catalog, so the effect above reloads the list.
  const run = useCallback(async (id: string, action: () => Promise<unknown>) => {
    setBusyId(id);
    try {
      await action();
      setError(null);
      return true;
    } catch (reason) {
      setError(errorMessage(reason));
      return false;
    } finally {
      setBusyId(null);
    }
  }, []);

  return {
    data,
    error,
    busyId,
    refreshing,
    install: (id, method) => run(id, () => installAgent(id, method)),
    uninstall: (id, method) => run(id, () => uninstallAgent(id, method)),
    patch: (id, body) => run(id, () => patchAgent(id, body)),
    refresh: async () => {
      setRefreshing(true);
      try {
        accept(await refreshRegistry());
      } catch (reason) {
        setError(errorMessage(reason));
      } finally {
        setRefreshing(false);
      }
    },
  };
}
