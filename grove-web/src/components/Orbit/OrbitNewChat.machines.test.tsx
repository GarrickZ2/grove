import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BlitzContext, type BlitzData, type BlitzMachine } from "../../orbit/blitz/blitzContext";
import { useMachinesInStep } from "../../orbit/blitz/blitzStore";
import { OrbitNewChat } from "./OrbitNewChat";

vi.mock("../../orbit/blitz/blitzStore", () => ({ useMachinesInStep: vi.fn() }));
vi.mock("../../api", () => ({ createChat: vi.fn(), listChats: vi.fn(async () => []) }));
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
const state = vi.hoisted(() => ({ phone: false, blitz: false, multiMachine: true }));
vi.mock("../../hooks", () => ({ useIsMobile: () => ({ isMobile: state.phone }) }));
vi.mock("../../orbit/blitz/blitzMode", () => ({ useBlitzMode: () => state.blitz }));
vi.mock("../../context/ConfigContext", () => ({ useOptionalConfig: () => ({ config: { web: { multi_machine: state.multiMachine } } }) }));
vi.mock("../../orbit/dashboard/useRecentSessions", () => ({ useRecentSessions: () => ({ sessions: [] }) }));
vi.mock("../Tasks/TaskView/useACPAvailability", () => ({
  useACPAvailability: () => ({ baseAgents: [], customAgents: [], customAgentPersonas: [], acpAvailabilityLoaded: true }),
}));
vi.mock("../Tasks/TaskView/ChatConfigMenus", () => ({ DropdownSelect: () => null, SessionSettingsMenu: () => null }));
vi.mock("../Tasks/TaskView/composer/useMentionSources", () => ({
  useMentionSources: () => ({ items: [], browserTabs: [], browserTabsAvailable: false, studio: false, refresh: vi.fn(), loadBrowserTabs: vi.fn() }),
}));
vi.mock("../Tasks/TaskView/useInitialChatLoad", () => ({ buildDefaultSessionTitle: () => "New Chat" }));

it.each([[false, false], [false, true], [true, false], [true, true]])("starts a Session on another machine (phone %s, Blitz %s)", async (phone, blitz) => {
  Object.assign(state, { phone, blitz, multiMachine: true });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const machine = (id: string, status: BlitzMachine["status"]): BlitzMachine => ({ id, name: id, status, base: null, error: null, loaded: false, loading: false });
  const newSession = vi.fn(async () => true);
  const data = { machines: [machine("Personal", "this"), machine("Work", "online"), machine("DevBox", "offline")], newSession } as unknown as BlitzData;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<BlitzContext.Provider value={data}><OrbitNewChat onNavigate={vi.fn()} /></BlitzContext.Provider>));
  expect(useMachinesInStep).toHaveBeenLastCalledWith(!blitz);
  const chip = [...host.querySelectorAll<HTMLButtonElement>(".orbit-new__chip")].find((button) => button.textContent === "Personal")!;
  act(() => chip.click());
  const rows = [...host.querySelectorAll<HTMLButtonElement>(".picker-menu button")];
  expect(rows.some((row) => row.textContent?.includes("DevBox"))).toBe(false);
  await act(async () => rows.find((row) => row.textContent?.includes("Work"))!.click());
  expect(newSession).toHaveBeenCalledWith("Work");
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
