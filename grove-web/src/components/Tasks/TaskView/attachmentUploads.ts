// Uploads of attached files. They belong to the page, not to the Chat on
// screen: one goes on when the Chat closes, and is not sent twice.
import { useSyncExternalStore } from "react";
import { uploadChatAttachment } from "../../../api";
import { readFileAsBase64, type Attachment } from "./chatAttachments";

export interface UploadTarget {
  projectId: string;
  taskId: string;
  chatId: string;
  /** The server it is on; null for the one this window shows. */
  at?: string | null;
}

interface Upload {
  result: Promise<Attachment>;
  abort: AbortController;
}

const uploads = new WeakMap<File, Map<string, Upload>>();
/** How much of a file has gone out, 0..1; null while that can't be told. By message and label. */
const progress = new Map<string, number | null>();
const listeners = new Set<() => void>();

const progressKey = (messageId: string, label: string) => `${messageId} ${label}`;

function setProgress(key: string, fraction: number | null | undefined) {
  // Whole percents: the bar needs no more, and a fast upload reports far more often.
  const next = typeof fraction === "number" ? Math.floor(fraction * 100) / 100 : fraction;
  if (next === undefined ? !progress.delete(key) : progress.has(key) && progress.get(key) === next) return;
  if (next !== undefined) progress.set(key, next);
  listeners.forEach((listener) => listener());
}

/** Upload one attachment's file, or join the upload already going on. */
function uploadAttachment(target: UploadTarget, messageId: string, attachment: Attachment): Promise<Attachment> {
  const file = attachment.pendingFile;
  if (!file) {
    return attachment.type === "resource" && !attachment.uri
      ? Promise.reject(new Error("This file is no longer available. Edit the message and attach it again."))
      : Promise.resolve(attachment);
  }
  const known = uploads.get(file) ?? new Map<string, Upload>();
  uploads.set(file, known);
  const running = known.get(target.chatId);
  if (running) return running.result;

  const key = progressKey(messageId, attachment.label);
  const abort = new AbortController();
  const forget = () => {
    if (known.get(target.chatId)?.abort !== abort) return;
    known.delete(target.chatId);
    if (known.size === 0) uploads.delete(file);
  };
  const result = (async () => {
    setProgress(key, null);
    try {
      const data = await readFileAsBase64(file);
      abort.signal.throwIfAborted();
      const saved = await uploadChatAttachment(target.projectId, target.taskId, target.chatId, {
        name: file.name,
        mime_type: file.type || undefined,
        data,
      }, target.at, { onProgress: (fraction) => setProgress(key, fraction), signal: abort.signal });
      return {
        ...attachment,
        uri: saved.uri,
        name: saved.name,
        mimeType: saved.mime_type ?? attachment.mimeType,
        size: saved.size,
        pendingFile: undefined,
      };
    } catch (error) {
      forget();
      throw error;
    } finally {
      setProgress(key, undefined);
    }
  })();
  known.set(target.chatId, { result, abort });
  return result;
}

/** Every attachment of a message as it can be sent, its files uploaded. */
export function uploadAttachments(target: UploadTarget, messageId: string, attachments: Attachment[]): Promise<Attachment[]> {
  return Promise.all(attachments.map((attachment) => uploadAttachment(target, messageId, attachment)));
}

/** The message was sent or withdrawn: forget its uploads, and stop those still going on. */
export function releaseUploads(chatId: string, attachments: Attachment[]) {
  for (const { pendingFile } of attachments) {
    const known = pendingFile && uploads.get(pendingFile);
    const upload = known?.get(chatId);
    if (!known || !upload) continue;
    known.delete(chatId);
    if (known.size === 0) uploads.delete(pendingFile);
    upload.abort.abort();
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Undefined when nothing is being uploaded; null when it is, but not how far. */
export function useUploadProgress(messageId: string | undefined, label: string): number | null | undefined {
  return useSyncExternalStore(subscribe, () => messageId === undefined ? undefined : progress.get(progressKey(messageId, label)));
}
