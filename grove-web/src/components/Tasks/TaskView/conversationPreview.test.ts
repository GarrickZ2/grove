import { describe, expect, it } from "vitest";
import { buildGroveMetaTag } from "../../../utils/groveMeta";
import { fileMentionTag } from "./chipSpec";
import { compactConversationText, copyableConversationText, readableConversationText } from "./conversationPreview";

describe("conversation preview text", () => {
  it("removes a long session bootstrap before clipping the real prompt", () => {
    const bootstrap = buildGroveMetaTag("grove_session_init", { kind: "session" }, "Internal instructions. ".repeat(100));
    expect(compactConversationText(`${bootstrap}\n\n优化前端页面 UIUX`)).toBe("优化前端页面 UIUX");
    expect(compactConversationText(bootstrap)).toBe("");
  });

  it("keeps readable envelope text and the surrounding user prompt", () => {
    const mention = buildGroveMetaTag("mention_send", { name: "Reviewer", sid: "private-session-id" }, "Send to Reviewer");
    expect(compactConversationText(`${mention}\n\nReview this change`)).toBe("Send To Reviewer Review this change");
  });

  it("drops a Buddy envelope, which the sender line already covers", () => {
    const buddy = buildGroveMetaTag("buddy_message", { buddy_id: "b1", name: "Jack" }, "Sent by Jack, the user's Buddy.");
    expect(compactConversationText(`${buddy}\nCheck the TCC review`)).toBe("Check the TCC review");
  });

  it("drops the mentions envelope and keeps line breaks for copying", () => {
    const mentions = buildGroveMetaTag("buddy_mentions", { buddies: [] }, "The user mentioned another Buddy.");
    expect(readableConversationText(`${mentions}\n@Jack look\n\nat this`)).toBe("@Jack look\n\nat this");
  });

  it("processes multiple envelopes and names unknown types and versions without their Agent text", () => {
    const bootstrap = buildGroveMetaTag("grove_session_init", {}, "Hidden");
    const unknown = buildGroveMetaTag("future_type", { internal: "not for preview" }, "Readable context");
    const future = buildGroveMetaTag("grove_session_init", {}, "Future fallback", 2);
    expect(compactConversationText(`${bootstrap}${unknown}\n${future}\nQuestion`)).toBe("Future type Grove session init Question");
  });

  it("reads a Buddy group's wake-up as the conversation it delivers", () => {
    const group = buildGroveMetaTag("group_message", { name: "Launch" }, "Agent text");
    expect(readableConversationText(`${group}\nNew in the group:\n<group-history-a1>\n[User] hi\n</group-history-a1>\nReply only if needed.`)).toBe("[User] hi");
    expect(readableConversationText(`${group}\nNothing new was said.`)).toBe("");
  });

  it("names a mentioned file, and copies it by its path", () => {
    const text = `Read ${fileMentionTag({ path: "src/a.rs" })} and ${fileMentionTag({ path: "/w/t", label: "Task A", category: "Task" })}`;
    expect(readableConversationText(text)).toBe("Read a.rs and Task A");
    expect(copyableConversationText(text)).toBe("Read src/a.rs and Task A(/w/t)");
  });

  it("preserves literal malformed tags instead of silently deleting user text", () => {
    const literal = "Explain <grove-meta>{invalid}</grove-meta> please";
    expect(compactConversationText(literal)).toBe(literal);
  });

  it("still compacts whitespace and clips ordinary prompt and response text", () => {
    expect(compactConversationText("  Hello\n\n world\t ")).toBe("Hello world");
    expect(compactConversationText("a".repeat(221))).toBe(`${"a".repeat(219)}…`);
    expect(compactConversationText("")).toBe("");
  });
});
