import { ChevronRight } from "lucide-react";
import { SessionMoreRow } from "../../components/Layout/SessionMoreRow";
import { pageRows, SESSIONS_FIRST, SESSIONS_STEP } from "../../components/Layout/sessionPaging";
import { resolveAgentIcon } from "../../utils/agentIcon";
import type { LiveChat } from "../dashboard/liveChats";
import { shortAgo } from "../ui";
import { PermissionAsk } from "./BlitzCard";
import { belowOf, isLive, peekingKids, type BlitzItem } from "./blitzModel";
import { StateMark } from "./blitzParts";
import { useKept } from "./blitzStore";
import { useAnswerPermission } from "./useAnswerPermission";

interface KidRowProps {
  item: BlitzItem;
  live: LiveChat | undefined;
  base: string | null;
  now: number;
  open: boolean;
  onOpen: (item: BlitzItem) => void;
  onPick: (item: BlitzItem) => void;
}

function KidRow({ item, live, base, now, open, onOpen, onPick }: KidRowProps) {
  const [answering, answer] = useAnswerPermission(item, base);
  const agent = resolveAgentIcon(item.agent);
  const AgentMark = agent.Component;
  return (
    <div className={`blitz-kid${open ? " is-open" : ""}`}>
      <button type="button" className="blitz-kid-row" title={item.title} aria-current={open ? "true" : undefined} onClick={(event) => { if (event.metaKey || event.ctrlKey) onPick(item); else onOpen(item); }}>
        <span className="blitz-kid-agent" title={agent.label} aria-hidden="true"><AgentMark size={13} /></span>
        <span className="orbit-truncate blitz-kid-title">{item.title}</span>
        {item.state ? <StateMark state={item.state} /> : <span className="blitz-card-age">{item.updatedAt ? shortAgo(item.updatedAt, now) : ""}</span>}
      </button>
      {item.state === "permission" && live?.permission && <PermissionAsk live={live} onAnswer={answer} answering={answering} />}
    </div>
  );
}

interface BlitzCardKidsProps {
  /** The parent, with what it stands for. */
  item: BlitzItem;
  /** Every Session as it is now: an open one keeps its card's place, not its state. */
  byKey: Map<string, BlitzItem>;
  openKey: string | null;
  live: Record<string, LiveChat>;
  baseOf: (item: { machineId: string }) => string | null;
  now: number;
  onOpen: (item: BlitzItem) => void;
  onPick: (item: BlitzItem) => void;
}

/** The Sessions a card's Agent spawned, folded away but for those waiting on the user and the open one. */
export function BlitzCardKids({ item, byKey, openKey, live, baseOf, now, onOpen, onPick }: BlitzCardKidsProps) {
  const [opened, setOpened] = useKept<Record<string, boolean>>("board-kids", {});
  const [limits, setLimits] = useKept<Record<string, number>>("board-rows", {});
  const isOpen = opened[item.key] ?? false;
  const limitKey = `${item.key}#kids`;
  const limit = limits[limitKey] ?? SESSIONS_FIRST;
  const all = belowOf(item);
  const shown = (isOpen ? pageRows(all, limit, (kid) => isLive(kid) || kid.key === openKey) : peekingKids(item, openKey)).map((kid) => byKey.get(kid.key) ?? kid);
  const hiddenWork = !isOpen && all.some((kid) => kid.state === "working" && !shown.some((one) => one.key === kid.key));
  const hiddenUnread = !isOpen && all.some((kid) => kid.state === "unread");
  return (
    <div className="blitz-card-kids" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      <button type="button" className="blitz-card-kids-toggle" aria-expanded={isOpen} onClick={() => setOpened((o) => ({ ...o, [item.key]: !isOpen }))}>
        <ChevronRight size={12} className={isOpen ? "is-open" : undefined} aria-hidden="true" />
        <span>Spawned sessions</span>
        {(hiddenWork || hiddenUnread) && <StateMark state={hiddenWork ? "working" : "unread"} />}
      </button>
      {shown.map((kid) => <KidRow key={kid.key} item={kid} live={live[kid.key]} base={baseOf(kid)} now={now} open={kid.key === openKey} onOpen={onOpen} onPick={onPick} />)}
      {isOpen && <SessionMoreRow
        hidden={all.length - shown.length}
        extended={limit > SESSIONS_FIRST && all.length > SESSIONS_FIRST}
        onMore={() => setLimits((l) => ({ ...l, [limitKey]: limit + SESSIONS_STEP }))}
        onLess={() => setLimits((l) => ({ ...l, [limitKey]: SESSIONS_FIRST }))}
      />}
    </div>
  );
}
