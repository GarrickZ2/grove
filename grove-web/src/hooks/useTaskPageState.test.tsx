import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTaskPageState } from "./useTaskPageState";
import type { Task } from "../data/types";

const task: Task = {
  id: "task-a", name: "Task A", branch: "task-a", target: "master",
  status: "active", createdAt: new Date(), updatedAt: new Date(), multiplexer: "tmux",
};

describe("task page state", () => {
  let container: HTMLDivElement;
  let root: Root;

  function Page() {
    const [state, handlers] = useTaskPageState();
    return (
      <div>
        <output>{state.inWorkspace ? "workspace" : "empty"}</output>
        <span data-message>{state.operationMessage ?? ""}</span>
        <button data-select onClick={() => handlers.setSelectedTask(task)}>Task A</button>
        <button data-clear onClick={() => handlers.setSelectedTask(null)}>Clear</button>
        <button data-message-btn onClick={() => handlers.showMessage("Done")}>Message</button>
      </div>
    );
  }

  function click(selector: string) {
    act(() => container.querySelector<HTMLButtonElement>(selector)!.click());
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("opens a selected task directly in its workspace", () => {
    act(() => root.render(<Page />));
    expect(container.querySelector("output")!.textContent).toBe("empty");
    click("[data-select]");
    expect(container.querySelector("output")!.textContent).toBe("workspace");
    click("[data-clear]");
    expect(container.querySelector("output")!.textContent).toBe("empty");
  });

  it("clears a toast message after three seconds", () => {
    vi.useFakeTimers();
    act(() => root.render(<Page />));
    click("[data-message-btn]");
    expect(container.querySelector("[data-message]")!.textContent).toBe("Done");
    act(() => { vi.advanceTimersByTime(3000); });
    expect(container.querySelector("[data-message]")!.textContent).toBe("");
  });
});
