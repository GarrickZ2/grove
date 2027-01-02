import { AudioLines, Cpu, History, Phone, Volume2, type LucideIcon } from "lucide-react";

export type VoicePageId = "voice" | "transcripts" | "call" | "avoice" | "providers";

export interface VoicePageMeta {
  title: string;
  icon: LucideIcon;
  /** Scroll anchors rendered by the page (`anchorId` on its Groups). */
  subs: { id: string; label: string }[];
  keywords: string[];
}

/** Nav / search registration for the "Voice & AI" group of Orbit Settings. */
export const VOICE_PAGE_META: Record<VoicePageId, VoicePageMeta> = {
  voice: {
    title: "Voice input",
    icon: AudioLines,
    subs: [
      { id: "recognition", label: "Recognition" },
      { id: "shortcuts", label: "Shortcuts" },
      { id: "vocabulary", label: "Vocabulary" },
      { id: "revision", label: "Revision" },
    ],
    keywords: ["audio", "transcription", "speech to text", "dictation", "microphone", "push to talk", "revise", "languages", "live", "realtime", "scribe", "preferred terms", "forbidden terms", "replacements", "heard as", "words to avoid", "global dictation", "mute"],
  },
  transcripts: {
    title: "Transcripts",
    icon: History,
    subs: [
      { id: "statistics", label: "Statistics" },
      { id: "recent", label: "Recent" },
    ],
    keywords: ["dictation", "voice input", "history", "recent transcripts", "statistics", "words", "speaking time", "copy"],
  },
  call: {
    title: "Call",
    icon: Phone,
    subs: [],
    keywords: ["voice call", "talk", "speak", "elevenlabs", "voices", "realtime", "conversation"],
  },
  avoice: {
    title: "Agent voice",
    icon: Volume2,
    subs: [{ id: "profiles", label: "Speaking profiles" }],
    keywords: ["agent voice", "speaking profiles", "tts", "text to speech", "read aloud", "elevenlabs", "voices", "preview", "sessions"],
  },
  providers: {
    title: "AI providers",
    icon: Cpu,
    subs: [],
    keywords: ["openai", "openrouter", "groq", "together", "fireworks", "elevenlabs", "models", "api key", "base url", "llm", "connection"],
  },
};
