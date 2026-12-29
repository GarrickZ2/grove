// Agent Call API: settings, the call Agent in ElevenLabs, and starting a call.

import { apiClient, apiAt } from './client';

export interface CallSettings {
  /** Off: the composer has no call button. */
  enabled: boolean;
  providerId: string;
  /** The ElevenLabs Agent calls use; empty until one is picked or made. */
  agentId: string;
}

interface CallSettingsDto {
  enabled: boolean;
  provider_id: string;
  agent_id: string;
}

export async function getCallSettings(): Promise<CallSettings> {
  const dto = await apiClient.get<CallSettingsDto>('/api/v1/call/settings');
  return fromDto(dto);
}

function fromDto(dto: CallSettingsDto): CallSettings {
  return { enabled: dto.enabled !== false, providerId: dto.provider_id, agentId: dto.agent_id ?? '' };
}

export async function saveCallSettings(settings: CallSettings): Promise<CallSettings> {
  const dto = await apiClient.put<CallSettingsDto, CallSettingsDto>('/api/v1/call/settings', {
    enabled: settings.enabled,
    provider_id: settings.providerId,
    agent_id: settings.agentId,
  });
  return fromDto(dto);
}

export interface CallStart {
  signedUrl: string;
  /** Values for the `{{…}}` variables the Agent's prompt may use. */
  dynamicVariables: Record<string, string>;
}

export async function startCall(input: { projectId: string; taskId: string; chatId: string; language: string }): Promise<CallStart> {
  const dto = await apiClient.post<
    { project_id: string; task_id: string; chat_id: string; language: string },
    { signed_url: string; dynamic_variables: Record<string, string> }
  >('/api/v1/call/start', {
    project_id: input.projectId,
    task_id: input.taskId,
    chat_id: input.chatId,
    language: input.language,
  });
  return { signedUrl: dto.signed_url, dynamicVariables: dto.dynamic_variables ?? {} };
}

// ─── The call Agent ─────────────────────────────────────────────────────────

/** A voice, from the account's own or from the shared library (`ownerId` set). */
export interface CallVoice {
  voice_id: string;
  name: string;
  owner_id: string;
  preview_url: string;
  description: string;
  language: string;
  locale: string;
  accent: string;
  gender: string;
  age: string;
  use_case: string;
  descriptive: string;
  category: string;
  languages: string[];
  users: number | null;
  /** Each language the voice is verified in, and the voice model it was verified on. */
  verified: { language: string; model_id: string }[];
  /** A library voice only paid ElevenLabs plans can use. */
  paid_only: boolean;
}

/** The Agent's settings as ElevenLabs has them. Field names are the server's. */
export interface CallAgent {
  agent_id: string;
  name: string;
  language: string;
  first_message: string;
  prompt: string;
  llm: string;
  temperature: number;
  voice: CallVoice;
  tts_model: string;
  stability: number;
  similarity_boost: number;
  speed: number;
  turn_timeout: number;
  max_duration_seconds: number;
  /** Grove's tools are not all on it; a sync adds them. */
  missing_tools: boolean;
  /** It holds an earlier Grove version's stub prompt; `prompt` is the full one, written on sync. */
  stub_prompt: boolean;
}

export interface CallAgentSummary {
  agent_id: string;
  name: string;
  grove: boolean;
  created_at: number;
}

export async function listCallAgents(): Promise<CallAgentSummary[]> {
  return (await apiClient.get<{ agents: CallAgentSummary[] }>('/api/v1/call/agents')).agents;
}

/** An Agent as it is in ElevenLabs now. */
export function getCallAgent(agentId: string): Promise<CallAgent> {
  return apiClient.get<CallAgent>(`/api/v1/call/agent?agent_id=${encodeURIComponent(agentId)}`);
}

/** Writes the settings to the Agent they name; returns it as ElevenLabs then has it. */
export function syncCallAgent(agent: CallAgent): Promise<CallAgent> {
  return apiClient.put<CallAgent, CallAgent>('/api/v1/call/agent', agent);
}

