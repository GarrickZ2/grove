import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AIProvidersPage } from "./AIProvidersPage";

const providers = vi.hoisted(() => [{ id: "p", name: "Voices", type: "ElevenLabs", baseUrl: "", apiKey: "", status: "verified", supportsSpeaking: true }]);
const model = (id: string, check: object | null) => ({ providerId: "p", id, info: { speech: true, text: false, retires: null }, check: check && { streaming: null, oneShot: null, speechError: null, text: false, textError: null, ...check } });
vi.mock("../../../../api/call", () => ({ getCallSettings: async () => ({ providerId: "p" }) }));
vi.mock("../../../../api", () => ({ getSpeakingProviderSchema: async () => ({ fields: [{ type: "select", options: [{ value: "speaks", label: "Speaks" }] }] }) }));
vi.mock("../../../../components/AI/useAISettingsData", () => ({
  useProviderProfiles: () => ({ providers, loading: false, loadError: null }),
  useProviderModels: () => ({ models: [model("good", { streaming: { model: "good", style: "live" }, oneShot: "good" }), model("bad", { speechError: "No access" }), model("new", null)] }),
  useAudioSettings: () => ({ settings: { enabled: true, transcribeProvider: "p", reviseEnabled: false } }),
  useSpeakingProfiles: () => ({ profiles: [{ providerId: "p" }, { providerId: "other" }] }),
}));

it("names what uses a provider and opens its models with what each is for", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(async () => root.render(<AIProvidersPage />));
  expect(container.textContent).toContain("ElevenLabs · Used by Voice input, Call, Agent voice");
  expect(container.textContent).not.toContain("Speech to text");
  const toggle = container.querySelector<HTMLButtonElement>(".ost-v-models-toggle")!;
  expect(toggle.textContent).toBe("4 models");
  act(() => toggle.click());
  const rows = [...container.querySelectorAll(".ost-v-models .oui-row")].map((row) => row.textContent);
  expect(rows).toEqual(["goodSpeech to textStreamingOne-shot", "newSpeech to textNot tested", "badNo accessSpeech to textFailed", "speaksText to speech"]);
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
