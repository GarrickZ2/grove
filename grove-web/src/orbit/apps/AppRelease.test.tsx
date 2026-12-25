import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { declineRelease, releaseApp, type AppSharing } from "../../api/apps";
import { AppReleaseCard } from "./AppRelease";
import { grantText, startingRoles } from "./shareText";

vi.mock("../../api/apps", () => ({
  releaseApp: vi.fn(() => Promise.resolve({})),
  declineRelease: vi.fn(() => Promise.resolve()),
  getAppCode: vi.fn(() => Promise.resolve({ server: "export default {}" })),
}));

const none = { read: "none", write: "none" } as const;
const sharing: AppSharing = {
  unsupported: null, releasedAt: null, unreleased: false, allowed: [], requested: "Sign-ups are ready",
  roles: [
    { name: "guest", label: "Guest", call: ["signup"], tables: [{ name: "signups", read: "own", write: "own" }], files: none },
    { name: "helper", label: "Helper", call: ["list"], tables: [{ name: "signups", read: "all", write: "none" }], files: none },
  ],
  elevated: [{ function: "signup", reason: "Counts everyone", roles: ["guest"] }],
  kept: { tables: [["signups", 3]], files: 0 },
};

let host: HTMLDivElement;
let root: Root;
const answered = vi.fn();
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<AppReleaseCard id="a" name="Signup" release={{ version: "v1", sharing, access: [] }} onAnswered={answered} />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const click = async (label: string) => {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent === label || item.getAttribute("aria-label") === label);
  await act(async () => button?.click());
};

it("releases the version shown, for the roles left on, and keeps the user's data theirs", async () => {
  expect(host.textContent).toContain("Counts everyone");
  await click("Let in Guest");
  expect(host.textContent).not.toContain("Counts everyone");
  await click("Release");
  expect(releaseApp).toHaveBeenCalledWith("a", "v1", ["helper"], { tables: [], files: false });
  expect(answered).toHaveBeenCalled();
});

it("shows people the data the user turns on", async () => {
  await click("Show signups to them");
  await click("Release");
  expect(releaseApp).toHaveBeenCalledWith("a", "v1", ["guest", "helper"], { tables: ["signups"], files: false });
});

it("needs a role, and stays open with the reason when it is refused", async () => {
  await click("Let in Guest");
  await click("Let in Helper");
  await click("Release");
  expect(releaseApp).not.toHaveBeenCalled();
  await click("Let in Guest");
  vi.mocked(releaseApp).mockRejectedValueOnce({ message: "The app changed" });
  await click("Release");
  expect(host.textContent).toContain("The app changed");
  expect(answered).not.toHaveBeenCalled();
  await click("Decline");
  expect(declineRelease).toHaveBeenCalledWith("a");
});

it("starts a later release from the roles let in before", () => {
  expect(startingRoles(sharing)).toEqual(["guest", "helper"]);
  expect(startingRoles({ ...sharing, releasedAt: "2026-12-22T00:00:00Z", allowed: ["helper"] })).toEqual(["helper"]);
});

it("says what a role can reach", () => {
  expect(grantText({ read: "all", write: "own" })).toBe("See all, change their own");
  expect(grantText({ read: "own", write: "own" })).toBe("See and change their own");
  expect(grantText({ read: "all", write: "none" })).toBe("See all");
});
