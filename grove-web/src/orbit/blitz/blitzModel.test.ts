import { describe, expect, it } from "vitest";
import { belowOf, connectedMachines, groupItems, groupItemsThen, keepOrder, nestSpawned, peekingKids, searchItems, selfOf, visibleEntries, withEveryState, type BlitzEntry, type BlitzGroup, type BlitzItem, visibleProjects, visibleSections } from "./blitzModel";
import { THEN_BY } from "./blitzMode";
import { previewFromEvents } from "./useTurnPreview";

const DAY = 86_400_000;
// Noon, so day arithmetic never crosses midnight in any zone offset used by CI.
const NOW = new Date(2026, 11, 20, 12).getTime();
const item = (key: string, over: Partial<BlitzItem> = {}): BlitzItem => ({
  key, machineId: "home", machineName: "Mac", projectId: "p", projectName: "P", taskId: "t", taskName: "T", chatId: key, title: key,
  agent: "claude", updatedAt: NOW, pinned: false, readonly: false, routine: null, buddy: null, state: null, since: null, ...over,
});
const keys = (group: BlitzGroup | undefined) => group?.entries.map((entry: BlitzEntry) => entry.key) ?? [];
const find = (groups: BlitzGroup[], key: string) => groups.find((g) => g.key === key);

describe("status grouping", () => {
  it("puts live Sessions in their own groups, asking first", () => {
    const groups = groupItems([
      item("idle"), item("done", { state: "unread" }), item("busy", { state: "working" }),
      item("perm", { state: "permission" }), item("ask", { state: "input" }),
    ], "status", NOW);
    expect(groups.map((g) => g.key)).toEqual(["needs", "working", "unread", "idle"]);
    expect(keys(find(groups, "needs"))).toEqual(["perm", "ask"]);
  });

  it("puts everything not running under Idle by last activity, however old, pinned first", () => {
    const groups = groupItems([item("old", { updatedAt: NOW - 90 * DAY }), item("new"), item("pin", { pinned: true, updatedAt: NOW - 40 * DAY }), item("bud", { updatedAt: NOW - DAY, buddy: { id: "b", avatar: null, status: "idle", waiting: 0 } })], "status", NOW);
    expect(groups.map((g) => g.key)).toEqual(["idle"]);
    expect(keys(groups[0])).toEqual(["pin", "new", "bud", "old"]);
  });

  it("can show the empty states too, in a fixed order", () => {
    expect(withEveryState(groupItems([item("w", { state: "working" })], "status", NOW)).map((g) => `${g.key} ${g.entries.length}`)).toEqual(["needs 0", "working 1", "unread 0", "idle 0"]);
  });

  it("folds a Routine's runs into one row, unless a run is live", () => {
    const routine = { id: "r1", name: "Sync" };
    const groups = groupItems([
      item("run1", { routine, updatedAt: NOW - 1 }), item("run2", { routine, updatedAt: NOW - 2 }),
      item("run3", { routine, state: "input" }), item("mine"),
    ], "status", NOW);
    const series = find(groups, "idle")?.entries.find((e) => e.kind === "series");
    expect(series?.kind).toBe("series");
    expect(series && series.kind === "series" ? series.items.map((i) => i.key) : []).toEqual(["run1", "run2"]);
    expect(keys(find(groups, "needs"))).toEqual(["run3"]);
    expect(keys(find(groups, "idle"))[0]).toBe("mine");
  });
});

