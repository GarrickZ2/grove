import { appendHmacToUrl, getApiHost, getHomeApiBase } from "./client";
import type { RadioEvent } from "./walkieTalkie";

const RETRY_MS = 3000;
const LONGEST_RETRY_MS = 30_000;

/**
 * Events of the server this window belongs to, while it shows another machine:
 * the app's own event connection is that machine's then. Returns its end.
 */
export function listenAtHome(onEvent: (event: RadioEvent) => void, onConnected: () => void): () => void {
  let socket: WebSocket | null = null;
  let timer = 0;
  let failures = 0;
  let ended = false;
  const again = () => {
    if (ended) return;
    timer = window.setTimeout(() => { void open(); }, Math.min(RETRY_MS * 2 ** failures, LONGEST_RETRY_MS));
    failures += 1;
  };
  const open = async () => {
    const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
    let url: string;
    try { url = await appendHmacToUrl(`${scheme}//${getApiHost(getHomeApiBase() || null)}/api/v1/radio/events/ws`); } catch { again(); return; }
    if (ended) return;
    socket = new WebSocket(url);
    socket.onopen = () => { failures = 0; onConnected(); };
    socket.onmessage = (message) => {
      if (ended) return;
      let event: RadioEvent;
      try { event = JSON.parse(message.data) as RadioEvent; } catch { return; }
      onEvent(event);
    };
    socket.onclose = again;
  };
  void open();
  return () => {
    ended = true;
    window.clearTimeout(timer);
    socket?.close();
  };
}
