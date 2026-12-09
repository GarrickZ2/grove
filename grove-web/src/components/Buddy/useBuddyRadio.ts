import { useEffect, useRef } from "react";
import { apiHostAt, appendHmacToUrl } from "../../api/client";
import type { RadioEvent } from "../../api/walkieTalkie";
import { useRadioEvents, type RadioEventCallbacks } from "../../hooks/useRadioEvents";
import { useBuddyAt } from "./buddyMachine";

/** The part of Radio the Buddy page listens to. */
export type BuddyRadioCallbacks = Pick<RadioEventCallbacks, "onEvent" | "onConnected" | "onChatStatus" | "onPromptSent">;

type Listener = { current: BuddyRadioCallbacks };
interface Channel { listeners: Set<Listener>; socket: WebSocket | null; retry: ReturnType<typeof setTimeout> | null; attempts: number }
const channels = new Map<string, Channel>();

function deliver(channel: Channel, event: RadioEvent) {
  for (const listener of channel.listeners) {
    listener.current.onEvent?.(event);
    if (event.type === "chat_status") listener.current.onChatStatus?.(event.project_id, event.task_id, event.chat_id, event.status, event);
    if (event.type === "prompt_sent") listener.current.onPromptSent?.(event.project_id, event.task_id);
  }
}

async function connect(base: string, channel: Channel) {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const url = await appendHmacToUrl(`${protocol}//${apiHostAt(base)}/api/v1/radio/events/ws`);
  if (channels.get(base) !== channel || channel.socket) return;
  const socket = new WebSocket(url);
  channel.socket = socket;
  socket.onopen = () => {
    channel.attempts = 0;
    for (const listener of channel.listeners) listener.current.onConnected?.();
  };
  socket.onmessage = (message) => {
    try { deliver(channel, JSON.parse(message.data) as RadioEvent); } catch { /* not an event */ }
  };
  socket.onclose = () => {
    channel.socket = null;
    if (channels.get(base) !== channel) return;
    const delay = Math.min(1000 * 2 ** channel.attempts, 30_000);
    channel.attempts += 1;
    channel.retry = setTimeout(() => { channel.retry = null; void connect(base, channel); }, delay);
  };
}

/**
 * Radio for the Buddy page: the window's own connection on its machine, and a
 * connection of the Buddy page's own when the Buddy in view is on another one.
 */
export function useBuddyRadio(callbacks: BuddyRadioCallbacks) {
  const at = useBuddyAt();
  useRadioEvents(at === null ? callbacks : {});
  const latest = useRef(callbacks);
  useEffect(() => { latest.current = callbacks; });
  useEffect(() => {
    if (at === null) return;
    let channel = channels.get(at);
    if (!channel) {
      channel = { listeners: new Set(), socket: null, retry: null, attempts: 0 };
      channels.set(at, channel);
    }
    const listener: Listener = latest;
    channel.listeners.add(listener);
    if (!channel.socket && !channel.retry) void connect(at, channel);
    const open = channel;
    return () => {
      open.listeners.delete(listener);
      if (open.listeners.size > 0) return;
      channels.delete(at);
      if (open.retry) clearTimeout(open.retry);
      open.socket?.close();
    };
  }, [at]);
}
