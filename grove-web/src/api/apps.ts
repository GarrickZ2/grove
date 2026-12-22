import { apiClient, appendHmacToUrl, getApiBaseUrl, getHomeApiBase, getMachineApiBase } from "./client";

export type AccessState = "allowed" | "declined" | "pending" | "unavailable";

/** A folder or host an App asks to use. An answer holds for `value` only. */
export interface AppAccessItem {
  kind: "folder" | "network";
  /** The name the App's code uses, or the host. */
  name: string;
  /** The folder's real path, or the host. */
  value: string;
  state: AccessState;
  /** Why it can't be allowed. */
  problem?: string;
}

export interface GroveApp {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  /** Changes with every version that runs; null while none does. */
  version: string | null;
  /** Why its latest source does not run. The version before it still does. */
  error: string | null;
  access: AppAccessItem[];
  /** Its folder on the computer Grove runs on. */
  path: string;
  /** The Session that last changed it, while it is there. */
  lastSession: { projectId: string; taskId: string; chatId: string; title: string } | null;
  changelog: string | null;
}

export interface AppEvent {
  app: string;
  /** `code`: a new version runs. `status`: its access or its error changed. */
  change: "code" | "data" | "status" | "deleted";
}

const appPath = (id: string) => `/api/v1/apps/${encodeURIComponent(id)}`;

export const listApps = () => apiClient.get<GroveApp[]>("/api/v1/apps");
export const getApp = (id: string) => apiClient.get<GroveApp>(appPath(id));
export const deleteApp = (id: string) => apiClient.delete(appPath(id));

export function decideAppAccess(id: string, items: AppAccessItem[], allow: boolean): Promise<GroveApp> {
  return apiClient.post<{ items: Pick<AppAccessItem, "kind" | "name" | "value">[]; allow: boolean }, GroveApp>(
    `${appPath(id)}/access`,
    { items: items.map(({ kind, name, value }) => ({ kind, name, value })), allow },
  );
}

export async function callApp(id: string, name: string, args: unknown): Promise<unknown> {
  const { result } = await apiClient.post<{ name: string; args: unknown }, { result: unknown }>(`${appPath(id)}/call`, { name, args });
  return result;
}

/** Where a sandboxed frame loads the App's page and files from. */
export async function openAppFiles(id: string): Promise<string> {
  // The server is told the address: what a proxy or a paired machine shows it is not what the browser uses.
  const base = new URL(getApiBaseUrl() || "/", window.location.origin).href;
  const { files } = await apiClient.post<{ base: string }, { files: string }>(`${appPath(id)}/session`, { base });
  return files;
}

const RETRY_MS = 2000;

/**
 * Changes to any App. `onEvent(null)` means some may have been missed (the
 * connection was lost and is back): read everything again.
 */
export function subscribeAppEvents(onEvent: (event: AppEvent | null) => void): () => void {
  let source: EventSource | null = null;
  let timer: number | undefined;
  let stopped = false;
  let lost = false;
  const connect = async () => {
    // Signed anew each time: a signature does not outlive a reconnect.
    // It adds the machine itself.
    const url = await appendHmacToUrl(`${getMachineApiBase() ? "" : getHomeApiBase()}/api/v1/apps/events`).catch(() => null);
    if (stopped) return;
    if (!url) { retry(); return; }
    const opened = new EventSource(url);
    source = opened;
    opened.onopen = () => { if (lost) onEvent(null); lost = false; };
    opened.onmessage = (message) => onEvent(JSON.parse(message.data as string) as AppEvent);
    opened.addEventListener("reset", () => onEvent(null));
    opened.onerror = () => { opened.close(); retry(); };
  };
  const retry = () => {
    lost = true;
    if (!stopped) timer = window.setTimeout(() => void connect(), RETRY_MS);
  };
  void connect();
  return () => { stopped = true; window.clearTimeout(timer); source?.close(); };
}
