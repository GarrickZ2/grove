/**
 * useStreamingTranscription — AudioWorklet + WebSocket streaming STT hook.
 *
 * Captures microphone PCM via an AudioWorklet (16 kHz mono f32), streams it to
 * the backend over WebSocket, and surfaces a live transcript that updates as
 * the user speaks:
 *   - `finalizedSentences` — stable, frozen sentences (never rewritten).
 *   - `currentText` — the sentence being spoken; replaced wholesale on each
 *     backend update, so earlier mis-recognized words get corrected live.
 *
 * On `stop()` the backend assembles the full text (and an optional revision)
 * and returns it. Mirrors `useAudioRecorder`'s shape so callers can switch
 * between batch and streaming modes with minimal branching.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { appendHmacToUrl } from '../api/client';
import { createSpeechGate, loudness } from './speech';
import { openMicrophone } from './microphone';
import { transcribeStreamWsUrl, type StreamServerMsg } from '../api/ai';

export type StreamStatus = 'idle' | 'recording' | 'finishing' | 'error';

export interface StreamingResult {
  full: string;
  revised?: string;
}

export interface StreamingTranscriptionResult {
  status: StreamStatus;
  elapsed: number;
  finalizedSentences: string[];
  currentText: string;
  /** The full text while it is being revised. */
  revisingText: string | null;
  frequencyData: Uint8Array | null;
  error: string | null;
  start: () => Promise<void>;
  stop: () => Promise<StreamingResult | null>;
  cancel: () => void;
}

/** Ten seconds from before the first sure word, in case it began quietly. */
const KEPT_FRAMES = 200;

interface Options {
  projectId?: string;
  /** Max seconds before the stream auto-finishes. 0 = no limit. */
  maxDuration?: number;
  onMaxReached?: (result: StreamingResult | null) => void;
  /** Nobody spoke: nothing was sent anywhere. */
  onSilent?: (seconds: number) => void;
}

