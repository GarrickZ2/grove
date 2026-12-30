import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { SubagentsPanel } from "./SubagentsPanel";
import { SubagentAvatar } from "./SubagentAvatar";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SubagentCard } from "./SubagentCard";
import { SessionExchangeCard } from "./SessionExchangeCard";
import { flattenSubagentMessages, reduceSubagentEvent, resetSubagentActivity, sessionExchangeLabel, sessionExchangePreview, sessionExchangeText, subagentPreview, subagentStatus, type SessionExchangeMessage, type SubagentMessage } from "./subagents";
import type { ChatMessage, ServerEvent } from "./TaskChat";

const announce = (id: string, fields = {}, parent = "root"): ServerEvent => ({ type: "subagent_update", session_id: id, parent_session_id: parent, ...fields });
const scoped = (session: string, event: ServerEvent): ServerEvent => ({ type: "subagent_event", session_id: session, event });
function reduce(messages: ChatMessage[], event: ServerEvent): ChatMessage[] {
  if (["subagent_update", "subagent_event", "session_message"].includes(event.type)) return reduceSubagentEvent(messages, event, reduce);
  if (event.type === "message_chunk") return [...messages, { type: "assistant", content: event.text, complete: false }];
  if (event.type === "permission_request") return [...messages, { type: "permission", id: event.id, description: event.description, options: [] }];
  return messages;
}
function getChild(messages: ChatMessage[], sessionId: string): SubagentMessage {
  return flattenSubagentMessages(messages).find((message): message is SubagentMessage => message.type === "subagent" && message.sessionId === sessionId)!;
}

