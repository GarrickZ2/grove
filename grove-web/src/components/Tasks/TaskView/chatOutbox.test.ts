import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uploadChatAttachment } from "../../../api";
import { deliverLater, dropFromOutbox, outboxEntry, subscribeOutbox, type OutgoingMessage } from "./chatOutbox";
import type { Attachment } from "./chatAttachments";

vi.mock("../../../api", () => ({ uploadChatAttachment: vi.fn() }));
vi.mock("../../../api/client", () => ({ apiHostAt: (at?: string | null) => at ? "other" : "home", appendHmacToUrl: async (url: string) => url }));

type Saved = Awaited<ReturnType<typeof uploadChatAttachment>>;
const saved: Saved = { type: "resource_link", uri: "file:///clip.mp4", name: "clip.mp4", mime_type: "video/mp4", size: 4 };
const target = { projectId: "p", taskId: "t", chatId: "c", at: "" };
const wire = (attachments: Attachment[]) => attachments.map(({ uri }) => ({ uri }));
const message = (id: string): OutgoingMessage => {
  const file = new File(["clip"], "clip.mp4", { type: "video/mp4" });
  return { id, text: "watch", config: null, sentAt: 5, attachments: [{ type: "resource", data: "", mimeType: "video/mp4", name: "clip.mp4", label: "File #1", size: 4, pendingFile: file }] };
};

class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 1;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  sent: Record<string, unknown>[] = [];
  close = vi.fn();
  readonly url: string;
  constructor(url: string) { this.url = url; Socket.all.push(this); }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  receive(data: object) { this.onmessage?.({ data: JSON.stringify(data) }); }
}

beforeEach(() => {
  Socket.all = [];
  vi.stubGlobal("WebSocket", Socket);
  vi.mocked(uploadChatAttachment).mockReset().mockResolvedValue(saved);
});
afterEach(() => { ["m1", "m2"].forEach(dropFromOutbox); vi.unstubAllGlobals(); });

it("uploads, waits for the Agent, sends once and confirms", async () => {
  const settled = vi.fn();
  const stop = subscribeOutbox(settled);
  deliverLater({ ...target, at: "/machine" }, message("m1"), wire);
  await vi.waitFor(() => expect(Socket.all).toHaveLength(1));
  const socket = Socket.all[0];
  expect(socket.url).toContain("other/api/v1/projects/p/tasks/t/chats/c/ws");
  expect(vi.mocked(uploadChatAttachment).mock.calls[0][4]).toBe("/machine");
  expect(socket.sent).toEqual([]);
  socket.receive({ type: "session_ready" });
  await vi.waitFor(() => expect(socket.sent).toHaveLength(1));
  expect(socket.sent[0]).toMatchObject({ type: "prompt", client_message_id: "m1", retry: true, sent_at: 5, attachments: [{ uri: saved.uri }] });
  expect(outboxEntry("m1")?.state).toBe("sending");
  socket.receive({ type: "input_accepted", client_message_id: "m1" });
  await vi.waitFor(() => expect(outboxEntry("m1")?.state).toBe("delivered"));
  expect(settled).toHaveBeenCalledWith("m1");
  expect(socket.close).toHaveBeenCalled();
  stop();
});

it("queues behind a running turn, and sends messages of one Session in order", async () => {
  deliverLater(target, message("m1"), wire);
  deliverLater(target, message("m2"), wire);
  await vi.waitFor(() => expect(Socket.all).toHaveLength(1));
  Socket.all[0].receive({ type: "session_ready" });
  Socket.all[0].receive({ type: "busy", value: true });
  await vi.waitFor(() => expect(Socket.all[0].sent).toHaveLength(1));
  expect(Socket.all[0].sent[0].type).toBe("queue_message");
  expect(Socket.all).toHaveLength(1);
  Socket.all[0].receive({ type: "input_accepted", client_message_id: "m1" });
  await vi.waitFor(() => expect(Socket.all).toHaveLength(2));
});

it("keeps a failed message with what was uploaded, and says why", async () => {
  deliverLater(target, message("m1"), wire);
  await vi.waitFor(() => expect(Socket.all).toHaveLength(1));
  Socket.all[0].receive({ type: "error", message: "Agent not installed" });
  Socket.all[0].onclose?.();
  await vi.waitFor(() => expect(outboxEntry("m1")).toMatchObject({ state: "failed", error: "Agent not installed", attachments: [{ uri: saved.uri }] }));
});

it("sends nothing once withdrawn", async () => {
  let finish: (value: Saved) => void = () => {};
  vi.mocked(uploadChatAttachment).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  deliverLater(target, message("m1"), wire);
  await vi.waitFor(() => expect(uploadChatAttachment).toHaveBeenCalled());
  dropFromOutbox("m1");
  finish(saved);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(Socket.all).toHaveLength(0);
});