describe("Sessions an Agent spawned", () => {
  const kid = (key: string, parentId: string, over: Partial<BlitzItem> = {}) => item(key, { parentId, ...over });
  const only = (groups: BlitzGroup[], key: string) => { const entry = find(groups, key)?.entries[0]; return entry?.kind === "session" ? entry.item : undefined; };

  it("sit under the Session that spawned them, at any depth and in every grouping", () => {
    const items = [item("p"), kid("c1", "p", { updatedAt: NOW - 1 }), kid("c2", "p"), kid("g", "c1"), item("mine")];
    for (const by of ["status", "project", "machine", "recent"] as const) {
      expect(groupItemsThen(items, by, "none", NOW).flatMap(keys).sort()).toEqual(["mine", "p"]);
    }
    expect(belowOf(nestSpawned(items)[0]).map((one) => one.key)).toEqual(["c2", "c1", "g"]);
  });

  it("stay on their own when the parent is not listed, is in another Task, or they name each other", () => {
    const items = [kid("lost", "gone"), item("p", { taskId: "other" }), kid("c", "p"), kid("a", "b"), kid("b", "a")];
    const roots = nestSpawned(items);
    expect(roots.map((one) => one.key)).toEqual(["lost", "p", "c", "a"]);
    expect(roots.flatMap((one) => [one, ...belowOf(one)]).length).toBe(items.length);
  });

  it("lend the parent their most urgent state and latest activity, which stay out of the Session itself", () => {
    const groups = groupItemsThen([item("p", { updatedAt: NOW - 9 * DAY }), kid("busy", "p", { state: "working" }), kid("ask", "p", { state: "permission", updatedAt: NOW - DAY })], "status", "none", NOW);
    expect(groups.filter((g) => g.entries.length).map((g) => g.key)).toEqual(["needs"]);
    const parent = only(groups, "needs")!;
    expect([parent.state, parent.updatedAt]).toEqual(["permission", NOW]);
    expect([selfOf(parent).state, selfOf(parent).updatedAt]).toEqual([null, NOW - 9 * DAY]);
    expect(peekingKids(parent, "busy").map((one) => one.key).sort()).toEqual(["ask", "busy"]);
    expect(peekingKids(parent, null).map((one) => one.key)).toEqual(["ask"]);
  });

  it("keep the parent listed past the cut while one of them is open, and are still found by search", () => {
    const items = [...Array.from({ length: 6 }, (_, n) => item(`s${n}`, { updatedAt: NOW - n })), item("p", { updatedAt: NOW - DAY }), kid("c", "p", { updatedAt: NOW - DAY, title: "deep dive" })];
    const [group] = groupItemsThen(items, "status", "none", NOW);
    expect(visibleEntries(group, 5, null).some((entry) => entry.key === "p")).toBe(false);
    expect(visibleEntries(group, 5, "c").some((entry) => entry.key === "p")).toBe(true);
    expect(searchItems(items, "deep").flatMap(keys)).toEqual(["c"]);
  });
});

describe("other groupings", () => {
  it("groups by Project, the most urgent Project first", () => {
    const groups = groupItems([
      item("a1", { projectId: "a", projectName: "A" }),
      item("b1", { projectId: "b", projectName: "B", state: "permission" }),
    ], "project", NOW);
    expect(groups.map((g) => g.label)).toEqual(["B", "A"]);
    expect(groups[0].tone).toBe("attention");
  });

  it("groups by machine", () => {
    const groups = groupItems([item("x", { machineId: "m2", machineName: "Box" }), item("y")], "machine", NOW);
    expect(groups.map((g) => g.label).sort()).toEqual(["Box", "Mac"]);
  });

  it("groups by time, newest first", () => {
    const groups = groupItems([item("old", { updatedAt: NOW - 40 * DAY }), item("now"), item("yday", { updatedAt: NOW - DAY })], "recent", NOW);
    expect(groups.map((g) => g.label)).toEqual(["Today", "Yesterday", "Older"]);
  });

  it("returns nothing for no Session", () => {
    expect(groupItems([], "status", NOW)).toEqual([]);
  });
});

describe("search", () => {
  it("matches every word across title, Project, Task and Routine", () => {
    const groups = searchItems([item("x", { title: "Fix login", projectName: "Web" }), item("y", { title: "Fix build" })], "fix web");
    expect(keys(groups[0])).toEqual(["x"]);
  });
  it("finds folded Routine runs too", () => {
    const groups = searchItems([item("run", { title: "Daily", routine: { id: "r", name: "Holdings sync" } })], "holdings");
    expect(keys(groups[0])).toEqual(["run"]);
  });
});