/** Makes a new Agent with Grove's tools and picks it for calls. */
export function createCallAgent(name: string): Promise<CallAgent> {
  const language = typeof navigator !== 'undefined' ? navigator.language.split('-')[0] : 'en';
  return apiClient.post<{ name: string; language: string }, CallAgent>('/api/v1/call/agents', { name, language });
}

export interface CallLanguage {
  code: string;
  name: string;
}

export interface CallVoiceModel {
  model_id: string;
  name: string;
  languages: CallLanguage[];
}

export async function listCallVoiceModels(): Promise<CallVoiceModel[]> {
  return (await apiClient.get<{ models: CallVoiceModel[] }>('/api/v1/call/models')).models;
}

export interface CallLlm {
  id: string;
  deprecated: boolean;
  replacement: string;
}

export async function listCallLlms(): Promise<CallLlm[]> {
  return (await apiClient.get<{ llms: CallLlm[] }>('/api/v1/call/llms')).llms;
}

export interface CallVoiceFilter {
  source: 'mine' | 'explore';
  search?: string;
  language?: string;
  gender?: string;
  age?: string;
  useCase?: string;
  next?: string;
}

export interface CallVoicePage {
  voices: CallVoice[];
  /** The account's ElevenLabs plan, e.g. "free"; empty when unknown. */
  tier: string;
  total: number | null;
  next: string | null;
}

export function listCallVoices(filter: CallVoiceFilter, signal?: AbortSignal): Promise<CallVoicePage> {
  const params = new URLSearchParams({ source: filter.source });
  const set = (key: string, value?: string) => { if (value) params.set(key, value); };
  set('search', filter.search);
  set('language', filter.language);
  set('gender', filter.gender);
  set('age', filter.age);
  set('use_case', filter.useCase);
  set('next', filter.next);
  return apiClient.get<CallVoicePage>(`/api/v1/call/voices?${params}`, signal);
}

/** Keeps a finished call in its Session's history. */
export async function saveCallLog(input: {
  projectId: string;
  taskId: string;
  chatId: string;
  startedAt: number;
  endedAt: number;
  lines: { role: "user" | "agent"; text: string; at: number }[];
  requests: { text: string; at: number; status: string }[];
  conversationId: string;
}, at?: string | null): Promise<void> {
  await apiAt(at).post<unknown, unknown>('/api/v1/call/log', {
    project_id: input.projectId,
    task_id: input.taskId,
    chat_id: input.chatId,
    started_at: input.startedAt,
    ended_at: input.endedAt,
    lines: input.lines.map(({ role, text, at }) => ({ role, text, at })),
    requests: input.requests.map(({ text, at, status }) => ({ text, at, status })),
    conversation_id: input.conversationId,
  });
}

export interface CallSummary {
  /** The voice service is still going over the call; ask again later. */
  processing: boolean;
  title: string;
  summary: string;
  hasAudio: boolean;
}

const summaries = new Map<string, Promise<CallSummary>>();

/** What the voice service made of a finished call. Kept once it's ready. */
export function getCallSummary(conversationId: string): Promise<CallSummary> {
  const cached = summaries.get(conversationId);
  if (cached) return cached;
  const request = apiClient
    .get<{ processing: boolean; title: string; summary: string; has_audio: boolean }>(`/api/v1/call/conversations/${encodeURIComponent(conversationId)}`)
    .then((dto) => ({ processing: dto.processing, title: dto.title, summary: dto.summary, hasAudio: dto.has_audio }));
  summaries.set(conversationId, request);
  void request.then((summary) => {
    if (summary.processing) summaries.delete(conversationId);
  }, () => summaries.delete(conversationId));
  return request;
}

/** The call's recording, as a URL an <audio> can play and seek. */
export async function getCallAudioUrl(conversationId: string, signal?: AbortSignal): Promise<string> {
  const blob = await apiClient.getBlob(`/api/v1/call/conversations/${encodeURIComponent(conversationId)}/audio`, signal);
  return URL.createObjectURL(blob);
}