describe("subagent timeline", () => {
  it("does not append out-of-window completed or idle reconnect snapshots", () => {
    const messages: ChatMessage[] = [{ type: "assistant", content: "Recent answer", complete: true }];
    for (const state of ["_completed", "_failed", "_cancelled", "idle", "unknown"]) {
      expect(reduce(messages, announce("old", { snapshot: true, title: "Old task", state: { state } }))).toBe(messages);
    }
  });

  it("updates visible snapshots in place and preserves their in-window transcript", () => {
    let messages = reduce([], announce("child", { title: "Review", state: { state: "running" } }));
    messages = reduce(messages, scoped("child", { type: "message_chunk", text: "Recent work" }));
    messages = reduce(messages, { type: "message_chunk", text: "Parent answer" });
    messages = reduce(messages, announce("child", { snapshot: true, state: { state: "_completed" } }));
    expect(messages.map((message) => message.type)).toEqual(["subagent", "assistant"]);
    expect(getChild(messages, "child").messages).toEqual([{ type: "assistant", content: "Recent work", complete: true }]);
    expect(subagentStatus(getChild(messages, "child"), true)).toBe("Completed");
  });

  it("retains active and waiting children outside the history window", () => {
    for (const state of ["running", "requires_action"]) {
      let messages = reduce([], announce("active", { snapshot: true, title: "Active task", state: { state }, capabilities: { cancel: {} } }));
      messages = reduce(messages, scoped("active", { type: "permission_request", id: "p", description: "Approval" }));
      expect(getChild(messages, "active").capabilities?.cancel).toEqual({});
      expect(subagentStatus(getChild(messages, "active"), true)).toBe("Needs your input");
      expect(getChild(messages, "active").messages[0]).toMatchObject({ type: "permission", id: "p" });
    }
  });

  it("allows a new live delegation after ignoring its old idle snapshot", () => {
    let messages = reduce([], announce("reused", { snapshot: true, state: { state: "idle" } }));
    messages = reduce(messages, announce("reused", { title: "New job", state: { state: "running" } }));
    expect(getChild(messages, "reused").title).toBe("New job");
    expect(messages).toHaveLength(1);
  });

  it("keeps root Todos out of the transcript and restores each child's own Todo", () => {
    const todo = (content: string): ServerEvent => ({ type: "plan_update", entries: [{ content, status: "pending" }] });
    const events = [announce("a"), announce("b", {}, "a"), todo("Root"), scoped("a", todo("Parent child")), scoped("b", todo("Nested child")), todo("Root changed"), scoped("a", todo("Updated child"))];
    const messages = events.reduce(reduce, [] as ChatMessage[]);
    expect(messages.map((message) => message.type)).toEqual(["subagent"]);
    expect(getChild(messages, "a").messages.filter((message) => message.type === "child_plan")).toEqual([
      { type: "child_plan", entries: [{ content: "Updated child", status: "pending" }] },
    ]);
    expect(getChild(messages, "b").messages).toEqual([
      { type: "child_plan", entries: [{ content: "Nested child", status: "pending" }] },
    ]);
  });

  it("stops a child's unfinished compaction when that child becomes idle", () => {
    let messages = reduce([], announce("a", { state: { state: "running" } }));
    getChild(messages, "a").messages.push({ type: "compaction", id: "c", status: "in_progress", summary: [] });
    messages = reduce(messages, announce("a", { state: { state: "idle" } }));
    expect(getChild(messages, "a").messages[0]).toMatchObject({ status: "interrupted" });
  });

  it("keeps delegation at its position and child work out of parent text", () => {
    let messages: ChatMessage[] = [{ type: "assistant", content: "Before", complete: false }];
    messages = reduce(messages, announce("a", { title: "Review", state: { state: "running" } }));
    messages = reduce(messages, { type: "message_chunk", text: "After" });
    messages = reduce(messages, scoped("a", { type: "message_chunk", text: "Child result" }));
    messages = reduce(messages, announce("a", { state: { state: "idle" } }));
    expect(messages.map((message) => message.type)).toEqual(["assistant", "subagent", "assistant"]);
    expect(messages[0]).toMatchObject({ content: "Before", complete: true });
    expect(messages[2]).toMatchObject({ content: "After", complete: false });
    expect(getChild(messages, "a").messages).toEqual([{ type: "assistant", content: "Child result", complete: true }]);
    expect(subagentStatus(getChild(messages, "a"), true)).toBe("Idle");
  });

  it("routes nested children and pending requests to their own cards", () => {
    let messages = reduce([], announce("a"));
    messages = reduce(messages, announce("b"));
    messages = reduce(messages, announce("c", {}, "a"));
    messages = reduce(messages, scoped("c", { type: "permission_request", id: "child-request", description: "c · command" }));
    expect(messages).toHaveLength(2);
    expect(getChild(messages, "a").messages[0]).toMatchObject({ type: "subagent", sessionId: "c" });
    expect(getChild(messages, "b").messages).toEqual([]);
    expect(subagentStatus(getChild(messages, "c"), true)).toBe("Needs your input");
    expect(flattenSubagentMessages(messages).filter((message) => message.type === "permission")).toHaveLength(1);
  });

  it("omitted metadata preserves, null clears, and cancellation capabilities replace", () => {
    let messages = reduce([], announce("a", { title: "Reviewer", description: "Task", capabilities: { cancel: {} }, state: { state: "running" } }));
    messages = reduce(messages, announce("a", { description: "Changed" }));
    expect(getChild(messages, "a")).toMatchObject({ title: "Reviewer", capabilities: { cancel: {} } });
    messages = reduce(messages, announce("a", { title: null, description: null, capabilities: {}, state: null }));
    expect(getChild(messages, "a").title).toBeUndefined();
    expect(getChild(messages, "a").capabilities?.cancel).toBeUndefined();
    expect(subagentStatus(getChild(messages, "a"), true)).toBe("Status unknown");
  });

  it("keeps a child's working directory until it is cleared and shows it in the panel", () => {
    let messages = reduce([], announce("a", { title: "Reviewer", cwd: "/repo/.grove/worktrees/review", state: { state: "running" } }));
    messages = reduce(messages, announce("a", { state: { state: "idle" } }));
    expect(getChild(messages, "a").cwd).toBe("/repo/.grove/worktrees/review");
    const html = renderToStaticMarkup(<SubagentsPanel agents={[getChild(messages, "a")]} selectedId="a" connected onSelect={() => {}} onClose={() => {}} onOpenRequest={() => {}} renderActivity={() => null} />);
    expect(html).toContain("/repo/.grove/worktrees/review");
    messages = reduce(messages, announce("a", { cwd: null }));
    expect(getChild(messages, "a").cwd).toBeUndefined();
  });

  it("restores history and lets an idle child resume without duplicating its card", () => {
    const history = [announce("a", { state: { state: "running" } }), scoped("a", { type: "message_chunk", text: "First job" }), announce("a", { state: { state: "idle" } }), announce("a", { state: { state: "running" } }), scoped("a", { type: "message_chunk", text: "Second job" })];
    const restored = history.reduce(reduce, [] as ChatMessage[]);
    expect(restored).toHaveLength(1);
    expect(getChild(restored, "a").messages).toHaveLength(2);
    expect(subagentStatus(getChild(restored, "a"), true)).toBe("Running");
    expect(subagentStatus(getChild(restored, "a"), false)).toBe("Status unknown");
  });

  it("does not resurrect historical running work or cancellation controls after an Agent restart", () => {
    let messages = reduce([], announce("a", { state: { state: "running" }, capabilities: { cancel: {} } }));
    messages = reduce(messages, announce("b", { state: { state: "_completed" } }));
    messages = resetSubagentActivity(messages);
    expect(subagentStatus(getChild(messages, "a"), true)).toBe("Status unknown");
    expect(getChild(messages, "a").capabilities).toBeUndefined();
    expect(subagentStatus(getChild(messages, "b"), true)).toBe("Completed");
    messages = reduce(messages, announce("a", { state: { state: "running" }, capabilities: { cancel: {} } }));
    expect(subagentStatus(getChild(messages, "a"), true)).toBe("Running");
  });

  it("keeps an idle child idle offline and across a reconnect", () => {
    let messages = reduce([], announce("a", { state: { state: "idle" }, capabilities: { cancel: {} } }));
    expect(subagentStatus(getChild(messages, "a"), false)).toBe("Idle");
    messages = resetSubagentActivity(messages);
    expect(subagentStatus(getChild(messages, "a"), true)).toBe("Idle");
    expect(getChild(messages, "a").capabilities).toBeUndefined();
  });

  it("does not mislabel Codex completion as Claude idle or lose terminal status offline", () => {
    const completed = getChild(reduce([], announce("a", { state: { state: "_completed" } })), "a");
    expect(subagentStatus(completed, false)).toBe("Completed");
    expect(subagentStatus({ ...completed, state: { state: "idle" } }, true)).toBe("Idle");
    expect(subagentStatus({ ...completed, state: { state: "_future" } }, true)).toBe("Status unknown");
  });

  it("upserts inter-agent messages independently and preserves streamed content across metadata patches", () => {
    let messages = reduce([], { type: "session_message", id: "m", sender: "root", recipient: "a", content: [{ type: "text", text: "Investigate" }] });
    messages = reduce(messages, { type: "session_message", id: "m", content: [{ type: "text", text: " this" }], append: true });
    messages = reduce(messages, { type: "session_message", id: "m", sender: null });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ type: "session_exchange", sender: "root", blocks: [{ type: "text", text: "Investigate this" }] });
    messages = reduce(messages, { type: "session_message", id: "m", content: null });
    expect(messages[0]).toMatchObject({ blocks: [] });
  });

  it("names the subagent on either side of an exchange", () => {
    let messages = reduce([], announce("a", { title: "Read paper" }));
    messages = reduce(messages, { type: "session_message", id: "out", sender: "root", recipient: "a", content: [{ type: "text", text: "Read it" }] });
    messages = reduce(messages, { type: "session_message", id: "in", sender: "a", recipient: "root", content: [{ type: "text", text: "Done" }] });
    // Both live on the card, not in the timeline.
    expect(messages).toHaveLength(1);
    const [out, back] = (messages[0] as SubagentMessage).messages as SessionExchangeMessage[];
    expect(sessionExchangeLabel(out)).toBe("To Read paper");
    expect(sessionExchangeLabel(back)).toBe("From Read paper");
    expect(sessionExchangeLabel({ type: "session_exchange", id: "x", blocks: [] })).toBe("Agent communication");
  });

  it("moves a message that arrived before its Subagent onto the card", () => {
    let messages = reduce([], { type: "session_message", id: "out", sender: "root", recipient: "a", content: [{ type: "text", text: "Read it" }] });
    messages = reduce(messages, announce("a", { title: "Read paper" }));
    expect(messages).toHaveLength(1);
    const card = messages[0] as SubagentMessage;
    expect(card.messages.map((message) => message.type)).toEqual(["session_exchange"]);
    messages = reduce(messages, { type: "session_message", id: "out", append: true, content: [{ type: "text", text: " now" }] });
    expect(sessionExchangeText((messages[0] as SubagentMessage).messages[0] as SessionExchangeMessage)).toBe("Read it now");
  });

  it("keeps messages between other Sessions in the timeline", () => {
    const messages = reduce([], { type: "session_message", id: "peer", sender: "root", recipient: "sibling", content: [{ type: "text", text: "Hi" }] });
    expect(messages.map((message) => message.type)).toEqual(["session_exchange"]);
  });

  it("does not attach unknown-session activity to the parent transcript", () => {
    const messages = reduce([], scoped("foreign", { type: "message_chunk", text: "Wrong session" }));
    expect(messages).toEqual([]);
  });
});

