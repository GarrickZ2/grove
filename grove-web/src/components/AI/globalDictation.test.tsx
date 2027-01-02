import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GlobalAudioRecorder } from "./GlobalAudioRecorder";
import type { DictationHost, DictationKey } from "./desktopDictation";

const mocks = vi.hoisted(() => ({
  settings: { enabled: true, transcribeModel: "m", liveTranscription: false, minDuration: 0, maxDuration: 60, pttActivationDelayMs: 100, muteWhileRecording: true, globalDictation: true },
  transcribe: vi.fn(),
  pointerOver: false,
  rerender: (() => {}) as (tick: number) => void,
  /** Stands in for a microphone that takes its time. */
  hold: null as null | (() => Promise<void>),
  addTranscript: vi.fn(async () => {}),
  recorder: { status: "idle", elapsed: 0, frequencyData: null, error: null as string | null, start: vi.fn(), stop: vi.fn(), cancel: vi.fn() },
  invoke: vi.fn(async (command: string): Promise<unknown> => command === "dictation_status" ? { supported: true, trusted: true, canMute: true } : null),
}));
vi.mock("../../api", () => ({ getAudioSettings: async () => mocks.settings, saveAudioGlobal: vi.fn(), transcribeAudio: mocks.transcribe, addTranscript: mocks.addTranscript }));
vi.mock("../../utils/tauri", () => ({ getTauriInternals: () => ({ invoke: mocks.invoke }) }));
vi.mock("../../keyboard", () => ({
  useCommand: vi.fn(), useContextKey: vi.fn(), persistOverride: vi.fn(),
  userKeymapStore: { getOverrides: () => undefined, subscribe: () => () => {} },
}));
// Leaves at once: the exit animation runs on real frames.
vi.mock("framer-motion", async () => {
  const { createElement, forwardRef, useEffect } = await import("react");
  const own = ["initial", "animate", "exit", "transition"];
  return {
    MotionConfig: ({ children }: { children: ReactNode }) => children,
    AnimatePresence: ({ children, onExitComplete }: { children: ReactNode; onExitComplete: () => void }) => {
      const shown = Boolean(children);
      useEffect(() => { if (!shown) onExitComplete(); }, [shown, onExitComplete]);
      return children;
    },
    motion: { div: forwardRef((props: object, ref) => createElement("div", { ...Object.fromEntries(Object.entries(props).filter(([key]) => !own.includes(key))), ref })) },
  };
});
vi.mock("../../hooks/useAudioRecorder", async () => {
  const { useState } = await import("react");
  return { useAudioRecorder: () => {
    const [status, setStatus] = useState("idle");
    mocks.rerender = useState(0)[1];
    mocks.recorder.start.mockImplementation(async () => { if (mocks.hold) return mocks.hold(); setStatus("recording"); });
    mocks.recorder.stop.mockImplementation(async () => { setStatus("idle"); return new Blob(["sound"]); });
    mocks.recorder.cancel.mockImplementation(() => setStatus("idle"));
    return { ...mocks.recorder, status };
  } };
});

