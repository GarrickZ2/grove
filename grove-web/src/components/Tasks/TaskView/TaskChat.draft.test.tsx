import { act, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChat, getChatHistory, listChats, takeControl, uploadChatAttachment, type ChatSessionResponse } from "../../../api";
import type { RadioEventCallbacks } from "../../../hooks/useRadioEvents";
import type { BottomOriginTurnListHandle } from "./BottomOriginTurnList";
import { TaskChat } from "./TaskChat";
import { dropFromOutbox } from "./chatOutbox";
import { parkedSessionKeys, resetSessionPool } from "./sessionPool";
import { beginGroveFileDrag } from "../../../utils/groveFileDrag";

const mocks = vi.hoisted(() => ({
  radio: new Set<RadioEventCallbacks>(),
  project: { selectedProject: null, projects: [] },
  config: { config: null },
  preview: { drafts: [] },
  availability: { baseAgents: [], customAgents: [], customAgentPersonas: [], acpAvailabilityLoaded: true },
  hideTurnRows: false,
  forceVirtualization: false,
  /** Phone layout: the conversation keeps its plain (ungrouped) transcript there. */
  phone: false,
  remoteSession: false,
  virtualizationListeners: new Set<() => void>(),
}));

vi.mock("./conversation/SessionApprovalRequest", () => ({ SessionApprovalRequest: () => null }));

vi.mock("../../../api", () => ({
  listChats: vi.fn(),
  createChat: vi.fn(),
  takeControl: vi.fn(),
  listArchivedChats: vi.fn(async () => []),
  uploadChatAttachment: vi.fn(),
  getChatHistory: vi.fn(async () => ({ events: [], total: 0, session: null })),
  getConfig: vi.fn(async () => ({ layout: {} })),
  getTaskFiles: vi.fn(async () => ({ files: [] })),
  listSpeakingProfiles: vi.fn(async () => []),
  getMentionCandidates: vi.fn(async () => ({ outgoing: [] })),
}));
vi.mock("../../../api/client", () => ({ getApiBaseUrl: () => "", apiHostAt: () => "localhost", getApiHost: () => "localhost", appendHmacToUrl: async (url: string) => url }));
vi.mock("../../../api/extension", () => ({ getExtensionStatus: async () => false }));
vi.mock("../../../context/ProjectContext", () => ({ useProject: () => mocks.project }));
vi.mock("../../../context/ConfigContext", () => ({ useConfig: () => mocks.config }));
vi.mock("../../../context/ThemeContext", () => ({ useTheme: () => ({ theme: "dark" }) }));
vi.mock("../../../context", () => ({ usePreviewComments: () => mocks.preview }));
vi.mock("../../../hooks", () => ({
  useRadioEvents: (callbacks: RadioEventCallbacks) => {
    useEffect(() => {
      mocks.radio.add(callbacks);
      return () => { mocks.radio.delete(callbacks); };
    }, [callbacks]);
    return { radioClients: 0 };
  },
  useAgentQuota: () => ({ usage: null }),
  useIsMobile: () => ({ isMobile: mocks.phone, isTablet: false }),
}));
vi.mock("../../../hooks/useIsMobile", () => ({ useIsMobile: () => ({ isMobile: mocks.phone, isTablet: false }) }));
vi.mock("../../../keyboard", () => ({
  useCommand: () => {}, useContextKey: () => {},
  useKeyboardScope: () => {}, useDefineCommand: () => {},
}));
vi.mock("./useACPAvailability", () => ({ useACPAvailability: () => mocks.availability }));
vi.mock("./useProjectMentions", () => ({ useProjectMentions: () => ({ projects: [], contents: [] }) }));
vi.mock("../../../utils/agentIcon", () => {
  const Icon = () => null;
  return {
    usePersonaRegistry: () => {}, resolveAgentIcon: () => ({ label: "Agent", Component: Icon }),
    agentIconComponent: () => Icon, agentIconUrl: () => null,
  };
});
vi.mock("../../ui", () => ({
  Button: "button", ImageLightbox: () => null, MarkdownRenderer: () => null,
  VSCodeIcon: () => null, FileMentionDropdown: () => null,
  AgentPickerMenuItems: ({ onSelectId }: { onSelectId: (id: string) => void }) => <button type="button" onClick={() => onSelectId("codex")}>Pick agent</button>,
  DropdownMenu: ({ items }: { items: { id: string; label: ReactNode; onClick?: () => void }[] }) => <>{items.filter((item) => ["retry", "edit", "cancel"].includes(item.id)).map((item) => <button key={item.id} data-action={item.id} onClick={item.onClick} />)}</>,
}));
vi.mock("../TaskDetail/XTerminal", () => ({ XTerminal: () => null }));
vi.mock("../../Dialogs/ConfirmDialog", () => ({
  ConfirmDialog: ({ isOpen, title, confirmLabel, onConfirm, onCancel }: { isOpen: boolean; title: string; confirmLabel?: string; onConfirm: () => void; onCancel: () => void }) =>
    isOpen ? <div role="dialog">{title}<button onClick={onCancel}>Cancel</button><button onClick={onConfirm}>{confirmLabel}</button></div> : null,
}));
vi.mock("./taskChatVirtualScroll", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./taskChatVirtualScroll")>();
  return { ...actual, shouldVirtualizeTaskChat: (...args: Parameters<typeof actual.shouldVirtualizeTaskChat>) => mocks.forceVirtualization || actual.shouldVirtualizeTaskChat(...args) };
});
vi.mock("./BottomOriginTurnList", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./BottomOriginTurnList")>();
  const { forwardRef, useSyncExternalStore } = await import("react");
  type Props = React.ComponentProps<typeof actual.BottomOriginTurnList>;
  return {
    ...actual,
    BottomOriginTurnList: forwardRef<BottomOriginTurnListHandle, Props>(function RemountableTurnList(props, ref) {
      const hidden = useSyncExternalStore((listener) => {
        mocks.virtualizationListeners.add(listener);
        return () => { mocks.virtualizationListeners.delete(listener); };
      }, () => mocks.hideTurnRows);
      return <actual.BottomOriginTurnList {...props} ref={ref} renderTurn={(turn) => hidden ? null : props.renderTurn(turn)} />;
    }),
  };
});

