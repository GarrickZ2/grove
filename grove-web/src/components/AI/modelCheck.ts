import type { ModelCheck, ModelUse, ProviderModel, TranscribeMode } from "./types";

/** ElevenLabs and Soniox only offer the models they list; elsewhere any name can be typed. */
export function takesTypedModels(providerType: string) {
  return !["elevenlabs", "soniox"].includes(providerType.toLowerCase());
}

export function streamingLabel(check: ModelCheck): string {
  return check.streaming?.style === "sentence" ? "By sentence" : "Streaming";
}

/** How a tested model transcribes, as short labels. */
export function speechLabels(check: ModelCheck | null | undefined): string[] {
  if (!check) return [];
  return [
    ...(check.streaming ? [streamingLabel(check)] : []),
    ...(check.oneShot ? ["One-shot"] : []),
  ];
}

export type ModelState = "works" | "untested" | "fails";

export function modelState(model: ProviderModel, use: ModelUse): ModelState {
  const { check } = model;
  if (!check) return "untested";
  const works = use === "speech" ? Boolean(check.streaming || check.oneShot) : check.text;
  if (works) return "works";
  return (use === "speech" ? check.speechError : check.textError) ? "fails" : "untested";
}

/** The models to offer for a use: those that work first, then those to be tested, then those that failed. */
export function modelsFor(models: ProviderModel[], use: ModelUse): Array<ProviderModel & { state: ModelState }> {
  const order: ModelState[] = ["works", "untested", "fails"];
  return models
    .map((model) => ({ ...model, state: modelState(model, use) }))
    .filter((model) => model.state === "works" || model.info?.[use])
    .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
}

/** Whether voice input streams with this model. Mirrors `live_transcription` on the server. */
export function streamsWith(providerType: string, check: ModelCheck | null, mode: TranscribeMode): boolean {
  // These two stream with every model they list.
  if (!check || !(check.streaming || check.oneShot || check.speechError)) return !takesTypedModels(providerType) && mode === "streaming";
  return Boolean(check.streaming) && (mode === "streaming" || !check.oneShot);
}
