import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildGroveMetaTag } from "../../../utils/groveMeta";
import { messageSender } from "./messageSender";
import { MessageSenderLine } from "./MessageSenderLine";

const from = (type: string, data: Record<string, unknown>) => messageSender("agent:chat-raw-id", `${buildGroveMetaTag(type, data, "for the agent")}\n\nbody`);

describe("message sender", () => {
  it("names every kind of sender from its envelope", () => {
    expect(from("agent_inject_send", { sid: "c1", name: "Backend", agent: "codex" })).toEqual({ kind: "session", name: "Backend", type: "Session", chatId: "c1", agent: "codex" });
    expect(from("agent_inject_reply", { sid: "c1", name: "Backend" })).toMatchObject({ kind: "session", type: "Reply" });
    expect(from("user_remind", { sid: "c1", name: "Backend" })).toMatchObject({ kind: "reminder", name: "Backend", type: "Reminder" });
    expect(from("buddy_message", { buddy_id: "b1", name: "Jack", avatar: "ghost" })).toEqual({ kind: "buddy", name: "Jack", type: "Buddy", buddy: { id: "b1", avatar: "ghost" } });
    expect(from("group_message", { name: "Launch" })).toEqual({ kind: "group", name: "Launch", type: "Buddy Group" });
    expect(from("mcp_message", { app: "Raycast" })).toEqual({ kind: "app", name: "Raycast", type: "MCP" });
    expect(from("plugin_inject", { plugin_name: "Stocks" })).toEqual({ kind: "plugin", name: "Stocks", type: "Plugin" });
  });

  it("never shows a sender id", () => {
    expect(messageSender("automation:arun-1", "go", "Nightly")).toEqual({ kind: "automation", name: "Nightly", type: "Automation" });
    for (const id of ["automation:arun-1", "mcp:local", "buddy:b1", "group:g1:open", "agent:chat-1", "user:remind", "plugin:p1", "connect", "strange-1"]) {
      const sender = messageSender(id, "go")!;
      expect(renderToStaticMarkup(<MessageSenderLine sender={sender} />)).not.toContain(id);
      expect(sender.type).toBeUndefined();
    }
  });

  it("uses Grove's name when an older envelope has none", () => {
    expect(messageSender("buddy:b1", '<grove-meta>{"kind":"buddy_message","buddy_id":"b1"}</grove-meta> hi', "Jack")).toMatchObject({ name: "Jack", type: "Buddy", buddy: { id: "b1" } });
  });

  it("has no sender for the user's own message", () => {
    expect(messageSender(undefined, "hi")).toBeNull();
    expect(messageSender("user", "hi")).toBeNull();
  });
});
