import { describe, expect, it } from "vitest";
import type { GraphEdge, GraphNode } from "../../../components/Tasks/TaskView/graphShared";
import { commonLabel, connectedGroups, scaleGraph, STACK_ABOVE } from "./graphScale";
import type { GraphNodeStatus } from "./graphLayout";

const node = (id: string, extra: Partial<GraphNode> = {}): GraphNode => ({
  chat_id: id, name: id, agent: "claude", status: "idle", pending_in: 0, pending_out: 0, pending_messages: [], ...extra,
});
let nextEdge = 1;
const edge = (from: string, to: string): GraphEdge => ({ edge_id: nextEdge++, from, to, state: "idle" });
const idle = (): GraphNodeStatus => "idle";

describe("scaleGraph", () => {
  it("keeps a small graph as it is and shelves unconnected agents", () => {
    const nodes = [node("a"), node("b", { parent_id: "a" }), node("c"), node("d")];
    const out = scaleGraph(nodes, [edge("a", "b")], { currentId: "a", statusOf: idle });
    expect(out.nodes.map((n) => n.chat_id)).toEqual(["a", "b"]);
    expect(out.shelf.map((n) => n.chat_id).sort()).toEqual(["c", "d"]);
    expect(out.summaries.size).toBe(0);
  });

  it("keeps the current session in the graph even without connections", () => {
    const nodes = [node("a"), node("b"), node("c")];
    const out = scaleGraph(nodes, [], { currentId: "b", statusOf: idle });
    expect(out.nodes.map((n) => n.chat_id)).toEqual(["b"]);
    expect(out.shelf.map((n) => n.chat_id).sort()).toEqual(["a", "c"]);
  });

  it("stands in the most recent session when none of this task is open", () => {
    const nodes = [node("a", { updated_at: "2026-01-01T00:00:00Z" }), node("b", { updated_at: "2026-02-01T00:00:00Z" })];
    const out = scaleGraph(nodes, [], { currentId: null, statusOf: idle });
    expect(out.nodes.map((n) => n.chat_id)).toEqual(["b"]);
  });

  it("folds a big fan-out of spawned leaves into one stack", () => {
    const kids = Array.from({ length: STACK_ABOVE + 1 }, (_, i) => node(`k${i}`, { parent_id: "p" }));
    const nodes = [node("p"), ...kids];
    const edges = kids.map((k) => edge("p", k.chat_id));
    const status = (id: string): GraphNodeStatus => (id === "k0" ? "error" : id === "k1" ? "busy" : "done");
    const out = scaleGraph(nodes, edges, { currentId: "p", statusOf: status });
    expect(out.nodes.map((n) => n.chat_id)).toEqual(["p", "stack:p"]);
    expect(out.edges.map((e) => [e.from, e.to])).toEqual([["p", "stack:p"]]);
    const stack = out.summaries.get("stack:p");
    expect(stack?.kind).toBe("stack");
    expect(stack?.members).toHaveLength(STACK_ABOVE + 1);
    expect(stack?.counts).toMatchObject({ failed: 1, working: 1, done: STACK_ABOVE - 1 });
  });

  it("does not stack a fan-out at the threshold, and keeps a stack folded when one of it is open", () => {
    const kids = Array.from({ length: STACK_ABOVE }, (_, i) => node(`k${i}`, { parent_id: "p" }));
    const out = scaleGraph([node("p"), ...kids], kids.map((k) => edge("p", k.chat_id)), { currentId: "p", statusOf: idle });
    expect(out.summaries.size).toBe(0);
    // One over the threshold: opening a child must not unfold all of them.
    const more = [...kids, node("k99", { parent_id: "p" })];
    const opened = scaleGraph([node("p"), ...more], more.map((k) => edge("p", k.chat_id)), { currentId: "k3", statusOf: idle });
    expect(opened.nodes.map((n) => n.chat_id)).not.toContain("k3");
    expect(opened.summaries.get("stack:p")?.members).toHaveLength(STACK_ABOVE + 1);
  });

  it("does not stack children that were connected by hand", () => {
    const kids = Array.from({ length: STACK_ABOVE + 2 }, (_, i) => node(`k${i}`));
    const out = scaleGraph([node("p"), ...kids], kids.map((k) => edge("p", k.chat_id)), { currentId: "p", statusOf: idle });
    expect(out.summaries.size).toBe(0);
  });

  it("folds other groups into group nodes when there are many", () => {
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    for (let g = 0; g < 5; g++) {
      nodes.push(node(`r${g}`), node(`c${g}`, { parent_id: `r${g}` }));
      edges.push(edge(`r${g}`, `c${g}`));
    }
    const out = scaleGraph(nodes, edges, { currentId: "c2", statusOf: idle });
    const ids = out.nodes.map((n) => n.chat_id);
    expect(ids).toContain("r2");
    expect(ids).toContain("c2");
    expect(ids.filter((id) => id.startsWith("group:")).sort()).toEqual(["group:r0", "group:r1", "group:r3", "group:r4"]);
    const group = out.summaries.get("group:r0");
    expect(group?.kind === "group" && group.rootId).toBe("r0");
  });

  it("draws every group in full while there are few", () => {
    const nodes = [node("a"), node("b"), node("c"), node("d")];
    const out = scaleGraph(nodes, [edge("a", "b"), edge("c", "d")], { currentId: "a", statusOf: idle });
    expect(out.nodes.map((n) => n.chat_id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("connectedGroups", () => {
  it("joins agents through connections either way", () => {
    const nodes = [node("a"), node("b"), node("c"), node("d")];
    expect(connectedGroups(nodes, [edge("b", "a"), edge("b", "c")])).toEqual([["a", "b", "c"]]);
  });
});

describe("commonLabel", () => {
  it("drops the running number", () => {
    expect(commonLabel(["打标-batch_001", "打标-batch_002", "打标-batch_013"])).toBe("打标-batch");
  });
  it("falls back to the first name when nothing is shared", () => {
    expect(commonLabel(["Review", "Fix"])).toBe("Review");
  });
});
