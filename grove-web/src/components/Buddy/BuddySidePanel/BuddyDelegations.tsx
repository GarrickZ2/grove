import { useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowLeft, ArrowUpRight, ChevronDown } from "lucide-react";
import type { Buddy, BuddyDelegation } from "../../../api/buddies";
import { useProject } from "../../../context";
import { errorMessage } from "../../../utils/errorMessage";
import { MarkdownRenderer } from "../../ui/MarkdownRenderer";
import { ConfirmDialog } from "../../Dialogs";
import { BuddyNavigationContext } from "../buddyNavigation";
import { useBuddyDelegationsContext } from "../delegations/buddyDelegationsContext";
import { elapsedLabel, finishedAt, finishedLabel, useNow } from "../delegations/delegationFormat";
import { DelegationRequestCards } from "../delegations/DelegationRequestCards";
import { DelegationProgress } from "../delegations/DelegationProgress";
import "./delegations.css";

type Status = BuddyDelegation["status"];
const isOpen = (item: BuddyDelegation) => item.status === "running" || item.status === "waiting";

/** Finished rows shown before "Show more"; a failure always stays in view. */
const FINISHED_PEEK = 4;

const STATUS: Record<Status, string> = { waiting: "Needs you", running: "Running", done: "Done", failed: "Failed", cancelled: "Cancelled" };

/** The one mark that tells a row's state, so the row itself can stay one line. */
function StatusMark({ status }: { status: Status }) {
  if (status === "waiting") return <span className="buddy-dlg-mark is-waiting" aria-hidden="true"><span /></span>;
  return <svg className={`buddy-dlg-mark is-${status}`} viewBox="0 0 14 14" aria-hidden="true">
    {status === "running" ? <><circle cx="7" cy="7" r="5.5" className="is-track" /><path d="M7 1.5A5.5 5.5 0 0 1 12.5 7" /></>
      : <><circle cx="7" cy="7" r="6" />{status === "done" ? <path d="m4.3 7.2 1.8 1.8 3.6-3.8" /> : status === "failed" ? <path d="M5 5l4 4M9 5 5 9" /> : <path d="M3.2 10.8 10.8 3.2" />}</>}
  </svg>;
}

function rowTime(item: BuddyDelegation, now: number): string {
  return isOpen(item) ? elapsedLabel(item.created_at, now) : finishedLabel(item, now);
}

const clock = (value: string | number) => new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function Section({ label, items, children, more }: { label: string; items: BuddyDelegation[]; children: ReactNode; more?: ReactNode }) {
  const [open, setOpen] = useState(true);
  return <section className="buddy-dlg-section" aria-label={label}>
    <h3><button type="button" aria-expanded={open} onClick={() => setOpen(!open)}><ChevronDown size={12} aria-hidden="true" />{label}<span>{items.length}</span></button></h3>
    {open && <>{children}{more}</>}
  </section>;
}

function Row({ item, now, onOpen }: { item: BuddyDelegation; now: number; onOpen: () => void }) {
  return <li><button type="button" className={`buddy-dlg-row is-${item.status}`} onClick={onOpen}>
    <StatusMark status={item.status} />
    <span className="buddy-dlg-title">{item.title}</span>
    <span className="buddy-dlg-time">{rowTime(item, now)}</span>
  </button></li>;
}

/** The brief's opening lines, the rest a click away. */
function Clamped({ content, className = "", lines }: { content: string; className?: string; lines: number }) {
  const body = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const node = body.current;
    if (node && !open) setLong(node.scrollHeight > node.clientHeight + 1);
  }, [content, open]);
  return <div className={className}>
    <div ref={body} className={`buddy-delegation-md${open ? "" : " buddy-dlg-clamp"}`} style={{ "--lines": lines } as CSSProperties}><MarkdownRenderer content={content} /></div>
    {long && <button type="button" className="buddy-delegation-more" onClick={() => setOpen(!open)}>{open ? "Show less" : "Show all"}</button>}
  </div>;
}

function Step({ children, time, last = false, tone }: { children: ReactNode; time?: string; last?: boolean; tone?: Status }) {
  return <li className={`buddy-dlg-step${last ? " is-last" : ""}${tone ? ` is-${tone}` : ""}`}><span className="buddy-dlg-rail" aria-hidden="true"><span /></span><span className="buddy-dlg-step-body">{children}</span>{time && <time>{time}</time>}</li>;
}

