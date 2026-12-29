import { describe, expect, it } from "vitest";
import { modelsFor, speechLabels, streamsWith } from "./modelCheck";
import type { ModelCheck, ProviderModel } from "./types";

const none: ModelCheck = { streaming: null, oneShot: null, speechError: null, text: false, textError: null };
const live: ModelCheck = { ...none, streaming: { model: "m", style: "live" } };
const model = (id: string, use: "speech" | "text" | null, check: ModelCheck | null = null): ProviderModel => ({
  providerId: "p", id, check, info: use && { speech: use === "speech", text: use === "text", retires: null },
});

describe("model checks", () => {
  it("labels only what the test found", () => {
    expect(speechLabels(null)).toEqual([]);
    expect(speechLabels({ ...live, oneShot: "m" })).toEqual(["Streaming", "One-shot"]);
    expect(speechLabels({ ...none, streaming: { model: "m", style: "sentence" } })).toEqual(["By sentence"]);
  });

  it("offers working models first, then untested ones, then failed ones", () => {
    const models = [
      model("failed", "speech", { ...none, speechError: "HTTP 404" }),
      model("chat", "text"),
      model("new", "speech"),
      model("typed", null, { ...none, oneShot: "typed" }),
      model("typed-chat", null, { ...none, text: true }),
    ];
    expect(modelsFor(models, "speech").map(({ id, state }) => [id, state])).toEqual([["typed", "works"], ["new", "untested"], ["failed", "fails"]]);
    expect(modelsFor(models, "text").map(({ id }) => id)).toEqual(["typed-chat", "chat"]);
  });

  it("follows the chosen mode only where both work", () => {
    expect(streamsWith("OpenAI", { ...live, oneShot: "m" }, "one_shot")).toBe(false);
    expect(streamsWith("OpenAI", { ...live, oneShot: "m" }, "streaming")).toBe(true);
    expect(streamsWith("OpenAI", live, "one_shot")).toBe(true);
    expect(streamsWith("OpenAI", { ...none, oneShot: "m" }, "streaming")).toBe(false);
    expect(streamsWith("OpenAI", { ...none, text: true }, "streaming")).toBe(false);
    expect(streamsWith("ElevenLabs", null, "streaming")).toBe(true);
  });
});
