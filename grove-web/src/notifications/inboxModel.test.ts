import { beforeEach, expect, it } from "vitest";
import type { InboxMachine } from "../api/inbox";
import { DEFAULT_VIEW, eventOf, filterInbox, groupInbox, placeOf, readView, titleOf, toItems, typeOf, writeView } from "./inboxModel";

const NOW = new Date(2026, 11, 29, 9, 0).getTime();
const HOUR = 3_600_000;
const hook = (task: string, hoursAgo: number, more: object = {}) => ({
  task_id: task, task_name: task, level: "notice", timestamp: new Date(NOW - hoursAgo * HOUR).toISOString(), message: null,
  project_id: "p", project_name: "grove", chat_id: null, kind: "turn_complete", ...more,
});
const machine = (id: string, name: string, hooks: InboxMachine["hooks"]): InboxMachine => ({ id, name, icon: "laptop", status: "online", live: true, error: null, hooks });
const items = toItems([
  machine("a", "Laptop", [hook("old", 40), hook("mine", 1)]),
  machine("b", "Dev box", [hook("asks", 0.5, { kind: "permission_required", level: "warn" }), hook("last night", 12, { kind: "comment" })]),
]);
const tasks = (list: { task_id: string }[]) => list.map((item) => item.task_id);

beforeEach(() => localStorage.clear());

it("lists every machine's together, newest first, under keys of their own", () => {
  expect(tasks(items)).toEqual(["asks", "mine", "last night", "old"]);
  const [one, two] = toItems([machine("a", "A", [hook("_local", 1)]), machine("b", "B", [hook("_local", 1)])]);
  expect(one.key).not.toBe(two.key);
});

it("filters by type and machine", () => {
  expect(tasks(filterInbox(items, DEFAULT_VIEW))).toEqual(["asks", "mine", "last night", "old"]);
  expect(tasks(filterInbox(items, { ...DEFAULT_VIEW, machine: "a" }))).toEqual(["mine", "old"]);
  expect(tasks(filterInbox(items, { ...DEFAULT_VIEW, type: "needs" }))).toEqual(["asks"]);
  expect(typeOf({ kind: null, level: "critical" })).toBe("needs");
  expect(typeOf({ level: "notice" })).toBe("finished");
});

it("groups by day, machine and project", () => {
  expect(groupInbox(items, "time", NOW).map((group) => [group.label, tasks(group.items)])).toEqual([
    ["Today", ["asks", "mine"]], ["Yesterday", ["last night"]], ["Earlier", ["old"]],
  ]);
  expect(groupInbox(items, "machine", NOW).map((group) => group.label)).toEqual(["Dev box", "Laptop"]);
  // Projects of one name on two machines stay two, each with its machine.
  expect(groupInbox(items, "project", NOW).map((group) => group.label)).toEqual(["grove · Dev box", "grove · Laptop"]);
  expect(groupInbox(items.filter((item) => item.machineId === "a"), "project", NOW).map((group) => group.label)).toEqual(["grove"]);
});

it("remembers the view and drops what it doesn't know", () => {
  const view = { type: "comments", machine: "b", groupBy: "machine" } as const;
  writeView(view);
  expect(readView()).toEqual(view);
  localStorage.setItem("grove:inbox-view", JSON.stringify({ type: "gone", groupBy: "toString2" }));
  expect(readView()).toEqual(DEFAULT_VIEW);
});

it("says which Session it is, where, and what happened", () => {
  const [session, local, plain] = toItems([machine("a", "Laptop", [
    hook("fix-login", 1, { chat_title: "Login redirect", task_name: "Fix login" }),
    hook("_local", 2, { chat_title: "Release notes", task_name: "grove" }),
    hook("old", 3, { task_name: "Old task", kind: null, level: "warn" }),
  ])]);
  expect([titleOf(session), ...placeOf(session, "time", true)]).toEqual(["Login redirect", "Laptop", "grove", "Fix login"]);
  expect([titleOf(local), ...placeOf(local, "time", true)]).toEqual(["Release notes", "Laptop", "grove"]);
  expect([titleOf(plain), ...placeOf(plain, "project", false)]).toEqual(["Old task"]);
  expect([session, plain, { ...plain, message: "Disk is full" }].map(eventOf)).toEqual(["Finished", "Needs attention", null]);
});
