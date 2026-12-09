import { useCallback, useEffect, useRef, useState } from "react";
import type { CallVoice } from "../../../../api/call";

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


/** The voice models an Agent may use: ElevenLabs takes only Flash or Turbo,
 *  v2 for English and v2.5 for every other language. Flash first. */
export function agentModels(language: string): [string, string] {
  return !language || language === "en"
    ? ["eleven_flash_v2", "eleven_turbo_v2"]
    : ["eleven_flash_v2_5", "eleven_turbo_v2_5"];
}

/** `wanted` when the language allows it, else the same kind in the version it needs. */
export function agentModel(language: string, wanted: string): string {
  const allowed = agentModels(language);
  return allowed.includes(wanted) ? wanted : wanted.includes("turbo") ? allowed[1] : allowed[0];
}
