import { useEffect, useState } from "react";
import { apiAt } from "../../api/client";
import { compactConversationText } from "../../components/Tasks/TaskView/conversationPreview";

/**
 * A Session's last turn as a card shows it: what the user (or a Routine) asked,
 * the Agent's reply, how many tools it ran and when it ended. Read from the
 * Session's own history, one turn only, a few Sessions at a time, and cached
 * until the Session's last activity changes.
 */
export interface TurnPreview {
  prompt: string;
  reply: string;
  tools: number;
  /** When the turn ended (ms), null while it runs or when unknown. */
  endedAt: number | null;
  /** The turn stopped on an error or was cancelled. */
  failed: boolean;
}

interface HistoryEvent { type?: string; text?: string; message_id?: string; stop_reason?: string; end_ts?: number }

/** Markdown read as plain text: a card shows words, not syntax. */
export function plainText(markdown: string): string {
  const lines = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .split("\n")
    // Table rules carry no words; table rows read as cells joined by a dot.
    .filter((line) => !/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line))
    .map((line) => (/^\s*\|.*\|\s*$/.test(line)
      ? line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim()).filter(Boolean).join(" · ")
      : line));
  return lines.join("\n")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/(\*\*|__|~~)(\S(?:.*?\S)?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** An envelope is written for Agents; one that repeats it means nothing here. */
const ENVELOPE = /<grove-meta>\s*\{[\s\S]*?\}\s*<\/grove-meta>/g;

/** The last turn of a history window. Exported for tests. */
export function previewFromEvents(events: HistoryEvent[]): TurnPreview | null {
  let start = -1;
  for (let i = events.length - 1; i >= 0; i--) if (events[i].type === "user_message") { start = i; break; }
  if (start < 0 && !events.length) return null;
  const turn = events.slice(Math.max(start, 0));
  const prompt = start >= 0 ? plainText(compactConversationText(turn[0].text ?? "", 400)).slice(0, 240) : "";
  // The reply is the Agent's last message in the turn; earlier ones were narration between tools.
  const chunks = turn.filter((event) => event.type === "message_chunk" && event.text);
  const lastId = chunks.length ? chunks[chunks.length - 1].message_id : undefined;
  const reply = plainText(chunks.filter((event) => event.message_id === lastId).map((event) => event.text).join("").replace(ENVELOPE, "")).slice(0, 420);
  const complete = [...turn].reverse().find((event) => event.type === "complete");
  const stop = complete?.stop_reason ?? "";
  return {
    prompt,
    reply,
    tools: turn.filter((event) => event.type === "tool_call").length,
    endedAt: complete?.end_ts ? complete.end_ts * 1000 : null,
    failed: !!complete && stop !== "" && stop !== "EndTurn" && stop !== "end_turn",
  };
}

const cache = new Map<string, { stamp: string; preview: TurnPreview | null }>();
const waiting = new Map<string, Promise<TurnPreview | null>>();
const queue: (() => void)[] = [];
let running = 0;
const LIMIT = 4;

function schedule<T>(run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running++;
      run().then(resolve, reject).finally(() => { running--; queue.shift()?.(); });
    };
    if (running < LIMIT) start(); else queue.push(start);
  });
}

export interface PreviewTarget {
  key: string;
  base: string | null;
  projectId: string;
  taskId: string;
  chatId: string;
  /** Changes whenever the Session has new activity. */
  stamp: string;
}

function load(target: PreviewTarget): Promise<TurnPreview | null> {
  const id = `${target.key}@${target.stamp}`;
  const pending = waiting.get(id);
  if (pending) return pending;
  const path = `/api/v1/projects/${encodeURIComponent(target.projectId)}/tasks/${encodeURIComponent(target.taskId)}/chats/${encodeURIComponent(target.chatId)}/history?offset=0&recent_turns=1&include_media=false&include_tool_details=false`;
  const promise = schedule(() => apiAt(target.base).get<{ events: HistoryEvent[] }>(path))
    .then((response) => previewFromEvents(response.events ?? []))
    .catch(() => null)
    .then((preview) => { cache.set(target.key, { stamp: target.stamp, preview }); waiting.delete(id); return preview; });
  waiting.set(id, promise);
  return promise;
}

/** The preview for a Session while `enabled` (the card is on screen); undefined until read. */
export function useTurnPreview(target: PreviewTarget, enabled: boolean): TurnPreview | null | undefined {
  const cached = cache.get(target.key);
  const fresh = cached && cached.stamp === target.stamp ? cached.preview : undefined;
  const [, setVersion] = useState(0);
  const { key, stamp } = target;
  useEffect(() => {
    if (!enabled || fresh !== undefined) return;
    let cancelled = false;
    void load(target).then(() => { if (!cancelled) setVersion((v) => v + 1); });
    return () => { cancelled = true; };
    // `target` is identified by key and stamp.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key, stamp, fresh]);
  return fresh ?? cached?.preview ?? undefined;
}
