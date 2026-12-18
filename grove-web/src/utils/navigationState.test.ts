import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  readNavigationState, readTaskPageLocation, restoredTaskNavigation,
  writeNavigationState, writeTaskPageLocation, type NavigationState,
} from "./navigationState";

const navigation: NavigationState = {
  page: "tasks", projectId: "project-b", hasExitedWelcome: true,
};

beforeEach(() => { sessionStorage.clear(); localStorage.clear(); });

describe("tab navigation restoration", () => {
  it.each(["dashboard", "settings", "projects", "work", "tasks", "plugin:sample"])("restores the current %s page after re-reading tab storage", page => {
    writeNavigationState({ ...navigation, page });
    expect(readNavigationState()).toEqual({ ...navigation, page });
  });

  it("restores the selected task and keeps selections isolated by project", () => {
    writeTaskPageLocation({ projectId: "project-a", taskId: "task-a" });
    writeTaskPageLocation({ projectId: "project-b", taskId: "task-b" });
    expect(restoredTaskNavigation(navigation)).toEqual({ projectId: "project-b", taskId: "task-b", restore: true });
    expect(readTaskPageLocation("project-a")?.taskId).toBe("task-a");
  });

  it("reads a location saved with the old list/detail fields", () => {
    sessionStorage.setItem("grove:task-location:zen:project-b", JSON.stringify({
      projectId: "project-b", taskId: "task-b", inWorkspace: false, showDetail: true, filter: "archived",
    }));
    expect(readTaskPageLocation("project-b")).toEqual({ projectId: "project-b", taskId: "task-b" });
  });

  it("does not replay a task deep-link when refreshing a different page", () => {
    writeTaskPageLocation({ projectId: "project-b", taskId: "task-b" });
    expect(restoredTaskNavigation({ ...navigation, page: "settings" })).toBeNull();
  });

  it("keeps a browser tab's place in that tab", () => {
    writeNavigationState({ ...navigation, page: "new" });
    expect(readNavigationState()).toEqual({ ...navigation, page: "new" });
    expect(localStorage.getItem("grove:navigation")).toBeNull();
  });

  it("lets an installed app reopen where it was left after its session storage is gone", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(display-mode: standalone)" }));
    try {
      writeNavigationState(navigation);
      writeTaskPageLocation({ projectId: "project-b", taskId: "task-b" });
      sessionStorage.clear();
      expect(readNavigationState()).toEqual(navigation);
      expect(restoredTaskNavigation(navigation)).toMatchObject({ taskId: "task-b" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reads state saved before the Blitz mode was removed", () => {
    sessionStorage.setItem("grove:navigation", JSON.stringify({ ...navigation, tasksMode: "blitz" }));
    expect(readNavigationState()).toEqual(navigation);
  });

  it("uses the startup defaults in a fresh tab and ignores invalid saved state", () => {
    expect(readNavigationState()).toBeNull();
    sessionStorage.setItem("grove:navigation", "broken-json");
    expect(readNavigationState()).toBeNull();
    sessionStorage.setItem("grove:navigation", JSON.stringify({ ...navigation, page: "connect" }));
    expect(readNavigationState()).toBeNull();
    sessionStorage.setItem("grove:task-location:zen:project-b", JSON.stringify({ projectId: "project-a", taskId: "task-a" }));
    expect(readTaskPageLocation("project-b")).toBeNull();
  });

  it("continues to work when storage is unavailable", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    try {
      expect(readNavigationState()).toBeNull();
      expect(() => writeNavigationState(navigation)).not.toThrow();
    } finally {
      get.mockRestore(); set.mockRestore();
    }
  });
});
