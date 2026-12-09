// What the Agent graph draws when a task holds many agents. Pure, so the
// rules can be tested without a canvas:
//
// - Agents with connections sit in the graph, grouped by the connections that
//   join them. The group holding the current Session is always drawn in full;
//   the others are too while there are few, and fold into one node each when
//   there are many.
// - When one agent spawned more than STACK_ABOVE children that do nothing but
//   answer it, those children fold into one stack node under it.
// - Agents without connections wait on a shelf under the graph, newest first;
//   the current Session stays in the graph even without connections.

import type { GraphEdge, GraphNode } from "../../../components/Tasks/TaskView/graphShared";
import type { GraphNodeStatus } from "./graphLayout";

/** More spawned leaf children than this fold into a stack. */
export const STACK_ABOVE = 8;
/** At most this many groups are drawn in full before the others fold. */
export const FULL_GROUPS_MAX = 3;
/** At most this many agents are drawn in full before the other groups fold. */
export const FULL_NODES_MAX = 20;
/** Group nodes shown before the rest collapse into "+N". */
export const GROUP_NODES_MAX = 6;
/** Unconnected agents shown as small nodes; more go into a searchable tray. */
export const SHELF_NODES_MAX = 6;

export const STACK_PREFIX = "stack:";
export const GROUP_PREFIX = "group:";

export interface StatusCounts {
  done: number;
  working: number;
  failed: number;
  asking: number;
  other: number;
}

export interface StackNode {
  kind: "stack";
  id: string;
  parentId: string;
  members: string[];
  counts: StatusCounts;
}

export interface GroupNode {
  kind: "group";
  id: string;
  /** The Session that heads the group; opening the group opens it. */
  rootId: string;
  members: string[];
  counts: StatusCounts;
}

export type SummaryNode = StackNode | GroupNode;

export interface ScaledGraph {
  /** Real agents drawn in the graph. */
  nodes: GraphNode[];
  /** Real connections between drawn agents, plus one per stack from its parent. */
  edges: GraphEdge[];
  /** Stack and group nodes, keyed by their id (also present in `nodes` as placeholders). */
  summaries: Map<string, SummaryNode>;
  /** Group nodes beyond GROUP_NODES_MAX, not drawn until asked for. */
  hiddenGroups: number;
  /** Unconnected agents, newest activity first. */
  shelf: GraphNode[];
}

export function countStatuses(ids: string[], statusOf: (id: string) => GraphNodeStatus): StatusCounts {
  const counts: StatusCounts = { done: 0, working: 0, failed: 0, asking: 0, other: 0 };
  for (const id of ids) {
    const status = statusOf(id);
    if (status === "done") counts.done += 1;
    else if (status === "busy" || status === "connecting") counts.working += 1;
    else if (status === "error") counts.failed += 1;
    else if (status === "permission_required") counts.asking += 1;
    else counts.other += 1;
  }
  return counts;
}

/** Connected groups of agents (connections taken both ways), in node order. */
export function connectedGroups(nodes: GraphNode[], edges: GraphEdge[]): string[][] {
  const ids = nodes.map((n) => n.chat_id);
  const known = new Set(ids);
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (!known.has(e.from) || !known.has(e.to) || e.from === e.to) continue;
    adj.set(e.from, [...(adj.get(e.from) ?? []), e.to]);
    adj.set(e.to, [...(adj.get(e.to) ?? []), e.from]);
  }
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const id of ids) {
    if (seen.has(id) || !adj.has(id)) continue;
    const group: string[] = [];
    const stack = [id];
    seen.add(id);
    while (stack.length) {
      const cur = stack.pop()!;
      group.push(cur);
      for (const next of adj.get(cur) ?? []) {
        if (!seen.has(next)) { seen.add(next); stack.push(next); }
      }
    }
    const order = new Map(ids.map((nid, i) => [nid, i]));
    groups.push(group.sort((a, b) => order.get(a)! - order.get(b)!));
  }
  return groups;
}

/** The agent heading a group: one nothing points at, preferring one the user started. */
function groupRoot(members: string[], edges: GraphEdge[], byId: Map<string, GraphNode>): string {
  const inside = new Set(members);
  const pointedAt = new Set(edges.filter((e) => inside.has(e.from) && inside.has(e.to)).map((e) => e.to));
  const heads = members.filter((id) => !pointedAt.has(id));
  return heads.find((id) => !byId.get(id)?.parent_id) ?? heads[0] ?? members[0];
}

const activityOf = (node: GraphNode) => (node.updated_at ? Date.parse(node.updated_at) || 0 : 0);

export interface ScaleOptions {
  /** The Session open in the chat, when it belongs to this task. */
  currentId: string | null;
  statusOf: (id: string) => GraphNodeStatus;
  /** Show every group node instead of folding the extra ones into "+N". */
  allGroups?: boolean;
}

