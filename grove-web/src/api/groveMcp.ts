import { apiClient } from './client';

/** An app the user approved to use Grove MCP. Times are unix seconds. */
export interface GroveMcpConnection {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number;
}

export interface GroveMcpSettings {
  enabled: boolean;
  connections: GroveMcpConnection[];
}

export function getGroveMcpSettings(signal?: AbortSignal): Promise<GroveMcpSettings> {
  return apiClient.get<GroveMcpSettings>('/api/v1/grove-mcp', signal);
}

export function setGroveMcpEnabled(enabled: boolean): Promise<GroveMcpSettings> {
  return apiClient.patch<{ enabled: boolean }, GroveMcpSettings>('/api/v1/grove-mcp', { enabled });
}

export function revokeGroveMcpConnection(id: string): Promise<void> {
  return apiClient.delete(`/api/v1/grove-mcp/connections/${encodeURIComponent(id)}`);
}

export interface AuthorizeClient {
  name: string;
  /** Names of the machines paired with this one, which the app can work on too. */
  machines: string[];
}

/** The app asking to connect, once its request checks out. */
export function getAuthorizeClient(clientId: string, redirectUri: string): Promise<AuthorizeClient> {
  const query = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri });
  return apiClient.get<AuthorizeClient>(`/api/v1/grove-mcp/oauth/client?${query}`);
}

export interface AuthorizeDecision {
  client_id: string;
  redirect_uri: string;
  state?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  approve: boolean;
}

/** Approve or deny; the answer is where to send the browser. */
export function decideAuthorize(decision: AuthorizeDecision): Promise<{ redirect: string }> {
  return apiClient.post<AuthorizeDecision, { redirect: string }>('/api/v1/grove-mcp/oauth/decide', decision);
}
