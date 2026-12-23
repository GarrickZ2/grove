import { beforeEach, describe, expect, it, vi } from "vitest";
import { askMachine, mergeList, readCache, readMachine, writeCache, type Source } from "./blitzLoad";

const source: Source = { id: "far", name: "Far", addr: "http://localhost:1" };
const project = (id: string) => ({ id, name: id, exists: true, archived: false });
const chat = (id: string) => ({ id, title: id, agent: "claude", updated_at: "2026-12-20T10:00:00Z" });

function server(slow: string | null, wait: Promise<void>) {
  const get = (async (path: string) => {
    if (path === "/api/v1/projects") return { projects: [project("a"), project("b"), { ...project("old"), archived: true }] };
    if (path.includes("/tasks?")) {
      if (path.includes("/a/")) throw new Error("no tasks");
      return { tasks: [{ id: "t", name: "Task", status: "idle" }] };
    }
    if (slow && path.includes(slow)) await wait;
    return { chats: [chat(path.split("/").slice(4, 7).join("-"))] };
  }) as <T>(path: string) => Promise<T>;
  return { get, buddies: async () => { throw new Error("an older server"); } };
}

describe("readMachine", () => {
  it("lists every Task's Sessions, and leaves out only what can't be read", async () => {
    const { sessions: list } = await readMachine(source, undefined, server(null, Promise.resolve()));
    expect(list.map((s) => `${s.projectId}/${s.taskName}`).sort()).toEqual(["a/Local", "b/Local", "b/Task"]);
  });

  it("hands over what is in while a slow Task is still being read", async () => {
    vi.spyOn(Date, "now").mockImplementation((() => { let t = 0; return () => (t += 1000); })());
    let release = () => {};
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const seen: number[] = [];
    const done = readMachine(source, ({ sessions }) => seen.push(sessions.length), server("/a/", wait));
    await vi.waitFor(() => expect(seen).toContain(2));
    release();
    expect((await done).sessions).toHaveLength(3);
    vi.restoreAllMocks();
  });
});

describe("askMachine", () => {
  const row = (id: string, projectId: string) => ({ ...chat(id), project: projectId, task_id: "t", task_name: "Task" });
  const answering = (answer: unknown, asked: string[] = []) => ({ get: (async (path: string) => { asked.push(path); return answer; }) as <T>(path: string) => Promise<T> });

  it("lists what the machine sent, without Projects that are gone", async () => {
    const answer = await askMachine(source, undefined, answering({ rev: "1", live: [], projects: [project("a"), { ...project("gone"), exists: false }], buddies: [], sessions: [row("x", "a"), row("y", "gone")] }));
    expect(answer?.list?.sessions.map((s) => `${s.projectName}/${s.taskName}/${s.title}`)).toEqual(["a/Task/x"]);
    expect(answer?.list?.rev).toBe("1");
  });

  it("names what is known and gets no list while that is still so", async () => {
    const asked: string[] = [];
    expect(await askMachine(source, "1", answering({ rev: "1", live: [{}] }, asked))).toEqual({ list: null, live: [{}] });
    expect(asked).toEqual(["/api/v1/sessions?known=1"]);
  });

  it("has no answer from an older server, and fails on anything else", async () => {
    const failing = (status: number) => ({ get: async () => { throw { status }; } });
    expect(await askMachine(source, undefined, failing(404))).toBeNull();
    await expect(askMachine(source, undefined, failing(500))).rejects.toEqual({ status: 500 });
  });
});

describe("mergeList", () => {
  it("replaces only the rows that changed", async () => {
    const read = () => readMachine(source, undefined, server(null, Promise.resolve()));
    const before = await read();
    expect(mergeList(before, await read()).sessions).toBe(before.sessions);

    const next = await read();
    next.sessions[0] = { ...next.sessions[0], title: "Renamed" };
    const merged = mergeList(before, next);
    expect(merged.sessions[0].title).toBe("Renamed");
    expect(merged.sessions[1]).toBe(before.sessions[1]);
  });
});

describe("cached lists", () => {
  beforeEach(() => localStorage.clear());

  it("come back as they were kept", async () => {
    const list = await readMachine(source, undefined, server(null, Promise.resolve()));
    writeCache({ far: list });
    expect(readCache()).toEqual({ far: JSON.parse(JSON.stringify(list)) });
  });

  it("read as none when broken or of another shape", () => {
    localStorage.setItem("grove:blitz-sessions", "{");
    expect(readCache()).toEqual({});
    localStorage.setItem("grove:blitz-sessions", JSON.stringify({ far: [], home: null }));
    expect(readCache()).toEqual({});
  });
});
