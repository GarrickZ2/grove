import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Buddy, BuddyDelegation } from "../../../api/buddies";
import { BuddyDelegationsContext, type BuddyDelegationsValue } from "../delegations/buddyDelegationsContext";
import { BuddyNavigationContext } from "../buddyNavigation";
import { BuddyDelegations } from "./BuddyDelegations";

vi.mock("../../../context", () => ({ useProject: () => ({ projects: [{ id: "repo", name: "Grove" }] }) }));
vi.mock("../../ui/MarkdownRenderer", () => ({ MarkdownRenderer: ({ content }: { content: string }) => <p>{content}</p> }));
vi.mock("../delegations/DelegationProgress", () => ({ DelegationProgress: ({ delegation }: { delegation: BuddyDelegation }) => <p>Progress {delegation.id}</p> }));
vi.mock("../../Dialogs", () => ({ ConfirmDialog: ({ isOpen, confirmLabel, onConfirm }: { isOpen: boolean; confirmLabel: string; onConfirm: () => void }) => isOpen ? <button onClick={onConfirm}>{confirmLabel}</button> : null }));

const buddy = { id: "b", name: "Scout", project_hash: "buddy-project", local_task_id: "_local", active_session_id: "s" } as Buddy;
const delegation = (id: string, status: BuddyDelegation["status"], extra: Partial<BuddyDelegation> = {}): BuddyDelegation => ({ id, title: `Task ${id}`, brief: `Brief ${id}`, status, from_session: "s", target_project: "repo", target_task: "t", target_session: `${id}-session`, last_result: null, created_at: "2026-10-31T10:00:00Z", updated_at: "2026-10-31T10:00:00Z", completed_at: null, ...extra });

let host: HTMLDivElement; let root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = (value: Partial<BuddyDelegationsValue>, navigate = vi.fn(async () => {})) => act(() => root.render(
  <BuddyNavigationContext.Provider value={{ interfaceName: "Grove", navigate }}><BuddyDelegationsContext.Provider value={{ items: [], error: null, requests: {}, cancel: vi.fn(async () => {}), refresh: vi.fn(async () => {}), show: vi.fn(), focused: null, ...value }}><BuddyDelegations buddy={buddy} /></BuddyDelegationsContext.Provider></BuddyNavigationContext.Provider>));
const button = (text: string) => [...host.querySelectorAll("button")].find(node => node.textContent?.includes(text))!;

const sections = () => [...host.querySelectorAll(".buddy-dlg-section h3")].map(node => node.textContent);
const titles = () => [...host.querySelectorAll(".buddy-dlg-title")].map(node => node.textContent);

it("lists delegations by state, one line each, and opens one to see it all", async () => {
  const cancel = vi.fn(async () => {}); const navigate = vi.fn(async () => {});
  render({ items: [delegation("done", "done", { last_result: "All green", completed_at: "2026-10-31T10:08:00Z" }), delegation("wait", "waiting"), delegation("run", "running", { target_project: "buddy-project" })], cancel }, navigate);
  expect(sections()).toEqual(["Needs you1", "Running1", "Finished1"]);
  expect(titles()).toEqual(["Task wait", "Task run", "Task done"]);
  // The list keeps details out: no brief, result or progress until a row is opened.
  expect(host.textContent).not.toContain("All green");
  expect(host.textContent).not.toContain("Progress");
  await act(async () => button("Task wait").click());
  expect(host.querySelector(".buddy-dlg-head h3")?.textContent).toBe("Task wait");
  expect(host.textContent).toContain("Needs you");
  expect(host.textContent).toContain("Grove › t");
  expect(host.textContent).toContain("Brief wait");
  expect(host.textContent).toContain("Progress wait");
  await act(async () => button("Open in Grove").click());
  expect(navigate).toHaveBeenCalledWith({ projectId: "repo", taskId: "t", chatId: "wait-session" });
  await act(async () => button("Cancel delegation").click());
  // The confirm dialog's button is the last one with that label.
  await act(async () => [...host.querySelectorAll("button")].filter(node => node.textContent === "Cancel delegation").at(-1)!.click());
  expect(cancel).toHaveBeenCalledWith("wait");
  await act(async () => button("Delegations").click());
  expect(titles()).toHaveLength(3);
  // Self delegations run inside the Buddy's own Project, which never opens in the shell.
  await act(async () => button("Task run").click());
  expect(host.textContent).toContain("Progress run");
  expect(host.textContent).not.toContain("Open in Grove");
});

it("shows a finished delegation's result and how it ended, with no cancel", async () => {
  render({ items: [delegation("over", "done", { last_result: "Shipped", completed_at: "2026-10-31T10:08:00Z" })], focused: "over" });
  expect(host.textContent).toContain("Shipped");
  expect(host.textContent).toContain("took 8m");
  expect(host.textContent).toContain("Progress over");
  expect(button("Cancel delegation")).toBeUndefined();
});

it("collapses a section", async () => {
  render({ items: [delegation("a", "running")] });
  await act(async () => button("Running").click());
  expect(titles()).toEqual([]);
});

it("explains the empty state", () => {
  render({});
  expect(host.textContent).toContain("No delegations yet");
});

describe("finished work", () => {
  const now = new Date(2026, 10, 5, 12).getTime();
  const at = (day: number, hour = 9) => ({ completed_at: new Date(2026, 10, day, hour).toISOString() });
  beforeEach(() => { vi.useFakeTimers({ now, toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("shows the newest few, newest first, but keeps failures in view", () => {
    const items = [1, 2, 3, 4, 5, 6].map(hour => delegation(`w${hour}`, "done", at(3, 20 - hour)));
    render({ items: [...items, delegation("bad", "failed", at(1, 1))] });
    expect(titles()).toEqual(["Task w1", "Task w2", "Task w3", "Task w4", "Task bad"]);
    act(() => button("Show 2 more").click());
    expect(titles()).toHaveLength(7);
    act(() => button("Show less").click());
    expect(titles()).toHaveLength(5);
  });

  it("opens the focused item", () => {
    render({ items: [delegation("a", "done", at(1, 9)), delegation("b", "failed", at(1, 10))], focused: "a" });
    expect(host.querySelector(".buddy-dlg-head h3")?.textContent).toBe("Task a");
  });
});
