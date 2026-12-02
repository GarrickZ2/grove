import { useMemo, useState, type CSSProperties } from "react";
import { X } from "lucide-react";
import type { GraphNode } from "../../../components/Tasks/TaskView/graphShared";
import { agentColor } from "../../../components/Stats/agentColors";
import { resolveAgentIcon } from "../../../utils/agentIcon";
import { SearchField, Segmented, shortAgo, useNow } from "../../ui";
import { statusMeta, statusRing, type GraphNodeStatus } from "./graphLayout";
import { SHELF_NODES_MAX, shelfHeight } from "./graphScale";
import type { StackNode } from "./graphScale";

/** Recent chips before "Show all". */
const TRAY_RECENT = 7;

interface ShelfProps {
  nodes: GraphNode[];
  statusOf: (id: string) => GraphNodeStatus;
  expanded: boolean;
  onExpand: (expanded: boolean) => void;
  onPick: (id: string) => void;
  /** The agent a connection drag is over. */
  drop?: { id: string; ok: boolean } | null;
}

/**
 * Agents without connections, under the graph. A few sit as small agents; many
 * go into a tray of recent chips with search. Each is a drop target for a
 * connection dragged from an agent in the graph (`data-graph-node`).
 */
export function GraphShelf({ nodes, statusOf, expanded, onExpand, onPick, drop = null }: ShelfProps) {
  const dropClass = (id: string) => (drop?.id === id ? (drop.ok ? " is-drop-ok" : " is-drop-bad") : "");
  const [query, setQuery] = useState("");
  if (!nodes.length) return null;
  if (nodes.length <= SHELF_NODES_MAX) {
    return (
      <div className="ogr-shelf is-row" data-graph-hit="" style={{ height: shelfHeight(nodes.length, false) }}>
        {nodes.map((node) => {
          const status = statusOf(node.chat_id);
          const agent = resolveAgentIcon(node.agent);
          const Icon = agent.Component;
          const meta = statusMeta(status);
          return (
            <button
              key={node.chat_id}
              type="button"
              data-graph-node={node.chat_id}
              className={`ogr-shelf-node is-${statusRing(status)}${dropClass(node.chat_id)}`}
              style={{ "--ogr-agent": agentColor(node.agent) } as CSSProperties}
              aria-label={`${node.name}, ${agent.label}, ${meta.detail ?? meta.label}`}
              title={node.name}
              onClick={() => onPick(node.chat_id)}
            >
              <span className="ogr-shelf-av" aria-hidden="true"><span className="ogr-ring" /><Icon size={16} /></span>
              <b>{node.name}</b>
              <small>{agent.label} · {meta.label}</small>
            </button>
          );
        })}
      </div>
    );
  }
  const q = query.trim().toLowerCase();
  const matches = q ? nodes.filter((n) => n.name.toLowerCase().includes(q)) : nodes;
  const shown = expanded || q ? matches : matches.slice(0, TRAY_RECENT);
  return (
    <div className={`ogr-shelf is-tray${expanded ? " is-open" : ""}`} data-graph-hit="" style={{ height: shelfHeight(nodes.length, expanded) }}>
      <div className="ogr-tray-head">
        <b>Other sessions</b>
        <span className="oui-tnum">{nodes.length}</span>
        <SearchField className="ogr-tray-search" value={query} onChange={setQuery} label="Search sessions" placeholder="Search" />
      </div>
      <div className="ogr-tray-chips">
        {shown.map((node) => {
          const agent = resolveAgentIcon(node.agent);
          const Icon = agent.Component;
          return (
            <button key={node.chat_id} type="button" data-graph-node={node.chat_id} className={`ogr-chip${dropClass(node.chat_id)}`} title={node.name} onClick={() => onPick(node.chat_id)}>
              <span className="ogr-chip-av" aria-hidden="true"><Icon size={13} /></span>
              <span className="oui-truncate">{node.name}</span>
            </button>
          );
        })}
        {!q && !expanded && matches.length > TRAY_RECENT ? (
          <button type="button" className="ogr-chip is-all" onClick={() => onExpand(true)}>Show all {nodes.length}</button>
        ) : null}
        {expanded && !q ? <button type="button" className="ogr-chip is-all" onClick={() => onExpand(false)}>Show less</button> : null}
      </div>
    </div>
  );
}

type StackFilter = "all" | "working" | "failed" | "done";

const ORDER: Record<string, number> = { error: 0, permission_required: 1, busy: 2, connecting: 2 };

interface StackListProps {
  stack: StackNode;
  title: string;
  nodes: Map<string, GraphNode>;
  statusOf: (id: string) => GraphNodeStatus;
  onPick: (id: string) => void;
  onClose: () => void;
}

/** The agents a stack stands for: the ones that need a look first, then by recent activity. */
export function StackList({ stack, title, nodes, statusOf, onPick, onClose }: StackListProps) {
  const [filter, setFilter] = useState<StackFilter>("all");
  const now = useNow(30_000);
  const rows = useMemo(() => {
    const members = stack.members.map((id) => nodes.get(id)).filter((n): n is GraphNode => !!n);
    const at = (n: GraphNode) => (n.updated_at ? Date.parse(n.updated_at) || 0 : 0);
    return members.sort((a, b) => (ORDER[statusOf(a.chat_id)] ?? 3) - (ORDER[statusOf(b.chat_id)] ?? 3) || at(b) - at(a));
  }, [stack.members, nodes, statusOf]);
  const keep = (status: GraphNodeStatus) =>
    filter === "all" ? true
      : filter === "working" ? status === "busy" || status === "connecting" || status === "permission_required"
        : filter === "failed" ? status === "error"
          : status === "done";
  const { counts } = stack;
  return (
    <aside className="ogr-stack-list" aria-label={`${title}, ${stack.members.length} agents`}>
      <div className="ogr-stack-head">
        <b className="oui-truncate">{title}</b>
        <span className="ogr-stack-n oui-tnum">×{stack.members.length}</span>
        <button type="button" className="ogr-stack-close" aria-label="Close" title="Close" onClick={onClose}><X /></button>
      </div>
      <Segmented<StackFilter>
        size="sm"
        block
        ariaLabel="Show"
        value={filter}
        onChange={setFilter}
        options={[
          { value: "all", label: "All", count: stack.members.length },
          { value: "working", label: "Working", count: counts.working + counts.asking },
          { value: "failed", label: "Failed", count: counts.failed },
          { value: "done", label: "Done", count: counts.done },
        ]}
      />
      <div className="ogr-stack-rows" role="list">
        {rows.filter((n) => keep(statusOf(n.chat_id))).map((node) => {
          const status = statusOf(node.chat_id);
          const agent = resolveAgentIcon(node.agent);
          const at = node.updated_at ? Date.parse(node.updated_at) : NaN;
          return (
            <button key={node.chat_id} type="button" role="listitem" className="ogr-stack-row" onClick={() => onPick(node.chat_id)}>
              <span className={`ogr-stack-dot is-${statusRing(status)}`} aria-label={statusMeta(status).label} />
              <span className="oui-truncate">{node.name}</span>
              <small>{agent.label}</small>
              <time className="oui-tnum">{Number.isFinite(at) ? shortAgo(at, now) : ""}</time>
            </button>
          );
        })}
      </div>
    </aside>
  );
}
