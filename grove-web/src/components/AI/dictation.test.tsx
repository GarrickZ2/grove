import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrbitComposer } from "../Tasks/TaskView/composer/OrbitComposer";
import { BuddyComposer } from "../Buddy/BuddyComposer";
import { useBuddyComposer, type ComposerTarget } from "../../hooks/useBuddyComposer";
import { insertIntoEditable, startLiveText } from "./dictation";
import { GlobalAudioRecorder } from "./GlobalAudioRecorder";

const mocks = vi.hoisted(() => ({
  settings: { enabled: true, transcribeModel: "m", liveTranscription: false, minDuration: 0, maxDuration: 60 },
  transcribe: vi.fn(),
  /** Answers the browser's microphone prompt. */
  allow: () => {},
  stopTrack: vi.fn(),
  /** How loud the microphone is. */
  level: 0.1,
}));
vi.mock("../../api", () => ({ getAudioSettings: async () => mocks.settings, saveAudioGlobal: vi.fn(), transcribeAudio: mocks.transcribe, addTranscript: async () => {} }));
vi.mock("../../keyboard", () => ({
  useCommand: vi.fn(), useContextKey: vi.fn(), persistOverride: vi.fn(),
  userKeymapStore: { getOverrides: () => undefined, subscribe: () => () => {} },
}));
vi.mock("../../hooks/useBuddyComposer", () => ({ useBuddyComposer: () => ({}) }));
vi.mock("../../keyboard/useEscapeScope", () => ({ useEscapeScope: vi.fn() }));
vi.mock("../Tasks/TaskView/SubagentAvatar", () => ({ SubagentAvatar: () => null }));

class FakeRecorder {
  static isTypeSupported = () => true;
  state = "inactive";
  onstop: (() => void) | null = null;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  start() { this.state = "recording"; }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["sound"]) });
    this.onstop?.();
  }
}

