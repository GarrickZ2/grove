import { useCallback, useEffect, useState } from "react";
import { listApps, subscribeAppEvents, type GroveApp } from "../../api/apps";

/** The user's Apps, kept current while Agents work on them. */
export function useApps() {
  const [apps, setApps] = useState<GroveApp[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setApps(await listApps());
      setError(null);
    } catch (reason) {
      setError((reason as { message?: string }).message || "Couldn’t load your apps");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads from the server
    void reload();
    return subscribeAppEvents((event) => { if (event?.change !== "data") void reload(); });
  }, [reload]);
  return { apps, loading, error, reload };
}
