// Plugin development & management API: scaffold/develop, install (local copy /
// git clone), register dev folders, list, delete, and per-plugin file storage.
import { apiClient } from './client';
import { registerPluginMetaTypes, type PluginMetaType } from '../utils/pluginMeta';

export const PLUGINS_CHANGED_EVENT = 'grove:plugins-changed';

export function notifyPluginsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PLUGINS_CHANGED_EVENT));
  }
}

/**
 * Pop a native OS folder picker for choosing where to create/develop a plugin.
 * Resolves with `path: null` when the user cancels.
 */
export async function browsePluginFolder(): Promise<{ path: string | null }> {
  return apiClient.get<{ path: string | null }>('/api/v1/plugins/browse-folder');
}

export interface ScaffoldPluginResult {
  ok: boolean;
  /** Absolute path the starter was written into. */
  path: string;
  /** Plugin name (derived from the folder name). */
  name: string;
  /** Suggested next-step shell command (build the dist/ before opening). */
  next?: string;
}

/**
 * Write a minimal plugin starter (plugin.json + README.md) into `path`.
 * Backend refuses to overwrite an existing plugin.json.
 */
export async function scaffoldPlugin(
  path: string,
  name: string,
): Promise<ScaffoldPluginResult> {
  return apiClient.post<{ path: string; name: string }, ScaffoldPluginResult>(
    '/api/v1/plugins/scaffold',
    { path, name },
  );
}

/** Whether a plugin takes effect. `pending`: never approved; `changed`: it no
 *  longer matches what the user approved. Only `active` plugins run processes,
 *  reach agents, or show their UI. */
export type PluginStatus = 'active' | 'pending' | 'changed';

/** What approving a plugin grants, grouped by risk (see plugins::approval). */
export interface PluginReview {
  /** Pass back to `approvePlugin` so the user approves exactly what they saw. */
  digest: string;
  permissions: string[];
  /** Can run arbitrary commands on this machine (`exec` or an unsandboxed process). */
  full_trust: boolean;
  /** Runs a process, which can always reach the network. */
  network: boolean;
  processes: { kind: 'backend' | 'mcp'; command: string; args: string[]; sandboxed: boolean }[];
  agent: {
    skills: boolean;
    mcp: boolean;
    prompt_middleware: boolean;
    chat_write: boolean;
    sessions_write?: boolean;
    buddies_write?: boolean;
    ui_interact?: boolean;
  };
  /** Data permissions among project/chat/storage read & write. */
  data: string[];
  connect_provider: boolean;
  /** Answers quota requests: for these Agent ids, or every Agent when `agents` is null. */
  quota_middleware?: { agents: string[] | null } | null;
  /** Shapes model lists: for these Agent ids, or every Agent when `agents` is null. */
  model_middleware?: { agents: string[] | null } | null;
  /** Sets these variables when local Agents start: for these Agent ids, or every Agent when `agents` is null. */
  agent_env?: { agents: string[] | null; keys: string[] } | null;
  /** Agents it adds to the Agent Marketplace, with what installing each one runs. */
  agents?: PluginReviewAgent[];
  /** Custom Agents it adds: a program in the plugin folder, or a WebSocket URL with headers its backend supplies. */
  custom_agents?: { id: string; name: string; type: 'local' | 'remote'; command: string | null; args: string[]; url: string | null; headers: string[]; unencrypted?: boolean }[];
  /** Presets it adds, with the full instructions they inject. */
  presets?: { name: string; base_agent: string; model: string | null; mode: string | null; effort: string | null; config: Record<string, string | boolean>; system_prompt: string }[];
  /** Keeps a process running while Grove is open. */
  service?: boolean;
  activation?: { on_startup: boolean; schedules: string[]; unknown: string[] };
  /** Ports it says it opens. Declared by the plugin, not enforced by Grove. */
  listeners?: { id?: string; port?: number }[];
  /** How many Prompt metadata types it renders. */
  meta_types?: number;
}

/** An Agent a plugin adds to the Marketplace, with the environment each way of running it sets. */
export interface PluginReviewAgent {
  id: string;
  name: string;
  version: string;
  runs: Array<
    | { method: 'npx' | 'uvx'; package: string; args: string[]; env: Record<string, string> }
    | { method: 'binary'; platform: string; archive: string; cmd: string; alt_cmds?: string[]; args: string[]; env: Record<string, string> }
  >;
  /** Why Grove leaves this Agent out: another Agent, in the Marketplace or installed, has its id. */
  conflict?: string | null;
}

/** State of a plugin's app-scoped background process. */
export interface PluginRuntime {
  state: 'stopped' | 'running' | 'restarting' | 'failed' | 'elsewhere';
  detail: string | null;
  pid: number | null;
  restarts: number;
  startedAt: number | null;
  lastError: string | null;
  logs: string[];
}

/** A staged version waiting for the user's agreement. */
export interface PluginUpdate {
  from: string;
  to: string;
  digest: string;
  review: PluginReview | null;
  changes: {
    permissions_added: string[];
    permissions_removed: string[];
    contributions_added: string[];
    contributions_changed: string[];
    contributions_removed: string[];
    files: { added: number; removed: number; changed: number };
  };
}

