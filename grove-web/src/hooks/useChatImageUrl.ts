import { appendHmacToUrl, getMachineApiBase } from "../api/client";
import { useEffect, useState } from "react";
import { useAuthenticatedFileUrl } from "./useAuthenticatedFileUrl";

/**
 * What to show an image of a conversation with: its own data, or where the
 * server keeps it (`src`). Null until ready. An `<img>` can't sign a request
 * to another machine, so there (`at`, or a paired one) the bytes are fetched.
 */
export function useChatImageUrl({ data, mimeType, src }: { data?: string; mimeType: string; src?: string }, at?: string | null): { url: string | null; error: boolean } {
  const stored = data ? null : src ?? null;
  const away = Boolean(at || getMachineApiBase());
  const [signed, setSigned] = useState<{ src: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!stored || away) return;
    let alive = true;
    appendHmacToUrl(stored).then((url) => { if (alive) setSigned({ src: stored, url }); }, () => { if (alive) setSigned({ src: stored, url: null }); });
    return () => { alive = false; };
  }, [stored, away]);
  const fetched = useAuthenticatedFileUrl(away ? stored : null, at);
  if (data) return { url: `data:${mimeType};base64,${data}`, error: false };
  if (away) return fetched;
  return signed && signed.src === stored ? { url: signed.url, error: signed.url === null } : { url: null, error: false };
}
