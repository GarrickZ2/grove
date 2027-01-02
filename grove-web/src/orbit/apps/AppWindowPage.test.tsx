import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { callApp, getApp, openAppFiles, subscribeAppEvents, type AppEvent, type GroveApp } from "../../api/apps";
import { captureMicrophone, enumerateMicrophones } from "../../../../src/apps/assets/microphone.js";
import { AppWindowPage } from "./AppWindowPage";

vi.mock("../../api/apps", () => ({
  getApp: vi.fn(), openAppFiles: vi.fn(), callApp: vi.fn(), subscribeAppEvents: vi.fn(),
}));
vi.mock("../../../../src/apps/assets/microphone.js", () => ({ captureMicrophone: vi.fn(), enumerateMicrophones: vi.fn() }));
vi.mock("../../context", () => ({ useTheme: () => ({ theme: { isLight: true } }) }));

const app: GroveApp = {
  id: "0123456789ab", name: "Receipts", description: "", createdAt: "", updatedAt: "", version: "v1", error: null,
  access: [], path: "/apps/0123456789ab", lastSession: null, changelog: null, icon: null,
  sharing: { unsupported: null, releasedAt: null, unreleased: false, standardRoles: false, allowed: [], roles: [], elevated: [], kept: { tables: [], files: 0 }, access: [], requested: null },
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
  expect(frame()?.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-downloads allow-same-site-none-cookies");
  expect(document.title).toBe("Receipts");
});

it("lets the page record only while the user allows it", async () => {
  const microphone = (state: "allowed" | "declined") => ({
    access: [{ kind: "microphone", name: "microphone", value: "microphone", state, write: false, share: null }] satisfies GroveApp["access"],
  });
  await show();
  expect(frame()?.hasAttribute("allow")).toBe(false);
  await show(microphone("allowed"));
  await act(async () => announce({ app: app.id, change: "status" }));
  const allowed = frame();
  expect(allowed?.hasAttribute("allow")).toBe(false);
  const stop = vi.fn();
  vi.mocked(captureMicrophone).mockReturnValue(stop);
  const { port1, port2 } = new MessageChannel();
  const request = () => window.dispatchEvent(new MessageEvent("message", {
    source: frame()?.contentWindow,
    data: { grove: "app", type: "microphone", id: 0, args: true },
    ports: [port1],
  }));
  const enumerate = () => window.dispatchEvent(new MessageEvent("message", {
    source: frame()?.contentWindow,
    data: { grove: "app", type: "microphoneDevices", id: 0 },
    ports: [port1],
  }));
  request();
  enumerate();
  expect(enumerateMicrophones).toHaveBeenCalledWith(port1, true);
  expect(stop).not.toHaveBeenCalled();
  expect(captureMicrophone).toHaveBeenCalledWith(port1, true, true);
  await show(microphone("declined"));
  await act(async () => announce({ app: app.id, change: "status" }));
  expect(frame()?.hasAttribute("allow")).toBe(false);
  expect(frame()).not.toBe(allowed);
  expect(stop).toHaveBeenCalled();
  request();
  enumerate();
  expect(enumerateMicrophones).toHaveBeenLastCalledWith(port1, false);
  expect(captureMicrophone).toHaveBeenLastCalledWith(port1, false, true);
  port1.close();
  port2.close();
});

it("gives the browser tab the app's icon", async () => {
  const mark = () => document.querySelector("link[data-app-icon]")?.getAttribute("href");
  await show();
  expect(mark()).toBeUndefined();
  await show({ icon: "data:image/png;base64,AA" });
  await act(async () => announce({ app: app.id, change: "code" }));
  expect(mark()).toBe("data:image/png;base64,AA");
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

const load = () => act(async () => { frame()!.dispatchEvent(new Event("load")); });

it("gives a page that reloads itself after Grove restarted the new address of its files", async () => {
  vi.mocked(openAppFiles).mockResolvedValue("/files/a/");
  await show();
  await load();
  const before = frame();
  await load();
  expect(frame()).toBe(before);
  vi.mocked(openAppFiles).mockResolvedValue("/files/b/");
  await act(async () => announce(null));
  expect(frame()).toBe(before);
  await load();
  expect(frame()).not.toBe(before);
  expect(frame()!.getAttribute("src")).toBe("/files/b/index.html?v=v1");
});

it("starts a page that reloaded while Grove was away once Grove is back", async () => {
  vi.mocked(openAppFiles).mockResolvedValue("/files/a/");
  await show();
  await load();
  const before = frame();
  vi.mocked(openAppFiles).mockRejectedValueOnce(new Error("offline"));
  await load();
  expect(frame()).toBe(before);
  await act(async () => announce(null));
  expect(frame()).not.toBe(before);
});
