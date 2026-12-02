import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChat } from "../../api";
import { OrbitNewChat } from "./OrbitNewChat";
import { setOrbitFirstMessage } from "./orbitFirstMessage";

vi.mock("../../api", () => ({ createChat: vi.fn(), listChats: vi.fn() }));
vi.mock("../../api/marketplace", () => ({
  listInstalledAgentConfigs: vi.fn(async () => [{ id: "codex-acp", name: "Codex" }]),
}));
vi.mock("../../context", () => {
  const project = { id: "project", name: "Project", exists: true, localTask: { id: "_local" }, tasks: [] };
  return {
    useProject: () => ({ projects: [project], selectedProject: project, selectProject: vi.fn() }),
    useTheme: () => ({ theme: { accentPalette: ["#3370ff"] } }),
  };
});
vi.mock("../../hooks", () => ({ useIsMobile: () => ({ isMobile: false }) }));
vi.mock("../Tasks/TaskView/useACPAvailability", () => ({
  useACPAvailability: () => ({ baseAgents: [], customAgents: [], customAgentPersonas: [], acpAvailabilityLoaded: true }),
}));
vi.mock("../Tasks/TaskView/ChatConfigMenus", () => ({ DropdownSelect: () => null, SessionSettingsMenu: () => null }));
vi.mock("../Tasks/TaskView/composer/useMentionSources", () => ({
  useMentionSources: () => ({ items: [], browserTabs: [], browserTabsAvailable: false, studio: false, refresh: vi.fn(), loadBrowserTabs: vi.fn() }),
}));
vi.mock("../Tasks/TaskView/useInitialChatLoad", () => ({ buildDefaultSessionTitle: () => "New Chat" }));

const callSettings = vi.hoisted(() => ({ current: { enabled: true, providerId: "eleven", voiceId: "", voiceName: "", language: "" } }));
vi.mock("../../hooks/useCallSettings", () => ({
  useCallSettings: () => ({ settings: callSettings.current, error: null, save: vi.fn(async () => true) }),
  refreshCallSettings: vi.fn(),
}));
vi.mock("./orbitFirstMessage", () => ({ setOrbitFirstMessage: vi.fn() }));

describe("Orbit New call button", () => {
  let host: HTMLDivElement;
  let root: Root;

  async function render() {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<OrbitNewChat onNavigate={vi.fn()} />));
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    vi.mocked(createChat).mockReset();
    vi.mocked(createChat).mockResolvedValue({ id: "chat-1" } as Awaited<ReturnType<typeof createChat>>);
    vi.mocked(setOrbitFirstMessage).mockReset();
    localStorage.clear();
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("opens a Session straight into a call", async () => {
    callSettings.current = { ...callSettings.current, enabled: true, providerId: "eleven" };
    await render();
    const orb = host.querySelector<HTMLButtonElement>('button[aria-label="Start a call"]')!;
    expect(orb.disabled).toBe(false);
    await act(async () => { orb.click(); await vi.advanceTimersByTimeAsync(400); });
    expect(createChat).toHaveBeenCalledOnce();
    expect(setOrbitFirstMessage).toHaveBeenCalledWith("chat-1", expect.objectContaining({ text: "", call: true }));
  });

  it("asks for a key before creating anything when no voice service is connected", async () => {
    callSettings.current = { ...callSettings.current, enabled: true, providerId: "" };
    await render();
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Start a call"]')!.click(); });
    expect(host.textContent).toContain("Connect ElevenLabs");
    expect(createChat).not.toHaveBeenCalled();
  });

  it("has no call button when calls are off", async () => {
    callSettings.current = { ...callSettings.current, enabled: false };
    await render();
    expect(host.querySelector('button[aria-label="Start a call"]')).toBeNull();
  });
});
