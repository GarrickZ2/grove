// AI Settings API (providers + audio)

import { apiClient, getApiHost } from './client';
import type { AudioSettings, ModelUse, ProviderModel, ProviderProfile, SpeakingProfile, SpeakingProviderSchema, SpeakingVoicePage, SpeakingVoiceQuery } from '../components/AI/types';

// ─── Provider Types ─────────────────────────────────────────────────────────

export interface ProviderResponse {
  id: string;
  name: string;
  type: string;
  base_url: string;
  api_key: string; // masked
  status: string;
  supports_speaking?: boolean;
}

interface ProvidersListResponse {
  providers: ProviderResponse[];
}

interface CreateProviderRequest {
  name: string;
  type: string;
  base_url: string;
  api_key: string;
}

interface UpdateProviderRequest {
  name?: string;
  type?: string;
  base_url?: string;
  api_key?: string;
  status?: string;
}

interface VerifyResponse {
  status: string;
  message: string;
}

// ─── Provider API ───────────────────────────────────────────────────────────

export async function listProviders(): Promise<ProviderProfile[]> {
  const resp = await apiClient.get<ProvidersListResponse>('/api/v1/ai/providers');
  return resp.providers.map(serverToProvider);
}

export async function createProvider(
  data: Omit<ProviderProfile, 'id' | 'status'>,
): Promise<ProviderProfile> {
  const req: CreateProviderRequest = {
    name: data.name,
    type: data.type,
    base_url: data.baseUrl,
    api_key: data.apiKey,
  };
  const resp = await apiClient.post<CreateProviderRequest, ProviderResponse>(
    '/api/v1/ai/providers',
    req,
  );
  return serverToProvider(resp);
}

export async function updateProvider(
  id: string,
  data: Partial<ProviderProfile>,
): Promise<ProviderProfile> {
  const req: UpdateProviderRequest = {};
  if (data.name !== undefined) req.name = data.name;
  if (data.type !== undefined) req.type = data.type;
  if (data.baseUrl !== undefined) req.base_url = data.baseUrl;
  if (data.apiKey !== undefined) req.api_key = data.apiKey;
  if (data.status !== undefined) req.status = data.status;

  const resp = await apiClient.put<UpdateProviderRequest, ProviderResponse>(
    `/api/v1/ai/providers/${id}`,
    req,
  );
  return serverToProvider(resp);
}

export async function deleteProvider(id: string): Promise<void> {
  await apiClient.delete(`/api/v1/ai/providers/${id}`);
}

export async function verifyProvider(id: string): Promise<VerifyResponse> {
  return apiClient.post<Record<string, never>, VerifyResponse>(
    `/api/v1/ai/providers/${id}/verify`,
    {},
  );
}

/** Every provider's models. `refresh` asks the providers again; it tests nothing. */
export async function listModels(refresh = false): Promise<ProviderModel[]> {
  const response = await apiClient.get<{ models: ProviderModel[] }>(`/api/v1/ai/models${refresh ? '?refresh=true' : ''}`);
  return response.models;
}

/** Resolves to why the model doesn't work, or null when it does. */
export async function testModel(providerId: string, model: string, use: ModelUse): Promise<string | null> {
  const response = await apiClient.post<{ providerId: string; model: string; use: ModelUse }, { error: string | null }>(
    '/api/v1/ai/models/test',
    { providerId, model, use },
  );
  return response.error;
}

function serverToProvider(s: ProviderResponse): ProviderProfile {
  return {
    id: s.id,
    name: s.name,
    type: s.type,
    baseUrl: s.base_url,
    apiKey: s.api_key,
    status: s.status as ProviderProfile['status'],
    // Compatibility with a backend process that predates capability
    // advertisement. New provider types remain server-driven.
    supportsSpeaking: s.supports_speaking ?? s.type.toLowerCase() === 'elevenlabs',
  };
}

// ─── Agent Voice API ───────────────────────────────────────────────────────

export async function listSpeakingProfiles(): Promise<SpeakingProfile[]> {
  const response = await apiClient.get<{ profiles: SpeakingProfile[] }>('/api/v1/ai/speaking-profiles');
  return response.profiles;
}

export async function createSpeakingProfile(
  data: Omit<SpeakingProfile, 'id'>,
): Promise<SpeakingProfile> {
  return apiClient.post('/api/v1/ai/speaking-profiles', data);
}

export async function updateSpeakingProfile(
  id: string,
  data: Omit<SpeakingProfile, 'id'>,
): Promise<SpeakingProfile> {
  return apiClient.put(`/api/v1/ai/speaking-profiles/${id}`, data);
}

export async function deleteSpeakingProfile(id: string): Promise<void> {
  await apiClient.delete(`/api/v1/ai/speaking-profiles/${id}`);
}

