/**
 * GlobalAudioRecorder — mounts at App level to provide global shortcut-triggered
 * audio recording. Renders the DictationCard. The desktop app's dictation window
 * mounts it too, with a `host` that brings keys from, and takes text to, any app.
 *
 * Supports two modes:
 * - Toggle: combo key (e.g. Cmd+Shift+H) toggles recording on/off
 * - Push-to-talk: hold key for the configured delay (default 500ms) to
 *   activate, release to stop
 *
 * On completion the text goes into the focused field and onto the clipboard.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAudioRecorder } from "../../hooks/useAudioRecorder";
import { useStreamingTranscription } from "../../hooks/useStreamingTranscription";
import { addTranscript, getAudioSettings, saveAudioGlobal, transcribeAudio } from "../../api";
import { formatTranscribeError, createDoubleTap, doubleTapKey, matchesShortcut, matchesPTTKey } from "./utils";
import { connectDictation, insertIntoEditable, publishDictation, startLiveText, type LiveText } from "./dictation";
import { DictationCard } from "./DictationCard";
import { muteSound, useDesktopDictation, type DictationHost } from "./desktopDictation";
import type { AudioSettings } from "./types";
import { useCommand, useContextKey, userKeymapStore, persistOverride } from "../../keyboard";

/** Insert text into a React-controlled input/textarea by using the native value setter */
function insertTextIntoInput(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  const before = el.value.slice(0, start);
  const after = el.value.slice(end);
  const newValue = before + text + after;

  // Use native setter to trigger React's onChange for controlled components
  const proto = el instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (nativeSetter) {
    nativeSetter.call(el, newValue);
  } else {
    el.value = newValue;
  }
  el.selectionStart = el.selectionEnd = start + text.length;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.focus();
}

/** Hard floor for the PTT hold delay. Settings below this are clamped to
 *  avoid nonsensical "0ms hold = no debounce at all" behavior; settings
 *  above are bounded by the AudioPanel input (max 2000ms). */
const PTT_ACTIVATION_DELAY_MIN_MS = 50;

function pttActivationDelayMs(s: AudioSettings | null): number {
  const v = s?.pttActivationDelayMs ?? 500;
  return Math.max(PTT_ACTIVATION_DELAY_MIN_MS, v);
}

export type IndicatorStatus = "idle" | "warming" | "recording" | "processing" | "revising" | "done" | "error";

interface GlobalAudioRecorderProps {
  projectId: string | null;
  /** The dictation window's way to other apps. */
  host?: DictationHost;
}

/** Text that found no place to go but the clipboard, shown until its countdown ends. */
interface Outcome { id: number; text: string }

const RESULT_MS = 4000;
/** A shorter silent recording was an accident, which needs no message. */
const ACCIDENT_S = 3;
/** A key held this long most likely starts speech: the microphone opens, unseen until it is sure. */
const EARLY_MS = 120;

