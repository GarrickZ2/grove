// The one Automation editor in Orbit: a title, the prompt in a composer box
// whose chips say where it runs (Task · Session | Agent · settings), and a
// "When" sentence. A saved row saves each change as it's made; a draft
// (new, or a done row scheduled again) saves on Create.

import { createElement, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode, type RefObject } from "react";
import { CalendarRange, Check, ChevronDown, ChevronLeft, ChevronRight, Clock4, GitBranch, Globe, Laptop, ListTodo, MessagesSquare, Sparkle, Terminal, X, Zap } from "lucide-react";
import type { Automation, AutomationUpsert } from "../../api/automations";
import type { Buddy } from "../../api/buddies";
import type { SessionConfigOption } from "../../api/tasks";
import { agentOptions } from "../../data/agents";
import { agentIconComponent } from "../../utils/agentIcon";
import { useAutomationForm, type ScheduleKind } from "../../components/Automation/useAutomationForm";
import { OrbitSetupChip, type SetupField, type SetupToggle } from "../../components/Tasks/TaskView/composer/OrbitSetupChip";
import { configCategoryMatches, configDropdownValues, quickConfigOptions, speedFirst } from "../../components/Tasks/TaskView/sessionConfigOptions";
import { Segmented, formatDate, formatDay, relativeText, usePopover } from "../ui";
import "../../components/Tasks/TaskView/composer/orbit-composer.css";
import "./automation-editor.css";

export interface EditorSubmit {
  submit: () => Promise<void>;
  submitting: boolean;
}

interface AutomationEditorProps {
  projectId: string;
  /** The row being edited, or the done row being scheduled again; null for a new one. */
  initial: Automation | null;
  buddy?: Buddy;
  /** Seed from `initial` as a fresh run (Schedule again). */
  reschedule?: boolean;
  /** Saved rows: called with each valid change, a moment after it's made. */
  onAutosave?: (payload: AutomationUpsert) => Promise<void>;
  /** Drafts: Create / Schedule. Throws to show the error. */
  onSubmit?: (payload: AutomationUpsert) => Promise<void>;
  /** Next to the title (Delete). */
  titleActions?: ReactNode;
  /** Shown in the When box's bar for a saved row ("Next Mon, Dec 14 at 10:00 · in 7 days"). */
  nextLine?: string;
  /** Under the When box (recent runs). */
  children?: ReactNode;
  /** Draft footer, given the submit action. */
  footer?: (ctx: EditorSubmit) => ReactNode;
  /** The agent is working on this row's run; nothing to change meanwhile. */
  disabled?: boolean;
  /** Focus the title on mount (new drafts). */
  autoFocus?: boolean;
  className?: string;
}

const AUTOSAVE_MS = 600;
const HOURLY_STEPS = [1, 2, 3, 4, 6, 8, 12];
const WEEKDAYS = [
  { value: 1, short: "M", label: "Monday" },
  { value: 2, short: "T", label: "Tuesday" },
  { value: 3, short: "W", label: "Wednesday" },
  { value: 4, short: "T", label: "Thursday" },
  { value: 5, short: "F", label: "Friday" },
  { value: 6, short: "S", label: "Saturday" },
  { value: 0, short: "S", label: "Sunday" },
];

const pad = (n: number) => String(n).padStart(2, "0");
const timeValue = (hour: number, minute: number) => `${pad(hour)}:${pad(minute)}`;