function Detail({ buddy, delegation, now, onBack, onCancel }: { buddy: Buddy; delegation: BuddyDelegation; now: number; onBack: () => void; onCancel: () => void }) {
  const { projects } = useProject();
  const { interfaceName, navigate } = useContext(BuddyNavigationContext);
  const [error, setError] = useState<string | null>(null);
  const own = delegation.target_project === buddy.project_hash;
  const project = projects.find(item => item.id === delegation.target_project);
  const task = delegation.target_task === buddy.local_task_id || delegation.target_task === project?.localTask?.id ? "Local" : project?.tasks?.find(item => item.id === delegation.target_task)?.name ?? delegation.target_task;
  const where = own ? buddy.name : `${project?.name ?? "Another project"} › ${task}`;
  const open = isOpen(delegation);
  const ended = finishedAt(delegation);
  const status = open
    ? `Started ${clock(delegation.created_at)} · ${elapsedLabel(delegation.created_at, now)}`
    : `${finishedLabel(delegation, now)} · took ${elapsedLabel(delegation.created_at, ended)}`;
  return <div className="buddy-dlg-detail">
    <button type="button" className="buddy-dlg-back" onClick={onBack}><ArrowLeft size={14} aria-hidden="true" />Delegations</button>
    <header className="buddy-dlg-head">
      <h3>{delegation.title}</h3>
      <p className="buddy-dlg-status"><span className={`is-${delegation.status}`}><StatusMark status={delegation.status} />{STATUS[delegation.status]}</span><span aria-hidden="true">·</span><span>{status}</span></p>
      <span className="buddy-dlg-chip">{where}</span>
    </header>
    <dl className="buddy-dlg-facts">
      {!own && <><dt>Session</dt><dd><button type="button" className="buddy-dlg-link" onClick={() => { setError(null); void navigate({ projectId: delegation.target_project, taskId: delegation.target_task, chatId: delegation.target_session }).catch(reason => setError(errorMessage(reason))); }}>Open in {interfaceName}<ArrowUpRight size={12} aria-hidden="true" /></button></dd></>}
      {delegation.brief && <><dt>Brief</dt><dd><Clamped content={delegation.brief} lines={2} /></dd></>}
    </dl>
    {error && <p role="alert">{error}</p>}
    <section className="buddy-dlg-activity" aria-label="Activity">
      <h4>Activity</h4>
      <ol>
        <Step time={clock(delegation.created_at)}>Handed off by {buddy.name}</Step>
        <li className="buddy-dlg-progress"><DelegationProgress delegation={delegation} /></li>
        {!open && <Step time={clock(ended)} last tone={delegation.status}>{STATUS[delegation.status]}</Step>}
      </ol>
      <DelegationRequestCards delegation={delegation} compact />
      {delegation.last_result && <Clamped content={delegation.last_result} className="buddy-dlg-result" lines={6} />}
    </section>
    {open && <footer className="buddy-dlg-footer"><button type="button" className="buddy-dlg-link is-danger" onClick={onCancel}>Cancel delegation</button></footer>}
  </div>;
}

export function BuddyDelegations({ buddy }: { buddy: Buddy }) {
  const { items, error, focused, cancel } = useBuddyDelegationsContext();
  const [openId, setOpenId] = useState<string | null>(focused);
  const [handledFocus, setHandledFocus] = useState(focused);
  if (focused !== handledFocus) { setHandledFocus(focused); if (focused) setOpenId(focused); }
  const [cancelling, setCancelling] = useState<BuddyDelegation | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [allFinished, setAllFinished] = useState(false);
  const now = useNow(items.some(isOpen));
  const opened = items.find(item => item.id === openId);
  const waiting = items.filter(item => item.status === "waiting");
  const running = items.filter(item => item.status === "running");
  const finished = items.filter(item => !isOpen(item)).sort((a, b) => finishedAt(b) - finishedAt(a));
  const shownFinished = allFinished ? finished : finished.filter((item, index) => index < FINISHED_PEEK || item.status === "failed");
  const hidden = finished.length - shownFinished.length;
  const row = (item: BuddyDelegation) => <Row key={item.id} item={item} now={now} onOpen={() => setOpenId(item.id)} />;
  return <div className="buddy-panel-section buddy-dlg">
    {(error || failure) && <p role="alert">{failure || error}</p>}
    {opened
      ? <Detail buddy={buddy} delegation={opened} now={now} onBack={() => setOpenId(null)} onCancel={() => setCancelling(opened)} />
      : <>
        {!items.length && <p className="buddy-muted">No delegations yet. When {buddy.name} hands a bigger job to a subagent, it shows up here.</p>}
        {waiting.length > 0 && <Section label="Needs you" items={waiting}><ul>{waiting.map(row)}</ul></Section>}
        {running.length > 0 && <Section label="Running" items={running}><ul>{running.map(row)}</ul></Section>}
        {finished.length > 0 && <Section label="Finished" items={finished}
          more={(hidden > 0 || allFinished) && finished.length > FINISHED_PEEK && <button type="button" className="buddy-dlg-more" onClick={() => setAllFinished(!allFinished)}>{allFinished ? "Show less" : `Show ${hidden} more`}</button>}>
          <ul>{shownFinished.map(row)}</ul>
        </Section>}
      </>}
    <ConfirmDialog isOpen={cancelling !== null} title="Cancel delegation?" message={`The subagent working on "${cancelling?.title ?? ""}" stops its current turn. Its session and history are kept.`} confirmLabel="Cancel delegation" cancelLabel="Keep running" variant="danger"
      onCancel={() => setCancelling(null)} onConfirm={() => { const target = cancelling; setCancelling(null); setFailure(null); if (target) void cancel(target.id).catch(reason => setFailure(errorMessage(reason))); }} />
  </div>;
}