export function GlobalAudioRecorder({ projectId, host }: GlobalAudioRecorderProps) {
  const [settings, setSettings] = useState<AudioSettings | null>(null);
  const settingsRef = useRef<AudioSettings | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  /** One-shot: the text as heard, while it is being revised. */
  const [heardText, setHeardText] = useState<string | null>(null);
  const recordedRef = useRef({ startedAt: 0, ms: 0 });
  // The dictation window has the shortcuts then, inside Grove too.
  const keysElsewhere = useDesktopDictation(host ? null : settings);
  const activeElementRef = useRef<Element | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pttActiveRef = useRef(false);
  const [pttActive, setPttActive] = useState(false);
  const pttTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pttWarming, setPttWarming] = useState(false);
  const [pttWarmElapsed, setPttWarmElapsed] = useState(0);
  const pttWarmIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pttWarmStartRef = useRef(0);
  /** Delay captured at the moment PTT warming started, so the progress
   *  indicator and timer use a consistent value even if the user changes
   *  the setting mid-warming. Held in state (not just a ref) because the
   *  DictationCard needs it during render. */
  const [pttWarmDelay, setPttWarmDelay] = useState(0);

  /** The composer whose microphone button started this; it shows the recording itself. */
  const [dictating, setDictating] = useState<{ owner: string; phase: "starting" | "recording" | "finishing" | "cancelled" } | null>(null);

  const inComposer = useRef(false);
  useEffect(() => { inComposer.current = dictating !== null; });

  const reportSilence = (seconds: number) => {
    if (seconds >= ACCIDENT_S) setErrorMessage("No speech detected");
  };
  const limit = settings?.maxDuration ?? 300;
  const recorder = useAudioRecorder({
    minDuration: settings?.minDuration ?? 2,
    maxDuration: limit,
    onMaxReached: (blob) => handleRecordingComplete(blob),
    onSilent: reportSilence,
  });

  const recorderRef = useRef(recorder);
  useEffect(() => {
    recorderRef.current = recorder;
  });

  // ── Live mode ───────────────────────────────────────────────────────────
  // A second recorder pipeline (AudioWorklet + WebSocket) used when the speech
  // provider has a realtime API, so text appears while the user talks. Both
  // hooks are always mounted (hooks can't be conditional); we route
  // start/stop/status to whichever one is active.
  const isStreaming = settings?.liveTranscription === true;
  const isStreamingRef = useRef(isStreaming);
  useEffect(() => { isStreamingRef.current = isStreaming; });

  /** The words standing in the composer while it listens to a streaming model. */
  const liveTextRef = useRef<LiveText | null>(null);
  /** This recording's text is in; a late update must not start it again. */
  const settledRef = useRef(false);
  const settleLiveText = useCallback((text?: string) => {
    const live = liveTextRef.current;
    liveTextRef.current = null;
    settledRef.current = true;
    live?.commit(text);
    return !!live;
  }, []);

  // Insert the final transcript into the previously focused element (+ clipboard).
  const insertFinalText = useCallback(async (text: string) => {
    if (!text) return;
    const keep = (app: string) => {
      void addTranscript({ text, app, durationMs: recordedRef.current.ms })
        .then(() => window.dispatchEvent(new Event("grove:transcripts-changed")))
        .catch((err) => console.error("[audio] keeping the transcript failed:", err));
    };
    const show = () => setOutcome({ id: Date.now(), text });
    if (host) {
      try {
        const { pasted, app } = await host.deliver(text);
        if (!pasted) show();
        keep(app);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
        keep("");
      }
      return;
    }
    const el = activeElementRef.current;
    void navigator.clipboard?.writeText(text).catch(() => {});
    keep("Grove");
    if (settleLiveText(text)) return;
    const editable = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement || !!(el as HTMLElement | null)?.isContentEditable;
    if (!editable && !inComposer.current) show();
    if (el && inComposer.current) {
      insertIntoEditable(el as HTMLElement, text);
    } else if (el && (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) {
      insertTextIntoInput(el, text);
    } else if (el && (el as HTMLElement).isContentEditable) {
      insertIntoEditable(el as HTMLElement, text);
    }
  }, [host, settleLiveText]);

  const streaming = useStreamingTranscription({
    projectId: projectId ?? undefined,
    maxDuration: limit,
    onMaxReached: (r) => { if (r) void insertFinalText(r.revised ?? r.full); },
    onSilent: reportSilence,
  });
  const streamingRef = useRef(streaming);
  useEffect(() => { streamingRef.current = streaming; });

  // Route start / status to the active mode. (doStop/doCancel are defined
  // below, after handleRecordingComplete which they depend on.)
  /** Between the key and the open microphone. The card is up already. */
  const [opening, setOpening] = useState(false);
  const openingRef = useRef<object | null>(null);
  const startsRef = useRef<Promise<void>>(Promise.resolve());
  const pendingRef = useRef(0);
  /** Recording already, while the key may still turn out to be a shortcut. */
  const earlyRef = useRef<{ timer: ReturnType<typeof setTimeout>; started: boolean } | null>(null);
  const doStart = useCallback(async () => {
    const turn = {};
    openingRef.current = turn;
    setOpening(true);
    setOutcome(null);
    setHeardText(null);
    // A page that isn't on screen never gets the microphone.
    const shown = host?.shown();
    const before = startsRef.current;
    const start = (async () => {
      // One at a time: a key tapped quickly may still be closing the last one.
      await before;
      await shown;
      if (openingRef.current === turn) {
        const source = isStreamingRef.current ? streamingRef : recorderRef;
        await source.current.start();
        if (openingRef.current === turn) {
          openingRef.current = null;
          setOpening(false);
          return;
        }
        // Ended before it was open.
        source.current.cancel();
      }
      // Only now: a page hidden while it waits for the microphone waits forever.
      if (!openingRef.current) host?.onLayout(null);
    })();
    startsRef.current = start.catch(() => {});
    pendingRef.current += 1;
    await start.finally(() => { pendingRef.current -= 1; });
  }, [host]);
  /** True when there was only a microphone being opened. */
  const stopOpening = useCallback(() => {
    if (!openingRef.current) return false;
    openingRef.current = null;
    setOpening(false);
    return true;
  }, []);
  const curStatus = useCallback((): string => (
    isStreamingRef.current ? streamingRef.current.status : recorderRef.current.status
  ), []);

  // Load audio settings (on mount, projectId change, or after settings saved)
  const fetchSettings = useCallback(() => {
    getAudioSettings(projectId ?? undefined)
      .then((s) => {
        setSettings(s);
        settingsRef.current = s;
        // Seed: if audio_config has a PTT key but keymap_overrides has no
        // override for audio.ptt.start, copy it across so Settings → Keyboard
        // Shortcuts shows the binding the AudioPanel already configured.
        // Only seeds when the keymap is silent — never overwrites an existing
        // user override (the keymap → audio_config sync below handles that
        // direction).
        if (!host && s.pushToTalkKey && !userKeymapStore.getOverrides("audio.ptt.start")?.length) {
          void persistOverride({
            command_id: "audio.ptt.start",
            key: s.pushToTalkKey,
            when_ctx: undefined,
            scope: undefined,
          }).catch((err) => console.error("[GlobalAudioRecorder] seed keymap failed:", err));
        }
      })
      .catch(() => {});
  }, [host, projectId]);

  useEffect(() => { fetchSettings(); }, [fetchSettings]);

  useEffect(() => {
    const handler = () => fetchSettings();
    // A provider's test decides whether voice input streams.
    const events = ["grove:audio-settings-changed", "grove:providers-changed"];
    events.forEach((name) => window.addEventListener(name, handler));
    return () => events.forEach((name) => window.removeEventListener(name, handler));
  }, [fetchSettings]);

  // Reverse sync: when the user edits `audio.ptt.start` in Settings →
  // Keyboard Shortcuts, the keymap store fires. Write the new key back into
  // audio_config so the raw PTT listener picks it up and the AudioPanel
  // shows the same value next time it opens.
  //
  // Guarded against loops: only writes when the keymap value actually
  // differs from settingsRef.current.pushToTalkKey. The other direction
  // (AudioPanel.tsx → keymap) is symmetric — it writes the keymap only
  // when the user touches the PTT field, so the two writes never race
  // each other in a cycle.
  useEffect(() => {
    if (host) return;
    const unsub = userKeymapStore.subscribe(() => {
      const cur = settingsRef.current;
      if (!cur) return;
      // PTT is a single key; if the user bound multiple, the first wins.
      const override = userKeymapStore.getOverrides("audio.ptt.start");
      const next = override?.[0]?.key ?? "";
      if (next === cur.pushToTalkKey) return;
      const merged: AudioSettings = { ...cur, pushToTalkKey: next };
      // Optimistically update local state so PTT listener uses new key
      // even before the server PUT resolves.
      settingsRef.current = merged;
      setSettings(merged);
      void saveAudioGlobal(merged).catch((err) =>
        console.error("[GlobalAudioRecorder] keymap → audio_config write failed:", err),
      );
    });
    return unsub;
  }, [host]);

  // Cleanup PTT timer on unmount
  useEffect(() => {
    return () => {
      if (pttTimerRef.current) clearTimeout(pttTimerRef.current);
      if (earlyRef.current) clearTimeout(earlyRef.current.timer);
      if (pttWarmIntervalRef.current) clearInterval(pttWarmIntervalRef.current);
    };
  }, []);

  // Remember active element before recording starts (for text insertion later)
  const captureActiveElement = useCallback(() => {
    activeElementRef.current = document.activeElement;
  }, []);

  // In a composer, clear an error after 4 seconds; the card counts down itself.
  // Tracks the local transcribe-side
  // error, the batch recorder's own error (mic permission etc.), AND the
  // streaming recorder's error — otherwise a denied mic or a WS connection
  // error keeps the pill forever because the hook stays in "error" state
  // until the next start()/cancel() call.
  const recorderErrorActive = recorder.status === "error" || !!recorder.error;
  const streamingErrorActive = streaming.status === "error" || !!streaming.error;
  useEffect(() => {
    if (!dictating || (!errorMessage && !recorderErrorActive && !streamingErrorActive)) return;
    const t = setTimeout(() => {
      setErrorMessage(null);
      if (recorderErrorActive) recorder.cancel();
      if (streamingErrorActive) streamingRef.current.cancel();
    }, 4000);
    return () => clearTimeout(t);
  }, [dictating, errorMessage, recorderErrorActive, streamingErrorActive, recorder]);

  const handleRecordingComplete = useCallback(async (blob: Blob) => {
    // #2: Client-side size check (25 MB, matches backend limit)
    const MAX_AUDIO_SIZE = 25 * 1024 * 1024;
    if (blob.size > MAX_AUDIO_SIZE) {
      setErrorMessage("Recording too large (max 25 MB)");
      return;
    }

    // Cancel any previous in-flight request
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setErrorMessage(null);
    setTranscribing(true);
    const projectArg = projectId ?? undefined;
    let result: Awaited<ReturnType<typeof transcribeAudio>> | null = null;
    let transcribeErr: unknown = null;
    try {
      result = await transcribeAudio(blob, projectArg, controller.signal, setHeardText);
    } catch (err) {
      transcribeErr = err;
    }
    if (transcribeErr !== null) {
      if (!controller.signal.aborted) {
        // Surface as much detail as the backend gave us. Generic
        // "Transcription failed" hides whether the cause was a missing
        // provider config (400), upstream API outage (502), oversized
        // payload (413), or anything else — and that distinction is
        // exactly what the user needs to fix their setup.
        const msg = formatTranscribeError(transcribeErr);
        console.error("[audio] transcribe failed:", transcribeErr);
        setErrorMessage(msg);
      }
      // Clear transcribing even on abort so the indicator can transition
      // out of "processing" — otherwise a cancel would leave the spinner
      // stuck and block the next recording's status calculation.
      setTranscribing(false);
      return;
    }
    if (controller.signal.aborted || !result) {
      setTranscribing(false);
      return;
    }

    await insertFinalText(result.final);
    setTranscribing(false);
    setHeardText(null);
  }, [projectId, insertFinalText]);

  // Toggle mode: stop and process. Routes to the active mode — streaming
  // returns assembled text directly; batch returns a blob to transcribe.
  const handleToggleStop = useCallback(async () => {
    if (isStreamingRef.current) {
      const r = await streamingRef.current.stop();
      if (r) await insertFinalText(r.revised ?? r.full);
      return;
    }
    const blob = await recorderRef.current.stop();
    if (blob) {
      await handleRecordingComplete(blob);
    }
  }, [handleRecordingComplete, insertFinalText]);

  // Command-style entry points. These are the handlers registered for
  // `audio.ptt.start` / `audio.ptt.stop` / `audio.recording.cancel` via
  // useCommand below — invoking them from the Command Palette or a
  // Settings-driven binding goes through the exact same code path as the
  // existing raw keydown/keyup listener. The raw listener stays for the
  // PTT hold-to-talk timing (warming delay, key-release stop), since the
  // keymap dispatcher's bare-key paths only see discrete fires.
  const startRecording = useCallback(() => {
    const s = settingsRef.current;
    if (!s?.enabled) return;
    const status = curStatus();
    if (status !== "idle" && status !== "error") return;
    captureActiveElement();
    setErrorMessage(null);
    void doStart();
  }, [captureActiveElement, curStatus, doStart]);

  const stopRecording = useCallback(() => {
    void handleToggleStop();
  }, [handleToggleStop]);

  const cancelRecording = useCallback(() => {
    stopOpening();
    if (isStreamingRef.current) streamingRef.current.cancel();
    else recorderRef.current.cancel();
    abortRef.current?.abort();
    setTranscribing(false);
    setHeardText(null);
    setErrorMessage(null);
    setOutcome(null);
  }, [stopOpening]);

  useCommand("audio.ptt.start", startRecording, [startRecording]);
  useCommand("audio.ptt.stop", stopRecording, [stopRecording]);
  useCommand("audio.recording.cancel", cancelRecording, [cancelRecording]);

  // Context keys for when-expressions on the audio commands.
  //
  // - `micEnabled` reflects whether the user has the audio pipeline
  //   enabled AND the recorder isn't in a denied/permission-error state.
  //   Used to gate `audio.ptt.start` (catalog `defaultWhen: "micEnabled"`).
  // - `pttActive` is true while the PTT key is held — covers both the
  //   warming-delay window and the active recording phase, and clears
  //   on key release / cancel. Used to gate `audio.ptt.stop`.
  const micEnabled = !!settings?.enabled && !recorder.error && !streaming.error;
  useContextKey("micEnabled", micEnabled);
  useContextKey("pttActive", pttActive);
  // `recording` gates audio.recording.cancel — true only while actively
  // capturing (not idle / warming / processing).
  const activeRecording = isStreaming
    ? streaming.status === "recording"
    : recorder.status === "recording";
  useContextKey("recording", activeRecording);

  const muteWhileRecording = !!settings?.muteWhileRecording;
  useEffect(() => {
    if (!activeRecording || pttWarming) return;
    const recorded = recordedRef.current;
    recorded.startedAt = Date.now();
    if (muteWhileRecording) muteSound(true);
    return () => {
      recorded.ms = Date.now() - recorded.startedAt;
      if (muteWhileRecording) muteSound(false);
    };
  }, [activeRecording, pttWarming, muteWhileRecording]);

  // Cancel PTT warming
  /** Ends the wait for a held key; what was recorded meanwhile goes unless it is kept. */
  const cancelPTTWarming = useCallback((keep = false) => {
    const early = earlyRef.current;
    earlyRef.current = null;
    if (early) {
      clearTimeout(early.timer);
      if (early.started && !keep) {
        if (!stopOpening()) {
          (isStreamingRef.current ? streamingRef : recorderRef).current.cancel();
          host?.onLayout(null);
        }
      }
    }
    if (pttTimerRef.current) {
      clearTimeout(pttTimerRef.current);
      pttTimerRef.current = null;
    }
    if (pttWarmIntervalRef.current) {
      clearInterval(pttWarmIntervalRef.current);
      pttWarmIntervalRef.current = null;
    }
    pttActiveRef.current = false;
    setPttActive(false);
    setPttWarming(false);
    setPttWarmElapsed(0);
    setPttWarmDelay(0);
  }, [host, stopOpening]);

  // PTT mode: stop on key release
  const handlePTTStop = useCallback(async () => {
    if (!pttActiveRef.current) return;

    // If still warming (delay not elapsed), just cancel
    if (pttTimerRef.current) {
      cancelPTTWarming();
      return;
    }

    pttActiveRef.current = false;
    setPttActive(false);
    setPttWarming(false);
    setPttWarmElapsed(0);
    setPttWarmDelay(0);
    if (pttWarmIntervalRef.current) {
      clearInterval(pttWarmIntervalRef.current);
      pttWarmIntervalRef.current = null;
    }
    if (stopOpening()) return;

    if (isStreamingRef.current) {
      const r = await streamingRef.current.stop();
      if (r) await insertFinalText(r.revised ?? r.full);
    } else {
      const blob = await recorderRef.current.stop();
      if (blob) {
        handleRecordingComplete(blob);
      }
    }
  }, [handleRecordingComplete, cancelPTTWarming, insertFinalText, stopOpening]);

  /** The toggle shortcut: start, or stop and process. */
  const toggleRecording = useCallback(() => {
    // The same key tapped twice may also be the one held to talk.
    if (pttTimerRef.current) {
      const started = earlyRef.current?.started;
      cancelPTTWarming(true);
      if (started) return;
    }
    if (stopOpening()) return;
    const status = curStatus();
    if (status === "idle" || status === "error") {
      captureActiveElement();
      // A retry takes the last error away at once.
      setErrorMessage(null);
      void doStart();
    } else if (status === "recording") {
      void handleToggleStop();
    }
  }, [captureActiveElement, curStatus, cancelPTTWarming, doStart, handleToggleStop, stopOpening]);

  /** Push to talk went down: record once it is held long enough. */
  const handlePTTStart = useCallback(() => {
    const status = curStatus();
    if ((status !== "idle" && status !== "error") || pttActiveRef.current) return;
    captureActiveElement();
    setErrorMessage(null);
    pttActiveRef.current = true;
    setPttActive(true);
    setPttWarming(true);
    setPttWarmElapsed(0);
    pttWarmStartRef.current = Date.now();
    const warmDelay = pttActivationDelayMs(settingsRef.current);
    setPttWarmDelay(warmDelay);

    // Tick counter for warming progress
    pttWarmIntervalRef.current = setInterval(() => {
      const ms = Date.now() - pttWarmStartRef.current;
      setPttWarmElapsed(Math.min(ms, warmDelay));
    }, 50);

    const early = {
      started: false,
      timer: setTimeout(() => {
        early.started = true;
        void doStart();
      }, Math.min(EARLY_MS, warmDelay)),
    };
    earlyRef.current = early;

    // After delay, it is a recording
    pttTimerRef.current = setTimeout(() => {
      pttTimerRef.current = null;
      setPttWarming(false);
      setPttWarmElapsed(0);
      setPttWarmDelay(0);
      if (pttWarmIntervalRef.current) {
        clearInterval(pttWarmIntervalRef.current);
        pttWarmIntervalRef.current = null;
      }
      earlyRef.current = null;
      if (!early.started) {
        clearTimeout(early.timer);
        void doStart();
      }
    }, warmDelay);
  }, [captureActiveElement, curStatus, doStart]);

  const dropRecording = useCallback(() => {
    cancelPTTWarming();
    cancelRecording();
  }, [cancelPTTWarming, cancelRecording]);
  /** The last card's exit must not take the window from a recording that is about to show. */
  const onLayout = useMemo((): DictationHost["onLayout"] | undefined => host && ((size) => {
    if (size || !(pendingRef.current || curStatus() === "recording")) host.onLayout(size);
  }), [curStatus, host]);
  /** What the keys may do to the card that is up. */
  const cardRef = useRef({ busy: false, finishable: false });

  // Keyboard listeners of this page
  useEffect(() => {
    if (host || keysElsewhere) return;
    const tapped = createDoubleTap();
    const handleKeyDown = (event: KeyboardEvent) => {
      const s = settingsRef.current;
      if (!s?.enabled) return;
      tapped(event);

      // While the card is up, Enter finishes a toggled recording and Escape drops it.
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      const ends = plain && !event.isComposing && (event.key === "Escape" ? cardRef.current.busy : event.key === "Enter" && cardRef.current.finishable);
      if (ends) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (event.key === "Enter") void handleToggleStop();
        else dropRecording();
        return;
      }

      // Toggle mode: combo key toggles recording
      if (s.toggleShortcut && matchesShortcut(event, s.toggleShortcut)) {
        event.preventDefault();
        event.stopPropagation();
        toggleRecording();
        return;
      }

      // PTT mode: hold key to activate (with delay)
      // Don't preventDefault on initial keydown for modifier keys — avoids
      // interfering with system shortcuts (Cmd+Tab etc.) during the warming delay.
      if (s.pushToTalkKey && matchesPTTKey(event, s.pushToTalkKey)) {
        if (event.repeat) {
          // Key repeat during warming/recording — prevent default to avoid
          // key repeat side effects (e.g. character insertion)
          if (pttActiveRef.current) event.preventDefault();
          return;
        }
        handlePTTStart();
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      const s = settingsRef.current;
      if (!s?.enabled) return;
      const twice = tapped(event);

      if (s.pushToTalkKey && pttActiveRef.current && matchesPTTKey(event, s.pushToTalkKey)) {
        event.preventDefault();
        void handlePTTStop();
      }
      if (twice && twice === doubleTapKey(s.toggleShortcut)) toggleRecording();
    };

    // If user Alt-tabs or switches away while PTT key is held, stop recording
    const handleWindowBlur = () => {
      if (pttActiveRef.current) void handlePTTStop();
    };

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("keyup", handleKeyUp, true);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [host, keysElsewhere, dropRecording, handlePTTStart, handlePTTStop, handleToggleStop, toggleRecording]);

  // Keys pressed in any app, told by the desktop app
  useEffect(() => host?.onKey((key) => {
    if (!settingsRef.current?.enabled) return;
    if (key === "toggle") toggleRecording();
    else if (key === "ptt-down") handlePTTStart();
    else if (key === "ptt-up") void handlePTTStop();
    // Another key while it is not recording yet: a shortcut, not speech.
    else if (key === "other") { if (pttTimerRef.current) cancelPTTWarming(); }
    else if (key === "enter") { if (cardRef.current.finishable) void handleToggleStop(); }
    else dropRecording();
  }), [host, cancelPTTWarming, dropRecording, handlePTTStart, handlePTTStop, handleToggleStop, toggleRecording]);

  // ── From a composer's microphone button ─────────────────────────────────
  const dictationTurn = useRef(0);
  const cancelDictation = useCallback(() => {
    dictationTurn.current += 1;
    setDictating((current) => current && { ...current, phase: "cancelled" });
    cancelRecording();
  }, [cancelRecording]);
  const startDictation = useCallback(async (owner: string, target: HTMLElement) => {
    const status = curStatus();
    if (!settingsRef.current?.enabled || pttActiveRef.current || (status !== "idle" && status !== "error")) return;
    const turn = ++dictationTurn.current;
    activeElementRef.current = target;
    settledRef.current = false;
    setErrorMessage(null);
    setDictating({ owner, phase: "starting" });
    await doStart();
    // Cancelled while the browser asked for the microphone, which then opened.
    if (turn !== dictationTurn.current) cancelRecording();
    else setDictating({ owner, phase: "recording" });
  }, [cancelRecording, curStatus, doStart]);
  const finishDictation = useCallback(async () => {
    const turn = dictationTurn.current;
    setDictating((current) => current && { ...current, phase: "finishing" });
    await handleToggleStop();
    if (turn !== dictationTurn.current) return;
    // No final text came: keep what was heard.
    settleLiveText();
    setDictating((current) => current && { ...current, phase: "recording" });
  }, [handleToggleStop, settleLiveText]);
  const dictationHandlers = useRef({ startDictation, finishDictation, cancelDictation });
  useEffect(() => { dictationHandlers.current = { startDictation, finishDictation, cancelDictation }; });
  // Connected once: disconnecting clears what the composers know, which a change of project must not.
  useEffect(() => connectDictation({
    start: (owner, target) => void dictationHandlers.current.startDictation(owner, target),
    finish: () => void dictationHandlers.current.finishDictation(),
    cancel: () => dictationHandlers.current.cancelDictation(),
  }), []);

  // Derive combined status for the indicator (routes to the active mode).
  let indicatorStatus: IndicatorStatus;
  if (isStreaming) {
    indicatorStatus =
      streaming.status === "finishing" ? "processing"
      : streaming.status === "recording" ? "recording"
      : streaming.status === "error" ? "error"
      : "idle";
  } else {
    indicatorStatus = recorder.status;
    if (transcribing) indicatorStatus = heardText === null ? "processing" : "revising";
  }
  if (isStreaming && indicatorStatus === "processing" && streaming.revisingText !== null) indicatorStatus = "revising";
  if (outcome && (indicatorStatus === "idle" || indicatorStatus === "processing" || indicatorStatus === "revising")) indicatorStatus = "done";
  if (pttWarming) indicatorStatus = "warming";
  if (errorMessage && indicatorStatus !== "processing" && indicatorStatus !== "revising") indicatorStatus = "error";

  // Prefer the recorder's own error (mic permission denied, codec missing,
  // etc.) over our generic message — Tauri webviews on macOS commonly fail
  // here when microphone permission hasn't been granted, and the user needs
  // to see the actual reason to fix it.
  const indicatorErrorMessage =
    errorMessage ?? (isStreaming ? streaming.error : recorder.error);
  const indicatorElapsed = isStreaming ? streaming.elapsed : recorder.elapsed;
  const indicatorFrequency = isStreaming ? streaming.frequencyData : recorder.frequencyData;


  // Over once the recorder is idle again: the text is in, or nothing came of it.
  if (dictating && indicatorStatus === "idle" && dictating.phase !== "starting" && dictating.phase !== "finishing") setDictating(null);
  const dictationOwner = dictating && dictating.phase !== "cancelled" ? dictating.owner : null;
  const settingsReady = settings ? settings.enabled && !!settings.transcribeModel : null;
  const heard = isStreaming ? [...streaming.finalizedSentences, streaming.currentText].filter(Boolean).join(" ") : "";
  const dictationFailed = indicatorStatus === "error";
  useEffect(() => {
    if (!dictationOwner) {
      liveTextRef.current?.remove();
      liveTextRef.current = null;
    } else if (dictationFailed) {
      settleLiveText();
    } else if (heard && !settledRef.current) {
      liveTextRef.current ??= startLiveText(activeElementRef.current as HTMLElement);
      liveTextRef.current.update(heard);
    }
  }, [dictationOwner, dictationFailed, heard, settleLiveText]);
  useEffect(() => () => liveTextRef.current?.remove(), []);
  useEffect(() => {
    publishDictation({
      ready: settingsReady,
      owner: dictationOwner,
      status: indicatorStatus === "revising" ? "processing" : indicatorStatus !== "idle" ? indicatorStatus : dictating?.phase === "finishing" ? "processing" : dictating?.phase === "starting" ? "starting" : "idle",
      elapsed: indicatorElapsed,
      limit,
      levels: dictationOwner ? indicatorFrequency : null,
      error: indicatorErrorMessage,
    });
  }, [settingsReady, dictationOwner, indicatorStatus, dictating?.phase, indicatorElapsed, limit, indicatorFrequency, heard, indicatorErrorMessage]);

  const finishable = !pttWarming && indicatorStatus === "recording" && !opening && !pttActive && !dictating;
  const busy = !dictating && !pttWarming && (opening || ["recording", "processing", "revising"].includes(indicatorStatus));
  useEffect(() => { cardRef.current = { busy, finishable }; }, [busy, finishable]);

  if (!settings?.enabled || dictating) return null;

  const cardText = indicatorStatus === "done" ? outcome?.text
    : indicatorStatus === "revising" ? (isStreaming ? streaming.revisingText : heardText)
    : isStreaming ? streaming.finalizedSentences.join(" ") : "";
  // A shortcut held in another app may only be the start of ⌘C.
  const cardStatus = pttWarming ? (host ? "idle" : "warming") : opening ? "recording" : indicatorStatus;
  return (
    <DictationCard
      status={cardStatus}
      elapsed={opening ? 0 : indicatorElapsed}
      limit={limit}
      levels={indicatorFrequency}
      warming={pttWarmDelay > 0 ? pttWarmElapsed / pttWarmDelay : 0}
      text={opening ? "" : cardText ?? ""}
      openText={isStreaming && !opening && (indicatorStatus === "recording" || indicatorStatus === "processing") ? streaming.currentText : ""}
      message={indicatorStatus === "error" ? indicatorErrorMessage : "Copied to clipboard"}
      countdown={opening ? null : indicatorStatus === "error" ? { id: "error", ms: RESULT_MS } : indicatorStatus === "done" && outcome ? { id: String(outcome.id), ms: RESULT_MS } : null}
      onFinish={finishable ? handleToggleStop : undefined}
      onCopy={host ? host.copy : (text) => void navigator.clipboard?.writeText(text).catch(() => {})}
      onDismiss={dropRecording}
      opening={opening}
      onLayout={onLayout}
      pointerOver={host?.pointerOver}
    />
  );
}
