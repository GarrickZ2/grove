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

