import { useCallback, useEffect, useState } from "react";
import {
  listModels,
  listProviders,
  testModel,
  createProvider,
  updateProvider as apiUpdateProvider,
  deleteProvider as apiDeleteProvider,
  verifyProvider as apiVerifyProvider,
  getAudioSettings,
  saveAudioGlobal,
  saveAudioProject,
  listSpeakingProfiles,
  createSpeakingProfile,
  updateSpeakingProfile,
  deleteSpeakingProfile,
} from "../../api";
import { formatProviderError } from "../../utils/providerErrors";
import type { AudioSettings, ModelUse, ProviderModel, ProviderProfile, SpeakingProfile } from "./types";

export const defaultAudioSettings: AudioSettings = {
  enabled: false,
  transcribeProvider: "",
  transcribeModel: "",
  transcribeMode: "streaming",
  preferredLanguages: [],
  toggleShortcut: "",
  pushToTalkKey: "",
  pttActivationDelayMs: 500,
  maxDuration: 300,
  minDuration: 2,
  globalDictation: false,
  muteWhileRecording: false,
  reviseEnabled: false,
  reviseProvider: "",
  reviseModel: "",
  revisePromptGlobal: "",
  preferredTermsGlobal: [],
  preferredTermsProject: [],
  forbiddenTermsGlobal: [],
  forbiddenTermsProject: [],
  replacementsGlobal: [],
  replacementsProject: [],
};

const PROVIDERS_LOAD_FALLBACK = "Provider profiles could not be loaded.";
const SPEAKING_LOAD_FALLBACK = "Speaking Profiles could not be loaded.";

export interface ProviderProfilesState {
  providers: ProviderProfile[];
  loading: boolean;
  loadError: string | null;
  retry: () => Promise<void>;
  create: (data: Omit<ProviderProfile, "id" | "status">) => Promise<ProviderProfile>;
  update: (id: string, data: Partial<ProviderProfile>) => Promise<ProviderProfile>;
  /** Deleting a provider also deletes its Speaking Profiles on the backend. */
  remove: (id: string) => Promise<void>;
  verify: (id: string) => Promise<{ status: string; message: string }>;
}

