/**
 * Why ElevenLabs refused the key. A restricted key is a real key missing a
 * permission, so its own words say which one instead of "didn't accept".
 */
export function keyProblem(message: string): string {
  const json = message.indexOf("{");
  try {
    const detail = json >= 0 ? JSON.parse(message.slice(json))?.detail : undefined;
    if (detail?.status === "invalid_api_key") return "ElevenLabs didn't accept this key.";
    if (typeof detail?.message === "string" && detail.message) return detail.message;
  } catch { /* not JSON: fall through */ }
  if (isKeyRefused(message)) return "ElevenLabs didn't accept this key.";
  return message || "ElevenLabs didn't accept this key.";
}

/** The server words a refused key as "ElevenLabs returned HTTP 401: …". */
export function isKeyRefused(message: string): boolean {
  return /HTTP 401\b|invalid_api_key|invalid api key/i.test(message);
}