export function AutomationEditor({
  projectId, initial, buddy, reschedule = false, onAutosave, onSubmit, titleActions, nextLine, children, footer, disabled = false, autoFocus = false, className,
}: AutomationEditorProps) {
  const form = useAutomationForm({ projectId, initial, buddy, active: true, reschedule });
  const autosave = !!onAutosave && !reschedule;
  const [submitting, setSubmitting] = useState(false);
  const [edits, setEdits] = useState(0);
  const [showEvents, setShowEvents] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  /** Wrap a field change: a saved row then saves it. */
  const edit = <A extends unknown[]>(fn: (...args: A) => void) => (...args: A) => {
    fn(...args);
    setEdits((n) => n + 1);
  };

  useEffect(() => {
    if (autoFocus) titleRef.current?.focus();
  }, [autoFocus]);

  // Autosave: a moment after the last change, if the fields make a valid row.
  // `enabled` stays the server's: the footer toggle owns it.
  const saveRef = useRef(onAutosave);
  const enabledRef = useRef(initial?.enabled ?? true);
  useEffect(() => {
    saveRef.current = onAutosave;
    enabledRef.current = initial?.enabled ?? true;
  });
  const built = edits > 0 ? form.build() : null;
  const pending = useRef<AutomationUpsert | null>(null);
  const payloadKey = autosave && built?.payload ? JSON.stringify(built.payload) : null;
  useEffect(() => {
    if (!payloadKey) return;
    pending.current = { ...JSON.parse(payloadKey) as AutomationUpsert };
    const timer = window.setTimeout(() => {
      const next = pending.current;
      pending.current = null;
      if (next) void saveRef.current?.({ ...next, enabled: enabledRef.current });
    }, AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [payloadKey]);
  // Leaving the row with a change still waiting saves it.
  useEffect(() => () => {
    const next = pending.current;
    if (next) void saveRef.current?.({ ...next, enabled: enabledRef.current });
  }, []);

  const submit = async () => {
    if (!onSubmit || submitting) return;
    form.setError(null);
    const result = form.build();
    if (!result.payload) {
      form.setError(result.error);
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit(result.payload);
    } catch (reason) {
      form.setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSubmitting(false);
    }
  };

  const liveError = autosave ? built?.error ?? null : form.error;

  return (
    <div
      className={`oau-ed${disabled ? " is-disabled" : ""}${className ? ` ${className}` : ""}`}
      onKeyDown={(event) => {
        if (onSubmit && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          void submit();
        }
      }}
    >
      <div className="oau-ed-body oui-scroll">
        <div className="oau-sec oau-title-row">
          <input
            ref={titleRef}
            className="oau-title-in"
            type="text"
            aria-label="Name"
            placeholder="Name"
            value={form.name}
            disabled={disabled}
            onChange={(event) => edit(form.setName)(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
          />
          {titleActions}
        </div>

        <div className="oau-sec oau-composer">
          <textarea
            aria-label="Prompt"
            placeholder="What should the agent do each time it runs?"
            value={form.prompt}
            disabled={disabled}
            onChange={(event) => edit(form.setPrompt)(event.target.value)}
          />
          {buddy ? null : (
            <div className="oau-bar">
              <TaskChip form={form} edit={edit} disabled={disabled} />
              <SessionChip form={form} edit={edit} disabled={disabled} />
              <span className="oau-vsep" aria-hidden="true" />
              <AgentChip form={form} edit={edit} disabled={disabled} />
            </div>
          )}
        </div>

        <div className="oau-sec">
          <span className="oau-lbl">When</span>
          <WhenBox
            form={form}
            edit={edit}
            disabled={disabled}
            nextLine={nextLine}
            error={liveError}
            events={buddy ? { shown: showEvents || !!form.eventTriggers.trim(), show: () => setShowEvents(true) } : null}
          />
        </div>

        {children}
      </div>
      {footer ? <div className="oau-foot">{footer({ submit, submitting })}</div> : null}
    </div>
  );
}

type Form = ReturnType<typeof useAutomationForm>;
type Edit = <A extends unknown[]>(fn: (...args: A) => void) => (...args: A) => void;

/** Open a popover upward when the scrolling card leaves it less room below than above. */
function useFlipUp(rootRef: RefObject<HTMLElement | null>, open: boolean): string {
  const [up, setUp] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const root = rootRef.current;
      if (!root) return;
      const pop = root.querySelector<HTMLElement>(".oui-pop");
      const scroller = root.closest<HTMLElement>(".oui-scroll, .oui-dlg");
      const bounds = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
      const rect = root.getBoundingClientRect();
      const need = (pop?.scrollHeight ?? 240) + 12;
      const below = bounds.bottom - rect.bottom;
      const above = rect.top - bounds.top;
      const flip = below < need && above > below;
      setUp(flip);
      // Neither side fits: cap it to the roomier side and scroll inside.
      if (pop) pop.style.maxHeight = need > Math.max(below, above) ? `${Math.max(120, (flip ? above : below) - 12)}px` : "";
    };
    place();
  }, [open, rootRef]);
  return open && up ? " is-up" : "";
}

/* ── composer chips ───────────────────────────────────────────────────── */

function ChipPopover({ icon, label, title, disabled, wide, children }: {
  icon: ReactNode;
  label: ReactNode;
  title: string;
  disabled?: boolean;
  wide?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const { open, close, toggle, rootRef } = usePopover();
  const flip = useFlipUp(rootRef, open);
  return (
    <span ref={rootRef} className="oui-pop-anchor oau-chip-anchor">
      <button type="button" className={`oau-chip${open ? " is-open" : ""}`} title={title} aria-expanded={open} disabled={disabled} onClick={toggle}>
        {icon}<span className="oau-chip-label">{label}</span><ChevronDown className="oau-cv" aria-hidden="true" />
      </button>
      {open ? <div className={`oui-pop is-start oau-pop${wide ? " is-wide" : ""}${flip}`} role="dialog" aria-label={title}>{children(close)}</div> : null}
    </span>
  );
}

function OptionRow({ selected, icon, label, meta, onClick, disabled }: {
  selected: boolean;
  icon?: ReactNode;
  label: string;
  meta?: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button type="button" role="option" aria-selected={selected} className="oau-opt" disabled={disabled} onClick={onClick}>
      {icon}<span className="oui-truncate">{label}</span>
      {meta ? <small>{meta}</small> : null}
      {selected ? <Check className="oau-opt-ck" aria-hidden="true" /> : null}
    </button>
  );
}

function TaskChip({ form, edit, disabled }: { form: Form; edit: Edit; disabled: boolean }) {
  const existing = form.taskMode === "existing";
  const taskLabel = form.taskOptions.find((option) => option.value === form.taskId)?.label;
  const label = existing ? taskLabel ?? "Pick a task" : form.newTaskName.trim() ? `New task · ${form.newTaskName.trim()}` : "New task";
  return (
    <ChipPopover icon={<ListTodo aria-hidden="true" />} label={label} title="Task" disabled={disabled} wide>
      {(close) => (
        <>
          <Segmented
            size="sm"
            block
            ariaLabel="Task"
            value={form.taskMode}
            options={[{ value: "new", label: "New task each run" }, { value: "existing", label: "Existing task" }]}
            onChange={edit((mode) => {
              form.setTaskMode(mode);
              if (mode === "new" && form.sessionMode === "existing") form.handleSessionModeChange("new");
            })}
          />
          {existing ? (
            <div className="oau-opts oui-scroll" role="listbox" aria-label="Tasks">
              {form.taskOptions.length === 0 ? <p className="oau-pop-note">No tasks in this project yet</p> : null}
              {form.taskOptions.map((option) => (
                <OptionRow
                  key={option.id}
                  selected={option.value === form.taskId}
                  icon={option.value === "_local" ? <Laptop aria-hidden="true" /> : <GitBranch aria-hidden="true" />}
                  label={option.label}
                  onClick={() => { edit(form.setTaskId)(option.value); close(); }}
                />
              ))}
            </div>
          ) : (
            <>
              <input
                className="oau-pop-in"
                aria-label="Task name"
                placeholder="Task name"
                value={form.newTaskName}
                onChange={(event) => edit(form.setNewTaskName)(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") close(); }}
              />
              {form.isStudio ? null : (
                <>
                  <span className="oau-pop-lbl">Branch from</span>
                  <div className="oau-opts oui-scroll" role="listbox" aria-label="Base branch">
                    {form.isLoadingBranches && form.branches.length === 0 ? <p className="oau-pop-note">Loading…</p> : null}
                    {form.branches.map((branch) => (
                      <OptionRow
                        key={branch}
                        selected={branch === form.newTaskTarget}
                        icon={<GitBranch aria-hidden="true" />}
                        label={branch}
                        onClick={() => edit(form.setNewTaskTarget)(branch)}
                      />
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}
    </ChipPopover>
  );
}

function SessionChip({ form, edit, disabled }: { form: Form; edit: Edit; disabled: boolean }) {
  const existing = form.sessionMode === "existing";
  const chat = form.chats.find((item) => item.id === form.chatId);
  const label = existing ? chat?.title || (form.chatId ? "Existing session" : "Pick a session") : "New session each run";
  const canPickExisting = form.taskMode === "existing" && !!form.taskId;
  return (
    <ChipPopover icon={<MessagesSquare aria-hidden="true" />} label={label} title="Session" disabled={disabled} wide>
      {(close) => (
        <>
          <Segmented
            size="sm"
            block
            ariaLabel="Session"
            value={form.sessionMode}
            options={[
              { value: "new", label: "New session each run" },
              { value: "existing", label: "Existing session", disabled: !canPickExisting },
            ]}
            onChange={edit(form.handleSessionModeChange)}
          />
          {existing ? (
            <div className="oau-opts oui-scroll" role="listbox" aria-label="Sessions">
              {form.chats.length === 0 ? <p className="oau-pop-note">No sessions in this task yet</p> : null}
              {form.chats.map((item) => (
                <OptionRow
                  key={item.id}
                  selected={item.id === form.chatId}
                  icon={createElement(agentIconComponent(item.agent), { size: 14 })}
                  label={item.title || "New Chat"}
                  onClick={() => {
                    edit(() => {
                      form.setChatId(item.id);
                      form.selectAgentConfig(item.agent);
                    })();
                    close();
                  }}
                />
              ))}
            </div>
          ) : !canPickExisting ? (
            <p className="oau-pop-note">An existing session needs an existing task.</p>
          ) : null}
        </>
      )}
    </ChipPopover>
  );
}

function dropdownValues(option: SessionConfigOption) {
  return option.type === "select"
    ? configDropdownValues(option).map((value) => ({ label: value.name, value: value.value, description: value.description, group: value.group }))
    : [];
}

function AgentChip({ form, edit, disabled }: { form: Form; edit: Edit; disabled: boolean }) {
  const isNew = form.sessionMode === "new";
  const agentId = isNew ? form.newSessionAgent : form.activeSessionAgent;
  const persona = form.customAgentPersonas.find((item) => item.id === agentId);
  const server = form.customAgents.find((item) => item.id === agentId);
  const iconType: ComponentType<{ size?: number; className?: string }> | null = server ? (server.type === "remote" ? Globe : Terminal) : agentId ? agentIconComponent(persona?.base_agent ?? agentId) : null;
  const iconOf = (type: ComponentType<{ size?: number; className?: string }> | null | undefined) => (type ? createElement(type, { size: 15 }) : <Sparkle size={14} />);
  const agentLabel = persona?.name ?? server?.name ?? form.availableAgentOptions.find((option) => option.value === agentId)?.label
    ?? form.installedAgents.find((agent) => agent.id === agentId)?.name ?? agentOptions.find((option) => option.value === agentId)?.label ?? (agentId || (isNew ? "Choose agent" : "Session's agent"));

  const config = form.effectiveAgentConfig;
  const options = useMemo(() => speedFirst(config.source === "config_options" ? form.configOptions : []), [config.source, form.configOptions]);
  const quick = quickConfigOptions(options);
  const quickIds = new Set([quick.model, quick.mode, quick.thinking].flatMap((option) => (option ? [option.id] : [])));
  const valueOf = (option: SessionConfigOption) => (config.source === "config_options" ? String(config.values[option.id] ?? option.currentValue) : "");
  const setOption = (option: SessionConfigOption, value: string | boolean) => {
    if (config.source === "config_options") edit(form.setAgentConfig)({ ...config, values: { ...config.values, [option.id]: value } });
  };
  const agentItems = [
    ...form.availableAgentOptions.map((option) => ({ value: option.value, label: option.label, icon: iconOf(agentOptions.find((known) => known.value === option.value)?.icon ?? agentIconComponent(option.value)) })),
    ...form.customAgents.map((item) => ({ value: item.id, label: item.name, icon: iconOf(item.type === "remote" ? Globe : Terminal) })),
    ...form.customAgentPersonas.map((item) => ({ value: item.id, label: item.name, group: "Custom Agents", icon: iconOf(agentIconComponent(item.base_agent)) })),
  ];
  const fields: SetupField[] = [
    ...(isNew ? [{
      id: "grove:agent", kind: "agent" as const, label: "Agent", value: agentId, options: agentItems,
      onSelect: (id: string) => edit(() => { form.setNewSessionAgent(id); form.selectAgentConfig(id); })(),
    }] : []),
    ...([quick.model, quick.mode, quick.thinking] as const).flatMap((option, index): SetupField[] => (option ? [{
      id: option.id, kind: (["model", "mode", "thinking"] as const)[index], label: option.name,
      options: dropdownValues(option), value: valueOf(option), onSelect: (value: string) => setOption(option, value),
    }] : [])),
    ...(config.source === "modes" && form.legacyModes.length > 0 ? [{
      id: "mode", kind: "mode" as const, label: "Mode", value: config.mode_id,
      options: form.legacyModes.map(([id, name]) => ({ label: name, value: id })),
      onSelect: (modeId: string) => edit(form.setAgentConfig)({ ...config, source: "modes", mode_id: modeId }),
    }] : []),
    ...options.filter((option) => !quickIds.has(option.id) && option.type === "select").map((option): SetupField => ({
      id: option.id, kind: configCategoryMatches(option, "speed") ? "speed" : "option", label: option.name,
      options: dropdownValues(option), value: valueOf(option), onSelect: (value) => setOption(option, value),
    })),
  ];
  const toggles: SetupToggle[] = options.filter((option) => !quickIds.has(option.id) && option.type === "boolean").map((option) => ({
    id: option.id, kind: configCategoryMatches(option, "speed") ? "speed" as const : undefined, label: option.name, description: option.description,
    value: config.source === "config_options" && option.id in config.values ? !!config.values[option.id] : !!option.currentValue,
    onToggle: (value) => setOption(option, value),
  }));
  return (
    <span className="oau-setup">
      <OrbitSetupChip
        agentLabel={agentLabel}
        agentIcon={iconType ? createElement(iconType, { size: 12, className: "shrink-0" }) : undefined}
        fields={fields}
        toggles={toggles}
        disabled={disabled}
        emptyNote={form.agentConfigsLoading ? "Loading settings…" : form.agentConfigsError ? "Agent settings are unavailable; the Agent's defaults apply." : !isNew ? "Runs in the session's own agent." : undefined}
      />
    </span>
  );
}

/* ── When ─────────────────────────────────────────────────────────────── */

interface TokenItem {
  value: string;
  label: string;
}

/** A value in the When sentence that opens a short list. */
function TokenMenu({ label, items, value, onPick, ariaLabel, disabled, mono }: {
  label: string;
  items: TokenItem[];
  value: string;
  onPick: (value: string) => void;
  ariaLabel: string;
  disabled?: boolean;
  mono?: boolean;
}) {
  const { open, close, toggle, rootRef } = usePopover();
  const flip = useFlipUp(rootRef, open);
  return (
    <span ref={rootRef} className="oui-pop-anchor">
      <button type="button" className={`oau-tok${open ? " is-open" : ""}${mono ? " is-num" : ""}`} aria-haspopup="menu" aria-expanded={open} aria-label={ariaLabel} disabled={disabled} onClick={toggle}>
        {label}<ChevronDown className="oau-cv" aria-hidden="true" />
      </button>
      {open ? (
        <div className={`oui-pop is-start oau-pop oau-tok-menu${flip}`} role="menu" aria-label={ariaLabel}>
          {items.map((item) => (
            <button key={item.value} type="button" role="menuitemradio" aria-checked={item.value === value} className="oau-opt" onClick={() => { onPick(item.value); close(); }}>
              <span>{item.label}</span>
              {item.value === value ? <Check className="oau-opt-ck" aria-hidden="true" /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </span>
  );
}

/** The repeat choice: once, every N hours, every day, every week, or a cron expression. */
function FrequencyMenu({ form, onPick, disabled }: { form: Form; onPick: (kind: ScheduleKind, hours?: number) => void; disabled: boolean }) {
  const { open, close, toggle, rootRef } = usePopover();
  const flip = useFlipUp(rootRef, open);
  const kind = form.scheduleKind;
  const item = (value: ScheduleKind, label: string) => (
    <button type="button" role="menuitemradio" aria-checked={kind === value} className="oau-opt" onClick={() => { onPick(value); close(); }}>
      <span>{label}</span>{kind === value ? <Check className="oau-opt-ck" aria-hidden="true" /> : null}
    </button>
  );
  return (
    <span ref={rootRef} className="oui-pop-anchor">
      <button type="button" className={`oau-tok${open ? " is-open" : ""}`} aria-haspopup="menu" aria-expanded={open} aria-label="Repeat" disabled={disabled} onClick={toggle}>
        {frequencyLabel(form)}<ChevronDown className="oau-cv" aria-hidden="true" />
      </button>
      {open ? (
        <div className={`oui-pop is-start oau-pop oau-tok-menu${flip}`} role="menu" aria-label="Repeat">
          {item("once", "Once")}
          <div className="oau-every" role="group" aria-label="Every few hours">
            <span>Every</span>
            {HOURLY_STEPS.map((n) => {
              const on = kind === "hourly" && form.hourlyN === n;
              return (
                <button key={n} type="button" role="menuitemradio" aria-checked={on} aria-label={n === 1 ? "Every hour" : `Every ${n} hours`} className={`oau-every-n${on ? " is-on" : ""}`} onClick={() => { onPick("hourly", n); close(); }}>{n}</button>
              );
            })}
            <span>h</span>
          </div>
          {item("daily", "Every day")}
          {item("weekly", "Every week")}
          <div className="oau-pop-sep" />
          {item("custom", "Cron expression")}
        </div>
      ) : null}
    </span>
  );
}

function frequencyLabel(form: Form): string {
  switch (form.scheduleKind) {
    case "once": return "once";
    case "hourly": return form.hourlyN === 1 ? "every hour" : `every ${form.hourlyN} hours`;
    case "daily": return "every day";
    case "weekly": return "every week";
    case "custom": return "on a cron schedule";
  }
}

const MINUTE_STEP = 5;

/** "21:54" in the sentence; opens hour and minute columns. */
function TimeToken({ hour, minute, onChange, disabled }: { hour: number; minute: number; onChange: (hour: number, minute: number) => void; disabled: boolean }) {
  const { open, toggle, rootRef } = usePopover();
  const flip = useFlipUp(rootRef, open);
  const minutes = Array.from({ length: 60 / MINUTE_STEP }, (_, i) => i * MINUTE_STEP);
  if (!minutes.includes(minute)) minutes.push(minute);
  minutes.sort((l, r) => l - r);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelectorAll<HTMLElement>(".is-on").forEach((cell) => cell.scrollIntoView({ block: "center" }));
  }, [open]);
  return (
    <span ref={rootRef} className="oui-pop-anchor">
      <button type="button" className={`oau-tok is-num${open ? " is-open" : ""}`} aria-label="Time" aria-expanded={open} disabled={disabled} onClick={toggle}>
        {timeValue(hour, minute)}
      </button>
      {open ? (
        <div ref={listRef} className={`oui-pop is-start oau-pop oau-time${flip}`} role="dialog" aria-label="Time">
          <div className="oau-time-col oui-scroll" role="listbox" aria-label="Hour">
            {Array.from({ length: 24 }, (_, h) => (
              <button key={h} type="button" role="option" aria-selected={h === hour} className={`oau-time-cell${h === hour ? " is-on" : ""}`} onClick={() => onChange(h, minute)}>{pad(h)}</button>
            ))}
          </div>
          <div className="oau-time-col oui-scroll" role="listbox" aria-label="Minute">
            {minutes.map((m) => (
              <button key={m} type="button" role="option" aria-selected={m === minute} className={`oau-time-cell${m === minute ? " is-on" : ""}`} onClick={() => onChange(hour, m)}>{pad(m)}</button>
            ))}
          </div>
        </div>
      ) : null}
    </span>
  );
}

const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDay = (value: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
};

/** "Mon, Dec 14" in the sentence; opens a month calendar. */
function DateToken({ value, onChange, disabled, label = "Date", plain = false }: { value: string; onChange: (value: string) => void; disabled: boolean; label?: string; plain?: boolean }) {
  const { open, close, toggle, rootRef } = usePopover();
  const flip = useFlipUp(rootRef, open);
  const picked = parseDay(value);
  return (
    <span ref={rootRef} className="oui-pop-anchor">
      <button type="button" className={plain ? `oau-range-btn${open ? " is-open" : ""}` : `oau-tok${open ? " is-open" : ""}`} aria-label={label} aria-expanded={open} disabled={disabled} onClick={toggle}>
        {picked ? formatDate(picked, { weekday: "short", month: "short", day: "numeric", ...(picked.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) }) : "Pick a date"}
      </button>
      {open ? (
        <div className={`oui-pop is-start oau-pop oau-cal-pop${flip}`} role="dialog" aria-label={label}>
          <Calendar value={picked} onPick={(day) => { onChange(isoDay(day)); close(); }} />
        </div>
      ) : null}
    </span>
  );
}

function Calendar({ value, onPick }: { value: Date | null; onPick: (day: Date) => void }) {
  const [month, setMonth] = useState(() => {
    const base = value ?? new Date();
    return new Date(base.getFullYear(), base.getMonth(), 1);
  });
  const today = isoDay(new Date());
  const chosen = value ? isoDay(value) : null;
  // Weeks start on Monday, like the weekday picker.
  const lead = (month.getDay() + 6) % 7;
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells: (Date | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: days }, (_, i) => new Date(month.getFullYear(), month.getMonth(), i + 1)),
  ];
  const shift = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  return (
    <div className="oau-cal">
      <div className="oau-cal-head">
        <b>{formatDate(month, { month: "long", year: "numeric" })}</b>
        <button type="button" className="oau-cal-nav" aria-label="Previous month" onClick={() => shift(-1)}><ChevronLeft aria-hidden="true" /></button>
        <button type="button" className="oau-cal-nav" aria-label="Next month" onClick={() => shift(1)}><ChevronRight aria-hidden="true" /></button>
      </div>
      <div className="oau-cal-grid" role="grid">
        {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => <span key={i} className="oau-cal-dow">{d}</span>)}
        {cells.map((day, i) => {
          if (!day) return <span key={`x${i}`} />;
          const key = isoDay(day);
          return (
            <button
              key={key}
              type="button"
              className={`oau-cal-day${key === chosen ? " is-on" : ""}${key === today ? " is-today" : ""}`}
              aria-pressed={key === chosen}
              aria-label={formatDate(day, { weekday: "long", month: "long", day: "numeric" })}
              onClick={() => onPick(day)}
            >{day.getDate()}</button>
          );
        })}
      </div>
    </div>
  );
}

function WhenBox({ form, edit, disabled, nextLine, error, events }: {
  form: Form;
  edit: Edit;
  disabled: boolean;
  nextLine?: string;
  error: string | null;
  events: { shown: boolean; show: () => void } | null;
}) {
  const kind = form.scheduleKind;
  const pickFrequency = edit((next: ScheduleKind, hours?: number) => {
    form.setScheduleKind(next);
    if (hours) form.setHourlyN(hours);
  });
  const minuteItems: TokenItem[] = [0, 15, 30, 45].map((m) => ({ value: String(m), label: `:${pad(m)}` }));
  if (!minuteItems.some((item) => item.value === String(form.hourlyMinute))) {
    minuteItems.push({ value: String(form.hourlyMinute), label: `:${pad(form.hourlyMinute)}` });
  }
  const recurring = kind !== "once";
  const status = error
    ? <span className="oau-when-err" role="alert">{error}</span>
    : <span className="oau-when-next">{draftLine(form, nextLine) ? <><Clock4 aria-hidden="true" />{draftLine(form, nextLine)}</> : null}</span>;

  return (
    <div className={`oau-when${disabled ? " is-disabled" : ""}`}>
      <div className="oau-when-line">
        <span className="oau-when-w">Runs</span>
        <FrequencyMenu form={form} onPick={pickFrequency} disabled={disabled} />
        {kind === "once" ? (
          <>
            <span className="oau-when-w">on</span>
            <DateToken value={form.onceDate} disabled={disabled} onChange={edit(form.setOnceDate)} />
            <span className="oau-when-w">at</span>
            <TimeToken hour={form.onceHour} minute={form.onceMinute} disabled={disabled} onChange={edit((h: number, m: number) => { form.setOnceHour(h); form.setOnceMinute(m); })} />
          </>
        ) : null}
        {kind === "hourly" ? (
          <>
            <span className="oau-when-w">at minute</span>
            <TokenMenu label={`:${pad(form.hourlyMinute)}`} items={minuteItems} value={String(form.hourlyMinute)} onPick={(value) => edit(form.setHourlyMinute)(Number(value))} ariaLabel="Minute" disabled={disabled} mono />
          </>
        ) : null}
        {kind === "daily" ? (
          <>
            <span className="oau-when-w">at</span>
            <TimeToken hour={form.dailyHour} minute={form.dailyMinute} disabled={disabled} onChange={edit((h: number, m: number) => { form.setDailyHour(h); form.setDailyMinute(m); })} />
          </>
        ) : null}
        {kind === "weekly" ? (
          <>
            <span className="oau-when-w">on</span>
            <span className="oau-days" role="group" aria-label="Days">
              {WEEKDAYS.map((day) => {
                const on = form.weeklyDays.includes(day.value);
                return (
                  <button
                    key={day.value}
                    type="button"
                    className={`oau-day-btn${on ? " is-on" : ""}`}
                    aria-pressed={on}
                    aria-label={day.label}
                    title={day.label}
                    disabled={disabled}
                    onClick={() => edit(form.setWeeklyDays)(on ? form.weeklyDays.filter((d) => d !== day.value) : [...form.weeklyDays, day.value])}
                  >{day.short}</button>
                );
              })}
            </span>
            <span className="oau-when-w">at</span>
            <TimeToken hour={form.weeklyHour} minute={form.weeklyMinute} disabled={disabled} onChange={edit((h: number, m: number) => { form.setWeeklyHour(h); form.setWeeklyMinute(m); })} />
          </>
        ) : null}
        {kind === "custom" ? (
          <input
            className="oau-tok is-num oau-tok-in oau-cron"
            aria-label="Cron expression"
            placeholder="0 9 * * 1-5"
            spellCheck={false}
            value={form.customCron}
            disabled={disabled}
            onChange={(event) => edit(form.setCustomCron)(event.target.value)}
          />
        ) : null}
        {recurring && form.startDate ? <span className="oau-when-w">from {shortDate(form.startDate)}</span> : null}
        {recurring && form.endDate ? <span className="oau-when-w">until {shortDate(form.endDate)}</span> : null}
      </div>
      {events?.shown ? (
        <div className="oau-when-events">
          <Zap aria-hidden="true" />
          <input
            aria-label="Event triggers"
            placeholder="task.finished, task.merged"
            spellCheck={false}
            value={form.eventTriggers}
            disabled={disabled}
            onChange={(event) => edit(form.setEventTriggers)(event.target.value)}
          />
        </div>
      ) : null}
      <div className="oau-when-bar">
        {status}
        <span className="oau-when-acts">
          {recurring ? <DateRange form={form} edit={edit} disabled={disabled} /> : null}
          {events && !events.shown ? (
            <button type="button" className="oau-when-act" disabled={disabled} onClick={events.show}><Zap aria-hidden="true" />Event trigger</button>
          ) : null}
        </span>
      </div>
    </div>
  );
}

/** The bar's line: the saved row's next run, or what a draft's schedule means. */
function draftLine(form: Form, nextLine?: string): string {
  if (nextLine !== undefined) return nextLine;
  if (form.scheduleKind === "custom") return form.cronInfo.text;
  const at = form.scheduleKind === "once" ? form.scheduleWindow.run_once_at : undefined;
  if (!at) return "";
  const ms = at * 1000;
  const now = Date.now();
  if (ms <= now) return "";
  const days = Math.round((new Date(ms).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  return days < 1 ? `Runs ${relativeText(ms, now)}` : days === 1 ? "Runs tomorrow" : `Runs in ${days} days`;
}

function shortDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? formatDay(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) : value;
}

/** Optional first and last day of a recurring schedule. */
function DateRange({ form, edit, disabled }: { form: Form; edit: Edit; disabled: boolean }) {
  const { open, toggle, rootRef } = usePopover();
  const set = !!(form.startDate || form.endDate);
  return (
    <span ref={rootRef} className="oui-pop-anchor">
      <button type="button" className={`oau-when-act${set ? " is-set" : ""}`} aria-expanded={open} disabled={disabled} onClick={toggle}>
        <CalendarRange aria-hidden="true" />Date range
      </button>
      {open ? (
        <div className="oui-pop oau-pop oau-range" role="dialog" aria-label="Date range">
          <div className="oau-range-row"><span>From</span><DateToken plain label="From" value={form.startDate} disabled={disabled} onChange={edit(form.setStartDate)} /></div>
          <div className="oau-range-row"><span>Until</span><DateToken plain label="Until" value={form.endDate} disabled={disabled} onChange={edit(form.setEndDate)} /></div>
          {set ? (
            <button type="button" className="oau-when-act" onClick={edit(() => { form.setStartDate(""); form.setEndDate(""); })}><X aria-hidden="true" />Clear</button>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}
