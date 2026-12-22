import { useEffect, useRef, useState } from "react";

/**
 * Reveal `target` character-by-character at a smooth rate so chunked
 * WS streams feel like a typewriter rather than text appearing in stutters.
 *
 * Adaptive rate: clears the current backlog within ~`targetLatencyMs`,
 * so small chunks reveal slowly (typewriter feel) while large bursts
 * catch up quickly (don't fall hopelessly behind during fast streams).
 *
 * When `instant` is true (message complete, or non-streaming message
 * loaded from history), the full target is shown immediately.
 */
export function useTypewriter(
  target: string,
  instant: boolean,
  targetLatencyMs = 300,
): string {
  // We track only "how many chars to reveal"; the displayed string is
  // derived. This avoids storing a duplicate of `target` in state and
  // sidesteps the React lint that complains about syncing state in
  // effects.
  const [revealed, setRevealed] = useState<number>(0);
  const targetRef = useRef(target);

  // Sync target ref + reset reveal counter when a new target replaces (not
  // extends) the previous one — prevents `newTarget.slice(0, oldRevealed)`
  // garbled-flash on stream resets.
  useEffect(() => {
    const prev = targetRef.current;
    targetRef.current = target;
    if (
      target.length > 0 &&
      !target.startsWith(prev.slice(0, Math.min(prev.length, target.length)))
    ) {
      // Reset reveal counter on stream replacement (not extension). This is the
      // documented "Adjusting state when a prop changes" pattern, expressed here
      // as an effect because we also need to update targetRef in the same step.
      setRevealed(0);
    }
  }, [target]);

  // Drive the reveal animation, one frame at a time: a frame that leaves text
  // hidden re-runs this effect, and so does new text. Nothing runs in between.
  // If the target shrank below the revealed length (message replaced rather
  // than extended), the frame clamps it back into range.
  const lastFrameRef = useRef(0);
  const pending = !instant && revealed !== target.length;
  useEffect(() => {
    if (!pending) {
      lastFrameRef.current = 0;
      return;
    }
    if (lastFrameRef.current === 0) lastFrameRef.current = performance.now();
    const frame = requestAnimationFrame(() => {
      const now = performance.now();
      const dt = now - lastFrameRef.current;
      lastFrameRef.current = now;
      setRevealed((cur) => {
        const length = targetRef.current.length;
        if (cur >= length) return length;
        // Reveal enough chars to burn down the lag over targetLatencyMs.
        // Floor of 1/frame keeps the typewriter feel even when lag is tiny.
        const toReveal = Math.max(1, Math.ceil(((length - cur) / targetLatencyMs) * dt));
        return Math.min(length, cur + toReveal);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [pending, revealed, target, targetLatencyMs]);

  // Instant mode: the caller wants the full text immediately. Otherwise
  // slice to the revealed length.
  return instant ? target : target.slice(0, revealed);
}
