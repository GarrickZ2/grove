import { expect, it } from "vitest";
import { previewFromEvents } from "./useTurnPreview";

it("shows a reply without what is written for Agents", () => {
  const reply = (text: string) => previewFromEvents([{ type: "user_message", text: "go" }, { type: "message_chunk", text }])?.reply;
  expect(reply('<grove-meta>{"v":1,"type":"x"}</grove-meta>\n\nAll **done**')).toBe("All done");
  expect(reply("The <grove-meta> tag")).toBe("The <grove-meta> tag");
});
