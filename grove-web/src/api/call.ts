// Agent Call API: settings, and starting a call in front of a Session.

import { apiClient } from './client';

export interface CallSettings {
  /** Off: the composer has no call button. */
  enabled: boolean;
  providerId: string;
  voiceId: string;
  voiceName: string;
  /** ISO 639-1 code; empty = automatic. */
  language: string;
}

interface CallSettingsDto {
  enabled: boolean;
  provider_id: string;
  voice_id: string;
  voice_name: string;
  language: string;
}

export interface CallStart {
  signedUrl: string;
  prompt: string;
  language: string;
  voiceId: string;
}

interface CallStartDto {
  signed_url: string;
  prompt: string;
  language: string;
  voice_id: string;
}

export async function getCallSettings(): Promise<CallSettings> {
  const dto = await apiClient.get<CallSettingsDto>('/api/v1/call/settings');
  return fromDto(dto);
}

function fromDto(dto: CallSettingsDto): CallSettings {
  return { enabled: dto.enabled !== false, providerId: dto.provider_id, voiceId: dto.voice_id, voiceName: dto.voice_name, language: dto.language };
}

export async function saveCallSettings(settings: CallSettings): Promise<CallSettings> {
  const dto = await apiClient.put<CallSettingsDto, CallSettingsDto>('/api/v1/call/settings', {
    enabled: settings.enabled,
    provider_id: settings.providerId,
    voice_id: settings.voiceId,
    voice_name: settings.voiceName,
    language: settings.language,
  });
  return fromDto(dto);
}

export async function startCall(input: { projectId: string; taskId: string; chatId: string }): Promise<CallStart> {
  const dto = await apiClient.post<
    { project_id: string; task_id: string; chat_id: string },
    CallStartDto
  >('/api/v1/call/start', {
    project_id: input.projectId,
    task_id: input.taskId,
    chat_id: input.chatId,
  });
  return { signedUrl: dto.signed_url, prompt: dto.prompt, language: dto.language, voiceId: dto.voice_id };
}

export interface CallLanguage {
  code: string;
  name: string;
}

/** What the call's voice model can speak, as ElevenLabs lists it. */
export async function getCallLanguages(): Promise<CallLanguage[]> {
  const dto = await apiClient.get<{ languages: CallLanguage[] }>('/api/v1/call/languages');
  return dto.languages;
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
}): Promise<void> {
  await apiClient.post<unknown, unknown>('/api/v1/call/log', {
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
