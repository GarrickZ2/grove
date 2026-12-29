import { useCallback, useEffect, useRef, useState } from "react";
import type { CallVoice, CallVoiceModel } from "../../../../api/call";

/** A language's name in the user's own language, else the one ElevenLabs gives. */
export function languageName(code: string, fallback = code): string {
  try {
    return new Intl.DisplayNames([navigator.language], { type: "language" }).of(code) ?? fallback;
  } catch {
    return fallback;
  }
}

export const words = (value: string) => value.replace(/_/g, " ");

/** Short labels for a voice: language, accent, gender, age, use. */
export function voiceTags(voice: CallVoice): string[] {
  return [
    voice.language ? languageName(voice.language) : "",
    voice.accent && voice.accent !== "standard" ? words(voice.accent) : "",
    words(voice.gender),
    words(voice.age),
    words(voice.use_case),
  ].filter(Boolean);
}

/** One preview playing at a time, across the page and the library. */
export function useVoicePreview() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(() => () => { audioRef.current?.pause(); }, []);
  const toggle = useCallback((voice: CallVoice) => {
    audioRef.current?.pause();
    if (playing === voice.voice_id || !voice.preview_url) { setPlaying(null); return; }
    const audio = new Audio(voice.preview_url);
    audioRef.current = audio;
    audio.onended = () => setPlaying(null);
    audio.play().then(() => setPlaying(voice.voice_id), () => setPlaying(null));
  }, [playing]);
  return { playing, toggle };
}

/** The voice models an Agent may use. Flash and Turbo come first: v2 for
 *  English and v2.5 for every other language. Mirrors `agent_tts_model` on the
 *  server. */
export function agentModels(language: string): string[] {
  return [
    ...(!language || language === "en" ? ["eleven_flash_v2", "eleven_turbo_v2"] : ["eleven_flash_v2_5", "eleven_turbo_v2_5"]),
    "eleven_v4_turbo",
    "eleven_v4",
    "eleven_v3_conversational",
    "eleven_multilingual_v2",
  ];
}

const base = (code: string) => code.toLowerCase().split("-")[0];

/** The account's models an Agent can speak this language with. */
export function usableModels(language: string, models: CallVoiceModel[]): CallVoiceModel[] {
  const allowed = agentModels(language);
  return models
    .filter((model) => allowed.includes(model.model_id)
      && (!language || !model.languages.length || model.languages.some((item) => base(item.code) === base(language))))
    .sort((a, b) => allowed.indexOf(a.model_id) - allowed.indexOf(b.model_id));
}

/** `wanted` when it can speak the language, else the same kind in the version it needs, else one that can. */
export function agentModel(language: string, wanted: string, models: CallVoiceModel[]): string {
  const usable = usableModels(language, models).map((model) => model.model_id);
  const sameKind = agentModels(language)[wanted.includes("flash") || !wanted.includes("turbo") ? 0 : 1];
  return usable.includes(wanted) ? wanted : usable.includes(sameKind) ? sameKind : usable[0] ?? sameKind;
}
