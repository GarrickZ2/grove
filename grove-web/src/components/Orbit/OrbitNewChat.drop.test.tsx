import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setGroveFileDrag } from "../../utils/groveFileDrag";
import { OrbitNewChat } from "./OrbitNewChat";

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

/** jsdom has no DataTransfer. */
function transfer(files: File[] = []) {
  const data = new Map<string, string>();
  return {
    files,
    items: files,
    dropEffect: "none",
    get types() { return [...data.keys(), ...(files.length ? ["Files"] : [])]; },
    getData: (type: string) => data.get(type) ?? "",
    setData: (type: string, value: string) => { data.set(type, value); },
  };
}

describe("Orbit New file drop", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<OrbitNewChat onNavigate={vi.fn()} />));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  const fire = async (type: string, dataTransfer: ReturnType<typeof transfer>, target: Element) => {
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer });
    await act(async () => { target.dispatchEvent(event); });
    return event;
  };
  const title = () => host.querySelector(".orbit-new__title")!;
  const overlay = () => host.querySelector(".chatbox-drop-overlay");

  it("attaches a file dropped outside the composer, and shows where it goes meanwhile", async () => {
    const data = transfer([new File(["zip"], "series.zip", { type: "application/zip" })]);
    expect((await fire("dragover", data, title())).defaultPrevented).toBe(true);
    expect(overlay()?.textContent).toBe("Drop to attach this file");
    await fire("drop", data, title());
    expect(overlay()).toBeNull();
    await vi.waitFor(() => expect(host.textContent).toContain("series.zip • 3 B"));
    expect(host.textContent).toContain("File #1");
  });

  it("clears the hint when the drag leaves the page", async () => {
    await fire("dragover", transfer([new File(["a"], "a.txt")]), title());
    await fire("dragleave", transfer(), host.querySelector(".orbit-new")!);
    expect(overlay()).toBeNull();
  });

  it("mentions files dragged from Grove's own lists", async () => {
    const data = transfer();
    setGroveFileDrag(data, ["src/a.ts", "src/b.ts"]);
    await fire("dragover", data, title());
    await fire("drop", data, title());
    const input = host.querySelector('[role="textbox"]')!;
    expect(input.textContent).toContain("a.ts");
    expect(input.textContent).toContain("b.ts");
    expect(host.textContent).not.toContain("File #1");
  });

  it("leaves a text drag alone", async () => {
    const data = transfer();
    data.setData("text/plain", "hello");
    expect((await fire("dragover", data, title())).defaultPrevented).toBe(false);
    expect(overlay()).toBeNull();
  });
});
