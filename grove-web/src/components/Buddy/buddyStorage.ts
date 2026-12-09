export function readBuddyPreference(key: string, fallback = ""): string {
  try { return localStorage.getItem(`grove-buddy-${key}`) ?? fallback; } catch { return fallback; }
}
/** Which Buddy or group is selected is kept per machine: `at` as in the Buddy page. */
export const selectionKey = (kind: "selected" | "selected-group", at: string | null) => (at === null ? kind : `${kind}@${at}`);
export function writeBuddyPreference(key: string, value: string): void {
  try { localStorage.setItem(`grove-buddy-${key}`, value); } catch { /* Optional viewer preference. */ }
}
