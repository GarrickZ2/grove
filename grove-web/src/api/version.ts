// Version API

import { apiClient } from './client';

export interface VersionResponse {
  version: string;
  /** Whether the backend renders OS notifications for a human at its own
   *  machine. `false` on headless serving (grove mobile) — the frontend
   *  notification engine should render client-side instead. */
  renders_os_notifications?: boolean;
  /** The authoritative transient-notification owner for new backends. */
  notification_owner?: 'backend' | 'client';
}

export interface UpdateCheckResponse {
  current_version: string;
  latest_version: string | null;
  has_update: boolean;
  install_method: string;
  update_command: string;
  check_time: string | null;
  can_auto_update: boolean;
  /** `restart`: quit, update through the install channel (Homebrew,
   *  install.sh), reopen. `download`: download in-app, then restart (the DMG
   *  build, Windows). `manual`: run `update_command` yourself. */
  update_mode: 'restart' | 'download' | 'manual';
  /** Why the last restart-to-update failed, until one succeeds. */
  last_update_error: string | null;
  /** This window is on another device (`grove remote`): it may not update
   *  or restart that machine's Grove. Missing on older servers. */
  remote_client?: boolean;
}

export interface StartAppUpdateResult {
  ok: boolean;
  /** Grove is quitting to update and will open again. */
  restarting?: boolean;
  error?: string;
}

export interface AppUpdateProgress {
  stage: 'idle' | 'downloading' | 'ready' | 'installing' | 'error';
  downloaded: number;
  total: number;
  version: string | null;
  error: string | null;
}

export async function getVersion(): Promise<VersionResponse> {
  return apiClient.get<VersionResponse>('/api/v1/version');
}

export async function checkUpdate(): Promise<UpdateCheckResponse> {
  return apiClient.get<UpdateCheckResponse>('/api/v1/update-check');
}

export async function startAppUpdate(): Promise<StartAppUpdateResult> {
  return apiClient.post<Record<string, never>, StartAppUpdateResult>('/api/v1/app-update/start', {});
}

export async function getAppUpdateProgress(): Promise<AppUpdateProgress> {
  return apiClient.get<AppUpdateProgress>('/api/v1/app-update/progress');
}

export async function installAppUpdate(): Promise<void> {
  await apiClient.post('/api/v1/app-update/install', {});
}
