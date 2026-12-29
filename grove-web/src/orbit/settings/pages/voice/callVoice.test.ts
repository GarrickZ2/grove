import { describe, expect, it } from "vitest";
import { agentModel, usableModels } from "./callVoice";

const model = (model_id: string, ...codes: string[]) => ({ model_id, name: model_id, languages: codes.map((code) => ({ code, name: code })) });
const models = [
  model("eleven_v3", "en", "zh"),
  model("eleven_v4_turbo", "en", "zh", "sw"),
  model("eleven_turbo_v2_5", "en", "zh"),
  model("eleven_flash_v2_5", "en", "zh"),
  model("eleven_flash_v2", "en"),
];

describe("a call's voice models", () => {
  it("offers what the account has, ElevenLabs takes for a call and speaks the language", () => {
    expect(usableModels("zh", models).map((item) => item.model_id)).toEqual(["eleven_flash_v2_5", "eleven_turbo_v2_5", "eleven_v4_turbo"]);
    expect(usableModels("en", models).map((item) => item.model_id)).toEqual(["eleven_flash_v2", "eleven_v4_turbo"]);
    expect(usableModels("sw", models).map((item) => item.model_id)).toEqual(["eleven_v4_turbo"]);
  });

  it("keeps the model through a change of language when it can", () => {
    expect(agentModel("zh", "eleven_v4_turbo", models)).toBe("eleven_v4_turbo");
    expect(agentModel("zh", "eleven_flash_v2", models)).toBe("eleven_flash_v2_5");
    expect(agentModel("zh", "eleven_turbo_v2", models)).toBe("eleven_turbo_v2_5");
    expect(agentModel("sw", "eleven_flash_v2_5", models)).toBe("eleven_v4_turbo");
    // The account's list didn't load.
    expect(agentModel("zh", "eleven_flash_v2", [])).toBe("eleven_flash_v2_5");
  });
});
