// How a call is shown: its name, its summary from the voice service, and how
// much talking there was when.

import { useEffect, useState } from "react";
import { getCallSummary, type CallSummary } from "../../../../api/call";
import type { CallLine } from "./useAgentCall";
import type { CallRecord } from "./callLogs";

/** Title and summary from the voice service, once it has gone over the call. */
export function useCallSummary(conversationId: string): CallSummary | null {
  const [summary, setSummary] = useState<{ id: string; value: CallSummary } | null>(null);
  useEffect(() => {
    if (!conversationId) return;
    let cancelled = false;
    let timer: number | undefined;
    let tries = 0;
    const load = () => {
      getCallSummary(conversationId).then((value) => {
        if (cancelled) return;
        setSummary({ id: conversationId, value });
        if (value.processing && ++tries < 8) timer = window.setTimeout(load, 6000);
      }, () => undefined);
    };
    load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [conversationId]);
  return summary?.id === conversationId ? summary.value : null;
}

/** A call's name: the voice service's title, else what was first asked for. */
export function callTitle(call: Pick<CallRecord, "requests" | "lines">, summary: CallSummary | null): string {
  if (summary?.title) return summary.title;
  const asked = call.requests[0]?.text ?? call.lines.find((line) => line.role === "user")?.text ?? "";
  const flat = asked.replace(/\s+/g, " ").trim();
  return flat ? (flat.length > 60 ? `${flat.slice(0, 60)}…` : flat) : "Call";
}

function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** How much talking there was across the call, in `count` slices. Lines carry
 *  only when they started, so each runs until the next one or as long as its
 *  words take to say, whichever comes first. */
export function speechLevels(lines: readonly CallLine[], startedAt: number, endedAt: number, count: number): number[] {
  const span = Math.max(1, endedAt - startedAt);
  const covered = new Array<number>(count).fill(0);
  const jitter = new Array<number>(count).fill(0);
  lines.forEach((line, i) => {
    const from = Math.max(0, line.at - startedAt);
    const next = lines[i + 1] ? Math.max(from, lines[i + 1].at - startedAt) : span;
    const to = Math.min(next, from + Math.max(1200, line.text.length * 65), span);
    const seed = hash(line.text);
    for (let b = Math.floor((from / span) * count); b < count && (b / count) * span < to; b++) {
      const lo = (b / count) * span;
      const hi = ((b + 1) / count) * span;
      covered[b] += Math.max(0, Math.min(hi, to) - Math.max(lo, from)) / (hi - lo);
      jitter[b] = ((seed >> (b % 24)) & 0xff) / 255;
    }
  });
  return covered.map((c, b) => (c <= 0.02 ? 0 : Math.min(1, 0.35 + 0.65 * Math.min(1, c) * (0.55 + 0.45 * jitter[b]))));
}

