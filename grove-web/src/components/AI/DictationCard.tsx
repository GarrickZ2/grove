import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion, MotionConfig } from "framer-motion";
import { Check, CircleAlert, Copy, LoaderCircle, X } from "lucide-react";
import type { IndicatorStatus } from "./GlobalAudioRecorder";
import type { DictationHost } from "./desktopDictation";
import { RecordingTime } from "./RecordingTime";
import { Waveform } from "./Waveform";
import "./dictation-card.css";

interface DictationCardProps {
  status: IndicatorStatus;
  /** The microphone isn't open yet. */
  opening: boolean;
  /** Seconds. */
  elapsed: number;
  /** Seconds after which the recording stops by itself. */
  limit: number;
  /** 0–255 per frequency band. */
  levels: Uint8Array | null;
  /** How much of the hold before recording has passed, 0–1. */
  warming: number;
  /** The settled text. */
  text: string;
  /** Words still open to change. */
  openText: string;
  message?: string | null;
  /** The card leaves by itself after this; a new id starts over. */
  countdown: { id: string; ms: number } | null;
  onFinish?: () => void;
  onCopy: (text: string) => void;
  onDismiss: () => void;
  /** Set in the dictation window, which is as large as the card. */
  onLayout?: DictationHost["onLayout"];
  /** Asks where the pointer is: a window in the background hears little of it. */
  pointerOver?: DictationHost["pointerOver"];
}

/** Room around the card for its shadow; dictation-card.css draws inside it. */
const MARGIN = 20;
/** Share of the screen (or window) the text may take before it scrolls. */
const MAX_TEXT = 0.4;

/** One recording, from the first word to where the text went. */
export function DictationCard(props: DictationCardProps) {
  const { status, onLayout } = props;
  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence onExitComplete={() => onLayout?.(null)}>
        {status !== "idle" ? <CardBody key="card" {...props} /> : null}
      </AnimatePresence>
    </MotionConfig>
  );
}

function CardBody({ status, opening, elapsed, limit, levels, warming, text, openText, message, countdown, onFinish, onCopy, onDismiss, onLayout, pointerOver }: DictationCardProps) {
  const card = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [hovered, setHovered] = useState(false);
  const [copied, setCopied] = useState(false);
  const busy = status !== "done" && status !== "error";
  const waiting = status === "processing" || status === "revising";
  const finishable = status === "recording" && Boolean(onFinish);
  const hasText = Boolean(text || openText);

  // The newest words stay in view unless the user scrolled up to read.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [text, openText]);

  useLayoutEffect(() => {
    const el = card.current;
    if (!el || !onLayout) return;
    const report = () => onLayout({ width: el.offsetWidth + 2 * MARGIN, height: el.offsetHeight + 2 * MARGIN, busy, finishable });
    report();
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, [onLayout, busy, finishable]);

  return (
    <motion.div
      ref={card}
      role="status"
      className={`dictation-card${hasText ? " has-text" : ""}${onLayout ? " is-window" : ""}`}
      data-status={status}
      data-opening={opening || undefined}
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 12 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      {hasText ? (
        <div
          ref={scroller}
          className="dictation-card-text"
          style={{ maxHeight: onLayout ? Math.round(window.screen.availHeight * MAX_TEXT) : `${MAX_TEXT * 100}vh` }}
          onScroll={(event) => {
            const el = event.currentTarget;
            following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
        >
          {text}{text && openText ? " " : ""}{openText ? <span>{openText}</span> : null}
        </div>
      ) : null}
      <div className="dictation-card-bar">
        {status === "warming" ? (
          <>
            <svg className="dictation-card-hold" viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="10" cy="10" r="8" />
              <circle cx="10" cy="10" r="8" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - warming} />
            </svg>
            <span className="dictation-card-message">Hold to record</span>
          </>
        ) : (
          <button type="button" className="dictation-card-button" aria-label={busy ? "Cancel recording" : "Dismiss"} onClick={onDismiss}><X /></button>
        )}
        {status === "recording" || waiting ? (
          <>
            <Waveform live={status === "recording" && !opening} levels={() => levels} />
            {waiting
              ? <span className="dictation-card-label">{status === "revising" ? "Revising" : "Transcribing"}</span>
              : <RecordingTime className="dictation-card-time" elapsed={elapsed} limit={limit} />}
          </>
        ) : status === "done" ? (
          <span className="dictation-card-message"><Check className="is-done" aria-hidden="true" />{message}</span>
        ) : status === "error" ? (
          <span className="dictation-card-message"><CircleAlert className="is-error" aria-hidden="true" />{message || "Transcription failed"}</span>
        ) : null}
        {waiting ? (
          <span className="dictation-card-button is-main" aria-hidden="true"><LoaderCircle className="dictation-card-spin" /></span>
        ) : finishable ? (
          <button type="button" className="dictation-card-button is-main" aria-label="Finish recording" onClick={onFinish}><Check /></button>
        ) : status === "done" || (status === "error" && text) ? (
          <button type="button" className="dictation-card-button is-main" aria-label="Copy text" onClick={() => { onCopy(text); setCopied(true); }}>{copied ? <Check /> : <Copy />}</button>
        ) : null}
      </div>
      {countdown ? <Countdown key={countdown.id} ms={countdown.ms} paused={hovered} pointerOver={pointerOver} failed={status === "error"} onEnd={onDismiss} /> : null}
    </motion.div>
  );
}

/** The line along the bottom edge that runs out; it waits while the pointer is on the card. */
function Countdown({ ms, paused, pointerOver, failed, onEnd }: { ms: number; paused: boolean; pointerOver?: DictationHost["pointerOver"]; failed: boolean; onEnd: () => void }) {
  const left = useRef(ms);
  const [share, setShare] = useState(1);
  const end = useRef(onEnd);
  useEffect(() => { end.current = onEnd; });
  const tick = useCallback((passed: number) => {
    left.current -= passed;
    setShare(Math.max(0, left.current / ms));
    if (left.current <= 0) end.current();
  }, [ms]);
  const over = useRef(false);
  useEffect(() => {
    if (!pointerOver) return;
    const ask = () => void pointerOver().then((now) => { over.current = now; }, () => { over.current = false; });
    ask();
    const timer = setInterval(ask, 150);
    return () => clearInterval(timer);
  }, [pointerOver]);
  useEffect(() => {
    if (paused && !pointerOver) return;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const passed = now - last;
      last = now;
      if (left.current > 0 && !over.current) tick(passed);
    }, 40);
    return () => clearInterval(timer);
  }, [paused, pointerOver, tick]);
  return <div className={`dictation-card-countdown${failed ? " is-error" : ""}`} style={{ transform: `scaleX(${share})` }} aria-hidden="true" />;
}
