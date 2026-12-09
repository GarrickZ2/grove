import { ArrowUpRight, Brain, CalendarClock, Clock4, Loader2, Play, RotateCcw, Settings2, Trash2, X, Zap } from "lucide-react";
import type { Automation, AutomationRun, AutomationUpsert } from "../../api/automations";
import { formatDuration, isRunInFlight } from "../../components/Automation/automationModel";
import { useAutomationRuns } from "../../components/Automation/useAutomations";
import { resolveAgentIcon } from "../../utils/agentIcon";
import { Button, Card, StatusDot, Toggle, formatDay, formatClock, relativeText, useNow } from "../ui";
import { AutomationEditor } from "./AutomationEditor";
import {
  RUN_DOT, agentKeyOf, footLine, nextRunLine, runExcerpt, runLabel, runTone, scheduleText, sessionTargetText, taskTargetText, triggerText,
} from "./automationView";
import { useTargetChat } from "./useAutomationContext";

interface AutomationDetailProps {
  projectId: string;
  automation: Automation;
  /** Owning feature for a system-managed row ("Memory"), else null. */
  managedBy: string | null;
  refreshTick: number;
  triggering: boolean;
  busy: boolean;
  onPatch: (changes: Partial<AutomationUpsert>) => void;
  /** Saves the editor's change to this row. */
  onSave: (payload: AutomationUpsert) => Promise<void>;
  onDelete: () => void;
  onRun: () => void;
  onCancelRun: (runId: string) => void;
  onOpenChat?: (taskId: string, chatId: string) => void;
  onOpenOwner?: () => void;
  /** A run finished: the row's last-run state is stale. */
  onSettle: () => void;
}

/** Right card for an upcoming row: the editor (each change saves), its runs, and the enable toggle. */
export function AutomationDetail({
  projectId, automation: a, managedBy, refreshTick, triggering, busy,
  onPatch, onSave, onDelete, onRun, onCancelRun, onOpenChat, onOpenOwner, onSettle,
}: AutomationDetailProps) {
  const now = useNow(30_000);
  const { runs, error } = useAutomationRuns(projectId, a.id, refreshTick, { onSettle });
  const running = triggering || (runs?.some(isRunInFlight) ?? false);
  const editable = managedBy === null;

  const runsSection = (
    <div className="oau-sec">
      <span className="oau-lbl">Recent runs{runs?.length ? <small>latest {runs.length}</small> : null}</span>
      {error ? (
        <p className="oau-note is-error">Couldn’t load run history: {error}</p>
      ) : runs === null ? (
        <div className="oau-runs" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="oau-run is-skel"><span className="oui-skel" /></div>)}</div>
      ) : runs.length === 0 ? (
        <p className="oau-note">No runs yet</p>
      ) : (
        <div className="oau-runs">
          {runs.map((run, index) => (
            <RunRow key={run.id} run={run} index={index} editable={editable} onOpenChat={onOpenChat} onCancel={() => onCancelRun(run.id)} now={now} onRerun={onRun} />
          ))}
        </div>
      )}
    </div>
  );

  if (!editable) {
    return (
      <Card className="oau-detail oui-rise" style={{ animationDelay: "140ms" }} aria-label={a.name}>
        <div className="oau-ed-body oui-scroll">
          <div className="oau-sec oau-title-row"><h2 className="oau-title-in">{a.name}</h2></div>
          <div className="oau-sec oau-managed">
            <Brain aria-hidden="true" />
            <span><b>Managed by {managedBy}</b></span>
            {onOpenOwner ? <Button variant="secondary" size="sm" onClick={onOpenOwner}><Settings2 />Open {managedBy}</Button> : null}
          </div>
          <div className="oau-sec">
            <span className="oau-lbl">When</span>
            <div className="oau-static"><Clock4 aria-hidden="true" /><span className="oui-truncate">{scheduleText(a, now)}</span></div>
          </div>
          {runsSection}
        </div>
        <div className="oau-foot">
          <span className={`oui-status${a.enabled ? "" : " is-off"}`}><i />{a.enabled ? "Enabled" : "Paused"}</span>
          <span className="oau-foot-line oui-truncate">{footLine(a, managedBy)}</span>
        </div>
      </Card>
    );
  }

  return (
    <Card className="oau-detail oui-rise" style={{ animationDelay: "140ms" }} aria-label={a.name}>
      <AutomationEditor
        projectId={projectId}
        initial={a}
        onAutosave={onSave}
        nextLine={nextRunLine(a, managedBy, now)}
        titleActions={<Button variant="ghost" iconOnly size="sm" danger aria-label="Delete automation" title="Delete" onClick={onDelete}><Trash2 /></Button>}
        footer={() => (
          <>
            <Toggle checked={a.enabled} onChange={() => onPatch({ enabled: !a.enabled })} label="Enabled" disabled={busy} />
            <span className="oau-foot-line" />
            <Button variant="secondary" size="sm" disabled={triggering} onClick={onRun}>
              {running ? <Loader2 className="oui-spin" /> : <Play />}Run now
            </Button>
          </>
        )}
      >
        {runsSection}
      </AutomationEditor>
    </Card>
  );
}

