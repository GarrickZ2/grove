import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transcribeAudio } from "../../../../api";
import { defaultAudioSettings } from "../../../../components/AI/useAISettingsData";
import type { AudioSettings, ModelCheck, ProviderModel } from "../../../../components/AI/types";
import { VoiceInputPage } from "./VoiceInputPage";

const recorder = vi.hoisted(() => ({
  status: "idle",
  elapsed: 0,
  frequencyData: null,
  error: null,
  start: vi.fn(async () => {}),
  stop: vi.fn(async (): Promise<Blob | null> => new Blob(["audio"])),
  cancel: vi.fn(),
}));
const audioState = vi.hoisted(() => ({ settings: null as AudioSettings | null, save: vi.fn() }));
const modelState = vi.hoisted(() => ({
  models: [] as ProviderModel[],
  test: vi.fn(async (): Promise<string | null> => "HTTP 404: No model whisper-1"),
}));
interface Option { value: string; label: string; description?: string }

vi.mock("../../../../context", () => ({ useProject: () => ({ selectedProject: { id: "proj", name: "grove" } }) }));
vi.mock("../../../../components/ui", () => ({
  Combobox: ({ options, onChange }: { options: Option[]; onChange: (value: string) => void }) => (
    <ul>{options.map((option) => <li key={option.value}><button data-model={option.label} onClick={() => onChange(option.value)}>{option.description}</button></li>)}</ul>
  ),
}));
vi.mock("../../../../api", () => ({ transcribeAudio: vi.fn() }));
vi.mock("../../../../hooks/useAudioRecorder", () => ({ useAudioRecorder: () => recorder }));
vi.mock("../../../../hooks/useStreamingTranscription", () => ({
  useStreamingTranscription: () => ({ status: "idle", finalizedSentences: [], currentText: "", frequencyData: null, error: null, start: vi.fn(), stop: vi.fn(), cancel: vi.fn() }),
}));
vi.mock("../../../../components/AI/useAISettingsData", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../components/AI/useAISettingsData")>()),
  useProviderProfiles: () => ({
    providers: [
      { id: "p1", name: "Work", type: "OpenAI", baseUrl: "", apiKey: "", status: "verified" },
      { id: "p2", name: "Home", type: "OpenAI", baseUrl: "", apiKey: "", status: "verified" },
    ],
    loading: false,
  }),
  useProviderModels: () => ({ models: modelState.models, loading: false, test: modelState.test }),
  useAudioSettings: () => ({ settings: audioState.settings, loading: false, save: audioState.save }),
}));