const chatA: ChatSessionResponse = {
  id: "A", title: "Session A", agent: "test", created_at: "2026-10-30T00:00:00Z",
  history_path: "",
};
const chatB = { ...chatA, id: "B", title: "Session B" };
const win = window as unknown as { __grove_pending_chat?: { projectId: string; taskId: string; chatId: string } };

class ChatSocket extends EventTarget {
  static OPEN = 1;
  static CLOSED = 3;
  static instances = new Map<string, ChatSocket>();
  readyState = ChatSocket.OPEN;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  sent: string[] = [];
  send = vi.fn((data: string) => { this.sent.push(data); });

  constructor(url: string) {
    super();
    const chatId = new URL(url).pathname.split("/").at(-2)!;
    ChatSocket.instances.set(chatId, this);
    queueMicrotask(() => {
      if (mocks.remoteSession) {
        this.receive({ type: "remote_session", agent_name: "Codex", owner: { kind: "remote", port: 3900 } });
        this.close();
      } else this.receive({ type: "session_ready" });
    });
  }

  receive(data: object) {
    const event = new MessageEvent("message", { data: JSON.stringify(data) });
    this.onmessage?.(event);
    this.dispatchEvent(event);
  }

  close() {
    this.readyState = ChatSocket.CLOSED;
    const event = new CloseEvent("close", { code: 1000 });
    this.onclose?.(event);
    this.dispatchEvent(event);
  }
}