export function useStreamingTranscription(options: Options = {}): StreamingTranscriptionResult {
  const { projectId, maxDuration = 0, onMaxReached, onSilent } = options;

  const [status, setStatus] = useState<StreamStatus>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [finalizedSentences, setFinalizedSentences] = useState<string[]>([]);
  const [currentText, setCurrentText] = useState('');
  const [revisingText, setRevisingText] = useState<string | null>(null);
  const [frequencyData, setFrequencyData] = useState<Uint8Array | null>(null);
  const [error, setError] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const nodeRef = useRef<AudioWorkletNode | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  /** Sound (and the end) from before the socket was open; it opens once someone speaks. */
  const unsentRef = useRef<(ArrayBuffer | string)[]>([]);
  const rafRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startTimeRef = useRef(0);
  // Guards re-entrant start() (rapid double-trigger) from spinning up a second
  // AudioContext before the previous one finishes closing.
  const startingRef = useRef(false);

  // Latest assembled transcript snapshot (used as a fallback if `Done` never arrives).
  const finalizedRef = useRef<string[]>([]);
  const currentRef = useRef('');
  // Resolver for the pending stop() promise — fulfilled by the `Done` message.
  const doneResolveRef = useRef<((r: StreamingResult | null) => void) | null>(null);
  const doneTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // True once a `done` was received — used to suppress the spurious onerror
  // that fires during the WS close handshake.
  const doneReceivedRef = useRef(false);

  const onMaxReachedRef = useRef(onMaxReached);
  useEffect(() => { onMaxReachedRef.current = onMaxReached; }, [onMaxReached]);
  const onSilentRef = useRef(onSilent);
  useEffect(() => { onSilentRef.current = onSilent; }, [onSilent]);
  const spokenRef = useRef(false);

  const cleanupMedia = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (timerRef.current) clearInterval(timerRef.current);
    nodeRef.current?.disconnect();
    nodeRef.current = null;
    analyserRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
  }, []);

  const closeWs = useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    unsentRef.current = [];
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      try { ws.close(); } catch { /* ignore */ }
    }
  }, []);

  const send = useCallback((message: ArrayBuffer | string) => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(message);
    else if (!ws || ws.readyState === WebSocket.CONNECTING) unsentRef.current.push(message);
  }, []);

  const fullCleanup = useCallback(() => {
    cleanupMedia();
    closeWs();
    if (doneTimeoutRef.current) clearTimeout(doneTimeoutRef.current);
    doneTimeoutRef.current = null;
    setFrequencyData(null);
  }, [cleanupMedia, closeWs]);

  useEffect(() => {
    return () => { fullCleanup(); };
  }, [fullCleanup]);

  const startFrequencyUpdates = useCallback(() => {
    const tick = () => {
      if (!analyserRef.current) return;
      const data = new Uint8Array(analyserRef.current.frequencyBinCount);
      analyserRef.current.getByteFrequencyData(data);
      setFrequencyData(data.slice(0, 32));
      rafRef.current = requestAnimationFrame(tick);
    };
    tick();
  }, []);

  const resolveDone = useCallback((result: StreamingResult | null) => {
    if (doneTimeoutRef.current) { clearTimeout(doneTimeoutRef.current); doneTimeoutRef.current = null; }
    const resolve = doneResolveRef.current;
    doneResolveRef.current = null;
    // Handed over once: letting go of the key after the limit must not repeat it.
    finalizedRef.current = [];
    currentRef.current = '';
    fullCleanup();
    setStatus('idle');
    setElapsed(0);
    setRevisingText(null);
    resolve?.(result);
  }, [fullCleanup]);

  const handleServerMsg = useCallback((msg: StreamServerMsg) => {
    switch (msg.type) {
      case 'ready':
        break;
      case 'update':
        finalizedRef.current = msg.finalized;
        currentRef.current = msg.current;
        setFinalizedSentences(msg.finalized);
        setCurrentText(msg.current);
        break;
      case 'revising':
        setRevisingText(msg.text);
        // The language model may take longer than the last words did.
        if (doneTimeoutRef.current) {
          clearTimeout(doneTimeoutRef.current);
          doneTimeoutRef.current = setTimeout(() => resolveDone({ full: msg.text }), 35000);
        }
        break;
      case 'done':
        doneReceivedRef.current = true;
        resolveDone({ full: msg.full, revised: msg.revised });
        break;
      case 'error':
        setError(msg.message);
        setStatus('error');
        // If a stop() was pending, fulfill it so the caller isn't stuck.
        if (doneResolveRef.current) resolveDone(null);
        else fullCleanup();
        break;
    }
  }, [resolveDone, fullCleanup]);

  const endSilent = useCallback(() => {
    const seconds = (Date.now() - startTimeRef.current) / 1000;
    fullCleanup();
    setStatus('idle');
    setElapsed(0);
    onSilentRef.current?.(seconds);
  }, [fullCleanup]);

  const start = useCallback(async () => {
    if (startingRef.current) return;
    startingRef.current = true;
    fullCleanup();
    setError(null);
    setFinalizedSentences([]);
    setCurrentText('');
    setRevisingText(null);
    finalizedRef.current = [];
    currentRef.current = '';
    doneReceivedRef.current = false;
    spokenRef.current = false;

    let stream: MediaStream;
    try {
      stream = await openMicrophone();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Microphone access denied';
      setError(msg);
      setStatus('error');
      startingRef.current = false;
      return;
    }
    streamRef.current = stream;

    try {
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      // Safari starts it suspended once the permission prompt outlasts the tap.
      void ctx.resume();
      await ctx.audioWorklet.addModule('/pcm-worklet.js');

      const source = ctx.createMediaStreamSource(stream);

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.7;
      source.connect(analyser);
      analyserRef.current = analyser;

      const node = new AudioWorkletNode(ctx, 'pcm-worklet', {
        processorOptions: { targetRate: 16000, frameSamples: 800 },
      });
      source.connect(node);
      // Keep the node "pulled" without audible playback.
      const sink = ctx.createGain();
      sink.gain.value = 0;
      node.connect(sink);
      sink.connect(ctx.destination);
      nodeRef.current = node;

      // The service is paid by the second, so it is not called for silence.
      const connect = async () => {
        const url = await appendHmacToUrl(transcribeStreamWsUrl(projectId));
        if (nodeRef.current !== node) return;
        const ws = new WebSocket(url);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.onopen = () => {
          for (const message of unsentRef.current.splice(0)) ws.send(message);
        };

        ws.onmessage = (e) => {
          try {
            const msg = JSON.parse(e.data as string) as StreamServerMsg;
            handleServerMsg(msg);
          } catch { /* ignore malformed */ }
        };
        ws.onerror = () => {
          // The browser fires `error` during the WS close handshake (even on a
          // clean close). Ignore it once we've received `done`.
          // So does closing a socket that hadn't opened yet.
          if (doneReceivedRef.current || wsRef.current !== ws) return;
          setError('Connection error');
          setStatus('error');
          // Resolve a pending stop; otherwise tear down so the mic isn't left on.
          if (doneResolveRef.current) resolveDone(null);
          else fullCleanup();
        };
        ws.onclose = () => {
          // If the socket dies mid-recording with a pending stop, don't hang.
          if (doneResolveRef.current) {
            const full = [...finalizedRef.current, currentRef.current]
              .filter(Boolean).join(' ').trim();
            resolveDone(full ? { full } : null);
            return;
          }
          // A clean server-side close (code 1000) mid-recording does NOT fire
          // `onerror`, so without this the UI would sit in `recording` forever
          // while `onmessage` silently drops audio. `closeWs()` nulls `wsRef`
          // before closing, so `wsRef.current === ws` means WE didn't initiate
          // this close — the session died on us. Surface it and tear down.
          if (wsRef.current === ws && !doneReceivedRef.current) {
            setError('Connection closed');
            setStatus('error');
            fullCleanup();
          }
        };
      };

      const speech = createSpeechGate();
      node.port.onmessage = (e: MessageEvent<Float32Array>) => {
        if (nodeRef.current !== node) return;
        const spoke = !spokenRef.current && speech.hear(loudness(e.data));
        send(e.data.buffer as ArrayBuffer);
        if (spoke) {
          spokenRef.current = true;
          connect().catch((err) => {
            if (nodeRef.current !== node) return;
            setError(err instanceof Error ? err.message : 'Connection error');
            setStatus('error');
            if (doneResolveRef.current) resolveDone(null);
            else fullCleanup();
          });
        } else if (!spokenRef.current && unsentRef.current.length > KEPT_FRAMES) {
          unsentRef.current.shift();
        }
      };
    } catch (err) {
      fullCleanup();
      const msg = err instanceof Error ? err.message : 'Audio setup failed';
      setError(msg);
      setStatus('error');
      startingRef.current = false;
      return;
    }

    startTimeRef.current = Date.now();
    setElapsed(0);
    setStatus('recording');
    timerRef.current = setInterval(() => {
      const secs = Math.floor((Date.now() - startTimeRef.current) / 1000);
      setElapsed(secs);
      if (maxDuration > 0 && secs >= maxDuration && !spokenRef.current) {
        endSilent();
        onMaxReachedRef.current?.(null);
      } else if (maxDuration > 0 && secs >= maxDuration && wsRef.current?.readyState === WebSocket.OPEN) {
        // Auto-finish: flush and report via callback.
        if (timerRef.current) clearInterval(timerRef.current);
        setStatus('finishing');
        doneResolveRef.current = (r) => onMaxReachedRef.current?.(r);
        doneTimeoutRef.current = setTimeout(() => {
          const full = [...finalizedRef.current, currentRef.current]
            .filter(Boolean).join(' ').trim();
          resolveDone(full ? { full } : null);
        }, 10000);
        wsRef.current.send(JSON.stringify({ type: 'flush' }));
      }
    }, 200);

    startFrequencyUpdates();
    startingRef.current = false;
  }, [projectId, maxDuration, fullCleanup, startFrequencyUpdates, handleServerMsg, resolveDone, send, endSilent]);

  const stop = useCallback(async (): Promise<StreamingResult | null> => {
    if (nodeRef.current && !spokenRef.current) {
      endSilent();
      return null;
    }
    const ws = wsRef.current;
    if (!nodeRef.current || (ws && ws.readyState !== WebSocket.OPEN && ws.readyState !== WebSocket.CONNECTING)) {
      // Nothing live — return whatever we have.
      const full = [...finalizedRef.current, currentRef.current]
        .filter(Boolean).join(' ').trim();
      fullCleanup();
      setStatus('idle');
      setElapsed(0);
      return full ? { full } : null;
    }
    setStatus('finishing');
    if (timerRef.current) clearInterval(timerRef.current);
    return new Promise<StreamingResult | null>((resolve) => {
      doneResolveRef.current = resolve;
      if (doneTimeoutRef.current) clearTimeout(doneTimeoutRef.current);
      // Fallback so a missing `Done` can't hang the caller forever.
      doneTimeoutRef.current = setTimeout(() => {
        const full = [...finalizedRef.current, currentRef.current]
          .filter(Boolean).join(' ').trim();
        resolveDone(full ? { full } : null);
      }, 10000);
      send(JSON.stringify({ type: 'flush' }));
    });
  }, [endSilent, fullCleanup, resolveDone, send]);

  const cancel = useCallback(() => {
    doneResolveRef.current = null;
    fullCleanup();
    setStatus('idle');
    setElapsed(0);
    setFinalizedSentences([]);
    setCurrentText('');
    setRevisingText(null);
    setError(null);
    finalizedRef.current = [];
    currentRef.current = '';
  }, [fullCleanup]);

  return {
    status,
    elapsed,
    finalizedSentences,
    currentText,
    revisingText,
    frequencyData,
    error,
    start,
    stop,
    cancel,
  };
}