/** A registered plugin. `source` decides where the files live + delete behavior. */
export interface Plugin {
  id: string;
  name: string;
  version: string;
  source: 'dev' | 'local' | 'git';
  /** dev: the user's own folder; local/git: ~/.grove/plugins/<id>. */
  local_path: string;
  git_url?: string;
  subpath?: string;
  created_at: string;
  updated_at: string;
  /** Absent from servers that predate plugin approval, where every plugin runs. */
  status?: PluginStatus;
  /** Null when the manifest cannot be read. */
  review?: PluginReview | null;
  /** A new version imported over this one, not yet agreed to. */
  pending_update?: PluginUpdate | null;
  /** Present when the plugin contributes an MCP server. `available` is whether
   *  its `command` resolves on PATH. */
  runtime?: { command: string; available: boolean };
  /** Declared manifest permissions (e.g. `["storage"]`) — shown so the user
   *  knows what the plugin can access. */
  permissions?: string[];
  /** False when the plugin's folder no longer exists on disk (deleted without
   *  uninstalling) — the row can only be cleaned up (deleted) from the registry. */
  exists?: boolean;
  /** False when a declared panel/sidebar entry file (e.g. dist/index.html) is
   *  missing — i.e. an unbuilt dev plugin. Imported plugins are always built. */
  built?: boolean;
  /** Declared contribution points whose built entry is missing on disk
   *  (`"panel"`/`"sidebar"`/`"mcp"`/`"backend"`). Empty = all built. */
  unbuilt?: string[];
  /** Exact content comparison against the SDK bundled with this Grove build. */
  sdk_status?: 'current' | 'outdated' | 'missing';
  /** Top-level `icon`: a path to an image in the plugin (served via /asset), or
   *  an emoji. Null/absent → the UI shows a default puzzle icon. */
  icon?: string | null;
  /** Which contribution points the plugin declares — decides where it can open. */
  contributes?: {
    /** Prompt metadata this plugin renders from JSON templates. */
    metaTypes?: PluginMetaType[];
    /** Workspace panel (task-scoped). `side` picks the IDE Layout column the
     *  panel mounts in ("left"=aux, "right"=info; default "left"). `shortcut`
     *  is an optional default keybinding (e.g. "Mod+Alt+p") registered into the
     *  keymap so the user can press it / reconfigure it in Settings. */
    panel?: { title?: string | null; side?: "left" | "right" | null; shortcut?: string | null } | null;
    /** Top-level sidebar page (app-scoped). */
    sidebar?: { title?: string | null; icon?: string | null } | null;
    /** Whether it ships an MCP server. */
    mcp?: boolean;
    /** Whether it ships a node backend (contributes.backend) for its panel. */
    backend?: boolean;
    /** Number of app-scoped IM Connect providers contributed by the plugin. */
    connectProviders?: number;
    /** Answers Agent quota requests (contributes.quotaMiddleware). */
    quotaMiddleware?: boolean;
    /** Shapes how Agent model lists are shown (contributes.modelMiddleware). */
    modelMiddleware?: boolean;
    /** Sets environment variables for Agents it starts (contributes.agentEnv). */
    agentEnv?: boolean;
    /** How many Agents it adds to the Agent Marketplace (contributes.agents). */
    agents?: number;
    /** How many Custom Agents it adds (contributes.customAgents). */
    customAgents?: number;
    /** How many presets it adds (contributes.presets). */
    presets?: number;
  };
}

/** List all registered plugins. */
export async function listPlugins(): Promise<Plugin[]> {
  const r = await apiClient.get<{ plugins: Plugin[] }>('/api/v1/plugins');
  registerPluginMetaTypes(r.plugins);
  return r.plugins;
}

export async function getPluginRuntime(id: string): Promise<PluginRuntime> {
  return apiClient.get<PluginRuntime>(`/api/v1/plugins/${id}/runtime`);
}

export async function controlPluginRuntime(
  id: string,
  action: 'start' | 'stop' | 'restart',
): Promise<PluginRuntime> {
  return apiClient.post<Record<string, never>, PluginRuntime>(`/api/v1/plugins/${id}/runtime/${action}`, {});
}

/** Switch to the staged version the user reviewed as `digest`. */
export async function applyPluginUpdate(id: string, digest: string): Promise<{ ok: boolean }> {
  return apiClient.post<{ digest: string }, { ok: boolean }>(`/api/v1/plugins/${id}/update/apply`, { digest });
}

export async function discardPluginUpdate(id: string): Promise<{ ok: boolean }> {
  return apiClient.delete<{ ok: boolean }>(`/api/v1/plugins/${id}/update`);
}

/** Relay a panel's host call. The server checks the plugin's permission. */
export async function pluginHostCall(id: string, method: string, params: unknown): Promise<unknown> {
  return apiClient.post<{ method: string; params: unknown }, unknown>(`/api/v1/plugins/${id}/host`, { method, params });
}

export function isPluginActive(plugin: Plugin): boolean {
  return (plugin.status ?? 'active') === 'active';
}