describe("voice input from the composer", () => {
  let container: HTMLDivElement;
  let root: Root;
  const field = () => container.querySelector<HTMLElement>("[contenteditable]")!;
  const press = (label: string) => act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
  const render = (scope = "a", projectId: string | null = null) => act(async () => root.render(
    <>
      <GlobalAudioRecorder projectId={projectId} />
      <OrbitComposer running={false} orb={<b />} dictate={{ scope, target: field }}><div contentEditable suppressContentEditableWarning /></OrbitComposer>
    </>,
  ));

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    vi.stubGlobal("AudioContext", class {
      resume = async () => {};
      close = async () => {};
      createMediaStreamSource = () => ({ connect: () => {} });
      createAnalyser = () => ({ frequencyBinCount: 64, getByteFrequencyData: () => {}, getFloatTimeDomainData: (samples: Float32Array) => { samples.fill(mocks.level); } });
    });
    vi.stubGlobal("requestAnimationFrame", () => 1);
    // jsdom has the attribute but not this.
    Object.defineProperty(HTMLElement.prototype, "isContentEditable", { configurable: true, get(this: HTMLElement) { return this.hasAttribute("contenteditable"); } });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: () => new Promise((resolve) => { mocks.allow = () => resolve({ getTracks: () => [{ stop: mocks.stopTrack }] }); }),
    } });
    mocks.settings = { ...mocks.settings, enabled: true, transcribeModel: "m" };
    mocks.transcribe.mockReset().mockResolvedValue({ raw: "hello", revised: null, final: "hello" });
    mocks.stopTrack.mockClear();
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(HTMLElement.prototype, "isContentEditable");
    vi.unstubAllGlobals();
  });

  it("puts what was said into the input, with the recording shown in the composer only", async () => {
    await render();
    const heard = vi.fn();
    field().addEventListener("input", heard);
    await press("Voice input");
    await act(async () => mocks.allow());
    expect(container.querySelector(".oc-dictation")).not.toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
    await press("Finish voice input");
    expect(field().textContent).toBe("hello");
    expect(heard).toHaveBeenCalled();
    expect(container.querySelector(".oc-dictation")).toBeNull();
  });

  it("writes what was said into the Buddy composer, at the caret, and keeps it as the draft", async () => {
    const buddy = { id: "b", name: "Jack", status: "idle", active_session_id: "s" } as unknown as ComposerTarget;
    const sent = { send: vi.fn(), stop: vi.fn(), sending: false, connected: true } as unknown as ReturnType<typeof useBuddyComposer>;
    await act(async () => root.render(<>
      <GlobalAudioRecorder projectId={null} />
      <BuddyComposer buddy={buddy} onSent={vi.fn()} initialText="Say now" transport={sent} />
    </>));
    const box = container.querySelector("textarea")!;
    box.setSelectionRange(3, 3);
    await press("Voice input");
    await act(async () => mocks.allow());
    expect(container.querySelector(".oc-dictation")).not.toBeNull();
    expect(container.querySelector('[aria-label="Send message"]')).toBeNull();
    await press("Finish voice input");
    expect(box.value).toBe("Say hello now");
    expect(container.querySelector(".oc-dictation")).toBeNull();
    expect(Object.values({ ...localStorage }).join()).toContain("Say hello now");
  });

  it("shows live words in a text box, and takes them out again", () => {
    const box = container.appendChild(document.createElement("textarea"));
    box.value = "你好";
    const live = startLiveText(box);
    live.update("世");
    live.update("世界");
    expect(box.value).toBe("你好世界");
    const typed = new KeyboardEvent("keydown", { key: "x", cancelable: true });
    box.dispatchEvent(typed);
    expect(typed.defaultPrevented).toBe(true);
    live.remove();
    expect(box.value).toBe("你好");
    const after = new KeyboardEvent("keydown", { key: "x", cancelable: true });
    box.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it("transcribes nothing when nobody spoke", async () => {
    mocks.level = 0.002;
    await render();
    await press("Voice input");
    await act(async () => mocks.allow());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    await press("Finish voice input");
    mocks.level = 0.1;
    expect(mocks.transcribe).not.toHaveBeenCalled();
    expect(container.querySelector(".oc-dictation")).toBeNull();
  });

  it("shows why it failed", async () => {
    mocks.transcribe.mockRejectedValue({ status: 502, message: "HTTP 401: Invalid API key" });
    await render();
    await press("Voice input");
    await act(async () => mocks.allow());
    await press("Finish voice input");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Invalid API key");
    await press("Close");
    expect(container.querySelector(".oc-dictation")).toBeNull();
  });

  it("closes the microphone when cancelled before the browser opened it", async () => {
    await render();
    await press("Voice input");
    await press("Cancel voice input");
    expect(container.querySelector(".oc-dictation")).toBeNull();
    await act(async () => mocks.allow());
    expect(mocks.stopTrack).toHaveBeenCalled();
    expect(container.querySelector(".oc-dictation")).toBeNull();
    expect(mocks.transcribe).not.toHaveBeenCalled();
  });

  it("ends without text when the composer moves to another session", async () => {
    await render();
    await press("Voice input");
    await act(async () => mocks.allow());
    await render("b");
    expect(mocks.stopTrack).toHaveBeenCalled();
    expect(container.querySelector(".oc-dictation")).toBeNull();
    expect(mocks.transcribe).not.toHaveBeenCalled();
  });

  it("stays usable after switching projects, a recording included", async () => {
    await render("a", null);
    await render("a", "p1");
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Voice input"]')!.disabled).toBe(false);
    await press("Voice input");
    await act(async () => mocks.allow());
    await render("a", "p2");
    await press("Finish voice input");
    expect(field().textContent).toBe("hello");
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Voice input"]')!.disabled).toBe(false);
  });

  it("opens its settings while there is no speech model", async () => {
    mocks.settings = { ...mocks.settings, transcribeModel: "" };
    const open = vi.fn();
    window.addEventListener("grove:open-ai-settings", open, { once: true });
    await render();
    await press("Voice input");
    expect(open).toHaveBeenCalled();
    expect(container.querySelector(".oc-dictation")).toBeNull();
  });

  it("adds text at the end, words apart, without taking the focus", () => {
    const el = container.appendChild(document.createElement("div"));
    el.contentEditable = "true";
    el.innerHTML = "Fix this<br>";
    insertIntoEditable(el, "now");
    expect(el.innerHTML).toBe("Fix this now<br>");
    expect(document.activeElement).not.toBe(el);
    el.textContent = "修一下";
    insertIntoEditable(el, "这个");
    expect(el.textContent).toBe("修一下这个");
  });

  describe("with a streaming model", () => {
    let hear: (message: object) => void;
    let speak: () => void;
    beforeEach(async () => {
      mocks.settings = { ...mocks.settings, liveTranscription: true };
      vi.stubGlobal("AudioWorkletNode", class {
        port: { onmessage?: (event: object) => void } = {};
        constructor() { speak = () => { for (let frame = 0; frame < 8; frame++) this.port.onmessage!({ data: new Float32Array(800).fill(0.1) }); }; }
        connect() {}
        disconnect() {}
      });
      vi.stubGlobal("AudioContext", class {
        audioWorklet = { addModule: async () => {} };
        resume = async () => {};
        close = async () => {};
        createMediaStreamSource = () => ({ connect: () => {} });
        createAnalyser = () => ({ frequencyBinCount: 64, getByteFrequencyData: () => {}, getFloatTimeDomainData: (samples: Float32Array) => { samples.fill(mocks.level); } });
        createGain = () => ({ gain: {}, connect: () => {} });
      });
      vi.stubGlobal("WebSocket", class {
        static OPEN = 1;
        static CONNECTING = 0;
        readyState = 1;
        onmessage: ((event: { data: string }) => void) | null = null;
        constructor() { hear = (message) => this.onmessage?.({ data: JSON.stringify(message) }); }
        send() {}
        close() {}
      });
      await render();
      field().textContent = "Fix this";
      await press("Voice input");
      await act(async () => mocks.allow());
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      await act(async () => speak());
      await act(async () => hear({ type: "update", finalized: [], current: "no" }));
    });
    afterEach(() => { mocks.settings = { ...mocks.settings, liveTranscription: false }; });

    it("writes the words into the input as they are heard, then the final text in their place", async () => {
      expect(field().textContent).toBe("Fix this no");
      await act(async () => hear({ type: "update", finalized: [], current: "now please" }));
      expect(field().textContent).toBe("Fix this now please");
      await press("Finish voice input");
      await act(async () => hear({ type: "done", full: "now please", revised: "now, please." }));
      expect(field().textContent).toBe("Fix this now, please.");
      expect(field().hasAttribute("data-dictating")).toBe(false);
      expect(container.querySelector(".oc-dictation")).toBeNull();
    });

    it("leaves the input as it was when cancelled", async () => {
      await press("Cancel voice input");
      expect(field().innerHTML).toBe("Fix this");
      expect(field().hasAttribute("data-dictating")).toBe(false);
    });

    it("keeps the words heard when it fails", async () => {
      await act(async () => hear({ type: "error", message: "Connection lost" }));
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("Connection lost");
      await press("Close");
      expect(field().textContent).toBe("Fix this no");
    });
  });

  it("puts back the selected text it stood in for", () => {
    const el = container.appendChild(document.createElement("div"));
    el.textContent = "one two three";
    window.getSelection()!.setBaseAndExtent(el.firstChild!, 4, el.firstChild!, 7);
    const live = startLiveText(el);
    live.update("2");
    expect(el.textContent).toBe("one 2 three");
    live.remove();
    expect(el.innerHTML).toBe("one two three");
  });
});
