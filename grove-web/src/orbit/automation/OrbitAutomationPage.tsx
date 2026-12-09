import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, Brain, CalendarClock, Plus, Repeat, Sparkles, Zap } from "lucide-react";
import type { Automation, AutomationUpsert } from "../../api/automations";
import { useProject } from "../../context";
import { ConfirmDialog } from "../../components/Dialogs/ConfirmDialog";
import {
  isSystemManagedAutomation, managedAutomationOwner, MEMORY_AUTOMATION_HANDLER,
} from "../../components/Automation/automationModel";
import { useAutomationCommands, useProjectAutomations } from "../../components/Automation/useAutomations";
import {
  Button, Card, EmptyState, OrbitPage, OrbitPageHeader, OrbitPageMessage, SavedChip, Segmented, SELECTION_SPRING, StatusDot, formatDay, useNow, type PageHue,
} from "../ui";
import { AutomationDetail, DoneDetail } from "./AutomationDetail";
import { AutomationEditor } from "./AutomationEditor";
import { DayStrip } from "./DayStrip";
import { RUN_DOT, buildDayTimeline, doneAt, groupDone, isDoneAutomation, nextRunBadge, runTone, scheduleText } from "./automationView";
import { useAllRuns } from "./useAutomationContext";
import "./orbit-automation.css";

interface OrbitAutomationPageProps {
  onOpenChat?: (taskId: string, chatId: string) => void;
  onOpenManagedAutomation?: (handlerKey: string) => void;
}

const HUE: PageHue = {
  from: "#7dd3fc",
  to: "#0369a1",
  strong: "rgb(3 105 161 / 75%)",
  glow: "color-mix(in oklab, #0ea5e9 13%, transparent)",
};

/** Done rows shown before "Earlier · N more". */
const DONE_SHOWN = 30;

type Tab = "upcoming" | "done";
/** A new automation, or a done one being scheduled again, before it's saved. */
type Draft = { kind: "new" } | { kind: "again"; automation: Automation };

function glyphFor(a: Automation, managed: boolean) {
  if (managed) return Brain;
  if (a.run_once_at) return CalendarClock;
  if (a.event_triggers?.length && !a.schedule_cron) return Zap;
  return Repeat;
}

/** Orbit Automation: one viewport. Today strip on top, the list on the left
 *  (Upcoming | Done), the selected Automation on the right, edited in place. */
