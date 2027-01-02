import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { persistOverride, persistRemoveOverride } from "../../keyboard";
import type { AudioSettings } from "./types";
import { createDoubleTap, doubleTap, formatPTTKey, formatShortcut } from "./utils";
import { addTerm, avoidedWords, removeHeard, removeTerm, splitForms, vocabularyTerms, withAvoided, type SettingsScope } from "./vocabulary";

export type RecordingTarget = "toggle" | "ptt";

/** Parse a numeric draft and clamp it; falls back to `current` when it isn't a number. */
export function clampDraft(draft: string, min: number, max: number, current: number): number {
  const parsed = Number(draft);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, Math.floor(parsed))) : current;
}

export const AUDIO_LIMITS = {
  minDuration: { min: 1, max: 10, step: 1 },
  maxDuration: { min: 10, max: 1800, step: 1 },
  pttActivationDelayMs: { min: 100, max: 2000, step: 50 },
} as const;

/**
 * Editing state for the voice input (Audio) settings: every change is applied
 * locally and handed to `onSettingsSaved` right away. Shared by the Workbench
 * AudioPanel and Orbit's Voice input page.
 */
export function useAudioSettingsEditor(settings: AudioSettings, onSettingsSaved?: (settings: AudioSettings) => void) {
  const [audio, setAudio] = useState(settings);
  const [vocabularyQuery, setVocabularyQuery] = useState("");
  const [recordingTarget, setRecordingTarget] = useState<RecordingTarget | null>(null);
  const [vocabularyScope, setVocabularyScope] = useState<SettingsScope>("global");
  const [avoidScope, setAvoidScope] = useState<SettingsScope>("global");
  const [draftTerm, setDraftTerm] = useState("");
  const [draftHeard, setDraftHeard] = useState("");
  const [draftAvoid, setDraftAvoid] = useState("");
  const [draftPrompt, setDraftPrompt] = useState(settings.revisePromptGlobal);
  const [draftMinDuration, setDraftMinDuration] = useState(String(settings.minDuration));
  const [draftMaxDuration, setDraftMaxDuration] = useState(String(settings.maxDuration));
  const [draftPttActivationDelayMs, setDraftPttActivationDelayMs] = useState(
    String(settings.pttActivationDelayMs),
  );

  // Re-sync local edit drafts whenever the upstream `settings` prop changes
  // (e.g. saved by another panel). Uses the documented "Adjusting state on
  // prop change" pattern instead of an effect.
  // https://react.dev/reference/react/useState#storing-information-from-previous-renders
  const [lastSyncedSettings, setLastSyncedSettings] = useState(settings);
  if (lastSyncedSettings !== settings) {
    setLastSyncedSettings(settings);
    setAudio(settings);
    // Only a prompt saved elsewhere replaces what is being typed here.
    if (settings.revisePromptGlobal !== lastSyncedSettings.revisePromptGlobal) setDraftPrompt(settings.revisePromptGlobal);
    setDraftMinDuration(String(settings.minDuration));
    setDraftMaxDuration(String(settings.maxDuration));
    setDraftPttActivationDelayMs(String(settings.pttActivationDelayMs));
  }

  const onSettingsSavedRef = useRef(onSettingsSaved);
  useEffect(() => { onSettingsSavedRef.current = onSettingsSaved; }, [onSettingsSaved]);

  const patchAudioState = useCallback((updater: (prev: AudioSettings) => AudioSettings) => {
    setAudio((prev) => {
      const next = updater(prev);
      queueMicrotask(() => onSettingsSavedRef.current?.(next));
      return next;
    });
  }, []);

  const patchAudio = useCallback(<K extends keyof AudioSettings>(key: K, value: AudioSettings[K]) => {
    patchAudioState((prev) => ({ ...prev, [key]: value }));
  }, [patchAudioState]);

  const patchAudioFields = useCallback((patch: Partial<AudioSettings>) => {
    patchAudioState((prev) => ({ ...prev, ...patch }));
  }, [patchAudioState]);

  // Mirror PTT key changes into the keymap_overrides table so the binding is
  // visible / editable from Settings → Keyboard Shortcuts. Empty key clears
  // the override. The keymap dispatcher isn't the active path for PTT (the
  // raw keydown/keyup listener in GlobalAudioRecorder still owns that), so
  // a write-failure here doesn't break recording — just log and move on.
  const mirrorPTTToKeymap = useCallback(async (key: string) => {
    try {
      if (key) {
        await persistOverride({
          command_id: "audio.ptt.start",
          key,
          when_ctx: undefined,
          scope: undefined,
        });
      } else {
        await persistRemoveOverride("audio.ptt.start");
      }
    } catch (err) {
      console.error("[AudioPanel] mirror PTT → keymap failed:", err);
    }
  }, []);

  const commitMinDuration = useCallback(() => {
    const { min, max } = AUDIO_LIMITS.minDuration;
    const next = clampDraft(draftMinDuration, min, max, audio.minDuration);
    setDraftMinDuration(String(next));
    if (next !== audio.minDuration) patchAudio("minDuration", next);
  }, [audio.minDuration, draftMinDuration, patchAudio]);

  const commitMaxDuration = useCallback(() => {
    const { min, max } = AUDIO_LIMITS.maxDuration;
    const next = clampDraft(draftMaxDuration, min, max, audio.maxDuration);
    setDraftMaxDuration(String(next));
    if (next !== audio.maxDuration) patchAudio("maxDuration", next);
  }, [audio.maxDuration, draftMaxDuration, patchAudio]);

  const commitPttActivationDelay = useCallback(() => {
    const { min, max } = AUDIO_LIMITS.pttActivationDelayMs;
    const next = clampDraft(draftPttActivationDelayMs, min, max, audio.pttActivationDelayMs);
    setDraftPttActivationDelayMs(String(next));
    if (next !== audio.pttActivationDelayMs) patchAudio("pttActivationDelayMs", next);
  }, [audio.pttActivationDelayMs, draftPttActivationDelayMs, patchAudio]);

  useEffect(() => {
    if (!recordingTarget) return;

    const tapped = createDoubleTap();
    const handleTap = (event: KeyboardEvent) => {
      const code = recordingTarget === "toggle" ? tapped(event) : null;
      if (!code) return;
      patchAudioState((prev) => ({ ...prev, toggleShortcut: doubleTap(code) }));
      setRecordingTarget(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      handleTap(event);

      if (event.key === "Escape") {
        setRecordingTarget(null);
        return;
      }

      if (recordingTarget === "toggle") {
        const combo = formatShortcut(event);
        if (combo) {
          patchAudioState((prev) => ({ ...prev, toggleShortcut: combo }));
          setRecordingTarget(null);
        }
      } else {
        const key = formatPTTKey(event);
        if (key) {
          patchAudioState((prev) => ({ ...prev, pushToTalkKey: key }));
          void mirrorPTTToKeymap(key);
          setRecordingTarget(null);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("keyup", handleTap, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("keyup", handleTap, true);
    };
  }, [recordingTarget, patchAudioState, mirrorPTTToKeymap]);

  const toggleRecordingTarget = useCallback((target: RecordingTarget) => {
    setRecordingTarget((current) => (current === target ? null : target));
  }, []);

  const clearShortcut = useCallback((target: RecordingTarget) => {
    setRecordingTarget(null);
    if (target === "toggle") {
      patchAudio("toggleShortcut", "");
      return;
    }
    patchAudio("pushToTalkKey", "");
    void mirrorPTTToKeymap("");
  }, [mirrorPTTToKeymap, patchAudio]);

  const terms = useMemo(() => {
    const query = vocabularyQuery.trim().toLowerCase();
    return vocabularyTerms(audio, vocabularyScope)
      .filter(({ term, heard }) => [term, ...heard].some((form) => form.toLowerCase().includes(query)));
  }, [audio, vocabularyQuery, vocabularyScope]);

  const toggleTranscription = () => {
    setRecordingTarget(null);
    patchAudioState((prev) => (
      prev.enabled
        ? { ...prev, enabled: false, reviseEnabled: false }
        : { ...prev, enabled: true }
    ));
  };

  const toggleRevision = () => {
    if (!audio.enabled) return;
    patchAudioState((prev) => ({ ...prev, reviseEnabled: !prev.reviseEnabled }));
  };

  const togglePreferredLanguage = (language: string) => {
    patchAudioState((prev) => ({
      ...prev,
      preferredLanguages: prev.preferredLanguages.includes(language)
        ? prev.preferredLanguages.filter((item) => item !== language)
        : [...prev.preferredLanguages, language],
    }));
  };

  const addCustomLanguage = (language: string) => {
    patchAudioState((prev) => ({
      ...prev,
      preferredLanguages: [...prev.preferredLanguages, language],
    }));
  };

  const addVocabulary = () => {
    if (!draftTerm.trim()) return;
    patchAudioState((prev) => addTerm(prev, vocabularyScope, draftTerm.trim(), splitForms(draftHeard)));
    setDraftTerm("");
    setDraftHeard("");
    setVocabularyQuery("");
  };

  const addAvoided = () => {
    if (!draftAvoid.trim()) return;
    patchAudioState((prev) => withAvoided(prev, avoidScope, (words) => [...new Set([...words, ...splitForms(draftAvoid)])]));
    setDraftAvoid("");
  };

  // The revision instruction saves itself: shortly after typing pauses, and on blur.
  const commitPrompt = useCallback(() => {
    if (draftPrompt !== audio.revisePromptGlobal) patchAudio("revisePromptGlobal", draftPrompt);
  }, [audio.revisePromptGlobal, draftPrompt, patchAudio]);

  useEffect(() => {
    if (draftPrompt === audio.revisePromptGlobal) return;
    const timer = window.setTimeout(commitPrompt, 800);
    return () => window.clearTimeout(timer);
  }, [audio.revisePromptGlobal, commitPrompt, draftPrompt]);

  return {
    audio,
    patchAudio,
    patchAudioFields,
    toggleTranscription,
    toggleRevision,
    togglePreferredLanguage,
    addCustomLanguage,
    recordingTarget,
    toggleRecordingTarget,
    clearShortcut,
    durations: {
      minDuration: { draft: draftMinDuration, setDraft: setDraftMinDuration, commit: commitMinDuration },
      maxDuration: { draft: draftMaxDuration, setDraft: setDraftMaxDuration, commit: commitMaxDuration },
      pttActivationDelayMs: { draft: draftPttActivationDelayMs, setDraft: setDraftPttActivationDelayMs, commit: commitPttActivationDelay },
    },
    vocabulary: {
      scope: vocabularyScope,
      setScope: setVocabularyScope,
      query: vocabularyQuery,
      setQuery: setVocabularyQuery,
      draftTerm,
      setDraftTerm,
      draftHeard,
      setDraftHeard,
      terms,
      canAdd: Boolean(draftTerm.trim()),
      add: addVocabulary,
      remove: (term: string) => patchAudioState((prev) => removeTerm(prev, vocabularyScope, term)),
      removeHeard: (term: string, form: string) => patchAudioState((prev) => removeHeard(prev, vocabularyScope, term, form)),
    },
    avoid: {
      scope: avoidScope,
      setScope: setAvoidScope,
      draft: draftAvoid,
      setDraft: setDraftAvoid,
      words: avoidedWords(audio, avoidScope),
      canAdd: Boolean(draftAvoid.trim()),
      add: addAvoided,
      remove: (word: string) => patchAudioState((prev) => withAvoided(prev, avoidScope, (words) => words.filter((item) => item !== word))),
    },
    prompt: {
      draft: draftPrompt,
      setDraft: setDraftPrompt,
      commit: commitPrompt,
    },
  };
}

export type AudioSettingsEditor = ReturnType<typeof useAudioSettingsEditor>;