export function scaleGraph(nodes: GraphNode[], edges: GraphEdge[], { currentId, statusOf, allGroups = false }: ScaleOptions): ScaledGraph {
  const byId = new Map(nodes.map((n) => [n.chat_id, n]));
  // With no Session of this task open, the most recently active one stands in.
  const newest = nodes.reduce<GraphNode | null>((best, n) => (!best || activityOf(n) > activityOf(best) ? n : best), null);
  const current = currentId && byId.has(currentId) ? currentId : newest?.chat_id ?? null;
  const groups = connectedGroups(nodes, edges);
  const grouped = new Set(groups.flat());

  // Shelf: unconnected agents other than the current one.
  const shelf = nodes
    .filter((n) => !grouped.has(n.chat_id) && n.chat_id !== current)
    .sort((a, b) => activityOf(b) - activityOf(a));

  // Stacks: a parent's spawned children that touch nothing but the parent.
  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
  }
  const leafKids = new Map<string, string[]>();
  for (const e of edges) {
    const child = byId.get(e.to);
    // Which Session is open never changes the stack, so opening one keeps it folded.
    if (!child || child.parent_id !== e.from || degree.get(e.to) !== 1) continue;
    leafKids.set(e.from, [...(leafKids.get(e.from) ?? []), e.to]);
  }
  const stacked = new Map<string, string>();
  const summaries = new Map<string, SummaryNode>();
  for (const [parentId, kids] of leafKids) {
    if (kids.length <= STACK_ABOVE) continue;
    const id = `${STACK_PREFIX}${parentId}`;
    for (const kid of kids) stacked.set(kid, id);
    summaries.set(id, { kind: "stack", id, parentId, members: kids, counts: countStatuses(kids, statusOf) });
  }

  // Which groups are drawn in full.
  const visibleSize = (group: string[]) => {
    const stacks = new Set(group.map((id) => stacked.get(id)).filter(Boolean));
    return group.filter((id) => !stacked.has(id)).length + stacks.size;
  };
  const focus = current ? groups.find((g) => g.includes(current)) ?? null : null;
  const total = groups.reduce((sum, g) => sum + visibleSize(g), 0);
  const fewEnough = groups.length <= FULL_GROUPS_MAX && total <= FULL_NODES_MAX;
  const full = fewEnough ? groups : groups.filter((g) => g === focus);
  const folded = fewEnough ? [] : groups.filter((g) => g !== focus);

  const drawn = new Set<string>(full.flat());
  if (current) drawn.add(current);
  const drawnNodes = nodes.filter((n) => drawn.has(n.chat_id) && !stacked.has(n.chat_id));

  // Group nodes for the folded groups, the most recently active first.
  const recency = (group: string[]) => Math.max(...group.map((id) => activityOf(byId.get(id)!)));
  const orderedFolded = [...folded].sort((a, b) => recency(b) - recency(a));
  const shownFolded = allGroups ? orderedFolded : orderedFolded.slice(0, GROUP_NODES_MAX);
  const placeholders: GraphNode[] = [];
  for (const group of shownFolded) {
    const rootId = groupRoot(group, edges, byId);
    const root = byId.get(rootId)!;
    const id = `${GROUP_PREFIX}${rootId}`;
    summaries.set(id, { kind: "group", id, rootId, members: group, counts: countStatuses(group, statusOf) });
    placeholders.push({ ...root, chat_id: id, pending_in: 0, pending_out: 0, pending_messages: [] });
  }
  // Stacks whose parent is drawn get a placeholder and an edge from the parent.
  const stackEdges: GraphEdge[] = [];
  let synthetic = -1;
  for (const summary of [...summaries.values()]) {
    if (summary.kind !== "stack") continue;
    if (!drawn.has(summary.parentId)) { summaries.delete(summary.id); continue; }
    const first = byId.get(summary.members[0])!;
    placeholders.push({ ...first, chat_id: summary.id, name: first.name, pending_in: 0, pending_out: 0, pending_messages: [], parent_id: summary.parentId });
    stackEdges.push({ edge_id: synthetic--, from: summary.parentId, to: summary.id, state: "idle" });
  }

  const shownIds = new Set([...drawnNodes.map((n) => n.chat_id), ...placeholders.map((n) => n.chat_id)]);
  const realEdges = edges.filter((e) => shownIds.has(e.from) && shownIds.has(e.to));
  return {
    nodes: [...drawnNodes, ...placeholders],
    edges: [...realEdges, ...stackEdges],
    summaries,
    hiddenGroups: orderedFolded.length - shownFolded.length,
    shelf,
  };
}

/** A shared name prefix for a stack's label ("打标-batch_001", "打标-batch_002" → "打标-batch"). */
export function commonLabel(names: string[]): string {
  if (!names.length) return "";
  let prefix = names[0];
  for (const name of names.slice(1)) {
    let i = 0;
    while (i < prefix.length && i < name.length && prefix[i] === name[i]) i++;
    prefix = prefix.slice(0, i);
  }
  const trimmed = prefix.replace(/[\s_\-·.#:]+$/u, "").replace(/\d+$/u, "").replace(/[\s_\-·.#:]+$/u, "");
  return trimmed.length >= 2 ? trimmed : names[0];
}

/** "51 done · 3 working · 1 failed". */
export function countsText(counts: StatusCounts): string {
  const parts: string[] = [];
  if (counts.done) parts.push(`${counts.done} done`);
  if (counts.working) parts.push(`${counts.working} working`);
  if (counts.asking) parts.push(`${counts.asking} waiting`);
  if (counts.failed) parts.push(`${counts.failed} failed`);
  if (!parts.length) parts.push(`${counts.other} idle`);
  return parts.join(" · ");
}

/** Height the shelf takes from the bottom of the canvas. */
export function shelfHeight(count: number, expanded: boolean): number {
  if (!count) return 0;
  if (count <= SHELF_NODES_MAX) return 92;
  return expanded ? 260 : 132;
}
