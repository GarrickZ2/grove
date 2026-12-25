import { forwardRef, useEffect, useRef, useState, type MouseEvent } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, CornerDownLeft, MessageCircleQuestion, Pin, Repeat, ShieldAlert } from "lucide-react";
import { resolveAgentIcon } from "../../utils/agentIcon";
import type { PermissionOption } from "../../utils/permissionOptions";
import { inlineOptions, permissionLines } from "../dashboard/dashboardModel";
import type { LiveChat } from "../dashboard/liveChats";
import { labelFor } from "../../utils/permissionOptions";
import { shortAgo } from "../ui";
import { selfOf, type BlitzEntry, type BlitzItem } from "./blitzModel";
import { BlitzSessionMenu } from "./BlitzSessionMenu";
import { SessionMark, StateMark } from "./blitzParts";
import { STATE_LABEL, whereText } from "./blitzText";
import { useTurnPreview, type TurnPreview } from "./useTurnPreview";
import { useAnswerPermission } from "./useAnswerPermission";

/** Loads a card's preview only once it scrolls into view. */
function useInView<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || seen) return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setSeen(true); }, { rootMargin: "200px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen]);
  return [ref, seen];
}

const CARD_SPRING = { type: "spring", stiffness: 420, damping: 38, mass: 0.9 } as const;

interface CardShellProps {
  className: string;
  onClick: (event: MouseEvent) => void;
  label: string;
  children: React.ReactNode;
}

const CardShell = forwardRef<HTMLElement, CardShellProps>(function CardShell({ className, onClick, label, children }, ref) {
  return (
    <motion.article
      ref={ref}
      layout="position"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={CARD_SPRING}
      className={className}
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={onClick}
      onKeyDown={(event) => { if (event.key === "Enter") onClick(event as unknown as MouseEvent); }}
    >
      {children}
    </motion.article>
  );
});

export interface BlitzCardProps {
  item: BlitzItem;
  live: LiveChat | undefined;
  base: string | null;
  now: number;
  open: boolean;
  picked: boolean;
  /** Narrow rail beside the workspace: title and state only. */
  compact: boolean;
  multiMachine: boolean;
  /** The column already names the Project. */
  inProject?: boolean;
  /** The section already names the Task: the card says which Agent it is instead. */
  inTask?: boolean;
  /** The Sessions its Agent spawned. */
  kids?: React.ReactNode;
  onOpen: (item: BlitzItem) => void;
  onPick: (item: BlitzItem) => void;
  onPin: (item: BlitzItem) => void;
}

/** What a permission asks, and its answers. */
export function PermissionAsk({ live, onAnswer, answering }: { live: LiveChat; onAnswer: (option: PermissionOption) => void; answering: string | null }) {
  if (!live.permission) return null;
  const { title, code } = permissionLines(live.permission);
  return (
    <div className="blitz-card-ask">
      <p className="blitz-card-line is-attention" title={live.permission.description}><ShieldAlert size={13} aria-hidden="true" />{title}</p>
      {code && <code className="blitz-card-code">{code}</code>}
      <div className="blitz-card-actions" onClick={(event) => event.stopPropagation()}>
        {inlineOptions(live.permission.options).map((option) => (
          <button key={option.option_id} type="button" disabled={answering !== null} className={`blitz-answer${option.kind.startsWith("allow") ? " is-primary" : ""}`} onClick={() => onAnswer(option)}>
            {answering === option.option_id ? "…" : labelFor(option)}
          </button>
        ))}
      </div>
    </div>
  );
}

function Body({ item, live, preview, now, onAnswer, answering }: {
  item: BlitzItem; live: LiveChat | undefined; preview: TurnPreview | null | undefined; now: number;
  onAnswer: (option: PermissionOption) => void; answering: string | null;
}) {
  if (item.state === "permission" && live?.permission) return <PermissionAsk live={live} onAnswer={onAnswer} answering={answering} />;
  if (item.state === "input") {
    return (
      <div className="blitz-card-ask">
        <p className="blitz-card-line is-attention"><MessageCircleQuestion size={13} aria-hidden="true" />Waiting for your answer</p>
        {preview?.reply && <p className="blitz-card-reply">{preview.reply}</p>}
        <p className="blitz-card-hint"><CornerDownLeft size={11} aria-hidden="true" />Open to answer</p>
      </div>
    );
  }
  if (item.state === "working" || item.state === "connecting") {
    const total = live?.todoTotal ?? 0;
    const done = live?.todoCompleted ?? 0;
    return (
      <div className="blitz-card-work">
        {live?.prompt && <p className="blitz-card-prompt">{live.prompt}</p>}
        {total > 0 && (
          <div className="blitz-card-plan" aria-label={`${done} of ${total} steps done`}>
            <span className="blitz-card-plan-track"><span style={{ width: `${Math.round((done / total) * 100)}%` }} /></span>
            <span className="blitz-card-plan-n">{done}/{total}</span>
          </div>
        )}
        {live?.since && <p className="blitz-card-hint">{item.state === "connecting" ? "Starting" : "Working"} for {shortAgo(live.since, now)}</p>}
      </div>
    );
  }
  if (preview === undefined) return <div className="blitz-card-skeleton" aria-hidden="true"><span /><span /></div>;
  if (!preview || (!preview.reply && !preview.prompt)) return <p className="blitz-card-hint">No reply yet</p>;
  return (
    <div className="blitz-card-turn">
      <p className="blitz-card-reply">{preview.reply || preview.prompt}</p>
      {preview.failed && <p className="blitz-card-line is-error"><AlertTriangle size={12} aria-hidden="true" />The last turn did not finish</p>}
    </div>
  );
}