export function useProviderProfiles(): ProviderProfilesState {
  const [providers, setProviders] = useState<ProviderProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listProviders()
      .then((next) => {
        if (cancelled) return;
        setProviders(next);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(formatProviderError(error, { fallback: PROVIDERS_LOAD_FALLBACK }));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const retry = useCallback(async () => {
    try {
      setProviders(await listProviders());
      setLoadError(null);
    } catch (error) {
      setLoadError(formatProviderError(error, { fallback: PROVIDERS_LOAD_FALLBACK }));
    }
  }, []);

  const create = useCallback(async (data: Omit<ProviderProfile, "id" | "status">) => {
    const created = await createProvider(data);
    setProviders((prev) => [created, ...prev]);
    window.dispatchEvent(new Event("grove:providers-changed"));
    return created;
  }, []);

  const update = useCallback(async (id: string, data: Partial<ProviderProfile>) => {
    const updated = await apiUpdateProvider(id, data);
    setProviders((prev) => prev.map((p) => (p.id === id ? updated : p)));
    window.dispatchEvent(new Event("grove:providers-changed"));
    return updated;
  }, []);

  const remove = useCallback(async (id: string) => {
    await apiDeleteProvider(id);
    setProviders((prev) => prev.filter((p) => p.id !== id));
    window.dispatchEvent(new Event("grove:speaking-profiles-changed"));
  }, []);

  const verify = useCallback(async (id: string) => {
    const result = await apiVerifyProvider(id);
    setProviders(await listProviders());
    window.dispatchEvent(new Event("grove:providers-changed"));
    return result;
  }, []);

  return { providers, loading, loadError, retry, create, update, remove, verify };
}

export interface ProviderModelsState {
  models: ProviderModel[];
  loading: boolean;
  /** Resolves to why the model doesn't work, or null when it does. */
  test: (providerId: string, model: string, use: ModelUse) => Promise<string | null>;
}

/** Every provider's models: what is known at once, then what the providers list now. */
export function useProviderModels(): ProviderModelsState {
  const [models, setModels] = useState<ProviderModel[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    const load = (refresh: boolean) => listModels(refresh)
      .then((next) => { if (live) setModels(next); })
      .catch(() => undefined);
    void load(false).then(() => {
      if (!live) return;
      setLoading(false);
      void load(true);
    });
    const reload = () => void load(false);
    window.addEventListener("grove:providers-changed", reload);
    return () => {
      live = false;
      window.removeEventListener("grove:providers-changed", reload);
    };
  }, []);

  const test = useCallback(async (providerId: string, model: string, use: ModelUse) => {
    const error = await testModel(providerId, model, use);
    setModels(await listModels());
    // Voice input may stream now, or no longer.
    window.dispatchEvent(new Event("grove:audio-settings-changed"));
    return error;
  }, []);

  return { models, loading, test };
}

export interface AudioSettingsState {
  settings: AudioSettings;
  loading: boolean;
  save: (next: AudioSettings) => Promise<void>;
}

/** Audio (voice input) settings, merged global + project. Reloads when the project changes. */
export function useAudioSettings(projectId: string | null): AudioSettingsState {
  const [settings, setSettings] = useState<AudioSettings>(defaultAudioSettings);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true); // eslint-disable-line react-hooks/set-state-in-effect -- loading flag for async fetch
    getAudioSettings(projectId ?? undefined)
      .catch(() => defaultAudioSettings)
      .then((next) => {
        if (cancelled) return;
        setSettings(next);
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [projectId]);

  const save = useCallback(async (next: AudioSettings) => {
    setSettings(next);
    // Save global and project settings in parallel
    const promises: Promise<void>[] = [saveAudioGlobal(next)];
    if (projectId) promises.push(saveAudioProject(projectId, next));
    await Promise.all(promises).catch(console.error);
    // Notify GlobalAudioRecorder to reload settings
    window.dispatchEvent(new Event("grove:audio-settings-changed"));
  }, [projectId]);

  return { settings, loading, save };
}

export interface SpeakingProfilesState {
  profiles: SpeakingProfile[];
  loading: boolean;
  loadError: string | null;
  retry: () => Promise<void>;
  create: (data: Omit<SpeakingProfile, "id">) => Promise<SpeakingProfile>;
  update: (id: string, data: Omit<SpeakingProfile, "id">) => Promise<SpeakingProfile>;
  remove: (id: string) => Promise<void>;
  /** Drop local profiles of a deleted provider (the backend already removed them). */
  forgetProvider: (providerId: string) => void;
}

export function useSpeakingProfiles(): SpeakingProfilesState {
  const [profiles, setProfiles] = useState<SpeakingProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listSpeakingProfiles()
      .then((next) => {
        if (cancelled) return;
        setProfiles(next);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(formatProviderError(error, { fallback: SPEAKING_LOAD_FALLBACK }));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const retry = useCallback(async () => {
    try {
      setProfiles(await listSpeakingProfiles());
      setLoadError(null);
    } catch (error) {
      setLoadError(formatProviderError(error, { fallback: SPEAKING_LOAD_FALLBACK }));
    }
  }, []);

  const create = useCallback(async (data: Omit<SpeakingProfile, "id">) => {
    const created = await createSpeakingProfile(data);
    setProfiles((previous) => [...previous, created]);
    window.dispatchEvent(new Event("grove:speaking-profiles-changed"));
    return created;
  }, []);

  const update = useCallback(async (id: string, data: Omit<SpeakingProfile, "id">) => {
    const updated = await updateSpeakingProfile(id, data);
    setProfiles((previous) => previous.map((profile) => profile.id === id ? updated : profile));
    window.dispatchEvent(new Event("grove:speaking-profiles-changed"));
    return updated;
  }, []);

  const remove = useCallback(async (id: string) => {
    await deleteSpeakingProfile(id);
    setProfiles((previous) => previous.filter((profile) => profile.id !== id));
    window.dispatchEvent(new CustomEvent("grove:speaking-profile-deleted", { detail: { id } }));
  }, []);

  const forgetProvider = useCallback((providerId: string) => {
    setProfiles((previous) => previous.filter((profile) => profile.providerId !== providerId));
  }, []);

  return { profiles, loading, loadError, retry, create, update, remove, forgetProvider };
}
