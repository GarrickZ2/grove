import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { callApp, decideAppAccess, getApp, openAppFiles, subscribeAppEvents, type AppEvent, type GroveApp } from "../../api/apps";
import { AppWindowPage } from "./AppWindowPage";

vi.mock("../../api/apps", () => ({
  getApp: vi.fn(), openAppFiles: vi.fn(), callApp: vi.fn(), decideAppAccess: vi.fn(), subscribeAppEvents: vi.fn(),
}));
vi.mock("../../context", () => ({ useTheme: () => ({ theme: { isLight: true } }) }));

const app: GroveApp = {
  id: "0123456789ab", name: "Receipts", description: "", createdAt: "", updatedAt: "", version: "v1", error: null,
  access: [], path: "/apps/0123456789ab", lastSession: null, changelog: null,
};
let host: HTMLDivElement;
let root: Root;
let announce: (event: AppEvent | null) => void;

const show = async (next: Partial<GroveApp> = {}) => {
  vi.mocked(getApp).mockResolvedValue({ ...app, ...next });
  await act(async () => root.render(<AppWindowPage id={app.id} />));
};
const frame = () => host.querySelector("iframe");
const say = async (data: unknown, source: unknown) => {
  await act(async () => { window.dispatchEvent(new MessageEvent("message", { data, source: source as Window })); });
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  let opened = 0;
  vi.mocked(openAppFiles).mockImplementation(async () => `/files/${opened++}/`);
  vi.mocked(subscribeAppEvents).mockImplementation((listener) => { announce = listener; return () => {}; });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it("shows the app and nothing of Grove around it", async () => {
  await show();
  expect(host.querySelector(".oaw")!.children).toHaveLength(1);
  expect(host.querySelector("button")).toBeNull();
});

it("runs the page without the origin of Grove", async () => {
  await show();
  expect(frame()?.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-downloads");
  expect(document.title).toBe("Receipts");
});

it("calls a function only for its own frame", async () => {
  await show();
  vi.mocked(callApp).mockResolvedValue(3);
  const call = { grove: "app", id: 1, type: "call", name: "add", args: { a: 1 } };
  await say(call, window);
  expect(callApp).not.toHaveBeenCalled();
  const post = vi.spyOn(frame()!.contentWindow!, "postMessage");
  await say(call, frame()!.contentWindow);
  expect(callApp).toHaveBeenCalledWith(app.id, "add", { a: 1 });
  expect(post).toHaveBeenCalledWith({ grove: "app", type: "reply", id: 1, ok: 3 }, "*");
});

it("reloads for new code, tells the page about new data, and ignores other apps", async () => {
  await show();
  const before = frame();
  const post = vi.spyOn(before!.contentWindow!, "postMessage");
  await act(async () => announce({ app: "ffffffffffff", change: "code" }));
  expect(frame()).toBe(before);
  await act(async () => announce({ app: app.id, change: "data" }));
  expect(frame()).toBe(before);
  expect(post).toHaveBeenCalledWith({ grove: "app", type: "event", name: "change", value: undefined }, "*");
  vi.mocked(getApp).mockResolvedValue({ ...app, version: "v2" });
  await act(async () => announce({ app: app.id, change: "code" }));
  expect(frame()).not.toBe(before);
});

it("keeps the running page when only its status changed", async () => {
  await show();
  const before = frame();
  vi.mocked(getApp).mockResolvedValue({ ...app, error: "broken" });
  await act(async () => announce({ app: app.id, change: "status" }));
  expect(host.textContent).toContain("The latest change has an error");
  expect(frame()).toBe(before);
});

it("asks for what is pending and answers for exactly that", async () => {
  const wanted = { kind: "network", name: "api.example.com", value: "api.example.com", state: "pending" } as const;
  await show({ access: [wanted, { ...wanted, name: "b.example.com", value: "b.example.com", state: "allowed" }] });
  expect(host.textContent).toContain("Connect to api.example.com");
  expect(host.textContent).not.toContain("b.example.com");
  vi.mocked(decideAppAccess).mockResolvedValue(app);
  const allow = [...host.querySelectorAll("button")].find((button) => button.textContent === "Allow");
  await act(async () => allow!.click());
  expect(decideAppAccess).toHaveBeenCalledWith(app.id, [wanted], true);
  expect(host.textContent).not.toContain("api.example.com");
});