describe("dictating into any app", () => {
  let container: HTMLDivElement;
  let root: Root;
  let press: (key: DictationKey) => Promise<void>;
  const deliver = vi.fn<DictationHost["deliver"]>();
  const onLayout = vi.fn();
  const card = () => container.querySelector<HTMLElement>(".dictation-card");
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.clearAllMocks();
    deliver.mockResolvedValue({ pasted: true, app: "Notes" });
    mocks.transcribe.mockResolvedValue({ raw: "hello", revised: null, final: "hello" });
    let listener: (key: DictationKey) => void = () => {};
    press = (key) => act(async () => listener(key));
    const host: DictationHost = { deliver, shown: async () => {}, pointerOver: async () => mocks.pointerOver, copy: vi.fn(), onLayout, onKey: (next) => { listener = next; return () => {}; } };
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    await act(async () => root.render(<GlobalAudioRecorder projectId={null} host={host} />));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("counts down the last seconds before the limit", async () => {
    const time = () => card()?.querySelector<HTMLElement>(".dictation-card-time");
    await press("toggle");
    for (const [elapsed, text, ending] of [[49, "0:49", undefined], [50, "0:10", "true"], [57, "0:03", "true"]] as const) {
      mocks.recorder.elapsed = elapsed;
      act(() => mocks.rerender(elapsed));
      expect([time()?.textContent, time()?.dataset.ending]).toEqual([text, ending]);
    }
    mocks.recorder.elapsed = 0;
  });

  it("is gone once the text is pasted, and keeps it", async () => {
    await press("toggle");
    expect(card()?.dataset.status).toBe("recording");
    expect(mocks.invoke).toHaveBeenCalledWith("dictation_mute", { on: true });
    await pass(3000);
    await press("toggle");
    expect(mocks.invoke).toHaveBeenLastCalledWith("dictation_mute", { on: false });
    expect(deliver).toHaveBeenCalledWith("hello");
    expect(mocks.addTranscript).toHaveBeenCalledWith({ text: "hello", app: "Notes", durationMs: 3000 });
    expect(card()).toBeNull();
    expect(onLayout).toHaveBeenLastCalledWith(null);
  });

  it("shows text that found no place, until its countdown ends", async () => {
    deliver.mockResolvedValue({ pasted: false, app: "Finder" });
    await press("toggle");
    await press("toggle");
    expect(card()?.textContent).toContain("hello");
    expect(card()?.textContent).toContain("Copied to clipboard");
    // The pointer on the card holds it, whatever the page heard of the pointer.
    await pass(3000);
    mocks.pointerOver = true;
    await pass(5000);
    expect(card()?.dataset.status).toBe("done");
    act(() => { card()!.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })); });
    mocks.pointerOver = false;
    await pass(2000);
    expect(card()).toBeNull();
  });

  it("finishes a toggled recording with Enter, not one that is held", async () => {
    await press("toggle");
    expect(onLayout.mock.lastCall?.[0]).toMatchObject({ busy: true, finishable: true });
    await press("enter");
    expect(deliver).toHaveBeenCalledTimes(1);
    await press("ptt-down");
    await pass(500);
    expect(onLayout.mock.lastCall?.[0]).toMatchObject({ busy: true, finishable: false });
    await press("enter");
    expect(deliver).toHaveBeenCalledTimes(1);
    await press("ptt-up");
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it("toggles on a second tap of the key that is also held to talk", async () => {
    await press("ptt-down");
    await pass(50);
    await press("ptt-up");
    await press("ptt-down");
    await pass(50);
    await press("toggle");
    await pass(500);
    expect(card()?.dataset.status).toBe("recording");
    expect(mocks.recorder.start).toHaveBeenCalledTimes(1);
  });

  it("shows the words as heard while they are revised", async () => {
    let revised: (value: object) => void = () => {};
    mocks.transcribe.mockImplementation((_blob, _project, _signal, onHeard: (text: string) => void) => {
      onHeard("um hello");
      return new Promise((resolve) => { revised = resolve; });
    });
    await press("toggle");
    await press("toggle");
    expect(card()?.dataset.status).toBe("revising");
    expect(card()?.textContent).toContain("um hello");
    await act(async () => revised({ raw: "um hello", revised: "Hello.", final: "Hello." }));
    expect(deliver).toHaveBeenCalledWith("Hello.");
    expect(card()).toBeNull();
  });

  it("does not take a shortcut with the same key for speech", async () => {
    await press("ptt-down");
    expect(card()).toBeNull();
    await press("other");
    await pass(500);
    expect(mocks.recorder.start).not.toHaveBeenCalled();
    await press("ptt-up");

    await press("ptt-down");
    await pass(500);
    expect(card()?.dataset.status).toBe("recording");
    await press("ptt-up");
    expect(deliver).toHaveBeenCalledWith("hello");
  });

  it("shows the card before the microphone is open, and closes one opened too late", async () => {
    let open: () => void = () => {};
    mocks.hold = () => new Promise<void>((resolve) => { open = resolve; });
    await press("ptt-down");
    await pass(200);
    expect(card()?.dataset.status).toBe("recording");
    await press("ptt-up");
    expect(card()).toBeNull();
    mocks.recorder.cancel.mockClear();
    await act(async () => open());
    expect(mocks.recorder.cancel).toHaveBeenCalled();
    mocks.hold = null;
  });

  it("records a held key from the start, and drops a short press unseen", async () => {
    const settings = mocks.settings;
    mocks.settings = { ...settings, pttActivationDelayMs: 500 };
    await act(async () => { window.dispatchEvent(new Event("grove:audio-settings-changed")); });
    await press("ptt-down");
    await pass(200);
    expect(mocks.recorder.start).toHaveBeenCalledTimes(1);
    expect(card()).toBeNull();
    expect(mocks.invoke).not.toHaveBeenCalledWith("dictation_mute", { on: true });
    await press("ptt-up");
    expect(mocks.recorder.cancel).toHaveBeenCalled();
    expect(onLayout).toHaveBeenLastCalledWith(null);
    expect(deliver).not.toHaveBeenCalled();

    await press("ptt-down");
    await pass(600);
    expect(card()?.dataset.status).toBe("recording");
    expect(mocks.recorder.start).toHaveBeenCalledTimes(2);
    await press("ptt-up");
    expect(deliver).toHaveBeenCalledWith("hello");

    // The second of two taps, held a little: one recording, kept.
    await press("ptt-down");
    await pass(200);
    await press("toggle");
    expect(card()?.dataset.status).toBe("recording");
    expect(mocks.recorder.start).toHaveBeenCalledTimes(3);
    await pass(1000);
    expect(card()?.dataset.status).toBe("recording");
    mocks.settings = settings;
  });

  it("drops the recording on Escape", async () => {
    await press("toggle");
    await press("escape");
    await pass(500);
    expect(card()).toBeNull();
    expect(mocks.transcribe).not.toHaveBeenCalled();
  });

  it("starts over at once while the last text still shows", async () => {
    deliver.mockResolvedValue({ pasted: false, app: "Finder" });
    await press("toggle");
    await press("toggle");
    expect(card()?.dataset.status).toBe("done");
    await press("toggle");
    expect(card()?.dataset.status).toBe("recording");
    await pass(6000);
    expect(card()?.dataset.status).toBe("recording");
  });
});

