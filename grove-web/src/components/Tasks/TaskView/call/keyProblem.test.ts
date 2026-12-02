import { describe, expect, it } from "vitest";
import { keyProblem } from "./keyProblem";

describe("keyProblem", () => {
  it("says the key was refused only when ElevenLabs calls it invalid", () => {
    expect(keyProblem('ElevenLabs returned HTTP 401: {"detail":{"status":"invalid_api_key","message":"Invalid API key"}}')).toBe("ElevenLabs didn't accept this key.");
  });

  it("passes on which permission a restricted key is missing", () => {
    const message = "The API key you used is missing the permission voices_read to execute this operation.";
    expect(keyProblem(`ElevenLabs returned HTTP 401: {"detail":{"status":"missing_permissions","message":"${message}"}}`)).toBe(message);
  });

  it("keeps any other error as it came", () => {
    expect(keyProblem("ElevenLabs request failed: timeout")).toBe("ElevenLabs request failed: timeout");
  });
});