/** Right card for a done row: how it went, what it ran, and Schedule again. */
export function DoneDetail({
  projectId, automation: a, refreshTick, taskName, onDelete, onScheduleAgain, onOpenChat,
}: {
  projectId: string;
  automation: Automation;
  refreshTick: number;
  taskName: (id: string) => string | undefined;
  onDelete: () => void;
  onScheduleAgain: () => void;
  onOpenChat?: (taskId: string, chatId: string) => void;
}) {
  const now = useNow(60_000);
  const { runs, error } = useAutomationRuns(projectId, a.id, refreshTick, { limit: 5 });
  const chat = useTargetChat(projectId, a);
  const last = runs?.[0] ?? null;
  const agentKey = agentKeyOf(a, chat?.agent ?? null);
  const agent = agentKey ? resolveAgentIcon(agentKey) : null;
  const AgentIcon = agent?.Component;

  return (
    <Card className="oau-detail oui-rise" style={{ animationDelay: "140ms" }} aria-label={a.name}>
      <div className="oau-ed-body oui-scroll">
        <div className="oau-sec oau-title-row">
          <h2 className="oau-title-in">{a.name}</h2>
          <Button variant="ghost" iconOnly size="sm" danger aria-label="Delete automation" title="Delete" onClick={onDelete}><Trash2 /></Button>
        </div>

        <div className="oau-sec">
          {error ? (
            <p className="oau-note is-error">Couldn’t load run history: {error}</p>
          ) : runs === null ? (
            <div className="oau-result" aria-busy="true"><span className="oui-skel" style={{ width: "50%" }} /></div>
          ) : last ? (
            <RunResult run={last} now={now} onOpenChat={onOpenChat} />
          ) : (
            <p className="oau-note">It never ran.</p>
          )}
        </div>

        <div className="oau-sec">
          <span className="oau-lbl">Prompt</span>
          <div className="oau-composer is-static">
            <p className="oau-prompt-text">{a.prompt}</p>
            <div className="oau-bar oau-facts">
              <span className="oau-fact"><span className="oui-truncate">{taskTargetText(a, taskName)}</span></span>
              <span className="oau-fact"><span className="oui-truncate">{sessionTargetText(a, chat?.title ?? null)}</span></span>
              {agent ? <span className="oau-fact">{AgentIcon ? <AgentIcon size={13} /> : null}<span className="oui-truncate">{agent.label}</span></span> : null}
            </div>
          </div>
        </div>

        <div className="oau-sec">
          <span className="oau-lbl">When</span>
          <div className="oau-static"><CalendarClock aria-hidden="true" /><span className="oui-truncate">{scheduleText(a, now)}</span></div>
          {a.event_triggers?.length ? (
            <div className="oau-chips">{a.event_triggers.map((t) => <span key={t} className="oau-chip-tag"><Zap aria-hidden="true" />{t}</span>)}</div>
          ) : null}
        </div>
      </div>
      <div className="oau-foot">
        <span className="oau-foot-line oui-truncate">{footLine(a, null)}</span>
        <Button variant="primary" size="sm" onClick={onScheduleAgain}><RotateCcw />Schedule again</Button>
      </div>
    </Card>
  );
}