describe("TaskChat draft isolation during session completion", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mocks.remoteSession = false;
    mocks.hideTurnRows = false;
    mocks.forceVirtualization = false;
    mocks.phone = false;
    mocks.virtualizationListeners.clear();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    for (const name of ["localStorage", "sessionStorage"]) {
      const values = new Map<string, string>();
      vi.stubGlobal(name, {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
        key: (index: number) => [...values.keys()][index] ?? null,
        get length() { return values.size; },
      });
    }
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("WebSocket", ChatSocket);
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    ChatSocket.instances.clear();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: () => {} });
    vi.mocked(listChats).mockResolvedValue([chatA, chatB]);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    resetSessionPool();
    container.remove();
    delete win.__grove_pending_chat;
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("a file still being uploaded when the Task is left", () => {
    type Saved = Awaited<ReturnType<typeof uploadChatAttachment>>;
    const saved: Saved = { type: "resource_link", uri: "file:///clip.mp4", name: "clip.mp4", mime_type: "video/mp4", size: 4 };
    const progress = () => container.querySelector('[role="progressbar"]');
    const action = (id: string) => container.querySelector<HTMLButtonElement>(`[data-action="${id}"]`);
    let finish: (value: Saved) => void;
    let report: (fraction: number) => void;

    beforeEach(() => {
      vi.mocked(uploadChatAttachment).mockReset().mockImplementation((_p, _t, _c, _payload, _at, options) => {
        report = options!.onProgress!;
        return new Promise((resolve) => { finish = resolve; });
      });
    });

    async function sendFile() {
      await render();
      await openChat("A");
      typeDraft("watch this");
      const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(input, "files", { configurable: true, value: [new File(["clip"], "clip.mp4", { type: "video/mp4" })] });
      await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(container.textContent).toContain("clip.mp4");
      });
      await act(async () => { container.querySelector<HTMLButtonElement>(".oc-orb.is-send")!.click(); });
      await vi.waitFor(() => expect(uploadChatAttachment).toHaveBeenCalledTimes(1));
    }

    it("shows how far it has got, then is sent from the background", async () => {
      await sendFile();
      await act(async () => report(0.424));
      expect(progress()?.getAttribute("aria-valuenow")).toBe("42");

      act(() => root.unmount());
      root = createRoot(container);
      await render();
      await openChat("A");
      expect(progress()?.getAttribute("aria-valuenow")).toBe("42");
      expect(container.textContent).not.toContain("Delivery was not confirmed");

      await act(async () => finish(saved));
      const sent = () => ChatSocket.instances.get("A")!.sent.map((data) => JSON.parse(data)).filter((data) => data.client_message_id);
      await vi.waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]).toMatchObject({ text: "watch this", attachments: [{ uri: saved.uri }] });
      expect(uploadChatAttachment).toHaveBeenCalledTimes(1);
      await act(async () => ChatSocket.instances.get("A")!.receive({ type: "input_accepted", client_message_id: sent()[0].client_message_id }));
      expect(progress()).toBeNull();
      expect(action("cancel")).toBeNull();
      expect(action("retry")).toBeNull();
    });

    it("asks for the file again after a page reload, without a Retry", async () => {
      await sendFile();
      act(() => root.unmount());
      const { id } = JSON.parse(sessionStorage.getItem("grove:pending-inputs:project:task")!).pendingInputs[0][1][0];
      dropFromOutbox(id);
      root = createRoot(container);
      await render();
      await openChat("A");
      expect(container.textContent).toContain("Attach them again.");
      expect(action("retry")).toBeNull();
      await act(async () => action("edit")!.click());
      expect(editor().textContent).toContain("watch this");
      expect(container.textContent).not.toContain("clip.mp4");
    });
  });

  it("settles work the Agent went on with by itself once its cost is in", async () => {
    await act(async () => root.render(<TaskChat projectId="project" taskId="task" orbitHeader />));
    await openChat("A");
    const socket = ChatSocket.instances.get("A")!;
    await act(async () => {
      socket.receive({ type: "user_message", text: "Research", client_message_id: "m" });
      socket.receive({ type: "tool_call", id: "t1", title: "Terminal", kind: "execute", status: "completed", content: "", locations: [] });
      socket.receive({ type: "complete", stop_reason: "EndTurn", start_ts: 100, end_ts: 160 });
      socket.receive({ type: "tool_call", id: "t2", title: "Terminal", kind: "execute", status: "completed", content: "", locations: [] });
      socket.receive({ type: "message_chunk", message_id: "late", text: "Done" });
    });
    expect(container.querySelector(".ocv-live")).not.toBeNull();
    await act(async () => socket.receive({ type: "usage_update", used: 1, size: 2, cost: { amount: 1, currency: "USD" } }));
    expect(container.querySelector(".ocv-live")).toBeNull();
  });

  it("shows which Grove has the session after the remote owner closes the socket", async () => {
    mocks.remoteSession = true;
    await render();
    await openChat("A");
    expect(container.textContent).toContain("Read only");
    expect(container.textContent).toContain("Open in Grove Remote · port 3900");
    expect(container.textContent).toContain("Continue here");
    expect(container.textContent).not.toContain("controlled by");
    expect(container.textContent).not.toMatch(/Connect Failed|failed to connect|Connection closed before/);
    await openChat("B");
    await openChat("A");
    expect(container.textContent).toContain("Read only");
    expect(container.textContent).not.toMatch(/Connect Failed|failed to connect|Connection closed before/);
  });

  it("asks before stopping a turn that may be going on in the other Grove", async () => {
    mocks.remoteSession = true;
    vi.mocked(takeControl).mockReset().mockResolvedValueOnce({ success: false, maybe_busy: true }).mockResolvedValue({ success: true });
    await render();
    await openChat("A");
    const press = (label: string) => act(async () => {
      [...document.querySelectorAll("button")].find((button) => button.textContent === label)!.click();
    });
    await press("Continue here");
    expect(vi.mocked(takeControl).mock.lastCall?.slice(2)).toEqual(["A", true]);
    expect(document.body.textContent).toContain("Stop what it's doing there?");
    await press("Cancel");
    expect(takeControl).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Open in Grove Remote");

    vi.mocked(takeControl).mockResolvedValueOnce({ success: false, maybe_busy: true });
    await press("Continue here");
    mocks.remoteSession = false;
    await press("Stop and continue here");
    expect(vi.mocked(takeControl).mock.lastCall?.slice(2)).toEqual(["A", false]);
    expect(container.textContent).not.toContain("Open in Grove Remote");
  });

  it("shows a read-only session as history and never connects its agent", async () => {
    vi.mocked(listChats).mockResolvedValue([chatA, { ...chatB, readonly: { reason: "imported" } }]);
    await render();
    await openChat("B");
    expect(ChatSocket.instances.has("B")).toBe(false);
    expect(container.querySelector(".ocv-readonly")?.textContent).toContain("Continue in new session");
    expect(container.querySelector('[contenteditable="true"]')).toBeNull();
  });

  it("drops the composer when the agent turns out to have lost the session", async () => {
    await render();
    await openChat("A");
    expect(editor()).toBeTruthy();
    await refreshChats([{ ...chatA, readonly: { reason: "agent_expired" } }, chatB]);
    expect(container.querySelector(".ocv-readonly")?.textContent).toContain("test no longer has this session");
    expect(container.querySelector('[contenteditable="true"]')).toBeNull();
  });

  it("gives a read-only session the Orbit card in place of the composer", async () => {
    vi.mocked(listChats).mockResolvedValue([{ ...chatA, readonly: { reason: "imported", meta: { source: "MacBook-Pro" } } }]);
    await act(async () => root.render(<TaskChat projectId="project" taskId="task" />));
    const card = container.querySelector(".ocv-readonly");
    expect(card?.textContent).toContain("Imported from MacBook-Pro");
    expect(card?.textContent).toContain("Continue in new session");
    expect(card?.textContent).toContain("Archive");
    expect(ChatSocket.instances.has("A")).toBe(false);
    expect(container.querySelector('[contenteditable="true"]')).toBeNull();
  });

  it("continues a read-only session in a new one with its history shared in the composer", async () => {
    const gone: ChatSessionResponse = { ...chatA, agent: "codex", history_path: "~/history.jsonl", readonly: { reason: "agent_expired" } };
    vi.mocked(listChats).mockResolvedValue([gone]);
    vi.mocked(createChat).mockResolvedValue({ ...chatB, id: "C", agent: "claude" });
    const availability = mocks.availability as { baseAgents: unknown[] };
    availability.baseAgents = [{ id: "codex", display_name: "Codex", available: true }];
    await act(async () => root.render(<TaskChat projectId="project" taskId="task" />));
    expect(container.querySelector(".ocv-readonly")?.textContent).toContain("Codex no longer has this session");

    const continueButton = [...container.querySelectorAll<HTMLButtonElement>(".ocv-readonly button")].find((button) => button.textContent === "Continue in new session")!;
    await act(async () => continueButton.click());
    const option = [...document.body.querySelectorAll<HTMLElement>("button, [role='menuitem']")].find((element) => element.textContent === "Pick agent");
    expect(option).toBeTruthy();
    await act(async () => option!.click());

    expect(createChat).toHaveBeenCalled();
    const composer = editor();
    const chip = composer.querySelector<HTMLElement>("[data-history-path]");
    expect(chip?.dataset.historyPath).toBe("~/history.jsonl");
    expect(chip?.dataset.sessionId).toBe("A");
    availability.baseAgents = [];
  });

  it("opens the New page of this Task from the session menu, unless the Task is archived", async () => {
    const opened: unknown[] = [];
    const onOpen = (event: Event) => opened.push((event as CustomEvent).detail);
    window.addEventListener("grove:orbit-open-new", onOpen);
    const button = (text: string) => [...container.querySelectorAll("button")].find((element) => element.textContent === text);
    const openMenu = async (finished: boolean) => {
      await act(async () => root.render(<TaskChat projectId="project" taskId="task" orbitHeader finished={finished} />));
      await openChat("A");
      await act(async () => container.querySelector<HTMLButtonElement>('button[title="Double-click to rename"]')!.click());
    };
    try {
      await openMenu(false);
      await act(async () => button("New session")!.click());
      expect(opened).toEqual([{ taskId: "task" }]);
      expect(button("New session")).toBeUndefined();
      await openMenu(true);
      expect(button("New session")).toBeUndefined();
      expect(opened).toHaveLength(1);
    } finally {
      window.removeEventListener("grove:orbit-open-new", onOpen);
    }
  });

  async function render() {
    await act(async () => root.render(<TaskChat projectId="project" taskId="task" />));
  }

  function editor() {
    const element = container.querySelector<HTMLDivElement>('[contenteditable="true"]');
    expect(element).not.toBeNull();
    return element!;
  }

  async function openChat(chatId: string, chat?: ChatSessionResponse) {
    const target = { projectId: "project", taskId: "task", chatId };
    await act(async () => {
      win.__grove_pending_chat = target;
      window.dispatchEvent(new CustomEvent("grove:switch-chat", { detail: { ...target, chat } }));
    });
  }

  function typeDraft(text: string) {
    act(() => {
      editor().textContent = text;
      editor().dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  async function refreshChats(chats = [chatB, chatA], projectId = "project", taskId = "task") {
    vi.mocked(listChats).mockResolvedValue(chats);
    await act(async () => {
      for (const subscriber of [...mocks.radio]) subscriber.onChatListChanged?.(projectId, taskId);
    });
  }

  async function completeOtherSession() {
    // ACP Complete touches the session and publishes ChatListChanged, with
    // the completed session now ahead of A in the refreshed list.
    await act(async () => {
      const socket = ChatSocket.instances.get("B");
      expect(socket).toBeDefined();
      socket!.receive({ type: "complete", stop_reason: "end_turn" });
    });
    await refreshChats();
  }

  async function leaveTask() {
    act(() => root.unmount());
    root = createRoot(container);
  }

  describe("session pool", () => {
    const userMessage = (text: string) => ({ type: "user_message", text, client_message_id: text });
    const key = "chat:project:task:A";

    beforeEach(async () => {
      await render();
      await act(async () => ChatSocket.instances.get("A")!.receive(userMessage("Before leaving")));
      expect(container.textContent).toContain("Before leaving");
    });

    it("keeps the socket across a Task switch and reopens without a history request", async () => {
      const socket = ChatSocket.instances.get("A")!;
      await leaveTask();
      expect(socket.readyState).toBe(ChatSocket.OPEN);
      expect(parkedSessionKeys("chat:")).toEqual([key]);
      expect(socket.onmessage).toBeNull();
      act(() => socket.receive(userMessage("While away")));
      vi.mocked(getChatHistory).mockClear();
      await render();
      expect(parkedSessionKeys("chat:")).toEqual([]);
      expect(ChatSocket.instances.get("A")).toBe(socket);
      expect(getChatHistory).not.toHaveBeenCalled();
      expect(container.textContent).toContain("Before leaving");
      expect(container.textContent).toContain("While away");
      expect(container.textContent).not.toContain("Connect Failed");
    });

    it("hands live events back to the reopened view", async () => {
      const socket = ChatSocket.instances.get("A")!;
      await leaveTask();
      await render();
      await act(async () => socket.receive(userMessage("After return")));
      expect(container.textContent).toContain("After return");
    });

    it("shows the parked transcript at once, then reconciles after the socket dropped", async () => {
      const socket = ChatSocket.instances.get("A")!;
      await leaveTask();
      act(() => socket.close());
      vi.mocked(getChatHistory).mockClear();
      let finishHistory!: (value: Awaited<ReturnType<typeof getChatHistory>>) => void;
      vi.mocked(getChatHistory).mockReturnValueOnce(new Promise((resolve) => { finishHistory = resolve; }));
      await render();
      expect(container.textContent).toContain("Before leaving");
      expect(getChatHistory).toHaveBeenCalledOnce();
      expect(ChatSocket.instances.get("A")).not.toBe(socket);
      await act(async () => finishHistory({ events: [userMessage("From the server")], total: 1, session: null } as never));
      expect(container.textContent).toContain("From the server");
      expect(container.textContent).not.toContain("Before leaving");
    });

    it("lands on a deep-linked Session rather than the one left on screen", async () => {
      await openChat("B");
      await act(async () => ChatSocket.instances.get("B")!.receive(userMessage("Session B text")));
      await openChat("A");
      await leaveTask();
      win.__grove_pending_chat = { projectId: "project", taskId: "task", chatId: "B" };
      await render();
      expect(container.textContent).toContain("Session B text");
      expect(container.textContent).not.toContain("Before leaving");
    });

    it("does not keep the socket of an archived Task", async () => {
      const socket = ChatSocket.instances.get("A")!;
      await act(async () => root.render(<TaskChat projectId="project" taskId="task" finished />));
      await leaveTask();
      expect(socket.readyState).toBe(ChatSocket.CLOSED);
      expect(parkedSessionKeys("chat:")).toEqual([]);
    });
  });

  it("under Orbit pops the bubble of a message sent here, through the real echo sequence, and not history", async () => {
    await act(async () => root.render(<TaskChat projectId="project" taskId="task" />));
    const socket = ChatSocket.instances.get("A")!;
    await act(async () => {
      socket.receive({ type: "user_message", text: "Earlier", client_message_id: "history-1" });
      socket.receive({ type: "user_message_time", sent_at: Date.now() - 60_000, client_message_id: "history-1" });
      socket.receive({ type: "complete", stop_reason: "EndTurn" });
    });
    typeDraft("Pop me");
    // Enter goes through the keyboard catalog (mocked here); the orb is the same send.
    await act(async () => { container.querySelector<HTMLButtonElement>(".oc-orb.is-send")!.click(); });
    await vi.waitFor(() => expect(socket.sent.some((data) => JSON.parse(data).type === "prompt")).toBe(true));
    const prompt = socket.sent.map((data) => JSON.parse(data)).find((event) => event.type === "prompt");
    // Exactly what src/api/handlers/acp.rs emits for a prompt.
    await act(async () => {
      socket.receive({ type: "user_message", text: prompt.text, client_message_id: prompt.client_message_id });
      socket.receive({ type: "user_message_time", sent_at: prompt.sent_at, client_message_id: prompt.client_message_id });
      socket.receive({ type: "input_accepted", client_message_id: prompt.client_message_id });
      socket.receive({ type: "busy", value: true });
    });
    const bubbles = [...container.querySelectorAll<HTMLElement>(".ocv-user-bubble")];
    expect(bubbles.map((bubble) => bubble.textContent)).toEqual(["Earlier", "Pop me"]);
    expect(bubbles[0].dataset.sentPop).toBeUndefined();
    expect(bubbles[1].dataset.sentPop).toMatch(/pop|wait|skipped|done/);
  });

  it("inserts every file of a multi-file drag as chips, in order and without repeats", async () => {
    await render();
    const data: Record<string, string> = {
      "application/x-grove-file-paths": JSON.stringify(["output/a.md", "output/b.png", "output/a.md"]),
      "application/x-grove-file-path": "output/a.md",
    };
    const dataTransfer = { types: Object.keys(data), files: [], items: [], getData: (type: string) => data[type] ?? "", dropEffect: "none" };
    const target = editor().closest(".chatbox-bubble")!;
    const fire = async (type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
      await act(async () => { target.dispatchEvent(event); });
    };
    // The panel that started the drag reports its size; the overlay says so.
    beginGroveFileDrag(2);
    await fire("dragover");
    expect(container.textContent).toContain("Drop 2 files");
    await fire("drop");
    expect([...editor().querySelectorAll<HTMLElement>("[data-file]")].map((chip) => chip.dataset.file)).toEqual(["output/a.md", "output/b.png"]);
    // A single-path drag (older senders) still inserts one chip.
    delete data["application/x-grove-file-paths"];
    data["application/x-grove-file-path"] = "output/c.txt";
    await fire("drop");
    expect([...editor().querySelectorAll<HTMLElement>("[data-file]")].map((chip) => chip.dataset.file)).toEqual(["output/a.md", "output/b.png", "output/c.txt"]);
  });

  it("says why a file can't be attached or sent, where the user is looking", async () => {
    let readable = false;
    vi.stubGlobal("FileReader", class {
      result = "data:;base64,aGk=";
      error = new DOMException("The I/O read operation failed.", "NotReadableError");
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() { const ok = readable; queueMicrotask(() => (ok ? this.onload : this.onerror)?.()); }
    });
    await act(async () => root.render(<TaskChat projectId="project" taskId="task" />));
    const drop = async (...names: string[]) => {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      const files = names.map((name) => new File(["hi"], name));
      Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files, items: [], getData: () => "" } });
      await act(async () => { editor().dispatchEvent(event); await new Promise((resolve) => setTimeout(resolve)); });
    };
    const alerts = () => [...container.querySelectorAll('[role="alert"]')].map((element) => element.textContent);
    const reason = (name: string) => `Couldn't read ${name}. Save it to another folder and attach it again.`;

    await drop("a.doc", "b.doc");
    expect(alerts()).toEqual([reason("a.doc") + reason("b.doc")]);
    expect(container.textContent).not.toContain("File #1");

    readable = true;
    await drop("c.doc");
    expect(alerts()).toEqual([]);
    expect(container.textContent).toContain("File #1");

    // Still listed, but gone by the time it is sent.
    readable = false;
    typeDraft("Read it");
    await act(async () => { container.querySelector<HTMLButtonElement>(".oc-orb.is-send")!.click(); await new Promise((resolve) => setTimeout(resolve)); });
    expect(alerts()).toEqual([reason("c.doc")]);
    expect(ChatSocket.instances.get("A")!.sent.some((data) => JSON.parse(data).type === "prompt")).toBe(false);
  });

  it("answers a permission once and keeps the next request when a stale response errors", async () => {
    await render();
    const socket = ChatSocket.instances.get("A")!;
    const option = (name: string) => [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === name);
    const ask = (id: string) => ({ type: "permission_request", id, title: `Use ${id}`, description: id, options: [{ option_id: `yes-${id}`, name: `Yes ${id}`, kind: "allow_once" }] });
    await act(async () => {
      socket.receive({ type: "user_message", text: "Check notes" });
      socket.receive({ type: "busy", value: true });
      socket.receive(ask("read_notes"));
    });
    await act(async () => { option("Yes read_notes")!.click(); option("Yes read_notes")!.click(); });
    const responses = socket.sent.map((data) => JSON.parse(data)).filter((event) => event.type === "permission_response");
    expect(responses).toEqual([{ type: "permission_response", id: "read_notes", option_id: "yes-read_notes" }]);
    await act(async () => {
      socket.receive({ type: "permission_response", id: "read_notes", option_id: "yes-read_notes" });
      // The backend serialises requests: the next one arrives, then the
      // error for a late duplicate response to the first.
      socket.receive(ask("memory_recall"));
      socket.receive({ type: "error", message: "Permission request read_notes is no longer pending" });
    });
    expect(option("Yes memory_recall")).toBeDefined();
    expect(container.textContent).not.toContain("Cancelled");
  });

  describe("a history longer than one page", () => {
    type Page = Awaited<ReturnType<typeof getChatHistory>>;
    const page = (text: string, start: number) => ({ events: [{ type: "user_message", text }], total: 9, start, session: null }) as unknown as Page;
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve)); });

    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
      vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
    });
    afterEach(() => { vi.mocked(getChatHistory).mockReset().mockResolvedValue({ events: [], total: 0, session: null } as unknown as Page); });

    it("loads the turns before until there are none", async () => {
      vi.mocked(getChatHistory).mockReset().mockImplementation(async (_p, _t, _c, _offset, options) =>
        options?.before === 5 ? page("Middle turn", 3) : options?.before === 3 ? page("First turn", 0) : page("Newest turn", 5));
      await render();
      await openChat("A");
      await vi.waitFor(async () => {
        await settle();
        expect(container.textContent).toMatch(/Newest turn.*Middle turn.*First turn/s);
      });
      const asked = vi.mocked(getChatHistory).mock.calls.filter((call) => call[4]?.before !== undefined).map((call) => [call[4]!.before, call[4]!.recentTurns]);
      expect(asked).toEqual([[5, 20], [3, 20]]);
    });

    it("offers another try when the turns before cannot be loaded", async () => {
      let broken = true;
      vi.mocked(getChatHistory).mockReset().mockImplementation(async (_p, _t, _c, _offset, options) => {
        if (options?.before === undefined) return page("Newest turn", 5);
        if (broken) throw new Error("offline");
        return page("First turn", 0);
      });
      await render();
      await openChat("A");
      await vi.waitFor(async () => {
        await settle();
        expect(container.textContent).toContain("Earlier messages could not be loaded");
      });
      broken = false;
      await act(async () => [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Retry"))!.click());
      await vi.waitFor(async () => {
        await settle();
        expect(container.textContent).toContain("First turn");
      });
      expect(container.textContent).not.toContain("could not be loaded");
    });
  });

  it("retains timeline disclosures through row unmounts and completed-summary unmounts on a phone", async () => {
    mocks.forceVirtualization = true;
    mocks.phone = true;
    await render();
    await act(async () => {
      const socket = ChatSocket.instances.get("A")!;
      socket.receive({ type: "user_message", text: "Change files" });
      socket.receive({ type: "busy", value: true });
      socket.receive({ type: "tool_call", id: "read", name: "read_file", title: "Read", kind: "read", status: "completed", input: [{ label: "file_path", value: "src/read.ts" }] });
      for (let i = 0; i < 7; i += 1) {
        socket.receive({ type: "tool_call", id: `edit-${i}`, name: "edit_file", title: "Edit", kind: "edit", status: "completed", locations: [{ path: `src/file-${i}.ts` }], input: [{ label: "file_path", value: `src/file-${i}.ts` }], output: [], content: "@@ -1 +1 @@\n-before\n+after" });
      }
    });
    const byTitle = (title: string) => [...container.querySelectorAll<HTMLButtonElement>("button[title]")].find((button) => button.title === title)!;
    const byText = (text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === text)!;
    const click = async (button: HTMLButtonElement) => {
      expect(button).toBeDefined();
      await act(async () => button.click());
    };
    expect(byTitle("Read 1 file")).toBeUndefined();
    expect(byTitle("src/file-6.ts")).toBeDefined();
    await click(byText("3 earlier steps"));
    expect(byTitle("Read 1 file").getAttribute("aria-expanded")).toBe("false");
    expect(byTitle("src/file-0.ts").getAttribute("aria-expanded")).toBe("false");
    expect(byTitle("src/file-6.ts")).toBeUndefined();
    await click(byText("1 more files"));
    await click(byTitle("Read 1 file"));
    await click(byTitle("read_file · src/read.ts"));
    expect(byTitle("read_file · src/read.ts").getAttribute("aria-expanded")).toBe("true");
    await click(byTitle("src/file-6.ts"));
    expect(byTitle("read_file · src/read.ts").getAttribute("aria-expanded")).toBe("false");
    const addedLine = [...container.querySelectorAll("pre span")].find((line) => line.textContent === "+after");
    expect(addedLine?.classList.contains("text-[var(--color-success)]")).toBe(true);

    const assertExpanded = () => {
      expect(byText("Show fewer").getAttribute("aria-expanded")).toBe("true");
      expect(byTitle("Read 1 file").getAttribute("aria-expanded")).toBe("true");
      expect(byTitle("src/file-6.ts").getAttribute("aria-expanded")).toBe("true");
      expect(byText("Show fewer files")).toBeDefined();
    };
    const remountRows = async () => {
      await act(async () => {
        mocks.hideTurnRows = true;
        for (const listener of mocks.virtualizationListeners) listener();
      });
      expect(byTitle("Read 1 file")).toBeUndefined();
      await act(async () => {
        mocks.hideTurnRows = false;
        for (const listener of mocks.virtualizationListeners) listener();
      });
    };
    await remountRows();
    assertExpanded();
    await act(async () => ChatSocket.instances.get("A")!.receive({ type: "complete", stop_reason: "end_turn" }));
    await click(byText("Worked"));
    assertExpanded();
    await remountRows();
    assertExpanded();
    await click(byText("Worked"));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
      expect(byTitle("Read 1 file")).toBeUndefined();
    });
    await click(byText("Worked"));
    assertExpanded();
    await click(byText("Show fewer"));
    expect(byTitle("Read 1 file")).toBeUndefined();
    expect(byTitle("src/file-6.ts").getAttribute("aria-expanded")).toBe("true");
    await click(byText("3 earlier steps"));
    assertExpanded();
  });

  it("renders repeated shell calls with a count and abbreviated multiline text while retaining each input on a phone", async () => {
    mocks.phone = true;
    await render();
    const command = '/bin/zsh -lc "\nfirst-command\n\nsecond-command\nthird-command"';
    await act(async () => {
      const socket = ChatSocket.instances.get("A")!;
      socket.receive({ type: "user_message", text: "Run checks" });
      socket.receive({ type: "busy", value: true });
      for (let i = 0; i < 3; i += 1) {
        socket.receive({ type: "tool_call", id: `call-${i}`, name: "exec_command", title: "Run", kind: "execute", status: i === 2 ? "running" : i === 0 ? "failed" : "completed", input: [{ label: "command", value: command }] });
        socket.receive({ type: "tool_call", id: `guardian-${i}`, name: "Guardian Review", title: "Guardian Review", kind: "think", status: "completed" });
      }
    });
    const buttons = [...container.querySelectorAll<HTMLButtonElement>("button[title]")].filter((button) => button.title === command);
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toContain("first-command");
    expect(buttons[0].textContent).toContain("+2 lines");
    expect(buttons[0].textContent).toContain("×3");
    expect(buttons[0].textContent).toContain("failed");
    expect(buttons[0].textContent).not.toContain("/bin/zsh");
    expect(buttons[0].classList.contains("text-[var(--color-error)]")).toBe(false);
    expect(buttons[0].querySelector(".motion-safe\\:animate-pulse")).not.toBeNull();
    expect(container.textContent).not.toContain("Guardian Review");
    await act(async () => buttons[0].click());
    const originalInputs = [...container.querySelectorAll("dd")].filter((field) => field.textContent === command);
    expect(originalInputs).toHaveLength(3);
  });

  it("preserves a live draft after opening an already-loaded session", async () => {
    await render();
    await openChat("B");
    await openChat("A"); // A now has an empty switch-time cached draft.
    typeDraft("正在输入，还没有发送");
    const originalEditor = editor();
    await completeOtherSession();
    expect(editor()).toBe(originalEditor);
    expect(editor().textContent).toBe("正在输入，还没有发送");
    expect(win.__grove_pending_chat).toBeUndefined();
  });

  it("consumes navigation to the current session without touching its draft or caret", async () => {
    await render();
    typeDraft("Keep this draft");
    const input = editor();
    act(() => input.focus());
    const selection = window.getSelection()!;
    selection.collapse(input.firstChild, 4);
    await openChat("A");
    expect(win.__grove_pending_chat).toBeUndefined();
    await refreshChats();
    expect(editor().textContent).toBe("Keep this draft");
    expect(document.activeElement).toBe(input);
    expect(selection.anchorNode).toBe(input.firstChild);
    expect(selection.anchorOffset).toBe(4);
  });

  it("ignores a stale pending request for the active session during completion", async () => {
    await render();
    await openChat("B");
    await openChat("A");
    typeDraft("Newer than the cached draft");
    // Also defend against a pending marker left by an earlier navigation.
    win.__grove_pending_chat = { projectId: "project", taskId: "task", chatId: "A" };
    await completeOtherSession();
    expect(editor().textContent).toBe("Newer than the cached draft");
    expect(win.__grove_pending_chat).toBeUndefined();
  });

  it("preserves drafts on ordinary completion and repeated list refreshes", async () => {
    await render();
    await openChat("B");
    await openChat("A");
    delete win.__grove_pending_chat;
    typeDraft("Unsent draft");
    await completeOtherSession();
    await refreshChats();
    expect(editor().textContent).toBe("Unsent draft");
  });

  it.each([
    ["project", "other-task"],
    ["other-project", "task"],
  ])("ignores completion refreshes from %s/%s", async (projectId, taskId) => {
    await render();
    typeDraft("Current task draft");
    const calls = vi.mocked(listChats).mock.calls.length;
    await refreshChats([chatB, chatA], projectId, taskId);
    expect(listChats).toHaveBeenCalledTimes(calls);
    expect(editor().textContent).toBe("Current task draft");
  });

  it("saves the outgoing draft when a previously unknown target becomes available", async () => {
    await render();
    await openChat("C");
    typeDraft("Keep A while waiting for C");
    await refreshChats(); // C is still missing; leave A alone.
    expect(editor().textContent).toBe("Keep A while waiting for C");
    expect(win.__grove_pending_chat?.chatId).toBe("C");
    await refreshChats([{ ...chatA, id: "C", title: "Session C" }, chatB, chatA]);
    expect(win.__grove_pending_chat).toBeUndefined();
    expect(editor().textContent).toBe("");
    await openChat("A");
    expect(editor().textContent).toBe("Keep A while waiting for C");
  });

  it("consumes an immediately available newly-created session", async () => {
    await render();
    const chatC = { ...chatA, id: "C", title: "Session C" };
    await openChat("C", chatC);
    expect(win.__grove_pending_chat).toBeUndefined();
    typeDraft("C draft");
    await refreshChats([chatB, chatC, chatA]);
    expect(editor().textContent).toBe("C draft");
  });

  it("lets a newer explicit switch supersede an unresolved pending navigation", async () => {
    await render();
    await openChat("C");
    // An ordinary session click has no new pending marker.
    await act(async () => {
      window.dispatchEvent(new CustomEvent("grove:switch-chat", {
        detail: { projectId: "project", taskId: "task", chatId: "B" },
      }));
    });
    typeDraft("Stay in B");
    await refreshChats([{ ...chatA, id: "C", title: "Session C" }, chatB, chatA]);
    expect(editor().textContent).toBe("Stay in B");
    expect(win.__grove_pending_chat).toBeUndefined();
  });

  it("does not consume a pending navigation owned by another task", async () => {
    await render();
    const pending = { projectId: "project", taskId: "other-task", chatId: "C" };
    win.__grove_pending_chat = pending;
    await act(async () => {
      window.dispatchEvent(new CustomEvent("grove:switch-chat", {
        detail: { projectId: "project", taskId: "task", chatId: "B" },
      }));
    });
    typeDraft("B draft");
    await refreshChats();
    expect(editor().textContent).toBe("B draft");
    expect(win.__grove_pending_chat).toBe(pending);
  });
});