describe("Grove's own window", () => {
  it("leaves the shortcuts to the dictation window while that has them", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.clearAllMocks();
    mocks.settings = { ...mocks.settings, toggleShortcut: "Cmd+Shift+H", pushToTalkKey: "" } as typeof mocks.settings;
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    await act(async () => root.render(<GlobalAudioRecorder projectId={null} />));
    expect(mocks.invoke).toHaveBeenCalledWith("dictation_configure", { shortcuts: { pushToTalk: "", toggle: "Cmd+Shift+H" } });
    const hotkey = () => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyH", key: "h", metaKey: true, shiftKey: true })); });
    await hotkey();
    expect(mocks.recorder.start).not.toHaveBeenCalled();

    mocks.settings = { ...mocks.settings, globalDictation: false };
    await act(async () => { window.dispatchEvent(new Event("grove:audio-settings-changed")); });
    expect(mocks.invoke).toHaveBeenCalledWith("dictation_configure", { shortcuts: null });
    await hotkey();
    expect(mocks.recorder.start).toHaveBeenCalled();

    // The card in Grove's corner takes the same two keys.
    const key = (name: string) => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { code: name, key: name })); });
    mocks.transcribe.mockResolvedValue({ raw: "hello", revised: null, final: "hello" });
    await key("Enter");
    expect(mocks.transcribe).toHaveBeenCalledTimes(1);
    await hotkey();
    await key("Escape");
    expect(container.querySelector(".dictation-card")).toBeNull();
    expect(mocks.transcribe).toHaveBeenCalledTimes(1);

    // Right Option, twice.
    mocks.settings = { ...mocks.settings, toggleShortcut: "Double+AltRight" } as typeof mocks.settings;
    await act(async () => { window.dispatchEvent(new Event("grove:audio-settings-changed")); });
    mocks.recorder.start.mockClear();
    for (const type of ["keydown", "keyup", "keydown", "keyup"]) {
      expect(mocks.recorder.start).not.toHaveBeenCalled();
      await act(async () => { window.dispatchEvent(new KeyboardEvent(type, { code: "AltRight", key: "Alt" })); });
    }
    expect(mocks.recorder.start).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });
});
