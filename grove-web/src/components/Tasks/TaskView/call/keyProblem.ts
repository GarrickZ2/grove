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
  return message || "ElevenLabs didn't accept this key.";
}
