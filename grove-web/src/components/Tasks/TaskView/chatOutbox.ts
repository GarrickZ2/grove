// Messages whose Chat closed before they reached the server. They are
// delivered from here, over a connection of their own, whatever page is open.
// The server knows a message by its id, so one that did arrive is not repeated.
import { apiHostAt, appendHmacToUrl } from "../../../api/client";
import { releaseUploads, uploadAttachments, type UploadTarget } from "./attachmentUploads";
import type { Attachment } from "./chatAttachments";

export interface OutgoingMessage {
  id: string;
  text: string;
  config: unknown;
  sentAt: number;
  attachments: Attachment[];
}

export type OutboxState = "sending" | "delivered" | "failed";
interface Entry {
  target: UploadTarget;
  message: OutgoingMessage;
  state: OutboxState;
  error?: string;
  stop: AbortController;
}

/** An Agent may have to be installed first. */
const READY_MS = 5 * 60_000;
const CONFIRM_MS = 20_000;

const entries = new Map<string, Entry>();
/** Messages to one Session go out in the order they were written. */
const lanes = new Map<string, Promise<void>>();
const listeners = new Set<(id: string) => void>();

export function subscribeOutbox(listener: (id: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function outboxEntry(id: string): { state: OutboxState; error?: string; attachments: Attachment[] } | undefined {
  const entry = entries.get(id);
  return entry && { state: entry.state, error: entry.error, attachments: entry.message.attachments };
}

function settle(entry: Entry, state: OutboxState, error?: string) {
  if (entries.get(entry.message.id) !== entry) return;
  entry.state = state;
  entry.error = error;
  listeners.forEach((listener) => listener(entry.message.id));
}

/** Keep a message that failed, files and all, for its Chat to offer again. */
export function keepFailed(target: UploadTarget, message: OutgoingMessage, error?: string) {
  entries.set(message.id, { target, message, state: "failed", error, stop: new AbortController() });
}

/** Take over a message its Chat can no longer deliver. */
export function deliverLater(target: UploadTarget, message: OutgoingMessage, wire: (attachments: Attachment[]) => unknown[]) {
  const entry: Entry = { target, message, state: "sending", stop: new AbortController() };
  entries.set(message.id, entry);
  const lane = `${target.at ?? ""} ${target.chatId}`;
  const turn = (lanes.get(lane) ?? Promise.resolve()).then(async () => {
    if (entry.stop.signal.aborted) return;
    try {
      const files = message.attachments;
      const attachments = await uploadAttachments(target, message.id, files);
      entry.stop.signal.throwIfAborted();
      releaseUploads(target.chatId, files);
      message.attachments = attachments;
      await send(entry, wire(attachments));
      settle(entry, "delivered");
    } catch (error) {
      settle(entry, "failed", (error as { message?: string } | null)?.message || "Send failed.");
    }
  });
  lanes.set(lane, turn);
  void turn.then(() => { if (lanes.get(lane) === turn) lanes.delete(lane); });
}

/** The Chat is done with a message, or takes it back to send, edit or cancel. */
export function dropFromOutbox(id: string) {
  const entry = entries.get(id);
  if (!entry) return;
  entries.delete(id);
  entry.stop.abort();
}

async function send({ target, message, stop }: Entry, attachments: unknown[]): Promise<void> {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const url = await appendHmacToUrl(
    `${protocol}//${apiHostAt(target.at)}/api/v1/projects/${target.projectId}/tasks/${target.taskId}/chats/${target.chatId}/ws`,
  );
  stop.signal.throwIfAborted();
  const ws = new WebSocket(url);
  let timer: number | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = (reason: string) => reject(new Error(reason));
      const limit = (ms: number, reason: string) => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => fail(reason), ms);
      };
      limit(READY_MS, "The Agent did not become ready.");
      stop.signal.addEventListener("abort", () => fail("Sending cancelled."), { once: true });
      let busy = false;
      let sent = false;
      let lastError: string | undefined;
      ws.onclose = () => fail(lastError || "Connection lost before delivery was confirmed.");
      ws.onmessage = (event) => {
        let data;
        try { data = JSON.parse(event.data); } catch { return; }
        if (data?.type === "busy") busy = data.value === true;
        else if (data?.type === "remote_session") fail("This session is open in another Grove.");
        else if (data?.type === "error") lastError = data.message;
        else if (data?.type === "input_rejected" && data.client_message_id === message.id) fail(data.message || "Send failed.");
        else if (data?.type === "input_accepted" && data.client_message_id === message.id) resolve();
        else if (data?.type === "session_ready" && !sent) {
          sent = true;
          // Whether a turn is going on comes right after.
          window.setTimeout(() => {
            if (stop.signal.aborted || ws.readyState !== WebSocket.OPEN) return;
            limit(CONFIRM_MS, "Delivery confirmation timed out.");
            ws.send(JSON.stringify({
              type: busy ? "queue_message" : "prompt",
              client_message_id: message.id,
              sent_at: message.sentAt,
              retry: true,
              text: message.text,
              attachments,
              config: message.config,
            }));
          }, 200);
        }
      };
    });
  } finally {
    window.clearTimeout(timer);
    ws.onclose = ws.onmessage = null;
    ws.close();
  }
}