export async function listSpeakingVoices(providerId: string, query: SpeakingVoiceQuery = {}): Promise<SpeakingVoicePage> {
  const params = new URLSearchParams();
  if (query.search) params.set('search', query.search);
  if (query.voiceType) params.set('voice_type', query.voiceType);
  if (query.language) params.set('language', query.language);
  if (query.voiceId) params.set('voice_id', query.voiceId);
  if (query.nextPageToken) params.set('next_page_token', query.nextPageToken);
  params.set('page_size', String(query.pageSize ?? 50));
  const response = await apiClient.get<{ voices: Record<string, unknown> | Array<Record<string, unknown>> }>(
    `/api/v1/ai/speaking-providers/${providerId}/voices?${params.toString()}`,
  );
  const page = Array.isArray(response.voices) ? {} : response.voices;
  const raw = Array.isArray(response.voices)
    ? response.voices
    : Array.isArray(page.voices) ? page.voices as Array<Record<string, unknown>> : [];
  return {
    voices: raw.map((voice) => {
      const labels = typeof voice.labels === 'object' && voice.labels ? voice.labels as Record<string, unknown> : {};
      const sharing = typeof voice.sharing === 'object' && voice.sharing ? voice.sharing as Record<string, unknown> : {};
      const isOwner = voice.is_owner === true;
      const source = typeof voice.source === 'string' ? voice.source : isOwner
        ? 'Personal'
        : sharing.status === 'copied' || voice.is_bookmarked === true
          ? 'Saved'
          : voice.category === 'premade'
            ? 'Default'
            : 'Workspace';
      return {
        voiceId: String(voice.voice_id ?? voice.voiceId ?? ''),
        name: String(voice.name ?? 'Untitled Voice'),
        category: typeof voice.category === 'string' ? voice.category : undefined,
        description: typeof voice.description === 'string' ? voice.description : undefined,
        previewUrl: typeof voice.previewUrl === 'string' ? voice.previewUrl : typeof voice.preview_url === 'string' ? voice.preview_url : undefined,
        language: typeof voice.language === 'string' ? voice.language : typeof labels.language === 'string' ? labels.language : undefined,
        locale: typeof voice.locale === 'string' ? voice.locale : typeof labels.locale === 'string' ? labels.locale : undefined,
        accent: typeof voice.accent === 'string' ? voice.accent : typeof labels.accent === 'string' ? labels.accent : undefined,
        gender: typeof voice.gender === 'string' ? voice.gender : typeof labels.gender === 'string' ? labels.gender : undefined,
        age: typeof voice.age === 'string' ? voice.age : typeof labels.age === 'string' ? labels.age : undefined,
        useCase: typeof voice.useCase === 'string' ? voice.useCase : typeof voice.use_case === 'string' ? voice.use_case : typeof labels.use_case === 'string' ? labels.use_case : undefined,
        supportedModelIds: Array.isArray(voice.supportedModelIds)
          ? voice.supportedModelIds.filter((value): value is string => typeof value === 'string')
          : Array.isArray(voice.high_quality_base_model_ids)
            ? voice.high_quality_base_model_ids.filter((value): value is string => typeof value === 'string')
            : undefined,
        source,
      };
    }).filter((voice) => voice.voiceId),
    hasMore: page.hasMore === true || page.has_more === true,
    nextPageToken: typeof page.nextPageToken === 'string' ? page.nextPageToken : typeof page.next_page_token === 'string' ? page.next_page_token : undefined,
    totalCount: typeof page.totalCount === 'number' ? page.totalCount : typeof page.total_count === 'number' ? page.total_count : undefined,
  };
}

export async function getSpeakingProviderSchema(providerId: string): Promise<SpeakingProviderSchema> {
  return apiClient.get(`/api/v1/ai/speaking-providers/${providerId}/schema`);
}

export async function previewSpeakingProfile(
  id: string,
  text: string,
): Promise<{ mimeType: string; audioBase64: string }> {
  return apiClient.post(`/api/v1/ai/speaking-profiles/${id}/preview`, { text });
}

// ─── Audio API ──────────────────────────────────────────────────────────────

export async function getAudioSettings(projectId?: string): Promise<AudioSettings> {
  const params = projectId ? `?project_id=${encodeURIComponent(projectId)}` : '';
  return apiClient.get<AudioSettings>(`/api/v1/ai/audio${params}`);
}

