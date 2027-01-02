/** 72_000 → "1 min", 6_720_000 → "1 h 52 min" */
export function formatSpeaking(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** 72_000 → "1:12" */
export function formatRecording(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export const wordsPerMinute = (words: number, ms: number) => ms > 0 ? Math.round(words / (ms / 60_000)).toLocaleString() : "—";