describe("visibleEntries", () => {
  const group: BlitzGroup = { key: "g", label: "G", tone: "plain", entries: ["1", "2", "3", "4"].map((k) => ({ kind: "session", key: k, item: item(k, k === "3" ? { state: "input" } : {}) })) };
  it("cuts at the limit but keeps what needs the user and the open one", () => {
    expect(visibleEntries(group, 1, "4").map((e) => e.key)).toEqual(["1", "3", "4"]);
  });
  it("shows more as the limit grows", () => {
    expect(visibleEntries(group, 9, null)).toHaveLength(4);
  });
});

describe("previewFromEvents", () => {
  it("takes the last turn's prompt, the Agent's last message and the tool count", () => {
    const preview = previewFromEvents([
      { type: "user_message", text: "old" },
      { type: "user_message", text: "Check the build" },
      { type: "message_chunk", message_id: "m1", text: "Looking" },
      { type: "tool_call" }, { type: "tool_call" },
      { type: "message_chunk", message_id: "m2", text: "It passes " },
      { type: "message_chunk", message_id: "m2", text: "now." },
      { type: "complete", stop_reason: "EndTurn", end_ts: 100 },
    ]);
    expect(preview).toEqual({ prompt: "Check the build", reply: "It passes now.", tools: 2, endedAt: 100_000, failed: false });
  });
  it("marks a turn that stopped for another reason", () => {
    expect(previewFromEvents([{ type: "user_message", text: "go" }, { type: "complete", stop_reason: "Cancelled" }])?.failed).toBe(true);
  });
});

describe("plainText", () => {
  it("drops markdown syntax but keeps the words", async () => {
    const { plainText } = await import("./useTurnPreview");
    expect(plainText("**Bold** and `code`, a [link](http://x)\n- item\n| a | b |\n|---|---|\n| 1 | 2 |")).toBe("Bold and code, a link item a · b 1 · 2");
  });
});

describe("Buddies and sections", () => {
  const buddy = (key: string, status: "idle" | "working" | "waiting", state: BlitzItem["state"] = null) =>
    item(key, { title: key, projectName: "Buddy", buddy: { id: key, avatar: null, status, waiting: 0 }, state });

  it("places Buddies by what they are doing, like any Session", () => {
    const groups = groupItems([buddy("ada", "idle"), buddy("bo", "working", "working"), item("s1")], "status", NOW);
    expect(groups.map((g) => g.key)).toEqual(["working", "idle"]);
    expect(groups[1].entries.map((e) => e.key).sort()).toEqual(["ada", "s1"]);
  });

  it("groups Buddies as one group by project, never as their own Projects", () => {
    const groups = groupItems([buddy("ada", "idle"), buddy("bo", "idle"), item("s1", { projectId: "p1", projectName: "One" })], "project", NOW);
    expect(groups.map((g) => g.label).sort()).toEqual(["Buddies", "One"]);
  });

  it("names the machine on every Project group when asked to", () => {
    const groups = groupItems([item("s1", { projectId: "p1", projectName: "Shop", machineName: "Studio" }), item("s2", { machineId: "m2", machineName: "Work", projectId: "p1", projectName: "Shop" })], "project", NOW, true);
    expect(groups.map((g) => `${g.label}@${g.detail}`).sort()).toEqual(["Shop@Studio", "Shop@Work"]);
    const one = groupItems([item("s1", { projectId: "p1", projectName: "Shop" })], "project", NOW);
    expect(one[0].detail).toBeUndefined();
  });

  it("splits each group into sections by a second grouping", () => {
    const items = [
      item("a", { projectId: "p1", projectName: "One", state: "working" }),
      item("b", { projectId: "p2", projectName: "Two", state: "working" }),
      item("c", { projectId: "p1", projectName: "One" }),
    ];
    const groups = groupItemsThen(items, "status", "project", NOW);
    const working = groups.find((g) => g.key === "working")!;
    expect(working.sections!.map((s) => s.label).sort()).toEqual(["One", "Two"]);
    expect(working.sections!.every((s) => s.key.startsWith("working/"))).toBe(true);
    expect(groupItemsThen(items, "status", "none", NOW)[0].sections).toBeUndefined();
    // A single Project is still named; a single state is not.
    expect(groups.find((g) => g.key === "idle")!.sections).toHaveLength(1);
    expect(groupItemsThen(items.filter((item) => !item.state), "project", "status", NOW)[0].sections).toBeUndefined();
  });
});

