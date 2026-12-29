import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { releaseApp, stopSharingApp, type AppSharing, type GroveApp } from "../../api/apps";
import { askToShare } from "../apps/openApp";
import { AppDetail } from "./AppDetail";

vi.mock("../../api/apps", () => ({
  decideAppAccess: vi.fn(), deleteApp: vi.fn(), declineRelease: vi.fn(), getAppCode: vi.fn(),
  releaseApp: vi.fn(() => Promise.resolve({})),
  stopSharingApp: vi.fn(() => Promise.resolve({})),
}));
vi.mock("../apps/openApp", () => ({ askToShare: vi.fn(), openApp: vi.fn() }));
vi.mock("../apps/appInstall", () => ({ appInstalled: async () => null, installApp: vi.fn(), uninstallApp: vi.fn(), updateInstalled: vi.fn() }));
vi.mock("../apps/AppShare", () => ({ AppSharePanel: () => <div>links</div> }));
vi.mock("../../components/ui", () => ({ MarkdownRenderer: () => null }));

const files = { read: "all", write: "none" } as const;
const app = (sharing: Partial<AppSharing>): GroveApp => ({
  id: "a", name: "Notes", description: "", createdAt: "", updatedAt: "", version: "v1", error: null, access: [], path: "/a", lastSession: null, changelog: null, icon: null,
  sharing: {
    unsupported: null, releasedAt: null, unreleased: false, allowed: [], standardRoles: true, requested: null, elevated: [], kept: { tables: [], files: 0 }, access: [],
    roles: [{ name: "reader", label: "Can view", call: [], tables: [], files, folders: {} }, { name: "writer", label: "Can edit", call: [], tables: [], files, folders: {} }],
    ...sharing,
  },
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const show = (sharing: Partial<AppSharing>) => act(async () => root.render(<AppDetail app={app(sharing)} onChanged={async () => {}} />));
const all = (label: string) => [...document.querySelectorAll<HTMLElement>("button,[role=menuitem]")].filter((item) => item.textContent?.startsWith(label) || item.getAttribute("aria-label") === label);
const click = (item?: HTMLElement) => act(async () => { if (!item) throw new Error("not there"); item.click(); });
const released = { releasedAt: "2026-12-29T00:00:00Z", allowed: ["reader", "writer"] };

it("offers Release and no Share until it is released, without an Agent", async () => {
  await show({});
  expect(all("Share")).toHaveLength(0);
  await click(all("Release")[0]);
  await click(all("Release").at(-1));
  expect(releaseApp).toHaveBeenCalledWith("a", "v1", ["reader", "writer"], { tables: [], files: false, access: [] });
  expect(askToShare).not.toHaveBeenCalled();
});

it("leaves the Agent as a choice inside the release", async () => {
  await show({});
  await click(all("Release")[0]);
  await click(all("Customize roles with an Agent")[0]);
  expect(askToShare).toHaveBeenCalled();
});

it("offers Share once released, and Release again only for a change", async () => {
  await show(released);
  expect([all("Share").length, all("Release").length]).toEqual([1, 0]);
  await show({ ...released, unreleased: true });
  expect([all("Share").length, all("Release").length]).toEqual([1, 1]);
});

it("takes a released app down", async () => {
  await show({});
  await click(all("More")[0]);
  expect(all("Take down")).toHaveLength(0);
  await click(all("More")[0]);
  await show(released);
  await click(all("More")[0]);
  await click(all("Take down")[0]);
  await click(all("Take down").at(-1));
  expect(stopSharingApp).toHaveBeenCalledWith("a");
});

it("changes what people can use without a new version", async () => {
  await show({ ...released, unreleased: true });
  await click(all("More")[0]);
  expect(all("Shared access")).toHaveLength(0);
  await click(all("More")[0]);
  await show(released);
  await click(all("More")[0]);
  await click(all("Shared access")[0]);
  await click(all("Save")[0]);
  expect(releaseApp).toHaveBeenCalledWith("a", "v1", ["reader", "writer"], { tables: [], files: false, access: [] });
});