export function OrbitAutomationPage({ onOpenChat, onOpenManagedAutomation }: OrbitAutomationPageProps) {
  const { selectedProject } = useProject();
  const projectId = selectedProject?.id ?? null;
  const state = useProjectAutomations(projectId);
  const { automations, isLoading, errorMsg, setErrorMsg, runsRefreshTick, triggeringId, togglingId } = state;
  const now = useNow(30_000);
  const [tab, setTab] = useState<Tab>("upcoming");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<Automation | null>(null);
  const [clearing, setClearing] = useState(false);
  const [showAllDone, setShowAllDone] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Ids present when a create was submitted; the new row gets selected.
  const createdFrom = useRef<Set<string> | null>(null);

  const { upcoming, done, firstManaged } = useMemo(() => {
    const user = automations.filter((a) => !isSystemManagedAutomation(a));
    const managed = automations.filter(isSystemManagedAutomation);
    const live = user.filter((a) => !isDoneAutomation(a, false));
    return {
      upcoming: [...live, ...managed],
      done: user.filter((a) => isDoneAutomation(a, false)).sort((l, r) => doneAt(r) - doneAt(l)),
      firstManaged: managed.length ? live.length : -1,
    };
  }, [automations]);
  const failedDone = done.filter((a) => a.last_run_status && runTone(a.last_run_status) === "fail").length;
  const doneGroups = useMemo(() => groupDone(showAllDone ? done : done.slice(0, DONE_SHOWN), now), [done, showAllDone, now]);

  useEffect(() => {
    const before = createdFrom.current;
    if (!before) return;
    const added = automations.find((a) => !before.has(a.id));
    if (added) {
      createdFrom.current = null;
      void Promise.resolve().then(() => setSelectedId(added.id));
    }
  }, [automations]);

  const list = tab === "upcoming" ? upcoming : done;
  const selected = list.find((a) => a.id === selectedId) ?? list[0] ?? null;
  const selectedManaged = selected ? isSystemManagedAutomation(selected) : false;
  const editableSelected = !draft && tab === "upcoming" && selected && !selectedManaged ? selected : null;

  const allRuns = useAllRuns(projectId, automations, runsRefreshTick);
  const timeline = useMemo(
    () => buildDayTimeline(automations, allRuns, isSystemManagedAutomation, now),
    [automations, allRuns, now],
  );

  const taskNames = useMemo(() => new Map(selectedProject?.tasks.map((t) => [t.id, t.name]) ?? []), [selectedProject]);
  const taskName = useCallback((id: string) => taskNames.get(id), [taskNames]);

  const pick = (id: string) => {
    setDraft(null);
    setSelectedId(id);
    setTab(done.some((a) => a.id === id) ? "done" : "upcoming");
  };
  const startNew = () => { setTab("upcoming"); setDraft({ kind: "new" }); };
  const run = (a: Automation) => { void state.trigger(a.id); };
  useAutomationCommands({
    projectId,
    current: editableSelected,
    onNew: startNew,
    onEdit: (a) => pick(a.id),
    onDelete: setDeleting,
    onRun: run,
  });

  const save = async (a: Automation, payload: AutomationUpsert) => {
    try {
      await state.submit(a, payload);
      setSavedCount((n) => n + 1);
      setSaveError(null);
    } catch (reason) {
      setSaveError(reason instanceof Error ? reason.message : String(reason));
    }
  };
  const create = async (payload: AutomationUpsert) => {
    createdFrom.current = new Set(automations.map((a) => a.id));
    await state.submit(null, payload);
    setDraft(null);
  };
  const scheduleAgain = async (a: Automation, payload: AutomationUpsert) => {
    await state.submit(a, { ...payload, enabled: true });
    setDraft(null);
    setSelectedId(a.id);
    setTab("upcoming");
  };
  const patch = async (a: Automation, changes: Partial<AutomationUpsert>) => {
    const result = await state.patch(a, changes);
    if (result.ok) setSavedCount((n) => n + 1);
    // The reconciling refresh clears the shared error, so keep this one.
    setSaveError(result.error ?? null);
  };
  const confirmDelete = async () => {
    if (!deleting) return;
    const id = deleting.id;
    setDeleting(null);
    await state.remove(id);
  };
  const confirmClear = async () => {
    setClearing(false);
    await state.removeMany(done.map((a) => a.id));
  };

  if (!selectedProject || !projectId) {
    return <OrbitPageMessage className="oau">Select a project to manage automations</OrbitPageMessage>;
  }

  const activeCount = upcoming.filter((a) => a.enabled).length;
  const empty = !isLoading && automations.length === 0 && !draft;
  const shownError = saveError ?? errorMsg;
  const loadingFirst = isLoading && automations.length === 0;

  const row = (a: Automation, index: number) => {
    const managed = isSystemManagedAutomation(a);
    const Glyph = glyphFor(a, managed);
    const badge = nextRunBadge(a, now);
    const isSel = !draft && selected?.id === a.id;
    const last = a.last_run_status ? runTone(a.last_run_status) : null;
    return (
      <div key={a.id}>
        {index === firstManaged && firstManaged > 0 ? <div className="oau-divider">Managed by Grove</div> : null}
        <button
          type="button"
          role="option"
          aria-selected={isSel}
          className={`oau-au${isSel ? " is-sel" : ""}${a.enabled ? "" : " is-off"}`}
          style={{ animationDelay: `${100 + index * 40}ms` }}
          onClick={() => pick(a.id)}
        >
          {isSel ? <motion.span layoutId="oau-sel" className="oau-au-pill" transition={SELECTION_SPRING} /> : null}
          <span className={`oau-au-ic${managed ? " is-managed" : ""}`}><Glyph aria-hidden="true" /></span>
          <span className="oau-au-copy">
            <b><span className="oui-truncate">{a.name}</span>{managed ? <span className="oau-badge">{managedAutomationOwner(a.handler_key)}</span> : null}</b>
            <small>{last ? <StatusDot className="oau-sdot" size="sm" tone={RUN_DOT[last]} title={`Last run: ${a.last_run_status}`} /> : null}{scheduleText(a, now)}</small>
          </span>
          {badge ? (
            <span className="oau-count"><b>{badge.value}</b>{badge.caption ? <span>{badge.caption}</span> : null}</span>
          ) : null}
        </button>
      </div>
    );
  };

  const doneRow = (a: Automation) => {
    const isSel = selected?.id === a.id;
    const tone = a.last_run_status ? runTone(a.last_run_status) : "off";
    return (
      <button key={a.id} type="button" role="option" aria-selected={isSel} className={`oau-done${isSel ? " is-sel" : ""}`} onClick={() => pick(a.id)}>
        {isSel ? <motion.span layoutId="oau-sel" className="oau-au-pill" transition={SELECTION_SPRING} /> : null}
        <StatusDot size="sm" tone={RUN_DOT[tone]} title={a.last_run_status ? `Last run: ${a.last_run_status}` : "Never ran"} />
        <span className="oau-done-name oui-truncate">{a.name}</span>
        <span className="oau-done-at">{formatDay(doneAt(a), { now })}</span>
      </button>
    );
  };

  let detail;
  if (draft) {
    const again = draft.kind === "again" ? draft.automation : null;
    detail = (
      <Card className="oau-detail oui-rise" style={{ animationDelay: "60ms" }} aria-label={again ? `Schedule ${again.name} again` : "New automation"}>
        <AutomationEditor
          key={again ? `again-${again.id}` : "new"}
          projectId={projectId}
          initial={again}
          reschedule={!!again}
          autoFocus={!again}
          onSubmit={again ? (payload) => scheduleAgain(again, payload) : create}
          footer={({ submit, submitting }) => (
            <>
              <span className="oau-foot-line" />
              <Button variant="ghost" size="sm" onClick={() => setDraft(null)} disabled={submitting}>Discard</Button>
              <Button variant="primary" size="sm" onClick={() => void submit()} disabled={submitting}>
                {submitting ? "Saving…" : again ? "Schedule" : "Create"}<kbd>⌘↵</kbd>
              </Button>
            </>
          )}
        />
      </Card>
    );
  } else if (!selected) {
    detail = (
      <Card className="oau-detail oui-rise" style={{ animationDelay: "140ms" }} aria-busy={loadingFirst}>
        {loadingFirst
          ? <div className="oau-ed-body"><span className="oui-skel" style={{ width: "40%", height: 14 }} /></div>
          : <EmptyState icon={tab === "done" ? CalendarClock : Sparkles} title={tab === "done" ? "Nothing done yet" : "Nothing scheduled"} />}
      </Card>
    );
  } else if (tab === "done") {
    detail = (
      <DoneDetail
        key={selected.id}
        projectId={projectId}
        automation={selected}
        refreshTick={runsRefreshTick}
        taskName={taskName}
        onDelete={() => setDeleting(selected)}
        onScheduleAgain={() => setDraft({ kind: "again", automation: selected })}
        onOpenChat={onOpenChat}
      />
    );
  } else {
    detail = (
      <AutomationDetail
        key={selected.id}
        projectId={projectId}
        automation={selected}
        managedBy={selectedManaged ? managedAutomationOwner(selected.handler_key) : null}
        refreshTick={runsRefreshTick}
        triggering={triggeringId === selected.id}
        busy={togglingId === selected.id}
        onPatch={(changes) => void patch(selected, changes)}
        onSave={(payload) => save(selected, payload)}
        onDelete={() => setDeleting(selected)}
        onRun={() => run(selected)}
        onCancelRun={(runId) => void state.cancelRun(selected.id, runId)}
        onOpenChat={onOpenChat}
        onOpenOwner={
          onOpenManagedAutomation && selected.handler_key === MEMORY_AUTOMATION_HANDLER
            ? () => onOpenManagedAutomation(selected.handler_key)
            : undefined
        }
        onSettle={() => void state.refresh()}
      />
    );
  }

  return (
    <OrbitPage
      className="oau"
      hue={HUE}
      overlays={(
        <>
          <ConfirmDialog
            isOpen={!!deleting}
            title="Delete automation"
            message={deleting ? <span>Delete <strong>{deleting.name}</strong>? Its run history will be removed too. This can’t be undone.</span> : ""}
            confirmLabel="Delete"
            cancelLabel="Cancel"
            variant="danger"
            onConfirm={() => void confirmDelete()}
            onCancel={() => setDeleting(null)}
          />
          <ConfirmDialog
            isOpen={clearing}
            title={`Clear ${done.length} done ${done.length === 1 ? "automation" : "automations"}?`}
            message="Their run history goes too. Sessions they ran in stay. This can’t be undone."
            confirmLabel="Clear"
            cancelLabel="Cancel"
            variant="danger"
            onConfirm={() => void confirmClear()}
            onCancel={() => setClearing(false)}
          />
        </>
      )}
    >
      <OrbitPageHeader
        icon={Repeat}
        title="Automation"
        actions={(
          <>
            <SavedChip count={savedCount} />
            <Button variant="primary" onClick={startNew}><Plus />New automation</Button>
          </>
        )}
      />

      {shownError ? (
        <div className="oau-error" role="alert">
          <AlertTriangle aria-hidden="true" />
          <span className="oui-truncate" title={shownError}>{saveError ? `Couldn’t save: ${saveError}` : shownError}</span>
          <Button variant="ghost" size="sm" onClick={() => { setErrorMsg(null); setSaveError(null); }}>Dismiss</Button>
        </div>
      ) : null}

      {empty ? (
        <Card className="oau-empty oui-rise" style={{ animationDelay: "80ms" }}>
          <EmptyState
            size="lg"
            icon={Sparkles}
            tone="hue"
            title="No automations yet"
            action={<Button variant="primary" onClick={startNew}><Plus />Create your first automation</Button>}
          >
            Schedule a prompt to fire into a session — daily summaries, hourly checks, weekly reports.
          </EmptyState>
        </Card>
      ) : (
        <>
          <DayStrip timeline={timeline} selectedId={draft ? null : selected?.id ?? null} onPick={pick} />
          <div className="oau-grid">
            <Card
              className="oui-rise"
              style={{ animationDelay: "100ms" }}
              aria-label="Automations"
              head={(
                <Segmented
                  size="sm"
                  ariaLabel="Show"
                  className={`oau-tabs${failedDone ? " has-fail" : ""}`}
                  value={tab}
                  options={[
                    { value: "upcoming", label: "Upcoming", count: loadingFirst ? undefined : activeCount },
                    { value: "done", label: "Done", count: done.length || undefined, title: failedDone ? `${failedDone} failed` : undefined },
                  ]}
                  onChange={(next) => { setTab(next); setDraft(null); }}
                />
              )}
              actions={tab === "done" && done.length ? (
                <Button variant="ghost" size="sm" onClick={() => setClearing(true)}>Clear</Button>
              ) : undefined}
            >
              <div className="oui-card-list oui-scroll" role="listbox" aria-label={tab === "done" ? "Done automations" : "Automations"}>
                {tab === "upcoming" ? (
                  <>
                    {draft?.kind === "new" ? (
                      <div className="oau-au is-sel is-draft" aria-selected="true" role="option">
                        <motion.span layoutId="oau-sel" className="oau-au-pill" transition={SELECTION_SPRING} />
                        <span className="oau-au-ic is-draft"><Plus aria-hidden="true" /></span>
                        <span className="oau-au-copy"><b>New automation</b><small>Draft</small></span>
                      </div>
                    ) : null}
                    {loadingFirst
                      ? [0, 1, 2].map((i) => (
                        <div key={i} className="oau-au is-skel" aria-hidden="true">
                          <span className="oau-au-ic" />
                          <span className="oau-au-copy"><span className="oui-skel" style={{ width: "60%" }} /><span className="oui-skel" style={{ width: "40%", marginTop: 8 }} /></span>
                        </div>
                      ))
                      : upcoming.map(row)}
                  </>
                ) : (
                  <>
                    {doneGroups.map((group) => (
                      <div key={group.label} className="oau-done-group">
                        <div className="oau-divider"><span>{group.label}</span><small>{group.rows.length}</small></div>
                        {group.rows.map(doneRow)}
                      </div>
                    ))}
                    {!showAllDone && done.length > DONE_SHOWN ? (
                      <button type="button" className="oau-more" onClick={() => setShowAllDone(true)}>Earlier · {done.length - DONE_SHOWN} more</button>
                    ) : null}
                  </>
                )}
              </div>
            </Card>

            {detail}
          </div>
        </>
      )}
    </OrbitPage>
  );
}