describe("staying put", () => {
  it("does not move a Session, or its Project, because its Agent is connecting", () => {
    const list = [item("a", { projectId: "one", updatedAt: NOW }), item("b", { projectId: "two", updatedAt: NOW - DAY, state: "connecting" })];
    expect(groupItems(list, "project", NOW).map((g) => g.projectId)).toEqual(["one", "two"]);
    expect(groupItems(list, "status", NOW).map((g) => g.key)).toEqual(["idle"]);
  });

  it("keeps columns in the order on screen when work starts in another, new ones last", () => {
    const groups = groupItems([item("a", { projectId: "one" }), item("b", { projectId: "two", state: "working" }), item("c", { projectId: "new", state: "input" })], "project", NOW);
    expect(keepOrder(groups, ["home|one", "home|two"]).map((g) => g.projectId)).toEqual(["one", "two", "new"]);
  });
});

describe("splitting a grouping", () => {
  it("offers no split that says nothing: a Project is on one machine", () => {
    expect(THEN_BY.project).not.toContain("machine");
    // Every other pair is offered.
    expect(Object.fromEntries(Object.entries(THEN_BY).map(([by, splits]) => [by, splits.length]))).toEqual({ status: 3, project: 3, machine: 3, recent: 3 });
    for (const [by, splits] of Object.entries(THEN_BY)) expect(splits).not.toContain(by);
  });
});

describe("connectedMachines", () => {
  it("counts this one and those read, not paired ones that are away", () => {
    const own = { status: "this", loaded: true };
    expect(connectedMachines([own, { status: "offline", loaded: false }, { status: "online", loaded: false }])).toBe(1);
    expect(connectedMachines([own, { status: "online", loaded: true }])).toBe(2);
  });
});

describe("a Project split by Task", () => {
  it("has one section per Task, and one for the Tasks Routines made", () => {
    const routine = { id: "r", name: "Nightly" };
    const items = [item("a", { taskId: "_local" }), item("b"), item("c", { routine }), item("d", { taskId: "n1", routine }), item("e", { taskId: "n2", routine }), item("f", { taskId: "n3", routine, state: "working" })];
    const [group] = groupItemsThen(items, "project", "task", NOW);
    expect(Object.fromEntries(group.sections!.map((s) => [s.key.split("|").pop(), s.label]))).toEqual({ n3: "T", _local: "Local", t: "T", routines: "Routines" });
    expect(find(group.sections!, "home|p/home|p|t")?.entries).toHaveLength(2);
  });

  it("stays whole with a single Task", () => {
    expect(groupItemsThen([item("a"), item("b")], "project", "task", NOW)[0].sections).toBeUndefined();
  });
});

describe("visibleSections", () => {
  const section = (key: string, state: BlitzItem["state"] = null): BlitzGroup => ({ key, label: key, tone: "plain", entries: [{ kind: "session", key: `${key}-s`, item: { key: `${key}-s`, state } as BlitzItem }] });

  it("shows the first few, and any other with work, a question or the open Session", () => {
    const sections = [section("a"), section("b"), section("c"), section("d"), section("e", "working"), section("f", "permission"), section("g")];
    expect(visibleSections(sections, 3, "g-s").map((s) => s.key)).toEqual(["a", "b", "c", "e", "f", "g"]);
    expect(visibleSections(sections, 8, null)).toHaveLength(7);
  });

  it("keeps Projects not in use back, never Buddies", () => {
    const groups = [...["a", "b", "c", "d"].map((key) => ({ ...section(key), projectId: key })), section("buddies"), { ...section("e", "working"), projectId: "e" }];
    expect(visibleProjects(groups, 2, "d-s").map((g) => g.key)).toEqual(["a", "b", "d", "buddies", "e"]);
  });
});
