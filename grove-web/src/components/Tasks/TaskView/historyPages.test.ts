import { describe, expect, it } from "vitest";
import { prependPage } from "./historyPages";
import { reduceHistoryMessages } from "./historyReducer";
import { flattenSubagentMessages, withSubagentHistory, type SubagentMessage } from "./subagents";
import type { ChatMessage, ServerEvent } from "./TaskChat";

const reduce = (events: ServerEvent[]) => events.reduce<ChatMessage[]>(reduceHistoryMessages, []);
const agent = (id: string, fields = {}, parent = "root"): ServerEvent => ({ type: "subagent_update", session_id: id, parent_session_id: parent, ...fields });
const message = (id: string, sender: string, recipient: string): ServerEvent => ({ type: "session_message", id, sender, recipient, content: [{ type: "text", text: id }] });
const card = (messages: ChatMessage[], id: string) => flattenSubagentMessages(messages).filter((item): item is SubagentMessage => item.type === "subagent" && item.sessionId === id);

describe("prependPage", () => {
  it("puts an earlier page in front and keeps the loaded messages' places", () => {
    const loaded = reduce([{ type: "user_message", text: "two" }]);
    const page = reduce([{ type: "user_message", text: "one" }, { type: "message_chunk", text: "answer" }]);
    const all = prependPage(page, loaded);
    expect(all).toHaveLength(page.length + loaded.length);
    expect(all.slice(page.length)).toEqual(loaded);
  });

  it("moves what only continues a Subagent to the card that started it", () => {
    const loaded = reduce([{ type: "user_message", text: "two" }, agent("a", { state: { state: "_completed" } }), message("reply", "a", "root")]);
    const page = reduce([{ type: "user_message", text: "one" }, agent("a", { title: "Reviewer", state: { state: "running" } }), message("task", "root", "a")]);
    const all = prependPage(page, loaded);
    expect(card(all, "a")).toHaveLength(1);
    expect(card(all, "a")[0]).toMatchObject({ title: "Reviewer", state: { state: "_completed" } });
    const ids = card(all, "a")[0].messages.flatMap((item) => item.type === "session_exchange" ? [item.id] : []);
    expect(ids).toEqual(["task", "reply"]);
    expect(all).toHaveLength(page.length + loaded.length);
    expect(all.some((item) => item.type === "moved")).toBe(true);
  });

  it("nests a Subagent under a parent the earlier page started", () => {
    const loaded = reduce([agent("inner", { title: "Inner" }, "outer")]);
    const all = prependPage(reduce([agent("outer", { title: "Outer" })]), loaded);
    expect(card(card(all, "outer")[0].messages, "inner")).toHaveLength(1);
    expect(card(all, "inner")).toHaveLength(1);
  });
});

describe("withSubagentHistory", () => {
  it("fills the card with its work and names both sides of a message", () => {
    const [before] = card(reduce([agent("a", { title: "Reviewer" })]), "a");
    const after = withSubagentHistory(before, [
      agent("a", { title: "Reviewer" }),
      message("task", "root", "a"),
      { type: "subagent_event", session_id: "a", event: { type: "message_chunk", text: "Done" } },
    ], reduceHistoryMessages);
    expect(after.messages.map((item) => item.type)).toEqual(["session_exchange", "assistant"]);
    expect(after.messages[0]).toMatchObject({ recipientTitle: "Reviewer" });
  });
});
