export type TabId = "audio" | "providers" | "agent_voice";

export type ProviderStatus = "verified" | "draft" | "failed";

export type ProviderProfile = {
  id: string;
  name: string;
  type: string;
  baseUrl: string;
  apiKey: string;
  status: ProviderStatus;
  supportsSpeaking?: boolean;
};

/** What tests of a model found. Nothing set for a use means it wasn't tested for it. */
export type ModelCheck = {
  /** "live": words appear while spoken. "sentence": each sentence appears after a pause. */
  streaming: { model: string; style: "live" | "sentence" } | null;
  /** The model that takes a finished recording. */
  oneShot: string | null;
  speechError: string | null;
  /** Answers text, so it can revise a transcript. */
  text: boolean;
  textError: string | null;
};

export type ProviderModel = {
  providerId: string;
  id: string;
  /** As the provider lists it; null for a model typed by hand. `retires` is the day it is shut down. */
  info: { speech: boolean; text: boolean; retires: string | null } | null;
  check: ModelCheck | null;
};

export type ModelUse = "speech" | "text";

export type TranscribeMode = "streaming" | "one_shot";

export type SpeakingProfileConfig = Record<string, string | number | boolean>;

export type SpeakingProviderField = {
  key: string;
  label: string;
  description?: string;
  type: "voice" | "text" | "number" | "range" | "boolean" | "select";
  defaultValue: string | number | boolean;
  required?: boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{
    value: string;
    label: string;
    description?: string;
    badge?: string;
    metadata?: string[];
    disabledFieldKeys?: string[];
  }>;
};

export type SpeakingProviderSchema = {
  providerType: string;
  fields: SpeakingProviderField[];
};

export type SpeakingProfile = {
  id: string;
  name: string;
  providerId: string;
  config: SpeakingProfileConfig;
  maxCharacters: number;
  maxDurationSeconds: number;
};

export type SpeakingVoice = {
  voiceId: string;
  name: string;
  category?: string;
  description?: string;
  previewUrl?: string;
  language?: string;
  locale?: string;
  accent?: string;
  gender?: string;
  age?: string;
  useCase?: string;
  supportedModelIds?: string[];
  source?: string;
};

export type SpeakingVoicePage = {
  voices: SpeakingVoice[];
  hasMore: boolean;
  nextPageToken?: string;
  totalCount?: number;
};

export type SpeakingVoiceQuery = {
  search?: string;
  voiceType?: string;
  language?: string;
  voiceId?: string;
  nextPageToken?: string;
  pageSize?: number;
};

export type ReplacementRule = { from: string; to: string };

export type AudioSettings = {
  enabled: boolean;
  transcribeProvider: string;
  transcribeModel: string;
  /** Used where the speech model can do both. */
  transcribeMode: TranscribeMode;
  preferredLanguages: string[];
  /** Combo key shortcut for toggle mode (e.g. "Cmd+Shift+.") — empty = disabled */
  toggleShortcut: string;
  /** Single key for push-to-talk mode (e.g. "F5") — empty = disabled */
  pushToTalkKey: string;
  /** How long the PTT key must be held before recording starts (ms, default 500) */
  pttActivationDelayMs: number;
  /** Max recording duration in seconds (default 60) */
  maxDuration: number;
  /** Min recording duration in seconds; below = discard as accidental (default 2) */
  minDuration: number;
  /** Dictate into any app (macOS desktop). */
  globalDictation: boolean;
  /** Silence the Mac's sound while recording. */
  muteWhileRecording: boolean;
  reviseEnabled: boolean;
  reviseProvider: string;
  reviseModel: string;
  revisePromptGlobal: string;
  preferredTermsGlobal: string[];
  preferredTermsProject: string[];
  forbiddenTermsGlobal: string[];
  forbiddenTermsProject: string[];
  replacementsGlobal: ReplacementRule[];
  replacementsProject: ReplacementRule[];
  /** Read-only: voice input shows text before the user stops talking. */
  liveTranscription?: boolean;
};

