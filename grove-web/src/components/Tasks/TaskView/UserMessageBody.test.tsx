import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildGroveMetaTag } from "../../../utils/groveMeta";
import { registerPluginMetaTypes } from "../../../utils/pluginMeta";
import { createMentionChip, getPromptFromEditable, setPromptInEditable } from "./composerMentions";
import { createAttachmentChip, createCommandChip } from "./composerChip";
import { UserMessageBody } from "./UserMessageBody";

vi.mock("../../../context", () => ({ useTheme: () => ({ theme: { accentPalette: ["#3370ff"] } }) }));

const tokens = { commands: new Set(["review"]), attachments: new Set(["Image #1"]) };

describe("UserMessageBody", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  const show = (content: string) => act(() => root.render(<UserMessageBody content={content} tokens={tokens} />));

  const composed = () => {
    const el = document.createElement("div");
    el.append(
      createCommandChip("review"), " ",
      createMentionChip({ path: "src/main.rs", isDir: false }, "src/main.rs", false, undefined, undefined), " ",
      createMentionChip({ path: "/w/tasks/a", isDir: true, displayName: "Task A", category: "Task" }, "/w/tasks/a", true, "Task A", "Task"), " ",
      createMentionChip({ path: "/w", isDir: true, displayName: "Workspace", category: "Project Root", sessionId: "p1" }, "/w", true, "Workspace", "Project Root", ["#3370ff"]), " ",
      createMentionChip({ path: "/w/s", isDir: false, displayName: "Flow", category: "Sketch" }, "/w/s", false, "Flow", "Sketch"), " ",
      createMentionChip({ path: "chat:c", isDir: false, kind: "chat_history", displayName: "Old chat", historyPath: "/h", agentName: "codex" }, "chat:c", false, undefined, undefined), " ",
      createMentionChip({ path: "chat:d", isDir: false, kind: "agent_send", displayName: "Backend", sessionId: "d", agentName: "claude" }, "chat:d", false, undefined, undefined), " ",
      createMentionChip({ path: "https://a.dev/x", isDir: false, kind: "browsertabs" }, "https://a.dev/x", false, "Docs", undefined), " ",
      createAttachmentChip("Image #1"), " done",
    );
    return el;
  };
  const looks = (el: Element) => [...el.querySelectorAll(".message-chip")].map((chip) => {
    const copy = chip.cloneNode(true) as Element;
    copy.querySelector("[data-chip-close]")?.remove();
    return (copy.querySelector(".message-chip-content") ?? copy).innerHTML;
  });

  it("draws the same chips in the composer, the sent message and a prompt loaded back", () => {
    const el = composed();
    const prompt = getPromptFromEditable(el);
    expect(looks(el)).toHaveLength(9);
    show(prompt);
    expect(looks(host)).toEqual(looks(el));
    const again = document.createElement("div");
    setPromptInEditable(again, prompt, tokens, ["#3370ff"]);
    expect(looks(again)).toEqual(looks(el));
    expect(getPromptFromEditable(again)).toBe(prompt);
  });

  it("leaves paths and unknown commands as text", () => {
    show("look in /tmp and /Users/me [Image #2] /review");
    expect(host.textContent).toBe("look in /tmp and /Users/me [Image #2] /review");
    expect([...host.querySelectorAll(".message-chip")].map((chip) => chip.textContent)).toEqual(["/review"]);
  });

  it("shows comments and plugin data as cards, and never text written for the Agent", () => {
    registerPluginMetaTypes([{ id: "p", contributes: { metaTypes: [{ type: "alert", display: "card", template: { title: "{{symbol}}" } }] } }]);
    const plugin = { v: 1, type: "plugin:p/alert", data: { symbol: "AAPL" }, source: { plugin_id: "p", plugin_name: "Stocks" }, "system-prompt": "AGENT TEXT" };
    show([
      buildGroveMetaTag("grove_session_init", {}, "AGENT TEXT"),
      buildGroveMetaTag("mcp_message", { app: "Raycast" }, "AGENT TEXT"),
      `<grove-meta>${JSON.stringify(plugin)}</grove-meta>`,
      buildGroveMetaTag("review_comment", { id: 3, filePath: "src/a.rs", startLine: 4, content: "Rename" }, "AGENT TEXT"),
      buildGroveMetaTag("preview_comment", { index: 1, total: 1, filePath: "docs/a.md", fileName: "a.md", comment: "Shorter" }, "AGENT TEXT"),
      buildGroveMetaTag("later_type", {}, "AGENT TEXT"),
      "hello",
    ].join("\n"));
    expect([...host.querySelectorAll(".message-card-title")].map((title) => title.textContent)).toEqual(["AAPL", "a.rs:L4", "a.md", "Later type"]);
    expect(host.textContent).toContain("Rename");
    expect(host.textContent?.endsWith("hello")).toBe(true);
    expect(host.textContent).not.toContain("AGENT TEXT");
  });
});