/** Plugins whose UI may be shown: anything awaiting review stays hidden. */
export async function listActivePlugins(): Promise<Plugin[]> {
  return (await listPlugins()).filter(isPluginActive);
}

/** Let a reviewed plugin take effect. Fails (409) if it changed since `review`. */
export async function approvePlugin(id: string, digest: string): Promise<void> {
  await apiClient.post<{ digest: string }, { ok: boolean }>(`/api/v1/plugins/${id}/approve`, { digest });
  notifyPluginsChanged();
}

/** Stop a plugin without uninstalling it. */
export async function revokePlugin(id: string): Promise<void> {
  await apiClient.post<undefined, { ok: boolean }>(`/api/v1/plugins/${id}/revoke`);
  notifyPluginsChanged();
}

/**
 * Delete a plugin. For local/git plugins this also removes the copied/cloned
 * files; for dev plugins it only drops the registry entry (your folder stays).
 */
export async function deletePlugin(id: string): Promise<{ ok: boolean }> {
  const result = await apiClient.delete<{ ok: boolean }>(`/api/v1/plugins/${id}`);
  notifyPluginsChanged();
  return result;
}

/** Reveal a plugin's folder in the OS file manager (Finder / Explorer). */
export async function revealPluginFolder(id: string): Promise<void> {
  return apiClient.postNoContent(`/api/v1/plugins/${id}/reveal`);
}

/** Rewrite a dev plugin's vendored SDK (`src/grove-sdk/*`) to this Grove's
 *  version. Dev plugins only; run `npm run build` afterwards. */
export async function updatePluginSdk(id: string): Promise<{ ok: boolean; files: string[] }> {
  return apiClient.post<undefined, { ok: boolean; files: string[] }>(
    `/api/v1/plugins/${id}/update-sdk`,
  );
}

/** Install an existing local plugin folder (copied into Grove's storage). */
export async function installLocalPlugin(
  path: string,
): Promise<{ ok: boolean; plugin: Plugin; warning?: string | null }> {
  const result = await apiClient.post<{ path: string }, { ok: boolean; plugin: Plugin; warning?: string | null }>(
    '/api/v1/plugins/install-local',
    { path },
  );
  notifyPluginsChanged();
  return result;
}

/** Install a plugin from a git repo (cloned into Grove's storage). */
export async function installGitPlugin(
  url: string,
  subpath?: string,
): Promise<{ ok: boolean; plugin: Plugin; warning?: string | null }> {
  const result = await apiClient.post<{ url: string; subpath?: string }, { ok: boolean; plugin: Plugin; warning?: string | null }>(
    '/api/v1/plugins/install-git',
    { url, subpath },
  );
  notifyPluginsChanged();
  return result;
}

/**
 * Install a plugin from an uploaded `.zip`. The backend extracts it, finds the
 * `plugin.json` (at the zip root or inside a single top-level folder), copies
 * the plugin into Grove's storage, and registers it as `local`. Saves the user
 * from unzipping by hand.
 */
export async function installZipPlugin(
  file: File | Blob,
): Promise<{ ok: boolean; plugin: Plugin; warning?: string | null }> {
  const form = new FormData();
  form.append('file', file);
  const result = await apiClient.postFormData<{ ok: boolean; plugin: Plugin; warning?: string | null }>(
    '/api/v1/plugins/install-zip',
    form,
  );
  notifyPluginsChanged();
  return result;
}

/**
 * Register an existing plugin folder as a `dev` plugin — referenced in place
 * (not copied), so edits hot-reload. The folder must already contain a
 * plugin.json. For starting a brand-new plugin, use the Develop flow instead.
 */
/** One of the task's chat sessions, as exposed to a plugin panel. */
export interface PluginChat {
  id: string;
  title: string;
  agent: string;
}

/**
 * List the chat sessions of the task a plugin panel is scoped to. Requires the
 * plugin's `chat:read` permission (enforced backend-side).
 */
export async function listPluginChats(
  pluginId: string,
  projectId: string,
  taskId: string,
): Promise<PluginChat[]> {
  const qs = `projectId=${encodeURIComponent(projectId)}&taskId=${encodeURIComponent(taskId)}`;
  const r = await apiClient.get<{ chats: PluginChat[] }>(
    `/api/v1/plugins/${pluginId}/chat/list?${qs}`,
  );
  return r.chats;
}

/**
 * Inject a user prompt into one of the task's chats. Requires the plugin's
 * `chat:write` permission (enforced backend-side).
 */
export async function sendPluginChat(
  pluginId: string,
  body: { projectId: string; taskId: string; chatId: string; text: string },
): Promise<{ ok: boolean }> {
  return apiClient.post<
    { projectId: string; taskId: string; chatId: string; text: string },
    { ok: boolean }
  >(`/api/v1/plugins/${pluginId}/chat/send`, body);
}

export async function registerDevPlugin(
  path: string,
): Promise<{ ok: boolean; plugin: Plugin }> {
  const result = await apiClient.post<{ path: string }, { ok: boolean; plugin: Plugin }>(
    '/api/v1/plugins',
    { path },
  );
  notifyPluginsChanged();
  return result;
}