function RunResult({ run, now, onOpenChat }: { run: AutomationRun; now: number; onOpenChat?: (taskId: string, chatId: string) => void }) {
  const tone = runTone(run.status);
  const at = run.triggered_at * 1000;
  const duration = run.completed_at ? formatDuration((run.completed_at - run.triggered_at) * 1000) : null;
  const text = run.status === "success" ? run.agent_response?.trim() || "Ran tools only — no text response" : runExcerpt(run);
  const canJump = !!(run.resolved_task_id && run.resolved_chat_id && onOpenChat);
  return (
    <div className={`oau-result is-${tone}`}>
      <div className="oau-result-top">
        <StatusDot tone={RUN_DOT[tone]} ring={tone === "live"} pulse={tone === "live"} />
        <b>{runLabel(run.status)}</b>
        <small>{formatDay(at, { now })} {formatClock(at)}{duration ? ` · ${duration}` : ""}</small>
        {canJump ? (
          <Button variant="ghost" size="sm" className="oau-result-open" onClick={() => onOpenChat!(run.resolved_task_id!, run.resolved_chat_id!)}>Open session<ArrowUpRight /></Button>
        ) : null}
      </div>
      {text ? <p>{text}</p> : null}
    </div>
  );
}

function RunRow({
  run, index, editable, now, onOpenChat, onCancel, onRerun,
}: {
  run: AutomationRun;
  now: number;
  index: number;
  editable: boolean;
  onOpenChat?: (taskId: string, chatId: string) => void;
  onCancel: () => void;
  onRerun: () => void;
}) {
  const tone = runTone(run.status);
  const excerpt = runExcerpt(run);
  const duration = run.completed_at ? formatDuration((run.completed_at - run.triggered_at) * 1000) : null;
  const canJump = !!(run.resolved_task_id && run.resolved_chat_id && onOpenChat);
  const open = () => { if (canJump) onOpenChat!(run.resolved_task_id!, run.resolved_chat_id!); };
  const cancellable = editable && run.status !== "success" && run.status !== "cancelled";
  const rerunnable = editable && run.status === "cancelled";
  return (
    <div
      className={`oau-run${canJump ? " is-link" : ""}`}
      style={{ animationDelay: `${160 + index * 40}ms` }}
      role={canJump ? "button" : undefined}
      tabIndex={canJump ? 0 : undefined}
      onClick={canJump ? open : undefined}
      onKeyDown={(e) => {
        if (canJump && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); open(); }
      }}
      title={run.agent_response || run.error || undefined}
    >
      <StatusDot className="oau-st" tone={RUN_DOT[tone]} ring={tone === "live"} pulse={tone === "live"} />
      <span className="oau-run-copy">
        <span className={tone === "live" ? "oau-shimmer" : undefined}>{runLabel(run.status)}</span>
        <small> · {triggerText(run.trigger_kind)}</small>
        {excerpt ? <em className={tone === "fail" ? "is-fail" : undefined}>{excerpt}</em> : null}
      </span>
      <span className="oau-r">{relativeText(run.triggered_at * 1000, now)}</span>
      <span className="oau-r">{duration ?? "—"}</span>
      <span className="oau-run-act">
        {cancellable ? (
          <button type="button" className="oau-mini is-danger" onClick={(e) => { e.stopPropagation(); onCancel(); }} aria-label="Cancel run" title="Cancel"><X /></button>
        ) : rerunnable ? (
          <button type="button" className="oau-mini" onClick={(e) => { e.stopPropagation(); onRerun(); }} aria-label="Run now" title="Run now"><RotateCcw /></button>
        ) : canJump ? (
          <ArrowUpRight className="oau-open" aria-label="Open session" />
        ) : null}
      </span>
    </div>
  );
}