export async function saveAudioGlobal(settings: AudioSettings): Promise<void> {
  const body = {
    enabled: settings.enabled,
    transcribeProvider: settings.transcribeProvider,
    transcribeModel: settings.transcribeModel,
    transcribeMode: settings.transcribeMode,
    preferredLanguages: settings.preferredLanguages,
    toggleShortcut: settings.toggleShortcut,
    pushToTalkKey: settings.pushToTalkKey,
    pttActivationDelayMs: settings.pttActivationDelayMs,
    maxDuration: settings.maxDuration,
    minDuration: settings.minDuration,
    globalDictation: settings.globalDictation,
    muteWhileRecording: settings.muteWhileRecording,
    reviseEnabled: settings.reviseEnabled,
    reviseProvider: settings.reviseProvider,
    reviseModel: settings.reviseModel,
    revisePromptGlobal: settings.revisePromptGlobal,
    preferredTermsGlobal: settings.preferredTermsGlobal,
    forbiddenTermsGlobal: settings.forbiddenTermsGlobal,
    replacementsGlobal: settings.replacementsGlobal,
  };
  await apiClient.put('/api/v1/ai/audio', body);
}

export async function saveAudioProject(
  projectId: string,
  settings: AudioSettings,
): Promise<void> {
  const body = {
    preferredTermsProject: settings.preferredTermsProject,
    forbiddenTermsProject: settings.forbiddenTermsProject,
    replacementsProject: settings.replacementsProject,
  };
  await apiClient.put(`/api/v1/projects/${projectId}/ai/audio`, body);
}

// ─── Transcribe API ─────────────────────────────────────────────────────────

export interface TranscribeResult {
  raw: string;
  revised: string | null;
  final: string;
  /** Asked to wait with the revision, and there is one to do. */
  revisionDue?: boolean;
}

/** With `onHeard`, the text is handed over as it was heard before it is revised. */
export async function transcribeAudio(
  audioBlob: Blob,
  projectId?: string,
  signal?: AbortSignal,
  onHeard?: (text: string) => void,
): Promise<TranscribeResult> {
  const formData = new FormData();
  formData.append('audio', audioBlob, audioBlob.type.startsWith('audio/mp4') ? 'recording.mp4' : 'recording.webm');
  if (projectId) {
    formData.append('project_id', projectId);
  }
  if (onHeard) formData.append('revise', 'later');
  const heard = await apiClient.postFormData<TranscribeResult>('/api/v1/ai/transcribe', formData, signal);
  if (!onHeard || !heard.revisionDue || signal?.aborted) return heard;
  onHeard(heard.final);
  return apiClient.post<{ text: string; project_id?: string }, TranscribeResult>('/api/v1/ai/revise', { text: heard.raw, project_id: projectId }, signal);
}

// ─── Recent transcripts ─────────────────────────────────────────────────────

export interface Transcript {
  id: number;
  text: string;
  /** Where the text went. */
  app: string;
  durationMs: number;
  createdAt: string;
}

/** The last 30 days. */
export interface TranscriptStats {
  words: number;
  durationMs: number;
  recordings: number;
  days: { day: string; words: number }[];
  apps: { app: string; words: number }[];
}

export function listTranscripts(query: string, before?: number): Promise<Transcript[]> {
  const params = new URLSearchParams({ query });
  if (before !== undefined) params.set('before', String(before));
  return apiClient.get<Transcript[]>(`/api/v1/ai/transcripts?${params}`);
}

export const getTranscriptStats = () => apiClient.get<TranscriptStats>('/api/v1/ai/transcripts/stats');

export async function addTranscript(transcript: Pick<Transcript, 'text' | 'app' | 'durationMs'>): Promise<void> {
  await apiClient.post('/api/v1/ai/transcripts', transcript);
}

export async function deleteTranscript(id: number): Promise<void> {
  await apiClient.delete(`/api/v1/ai/transcripts/${id}`);
}

// ─── Streaming Transcribe (WebSocket) ────────────────────────────────────────

/** Live transcript update: stable finalized sentences + the replaceable current one. */
export interface StreamUpdateMsg {
  type: 'update';
  finalized: string[];
  current: string;
}

/** Terminal message after flush: assembled full text + optional revision. */
export interface StreamDoneMsg {
  type: 'done';
  full: string;
  revised?: string;
}

/** The recording is over; its full text is being revised. */
export interface StreamRevisingMsg {
  type: 'revising';
  text: string;
}

export interface StreamReadyMsg {
  type: 'ready';
}

export interface StreamErrorMsg {
  type: 'error';
  message: string;
}

export type StreamServerMsg =
  | StreamReadyMsg
  | StreamUpdateMsg
  | StreamRevisingMsg
  | StreamDoneMsg
  | StreamErrorMsg;

export function transcribeStreamWsUrl(projectId?: string): string {
  const host = getApiHost();
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const qs = new URLSearchParams();
  if (projectId) qs.set('project_id', projectId);
  const q = qs.toString();
  return `${proto}//${host}/api/v1/ai/transcribe-stream${q ? `?${q}` : ''}`;
}