/** One Session on the board: where it is, what it is, and what it last said or is asking. */
export function BlitzCard({ item, live, base, now, open, picked, compact, multiMachine, inProject = false, inTask = false, kids, onOpen, onPick, onPin }: BlitzCardProps) {
  const [ref, inView] = useInView<HTMLElement>();
  const stamp = `${item.updatedAt ?? 0}:${item.state === "unread" ? "u" : ""}`;
  const needsPreview = !compact && (item.state === null || item.state === "unread" || item.state === "input");
  const preview = useTurnPreview({ key: item.key, base, projectId: item.projectId, taskId: item.taskId, chatId: item.chatId, stamp }, inView && needsPreview);
  const [answering, answer] = useAnswerPermission(item, base);
  const agent = resolveAgentIcon(item.agent);
  const AgentMark = agent.Component;

  const age = item.updatedAt ? shortAgo(item.updatedAt, now) : "";
  const click = (event: MouseEvent) => { if (event.metaKey || event.ctrlKey) onPick(item); else onOpen(item); };
  return (
    <CardShell
      ref={ref}
      label={`${item.title}, ${whereText(item, multiMachine)}${item.state ? `, ${STATE_LABEL[item.state]}` : ""}`}
      className={`blitz-card${compact ? " is-compact" : ""}${item.state ? ` is-${item.state}` : ""}${open ? " is-open" : ""}${picked ? " is-picked" : ""}`}
      onClick={click}
    >
      <header className="blitz-card-head">
        {(!inProject || item.buddy) && <SessionMark item={item} size={16} />}
        <span className="blitz-card-where">{inTask ? agent.label : whereText(item, multiMachine && !inProject, !inProject)}</span>
        <button type="button" className={`blitz-card-pinbtn${item.pinned ? " is-on" : ""}`} title={item.pinned ? "Unpin" : "Pin"} aria-label={item.pinned ? "Unpin" : "Pin"} onClick={(event) => { event.stopPropagation(); onPin(item); }}><Pin size={12} /></button>
        {!item.buddy && <span className="blitz-card-menu" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}><BlitzSessionMenu item={item} triggerClassName="blitz-card-pinbtn" /></span>}
        <span className="blitz-card-agent" title={`${agent.label}${preview?.tools ? ` · ${preview.tools} tool calls` : ""}`}><AgentMark size={13} /></span>
        {item.state ? <StateMark state={item.state} /> : <span className="blitz-card-age">{age}</span>}
      </header>
      <h3 className="blitz-card-title">{item.title}</h3>
      {!compact && <Body item={item} live={live} preview={preview} now={now} onAnswer={answer} answering={answering} />}
      {!compact && item.routine && (
        <footer className="blitz-card-foot"><span className="blitz-card-meta"><Repeat size={11} aria-hidden="true" />{item.routine.name}</span></footer>
      )}
      {!compact && kids}
    </CardShell>
  );
}

/** A Routine's runs as one card: the Routine, how many runs, and what the latest said. */
export function BlitzSeriesCard({ entry, base, now, compact, onOpen }: {
  entry: Extract<BlitzEntry, { kind: "series" }>; base: string | null; now: number; compact: boolean; onOpen: (item: BlitzItem) => void;
}) {
  const latest = selfOf(entry.items[0]);
  const [ref, inView] = useInView<HTMLElement>();
  const preview = useTurnPreview({ key: latest.key, base, projectId: latest.projectId, taskId: latest.taskId, chatId: latest.chatId, stamp: `${latest.updatedAt ?? 0}:` }, inView && !compact);
  return (
    <CardShell ref={ref} label={entry.routine.name} className={`blitz-card is-series${compact ? " is-compact" : ""}`} onClick={() => onOpen(latest)}>
      <header className="blitz-card-head">
        <span className="blitz-series-mark is-card" aria-hidden="true"><Repeat size={11} strokeWidth={2} /></span>
        <span className="blitz-card-where">{entry.projectName} · Routine</span>
        <span className="blitz-card-age">{latest.updatedAt ? shortAgo(latest.updatedAt, now) : ""}</span>
      </header>
      <h3 className="blitz-card-title">{entry.routine.name}</h3>
      {!compact && (preview === undefined
        ? <div className="blitz-card-skeleton" aria-hidden="true"><span /><span /></div>
        : preview?.reply ? <p className="blitz-card-reply">{preview.reply}</p> : null)}
      {!compact && (
        <footer className="blitz-card-foot">
          <span className="blitz-runs" onClick={(event) => event.stopPropagation()}>
            {entry.items.slice(0, 6).map((run) => (
              <button key={run.key} type="button" className="blitz-run" title={`${run.title}${run.updatedAt ? ` · ${shortAgo(run.updatedAt, now)} ago` : ""}`} aria-label={`Open run ${run.title}`} onClick={() => onOpen(selfOf(run))} />
            ))}
          </span>
        </footer>
      )}
    </CardShell>
  );
}