describe("session exchange presentation", () => {
  const message: SessionExchangeMessage = { type: "session_exchange", id: "m", senderTitle: "Reader", blocks: [{ type: "text", text: "**Sources:** [paper](https://example.com)\n\n- first point" }] };

  it("shows one plain summary line and leaves the body out until expanded", () => {
    expect(sessionExchangePreview(message)).toBe("Sources: paper - first point");
    const collapsed = renderToStaticMarkup(<SessionExchangeCard message={message} expanded={false}><p>full body</p></SessionExchangeCard>);
    expect(collapsed).toContain("From Reader");
    expect(collapsed).toContain("Sources: paper - first point");
    expect(collapsed).not.toContain("full body");
    const expanded = renderToStaticMarkup(<SessionExchangeCard message={message} expanded><p>full body</p></SessionExchangeCard>);
    expect(expanded).toContain("full body");
    expect(expanded).not.toContain("Sources: paper");
  });
});

describe("subagent presentation", () => {
  const child = (): SubagentMessage => ({ type: "subagent", sessionId: "unique-a", parentSessionId: "root", title: "Reviewer", state: { state: "running" }, capabilities: { cancel: {} }, messages: [{ type: "assistant", content: "**Inspect** `Task` and [terminal](src/terminal.rs)", complete: false }] });

  it("keeps the timeline lightweight and produces a clean activity preview", () => {
    const message = child();
    const html = renderToStaticMarkup(<SubagentCard message={message} connected onOpen={() => {}} />);
    expect(html).toContain("View Reviewer");
    expect(html).not.toContain("<details");
    expect(html).not.toContain("tool calls");
    expect(subagentPreview(message)).toBe("Inspect Task and terminal");
  });

  it("shows the process only after selecting an agent and gates its stop control", () => {
    const agent = child();
    const render = (selectedId?: string, connected = true, capabilities = agent.capabilities) => renderToStaticMarkup(<SubagentsPanel agents={[{ ...agent, capabilities }]} selectedId={selectedId} connected={connected} onSelect={() => {}} onClose={() => {}} onCancel={() => {}} onOpenRequest={() => {}} renderActivity={() => <p>Full process</p>} />);
    expect(render()).not.toContain("Full process");
    expect(render(agent.sessionId)).toContain("Full process");
    expect(render(agent.sessionId)).toContain("Stop</button>");
    expect(render(agent.sessionId, false)).not.toContain("Stop</button>");
    expect(render(agent.sessionId, true, {})).not.toContain("Stop</button>");
    expect(render("other-chat-agent")).not.toContain("Full process");
  });

  it("assigns stable distinct faces to different session IDs", () => {
    const face = (sessionId: string) => renderToStaticMarkup(<SubagentAvatar sessionId={sessionId} />);
    expect(face("a")).toBe(face("a"));
    expect(face("a")).not.toBe(face("b"));
    expect(face("a")).toContain("<svg");
  });

  it("supports selecting, returning to the list, stopping and opening a pending request", () => {
    const agent = child();
    agent.messages.push({ type: "permission", id: "request-a", description: "Allow command", options: [] });
    const stop = vi.fn(); const request = vi.fn();
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT; env.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container);
    function Harness() {
      const [selected, setSelected] = useState<string>();
      const [open, setOpen] = useState(true);
      return open ? <SubagentsPanel agents={[agent]} selectedId={selected} connected onSelect={setSelected} onClose={() => setOpen(false)} onCancel={stop} onOpenRequest={request} renderActivity={() => <p>Full process</p>} /> : null;
    }
    const click = (button: Element | null | undefined) => { expect(button).toBeTruthy(); act(() => button!.dispatchEvent(new MouseEvent("click", { bubbles: true }))); };
    try {
      act(() => root.render(<Harness />));
      expect(container.textContent).not.toContain("Full process");
      click([...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Reviewer")));
      expect(container.textContent).toContain("Full process");
      click([...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Permission requested")));
      expect(request).toHaveBeenCalledWith("permission");
      click([...container.querySelectorAll("button")].find((button) => button.textContent === "Stop"));
      expect(stop).toHaveBeenCalledWith(agent.sessionId);
      click(container.querySelector('[aria-label="All subagents"]'));
      expect(container.textContent).not.toContain("Full process");
      click(container.querySelector('[aria-label="Close subagents panel"]'));
      expect(container.textContent).toBe("");
    } finally { act(() => root.unmount()); container.remove(); env.IS_REACT_ACT_ENVIRONMENT = previous; }
  });

  it("lists the ones at work above the idle ones", () => {
    const agent = (id: string, state: string) => ({ type: "subagent" as const, sessionId: id, title: id, messages: [], state: { state } }) as unknown as SubagentMessage;
    const agents = [agent("idle-1", "idle"), agent("run-1", "running"), agent("done-1", "_completed"), agent("ask-1", "requires_action")];
    const render = (list: SubagentMessage[]) => {
      const host = document.createElement("div");
      host.innerHTML = renderToStaticMarkup(<SubagentsPanel agents={list} connected onSelect={() => {}} onClose={() => {}} onOpenRequest={() => {}} renderActivity={() => null} />);
      return [...host.querySelectorAll('[role="group"]')].map((group) => [group.getAttribute("aria-label"), ...[...group.querySelectorAll("button .font-medium")].map((name) => name.textContent)]);
    };
    expect(render(agents)).toEqual([["Running subagents", "run-1", "ask-1"], ["Idle subagents", "idle-1", "done-1"]]);
    expect(render(agents.slice(0, 1))).toEqual([["Idle subagents", "idle-1"]]);
  });
});