describe("Orbit VoiceInputPage", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    modelState.models = [];
    vi.unstubAllGlobals();
  });

  const render = (settings: AudioSettings) => {
    audioState.settings = settings;
    act(() => root.render(<VoiceInputPage />));
  };
  const mic = () => container.querySelector<HTMLButtonElement>('[aria-label="Hold to talk"]')!;
  // jsdom has no PointerEvent; React only looks at the event type.
  const pointer = (type: string, init: MouseEventInit) => new MouseEvent(type, init);
  const transcript = () => container.querySelector(".ost-v-transcript")!.textContent;

  it("shows only the switch while off, and Try it once a provider is chosen", () => {
    render(defaultAudioSettings);
    expect(container.querySelector('[aria-label="Hold to talk"]')).toBeNull();
    expect(container.querySelector('[aria-label="Revise transcript"]')).toBeNull();
    render({ ...defaultAudioSettings, enabled: true });
    expect(container.querySelector('[aria-label="Hold to talk"]')).toBeNull();
    render({ ...defaultAudioSettings, enabled: true, transcribeProvider: "p1", transcribeModel: "whisper-1" });
    expect(mic().disabled).toBe(false);
  });

  it("records while held and shows the raw and revised transcript from the real endpoint", async () => {
    vi.mocked(transcribeAudio).mockResolvedValue({ raw: "um fix the icon", revised: "Fix the icon.", final: "Fix the icon." });
    render({ ...defaultAudioSettings, enabled: true, reviseEnabled: true, transcribeProvider: "p1", transcribeModel: "whisper-1" });
    expect(mic().disabled).toBe(false);

    act(() => mic().dispatchEvent(pointer("pointerdown", { bubbles: true })));
    expect(recorder.start).toHaveBeenCalled();
    expect(mic().getAttribute("aria-pressed")).toBe("true");

    await act(async () => mic().dispatchEvent(pointer("pointerup", { bubbles: true })));
    expect(transcribeAudio).toHaveBeenCalledWith(expect.any(Blob), "proj", expect.any(AbortSignal));
    expect(container.querySelector(".ost-v-raw s")?.textContent).toBe("um fix the icon");
    expect(container.querySelector(".ost-v-clean")?.textContent).toBe("Fix the icon.");
  });

  it("explains a recording that was too short", async () => {
    recorder.stop.mockResolvedValueOnce(null);
    render({ ...defaultAudioSettings, enabled: true, transcribeProvider: "p1", transcribeModel: "whisper-1", minDuration: 3 });
    act(() => mic().dispatchEvent(pointer("pointerdown", { bubbles: true })));
    await act(async () => mic().dispatchEvent(pointer("pointerup", { bubbles: true })));
    expect(transcribeAudio).not.toHaveBeenCalled();
    expect(transcript()).toContain("Hold for at least 3 sec");
  });

  const none: ModelCheck = { streaming: null, oneShot: null, speechError: null, text: false, textError: null };
  const listed = (providerId: string, id: string, check: ModelCheck | null): ProviderModel => ({
    providerId, id, check, info: { speech: true, text: false, retires: id === "whisper-1" ? "2027-02-26" : null },
  });
  const chosen = { ...defaultAudioSettings, enabled: true, transcribeProvider: "p1", transcribeModel: "whisper-1" };
  const offered = () => [...container.querySelectorAll<HTMLButtonElement>("[data-model]")];

  it("offers streaming or one-shot only where the test found both", () => {
    const choice = () => container.querySelector('[role="radiogroup"][aria-label="Transcription"]');
    modelState.models = [listed("p1", "whisper-1", { ...none, oneShot: "whisper-1" })];
    render(chosen);
    expect(choice()).toBeNull();
    expect(container.textContent).toContain("Shuts down 2027-02-26");
    modelState.models = [listed("p1", "whisper-1", { ...none, oneShot: "file-1", streaming: { model: "live-1", style: "live" } })];
    render({ ...chosen });
    expect(container.textContent).toContain("Work · live-1");
    const oneShot = [...choice()!.querySelectorAll("button")].find((button) => button.textContent === "One-shot")!;
    act(() => oneShot.click());
    expect(container.textContent).toContain("Work · file-1");
  });

  it("lists models of every provider and saves a tested one with its provider", async () => {
    modelState.models = [
      listed("p1", "whisper-1", { ...none, oneShot: "whisper-1" }),
      listed("p2", "whisper-1", { ...none, oneShot: "whisper-1" }),
      listed("p2", "broken", { ...none, speechError: "HTTP 404" }),
    ];
    render(chosen);
    expect(offered().map((item) => item.textContent)).toEqual(["", "Work · One-shot · Shuts down 2027-02-26", "Home · One-shot · Shuts down 2027-02-26"]);
    await act(async () => offered()[2].click());
    expect(modelState.test).not.toHaveBeenCalled();
    expect(audioState.save).toHaveBeenCalledWith(expect.objectContaining({ transcribeProvider: "p2", transcribeModel: "whisper-1" }));
  });

  it("tests an untested model before using it, and keeps the old one when it fails", async () => {
    modelState.models = [listed("p1", "whisper-1", { ...none, oneShot: "whisper-1" }), listed("p2", "new", null)];
    render(chosen);
    const pick = () => offered().find((item) => item.dataset.model === "new")!;
    await act(async () => pick().click());
    expect(modelState.test).toHaveBeenCalledWith("p2", "new", "speech");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("No model whisper-1");
    expect(audioState.save).not.toHaveBeenCalled();
    modelState.test.mockResolvedValueOnce(null);
    await act(async () => pick().click());
    expect(audioState.save).toHaveBeenCalledWith(expect.objectContaining({ transcribeProvider: "p2", transcribeModel: "new" }));
  });

  it("saves the switch", async () => {
    render(defaultAudioSettings);
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Voice input"]')!.click());
    expect(audioState.save).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
  });

  it("keeps advanced recording limits folded away", () => {
    render({ ...defaultAudioSettings, enabled: true, transcribeProvider: "p1", transcribeModel: "whisper-1" });
    expect(container.querySelector('[aria-label="Minimum recording length in seconds"]')).toBeNull();
    act(() => container.querySelector<HTMLButtonElement>(".ost-v-more")!.click());
    expect(container.querySelector('[aria-label="Minimum recording length in seconds"]')).not.toBeNull();
  });
});
