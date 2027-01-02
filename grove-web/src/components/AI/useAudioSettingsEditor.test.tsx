import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { persistOverride, persistRemoveOverride } from "../../keyboard";
import { defaultAudioSettings } from "./useAISettingsData";
import { clampDraft, useAudioSettingsEditor, type AudioSettingsEditor } from "./useAudioSettingsEditor";
import type { AudioSettings } from "./types";

vi.mock("../../keyboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../keyboard")>()),
  persistOverride: vi.fn(() => Promise.resolve()),
  persistRemoveOverride: vi.fn(() => Promise.resolve()),
}));

describe("clampDraft", () => {
  it("clamps, floors, and falls back on non-numbers", () => {
    expect(clampDraft("0", 1, 10, 2)).toBe(1);
    expect(clampDraft("99", 1, 10, 2)).toBe(10);
    expect(clampDraft("4.7", 1, 10, 2)).toBe(4);
    expect(clampDraft("abc", 1, 10, 2)).toBe(2);
  });
});

describe("useAudioSettingsEditor", () => {
  let container: HTMLDivElement;
  let root: Root;
  let editor: AudioSettingsEditor;
  let onSaved: ReturnType<typeof vi.fn<(settings: AudioSettings) => void>>;

  function Probe({ settings }: { settings: AudioSettings }) {
    editor = useAudioSettingsEditor(settings, onSaved);
    return null;
  }

  const render = (settings: AudioSettings) => act(() => root.render(<Probe settings={settings} />));
  const lastSaved = () => onSaved.mock.calls.at(-1)?.[0];

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    onSaved = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    render({ ...defaultAudioSettings, enabled: true, reviseEnabled: true });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it("turning transcription off also turns revision off, and saves", async () => {
    await act(async () => editor.toggleTranscription());
    expect(editor.audio.enabled).toBe(false);
    expect(editor.audio.reviseEnabled).toBe(false);
    expect(lastSaved()).toMatchObject({ enabled: false, reviseEnabled: false });
    // Revision can't be switched on while transcription is off.
    await act(async () => editor.toggleRevision());
    expect(editor.audio.reviseEnabled).toBe(false);
  });

  it("commits duration drafts clamped to their limits", async () => {
    act(() => editor.durations.maxDuration.setDraft("9999"));
    await act(async () => editor.durations.maxDuration.commit());
    expect(editor.audio.maxDuration).toBe(1800);
    expect(editor.durations.maxDuration.draft).toBe("1800");
    act(() => editor.durations.pttActivationDelayMs.setDraft("20"));
    await act(async () => editor.durations.pttActivationDelayMs.commit());
    expect(lastSaved()?.pttActivationDelayMs).toBe(100);
  });

  it("keeps a term with the ways it is misheard, revision on or off", async () => {
    render({ ...defaultAudioSettings, enabled: true, reviseEnabled: false });
    act(() => {
      editor.vocabulary.setDraftTerm("  Grove  ");
      editor.vocabulary.setDraftHeard("Grow, 格罗夫、Grow");
    });
    await act(async () => editor.vocabulary.add());
    expect(lastSaved()).toMatchObject({
      preferredTermsGlobal: ["Grove"],
      replacementsGlobal: [{ from: "Grow", to: "Grove" }, { from: "格罗夫", to: "Grove" }],
    });
    expect(editor.vocabulary.terms).toEqual([{ term: "Grove", heard: ["Grow", "格罗夫"] }]);

    // The same term again only adds what is new.
    act(() => {
      editor.vocabulary.setDraftTerm("Grove");
      editor.vocabulary.setDraftHeard("Groove");
    });
    await act(async () => editor.vocabulary.add());
    expect(editor.vocabulary.terms).toEqual([{ term: "Grove", heard: ["Grow", "格罗夫", "Groove"] }]);

    await act(async () => editor.vocabulary.removeHeard("Grove", "Grow"));
    expect(editor.vocabulary.terms[0].heard).toEqual(["格罗夫", "Groove"]);
    await act(async () => editor.vocabulary.remove("Grove"));
    expect(lastSaved()).toMatchObject({ preferredTermsGlobal: [], replacementsGlobal: [] });
  });

  it("shows entries of the former lists in the one table, per scope", async () => {
    render({
      ...defaultAudioSettings,
      enabled: true,
      preferredTermsGlobal: ["Soniox"],
      replacementsGlobal: [{ from: "make c i", to: "make ci" }],
      preferredTermsProject: ["Orbit"],
      forbiddenTermsGlobal: ["basically"],
    });
    expect(editor.vocabulary.terms).toEqual([{ term: "Soniox", heard: [] }, { term: "make ci", heard: ["make c i"] }]);
    expect(editor.avoid.words).toEqual(["basically"]);
    // Its last misheard form gone, the term itself stays.
    await act(async () => editor.vocabulary.removeHeard("make ci", "make c i"));
    expect(editor.audio.preferredTermsGlobal).toEqual(["Soniox", "make ci"]);
    act(() => editor.vocabulary.setScope("project"));
    expect(editor.vocabulary.terms).toEqual([{ term: "Orbit", heard: [] }]);
  });

  it("records a toggle shortcut and mirrors / clears the push-to-talk key in the keymap", async () => {
    act(() => editor.toggleRecordingTarget("toggle"));
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "h", code: "KeyH", metaKey: true, shiftKey: true }));
    });
    expect(editor.audio.toggleShortcut).toBe("Cmd+Shift+H");
    expect(editor.recordingTarget).toBeNull();

    act(() => editor.toggleRecordingTarget("ptt"));
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltRight", altKey: true }));
    });
    expect(editor.audio.pushToTalkKey).toBe("AltRight");
    expect(persistOverride).toHaveBeenCalledWith(expect.objectContaining({ command_id: "audio.ptt.start", key: "AltRight" }));

    await act(async () => editor.clearShortcut("ptt"));
    expect(editor.audio.pushToTalkKey).toBe("");
    expect(persistRemoveOverride).toHaveBeenCalledWith("audio.ptt.start");
  });

  it("records a modifier tapped twice as the toggle shortcut", async () => {
    act(() => editor.toggleRecordingTarget("toggle"));
    for (const type of ["keydown", "keyup", "keydown", "keyup"]) {
      expect(editor.recordingTarget).toBe("toggle");
      await act(async () => { window.dispatchEvent(new KeyboardEvent(type, { key: "Alt", code: "AltRight" })); });
    }
    expect(editor.audio.toggleShortcut).toBe("Double+AltRight");
    expect(editor.recordingTarget).toBeNull();
  });

  it("saves the revision instruction on its own once typing stops", async () => {
    vi.useFakeTimers();
    act(() => editor.prompt.setDraft("Global rules"));
    expect(editor.audio.revisePromptGlobal).toBe("");
    await act(async () => { vi.advanceTimersByTime(900); });
    expect(editor.audio.revisePromptGlobal).toBe("Global rules");
    vi.useRealTimers();
  });

  it("saves the revision instruction on blur", async () => {
    act(() => editor.prompt.setDraft("Rules"));
    await act(async () => editor.prompt.commit());
    expect(editor.audio.revisePromptGlobal).toBe("Rules");
  });

  it("re-syncs when new settings arrive from upstream", () => {
    render({ ...defaultAudioSettings, minDuration: 5, transcribeProvider: "p1" });
    expect(editor.audio.transcribeProvider).toBe("p1");
    expect(editor.durations.minDuration.draft).toBe("5");
  });
});
