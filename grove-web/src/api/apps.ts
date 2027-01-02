import type { ShareState } from "./shares";
import { apiClient, appendHmacToUrl, getApiBaseUrl, getHomeApiBase, getMachineApiBase } from "./client";

export type AccessState = "allowed" | "declined" | "unavailable";

/** A permission the App requests. Commands start off and require individual approval. */
export interface AppAccessItem {
  kind: "folder" | "network" | "microphone" | "command" | "schedule";
  /** The name the App's code uses, the host, or the function. */
  name: string;
  /** The folder or executable path, the host, or how often: `5m`, `2h`, `1d`. */
  value: string;
  state: AccessState;
  /** A folder the app may also change files in. */
  write: boolean;
  /** The most people it is shared with may do with it, by `app.json`; null for the user alone. */
  share: AccessLevel | null;
  /** Why it can't be used, or what went wrong the last time. */
  problem?: string;
}

export type AccessLevel = "read" | "write";

/** Something of the user's that people may use, exactly as the user saw it. */
export interface SharedAccess { kind: AppAccessItem["kind"]; name: string; value: string; level: AccessLevel }

export type Reach = "none" | "own" | "all";
export interface Grant { read: Reach; write: Reach }

/** What people with one role could do. */
export interface AppRole {
  name: string;
  label: string;
  /** Functions they may call. */
  call: string[];
  tables: ({ name: string } & Grant)[];
  files: Grant;
  /** Folders of the user's, up to what `app.json` shares. */
  folders: Record<string, AccessLevel>;
}

export interface AppSharing {
  /** Why this Grove can't share, when it can't. */
  unsupported: string | null;
  /** When the user last released it; null while only they use it. */
  releasedAt: string | null;
  /** The app is different from what other people use. */
  unreleased: boolean;
  /** The roles let in. */
  allowed: string[];
  /** What the version running now would offer. */
  roles: AppRole[];
  /** Those are Grove's own: the app names none. */
  standardRoles: boolean;
  /** Functions that see past the caller's role, and why. */
  elevated: { function: string; reason: string; roles: string[] }[];
  /** What the user has in it that people don't see unless the user shows it: rows by table, and files. */
  kept: { tables: [string, number][]; files: number };
  /** Folders and hosts people may use since the last release. */
  access: SharedAccess[];
  /** An Agent asked for a release; what it says about it. */
  requested: string | null;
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
  /** A group decision controls whether new requests are allowed automatically. */
  accessGroups?: Partial<Record<AppAccessItem["kind"], boolean>>;
  /** Its folder on the computer Grove runs on. */
  path: string;
  /** The Session that last changed it, while it is there. */
  lastSession: { projectId: string; taskId: string; chatId: string; title: string } | null;
  changelog: string | null;
  /** Its own icon, as a `data:` address. */
  icon: string | null;
  sharing: AppSharing;
}

export interface AppEvent {
  app: string;
  /** `code`: a new version runs. `status`: its access or its error changed. `release`: what other people use, or who they are, changed. */
  change: "code" | "data" | "status" | "release" | "deleted";
}

const appPath = (id: string) => `/api/v1/apps/${encodeURIComponent(id)}`;

export const listApps = () => apiClient.get<GroveApp[]>("/api/v1/apps");
export const getApp = (id: string) => apiClient.get<GroveApp>(appPath(id));
export const deleteApp = (id: string) => apiClient.delete(appPath(id));

/** What of the user's own people get: what was in the app before, and folders and hosts outside it. */
export interface AppReveal { tables: string[]; files: boolean; access: SharedAccess[] }
/** Let people with these roles use the version the user looked at. */
export const releaseApp = (id: string, version: string, roles: string[], reveal: AppReveal) =>
  apiClient.post<{ version: string; roles: string[]; reveal: AppReveal }, GroveApp>(`${appPath(id)}/release`, { version, roles, reveal });
export const declineRelease = (id: string) => apiClient.delete(`${appPath(id)}/release/request`);
export const stopSharingApp = (id: string) => apiClient.post<undefined, GroveApp>(`${appPath(id)}/stop`, undefined);
export const getAppCode = (id: string) => apiClient.get<{ server: string }>(`${appPath(id)}/code`);

export interface AppVisitor { id: string; name: string; role: string; createdAt: string; lastSeenAt: string | null }

export interface AppLink {
  token: string;
  url: string;
  role: string;
  state: ShareState;
  expiresAt: string | null;
  maxPeople: number | null;
  people: number;
  visitors: AppVisitor[];
}

export interface AppLinks {
  address: string;
  addressSource: "custom" | "computer";
  /** Why nobody can open the links just now. */
  problem: string | null;
  links: AppLink[];
}

const LINK_ADDRESS_KEY = "grove_app_link_address";

/** Apps have a port of their own, so the address is not the one Task links use. */
export function appLinkAddress(): string {
  try { return localStorage.getItem(LINK_ADDRESS_KEY) ?? ""; } catch { return ""; }
}
export function setAppLinkAddress(address: string): void {
  try {
    if (address.trim()) localStorage.setItem(LINK_ADDRESS_KEY, address.trim());
    else localStorage.removeItem(LINK_ADDRESS_KEY);
  } catch { /* private window */ }
}

export function listAppLinks(id: string): Promise<AppLinks> {
  const address = appLinkAddress();
  return apiClient.get<AppLinks>(`${appPath(id)}/links${address ? `?address=${encodeURIComponent(address)}` : ""}`);
}
export function createAppLink(id: string, options: { role: string; expiresInDays: number | null; maxPeople: number | null }): Promise<{ url: string }> {
  const body = { ...options, address: appLinkAddress() || undefined };
  return apiClient.post<typeof body, { url: string }>(`${appPath(id)}/links`, body);
}
export const stopAppLink = (id: string, token: string) => apiClient.postNoContent(`${appPath(id)}/links/${token}/stop`);
export const deleteAppLink = (id: string, token: string) => apiClient.delete(`${appPath(id)}/links/${token}`);
export const setAppVisitorRole = (id: string, visitor: string, role: string): Promise<void> =>
  apiClient.put<{ role: string }, void>(`${appPath(id)}/visitors/${visitor}`, { role });
export const removeAppVisitor = (id: string, visitor: string) => apiClient.delete(`${appPath(id)}/visitors/${visitor}`);

export function decideAppAccess(
  id: string,
  items: AppAccessItem[],
  allow: boolean,
  group?: { kind: AppAccessItem["kind"]; future: boolean },
): Promise<GroveApp> {
  const request = { items: items.map(({ kind, name, value }) => ({ kind, name, value })), allow, group };
  return apiClient.post<typeof request, GroveApp>(`${appPath(id)}/access`, request);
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
