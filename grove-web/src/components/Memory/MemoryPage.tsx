import { LogRow } from "./MemoryBrowser";
import { SearchBar, InlineNotice, CenteredLoading, EmptyPage } from "./MemoryPrimitives";
import { formatNumber, plural, humanize } from "./memoryFormat";
import { memorySource, type MemorySource } from "./memorySource";
import type { Buddy } from "../../api/buddies";
import { BuddyMemory } from "../Buddy/BuddySidePanel/BuddyMemory";
import { useEffect, useState } from "react";
import {
  Activity,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Database,
  FileText,
  FolderOpen,
  GitCompare,
  Link2,
  Loader2,
  PencilLine,
  Play,
  Search,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "../ui/Button";
import { Combobox, type ComboboxOption } from "../ui/Combobox";
import { Input } from "../ui/Input";
import { MarkdownRenderer } from "../ui/MarkdownRenderer";
import { ConfirmDialog } from "../Dialogs";
import { type MemoryConfig, type MemoryOverview } from "../../api/memory";
import {
  applyToolCallCreated,
  applyToolCallUpdated,
  canApplyToolCallUpdate,
  hasReadableToolInput,
  hasReadableToolOutput,
  type ToolCallMessage,
} from "../Tasks/TaskView/toolCallReducer";
import { compactNumber, formatCosts } from "./memoryModel";
import { useMemoryLogs } from "./useMemoryLogs";

export function LogsTab({
  projectId,
  config,
  overview,
  refreshTick,
  runStarting,
  onRunOrganization,
  onChanged,
  compact = false,
  source = memorySource,
}: {
  projectId: string;
  compact?: boolean;
  source?: MemorySource;
  config?: MemoryConfig | null;
  overview?: MemoryOverview;
  refreshTick: number;
  runStarting?: boolean;
  onRunOrganization?: () => Promise<void>;
  onChanged: () => void;
}) {
  const {
    query, setQuery, submitted, setSubmitted, items, cursor, loading, error, setError, load,
    selectedIds, setSelected, allLoadedSelected, toggleSelectLoaded,
    deleteTargetIds, setDeleteTargetIds, deleting, confirmDelete,
  } = useMemoryLogs({ projectId, refreshTick, onChanged, source });

  return <div className="h-full min-h-0 overflow-y-auto pr-1 pb-2">
    <div className="sticky top-0 z-20 border-b border-[var(--color-border)] bg-[var(--color-bg)] pb-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <SearchBar value={query} onChange={setQuery} onSubmit={() => setSubmitted(query.trim())} placeholder="Search Memory Logs" />
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {items.length > 0 && <Button variant="ghost" size="sm" onClick={toggleSelectLoaded}>{allLoadedSelected ? "Clear selection" : "Select loaded"}</Button>}
          {selectedIds.size > 0 && <Button variant="danger" size="sm" onClick={() => setDeleteTargetIds([...selectedIds])}><Trash2 className="mr-1.5 h-3.5 w-3.5" />Delete {selectedIds.size}</Button>}
          {!compact && overview && <OrganizeMemoryButton
            config={config ?? null}
            overview={overview}
            runStarting={runStarting ?? false}
            onClick={() => void onRunOrganization?.()}
          />}
        </div>
      </div>
    </div>
    <div className="space-y-4 pt-4">
      {error && <InlineNotice tone="error" message={error} onClose={() => setError(null)} />}
      {!loading && items.length === 0 ? <EmptyPage title="No Memory Logs" description={submitted ? "No logs match this search." : "Working Agents will append short-term memories here."} /> : <div className="space-y-2">{items.map((log) => <LogRow key={log.id} log={log} selected={selectedIds.has(log.id)} onSelectedChange={(selected) => setSelected(log.id, selected)} onDelete={() => setDeleteTargetIds([log.id])} />)}</div>}
      {loading && <CenteredLoading compact />}
      {cursor && !loading && (
        <div className="flex items-center justify-center gap-3 py-2">
          <span className="text-xs text-[var(--color-text-muted)]">{formatNumber(items.length)} logs loaded</span>
          <Button variant="secondary" size="sm" onClick={() => void load(true)}>Load more logs</Button>
        </div>
      )}
    </div>
    <ConfirmDialog
      isOpen={deleteTargetIds.length > 0}
      title={deleteTargetIds.length === 1 ? "Delete Memory Log" : "Delete Memory Logs"}
      message={`Delete ${deleteTargetIds.length} selected ${plural(deleteTargetIds.length, "log", "logs")}? Deleted short-term observations will not be available to future organization runs.`}
      confirmLabel={deleting ? "Deleting…" : "Delete"}
      actionsDisabled={deleting}
      variant="danger"
      onConfirm={() => void confirmDelete()}
      onCancel={() => { if (!deleting) setDeleteTargetIds([]); }}
    />
  </div>;
}

function OrganizeMemoryButton({
  config,
  overview,
  runStarting,
  blockedByUnsavedChanges = false,
  onClick,
}: {
  config: MemoryConfig | null;
  overview: MemoryOverview;
  runStarting: boolean;
  blockedByUnsavedChanges?: boolean;
  onClick: () => void;
}) {
  const runOpen = overview.active_run_count > 0;
  const agentRunning = overview.in_progress_run_count > 0;
  return (
    <Button
      onClick={onClick}
      disabled={runStarting || !config?.enabled || runOpen || blockedByUnsavedChanges}
      title={blockedByUnsavedChanges ? "Save configuration changes before organizing Memory" : undefined}
      className="w-full flex-shrink-0 justify-center self-start sm:w-auto sm:self-auto"
    >
      {runStarting || agentRunning
        ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        : runOpen
          ? <CircleAlert className="mr-2 h-4 w-4" />
          : <Play className="mr-2 h-4 w-4" />}
      {agentRunning
        ? "Organization running"
        : runOpen
          ? (overview.waiting_run_count > 0 ? "Organization waiting" : "Organization stopping")
          : blockedByUnsavedChanges
            ? "Save changes first"
            : overview.log_count > 0
              ? `Organize ${formatNumber(overview.log_count)} ${plural(overview.log_count, "log", "logs")}`
              : "Organize now"}
    </Button>
  );
}

type ScheduleKind = "hourly" | "daily" | "weekly" | "custom";

const SCHEDULE_KIND_OPTIONS: ComboboxOption[] = [
  { id: "memory-hourly", label: "Hourly", value: "hourly" },
  { id: "memory-daily", label: "Daily", value: "daily" },
  { id: "memory-weekly", label: "Weekly", value: "weekly" },
  { id: "memory-custom", label: "Custom", value: "custom" },
];
const SCHEDULE_HOUR_OPTIONS: ComboboxOption[] = Array.from({ length: 24 }, (_, hour) => ({ id: `hour-${hour}`, label: String(hour).padStart(2, "0"), value: String(hour) }));
const SCHEDULE_MINUTE_OPTIONS: ComboboxOption[] = Array.from({ length: 60 }, (_, minute) => ({ id: `minute-${minute}`, label: String(minute).padStart(2, "0"), value: String(minute) }));
const SCHEDULE_INTERVAL_OPTIONS: ComboboxOption[] = [1, 2, 3, 4, 6, 8, 12].map((hours) => ({ id: `interval-${hours}`, label: `${hours} hr${hours === 1 ? "" : "s"}`, value: String(hours) }));
const SCHEDULE_DAY_OPTIONS: ComboboxOption[] = [
  { id: "weekdays", label: "Weekdays", value: "1,2,3,4,5" },
  { id: "weekends", label: "Weekends", value: "0,6" },
  { id: "monday", label: "Monday", value: "1" },
  { id: "tuesday", label: "Tuesday", value: "2" },
  { id: "wednesday", label: "Wednesday", value: "3" },
  { id: "thursday", label: "Thursday", value: "4" },
  { id: "friday", label: "Friday", value: "5" },
  { id: "saturday", label: "Saturday", value: "6" },
  { id: "sunday", label: "Sunday", value: "0" },
];

export function ScheduleField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const detectedKind = detectScheduleKind(value);
  const [kind, setKind] = useState<ScheduleKind>(detectedKind);
  const parts = value.trim().split(/\s+/);
  const minute = parseSchedulePart(parts[0], 0);
  const hour = parseSchedulePart(parts[1], 2);
  const interval = parts[1]?.startsWith("*/") ? parseSchedulePart(parts[1].slice(2), 1) : 1;
  const day = parts[4] && parts[4] !== "*" ? parts[4] : "1";

  useEffect(() => {
    if (kind !== "custom" && detectedKind !== kind) {
      void Promise.resolve().then(() => setKind(detectedKind));
    }
  }, [detectedKind, kind]);

  const changeKind = (next: string) => {
    const scheduleKind = next as ScheduleKind;
    setKind(scheduleKind);
    if (scheduleKind === "hourly") onChange("0 */1 * * *");
    if (scheduleKind === "daily") onChange(`${minute} ${hour} * * *`);
    if (scheduleKind === "weekly") onChange(`${minute} ${hour} * * 1`);
  };

  return (
    <div className="flex w-full flex-nowrap items-center gap-1.5">
      <div className="w-[88px] flex-shrink-0"><Combobox options={SCHEDULE_KIND_OPTIONS} value={kind} onChange={changeKind} allowCustom={false} size="compact" /></div>
      {kind === "hourly" && <><span className="flex-shrink-0 text-xs text-[var(--color-text-muted)]">Every</span><div className="w-[68px] flex-shrink-0"><Combobox options={SCHEDULE_INTERVAL_OPTIONS} value={String(interval)} onChange={(next) => onChange(`${minute} */${next} * * *`)} allowCustom={false} size="compact" /></div><span className="flex-shrink-0 text-xs text-[var(--color-text-muted)]">at minute</span><div className="w-16 flex-shrink-0"><Combobox options={SCHEDULE_MINUTE_OPTIONS} value={String(minute)} onChange={(next) => onChange(`${next} */${interval} * * *`)} allowCustom={false} size="compact" /></div></>}
      {kind === "daily" && <><span className="flex-shrink-0 text-xs text-[var(--color-text-muted)]">At</span><ScheduleTime hour={hour} minute={minute} onChange={(nextHour, nextMinute) => onChange(`${nextMinute} ${nextHour} * * *`)} /></>}
      {kind === "weekly" && <><div className="w-[102px] flex-shrink-0"><Combobox options={SCHEDULE_DAY_OPTIONS} value={day} onChange={(next) => onChange(`${minute} ${hour} * * ${next}`)} allowCustom={false} size="compact" /></div><span className="flex-shrink-0 text-xs text-[var(--color-text-muted)]">at</span><ScheduleTime hour={hour} minute={minute} onChange={(nextHour, nextMinute) => onChange(`${nextMinute} ${nextHour} * * ${day}`)} /></>}
      {kind === "custom" && <div className="min-w-0 flex-1"><Input value={value} onChange={(event) => onChange(event.target.value)} placeholder="0 2 * * *" className="h-8 min-w-0 font-mono text-xs" /></div>}
    </div>
  );
}

function ScheduleTime({ hour, minute, onChange }: { hour: number; minute: number; onChange: (hour: number, minute: number) => void }) {
  return <div className="flex min-w-0 items-center gap-1"><div className="w-16 flex-shrink-0"><Combobox options={SCHEDULE_HOUR_OPTIONS} value={String(hour)} onChange={(next) => onChange(parseSchedulePart(next, 0), minute)} allowCustom={false} size="compact" /></div><span className="font-mono text-xs text-[var(--color-text-muted)]">:</span><div className="w-16 flex-shrink-0"><Combobox options={SCHEDULE_MINUTE_OPTIONS} value={String(minute)} onChange={(next) => onChange(hour, parseSchedulePart(next, 0))} allowCustom={false} size="compact" /></div></div>;
}

function detectScheduleKind(cron: string): ScheduleKind {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return "custom";
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  if (dayOfMonth === "*" && month === "*" && dayOfWeek === "*" && hour.startsWith("*/") && /^\d+$/.test(minute)) return "hourly";
  if (dayOfMonth === "*" && month === "*" && dayOfWeek === "*" && /^\d+$/.test(hour) && /^\d+$/.test(minute)) return "daily";
  if (dayOfMonth === "*" && month === "*" && dayOfWeek !== "*" && /^\d+$/.test(hour) && /^\d+$/.test(minute)) return "weekly";
  return "custom";
}

function parseSchedulePart(value: string | undefined, fallback: number) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}


type MemoryRunActivity =
  | { kind: "message"; id: string; text: string }
  | { kind: "tool"; id: string; tools: ToolCallMessage[] }
  | { kind: "error"; id: string; text: string };

type MemoryRunActivitySource =
  | { kind: "message"; id: string; text: string }
  | { kind: "tool"; id: string; tool: ToolCallMessage }
  | { kind: "error"; id: string; text: string };

export function RunTranscript({
  events,
  usage,
  loading,
  active,
  error,
  summary,
}: {
  events: Record<string, unknown>[];
  usage: MemoryOverview["usage"] | null;
  loading: boolean;
  active: boolean;
  error?: string;
  summary?: string;
}) {
  const rows = normalizeRunActivities(events);
  if (loading) return <CenteredLoading compact />;
  if (rows.length === 0 && !error) return <div className="flex items-center justify-center gap-2 text-sm text-[var(--color-text-muted)] py-5">{active && <Loader2 className="w-4 h-4 animate-spin" />}{active ? "Waiting for live Agent activity…" : "No process events were recorded."}</div>;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--color-text-muted)]">
        {active && <span className="inline-flex items-center gap-1.5 font-medium text-[var(--color-highlight)]"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />Live</span>}
        <span>{compactNumber(usage?.total_tokens ?? 0)} tokens</span>
        <span>{compactNumber(usage?.input_tokens ?? 0)} input</span>
        <span>{compactNumber(usage?.output_tokens ?? 0)} output</span>
        <span>{formatCosts(usage?.cost_by_currency ?? {})}</span>
      </div>
      <div>
        {error && <InlineNotice tone="error" message={error} />}
        <div className="relative ml-2 space-y-3 border-l border-[var(--color-border)] pb-1 pl-5">
          {rows.map((row) => <RunActivityRow key={row.id} row={row} />)}
          {!active && summary && (
            <div className="relative rounded-xl border border-[var(--color-success)]/20 bg-[var(--color-success)]/6 px-3 py-2.5">
              <span className="absolute -left-[27px] top-3 flex h-3 w-3 items-center justify-center rounded-full bg-[var(--color-bg)] ring-4 ring-[var(--color-bg-secondary)]">
                <CircleCheck className="h-3.5 w-3.5 text-[var(--color-success)]" />
              </span>
              <p className="text-sm font-medium text-[var(--color-text)]">Organization completed</p>
              <p className="mt-0.5 text-xs leading-relaxed text-[var(--color-text-muted)]">{summary}</p>
            </div>
          )}
          {active && (
            <div className="relative flex items-center gap-2 py-1 text-xs text-[var(--color-text-muted)]">
              <span className="absolute -left-[25px] h-2 w-2 animate-pulse rounded-full bg-[var(--color-highlight)] ring-4 ring-[var(--color-bg-secondary)]" />
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Waiting for the next update
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function RunActivityRow({ row }: { row: MemoryRunActivity }) {
  if (row.kind === "message") {
    return (
      <div className="relative rounded-xl bg-[var(--color-bg)] px-3 py-2.5">
        <span className="absolute -left-[27px] top-3 h-3 w-3 rounded-full border-2 border-[var(--color-highlight)] bg-[var(--color-bg)] ring-4 ring-[var(--color-bg-secondary)]" />
        <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-[var(--color-text-muted)]">Agent update</p>
        <div className="text-sm leading-relaxed"><MarkdownRenderer content={row.text} /></div>
      </div>
    );
  }
  if (row.kind === "error") {
    return (
      <div className="relative rounded-xl bg-[var(--color-error)]/8 px-3 py-2.5 text-sm text-[var(--color-error)]">
        <CircleAlert className="absolute -left-[28px] top-3 h-4 w-4 bg-[var(--color-bg-secondary)] ring-4 ring-[var(--color-bg-secondary)]" />
        <p className="font-medium">Agent error</p>
        <p className="mt-0.5 text-xs leading-relaxed">{row.text}</p>
      </div>
    );
  }
  return <RunToolActivity tools={row.tools} />;
}

function RunToolActivity({ tools }: { tools: ToolCallMessage[] }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const presentation = memoryToolGroupPresentation(tools);
  const failed = tools.some((item) => ["failed", "error", "cancelled", "canceled"].includes(item.status));
  const running = tools.some((item) => ["running", "in_progress", "pending"].includes(item.status));
  const StatusIcon = running ? Loader2 : failed ? CircleAlert : Check;
  const hasDetails = tools.some((item) => hasReadableToolInput(item.input) || hasReadableToolOutput(item.output, item.content ?? ""));
  const status = memoryToolGroupStatus(tools);
  return (
    <div className="relative border-b border-[var(--color-border)]/65 py-2.5 last:border-0">
      <span className={`absolute -left-[28px] top-3.5 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--color-bg)] ring-4 ring-[var(--color-bg-secondary)] ${failed ? "text-[var(--color-error)]" : "text-[var(--color-highlight)]"}`}>
        <StatusIcon className={`h-3.5 w-3.5 ${running ? "animate-spin" : ""}`} />
      </span>
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md bg-[var(--color-highlight)]/8 text-[var(--color-highlight)]">
          <presentation.Icon className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <p className="truncate text-sm font-medium text-[var(--color-text)]">{presentation.title}</p>
            {tools.length > 1 && <span className="flex-shrink-0 rounded-md bg-[var(--color-bg-tertiary)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--color-text-muted)]">×{tools.length}</span>}
            <span className={`flex-shrink-0 text-[10px] ${failed ? "text-[var(--color-error)]" : "text-[var(--color-text-muted)]"}`}>{status}</span>
          </div>
          {presentation.description && <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-[var(--color-text-muted)]">{presentation.description}</p>}
          {hasDetails && (
            <button type="button" onClick={() => setDetailsOpen((value) => !value)} className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-text)]">
              {detailsOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              Technical details{tools.length > 1 ? ` · ${tools.length} operations` : ""}
            </button>
          )}
        </div>
      </div>
      {detailsOpen && <RunToolDetails tools={tools} />}
    </div>
  );
}

function RunToolDetails({ tools }: { tools: ToolCallMessage[] }) {
  return (
    <div className="mt-2.5 space-y-1 rounded-lg border border-[var(--color-border)]/70 bg-[var(--color-bg-secondary)]/45 px-3 py-2 text-[11px] text-[var(--color-text-muted)]">
      {tools.map((tool, index) => <RunToolDetail key={tool.id} tool={tool} index={tools.length > 1 ? index : undefined} />)}
    </div>
  );
}

function RunToolDetail({ tool, index }: { tool: ToolCallMessage; index?: number }) {
  const input = (tool.input ?? []).filter((field) => !["server", "tool"].includes(field.label.trim().toLowerCase()));
  const failure = readableToolFailure(tool);
  const presentation = memoryToolPresentation(tool);
  return (
    <details className="group border-b border-[var(--color-border)]/70 py-1.5 last:border-0" open={index === undefined}>
      <summary className="flex cursor-pointer list-none items-center gap-2 text-xs text-[var(--color-text)] [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-3 w-3 flex-shrink-0 transition-transform group-open:rotate-90" />
        <span className="min-w-0 flex-1 truncate">{index === undefined ? presentation.title : `${index + 1}. ${presentation.description || presentation.title}`}</span>
        <span className={`flex-shrink-0 text-[10px] ${failure ? "text-[var(--color-error)]" : "text-[var(--color-text-muted)]"}`}>{failure ? "Failed" : humanize(tool.status)}</span>
      </summary>
      <div className="ml-5 mt-2 space-y-2">
        {input.map((field) => <RunToolField key={field.label} field={field} />)}
        {failure && (
          <div className="rounded-md bg-[var(--color-error)]/8 px-2.5 py-2">
            <p className="font-medium text-[var(--color-error)]">Failure reason</p>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-[var(--color-text)]">{failure}</p>
          </div>
        )}
        {!input.length && !failure && <span>No additional details.</span>}
      </div>
    </details>
  );
}

function RunToolField({ field }: { field: { label: string; value: string } }) {
  const label = field.label.replace(/^Parameters\s*·\s*/i, "");
  const large = field.value.length > 700 || field.value.split("\n").length > 8;
  const value = readableToolFieldValue(field.value);
  if (large) {
    return (
      <details className="rounded-md border border-[var(--color-border)]/70 bg-[var(--color-bg)]/70 px-2.5 py-2">
        <summary className="cursor-pointer text-[var(--color-text)]">{label} <span className="text-[var(--color-text-muted)]">· {formatNumber(field.value.length)} characters</span></summary>
        <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-[var(--color-text)]">{truncateText(value, 6000)}</pre>
      </details>
    );
  }
  return (
    <div className="grid grid-cols-[minmax(88px,auto)_1fr] gap-3">
      <span>{label}</span>
      <span className="min-w-0 whitespace-pre-wrap break-words text-[var(--color-text)]">{value}</span>
    </div>
  );
}





function normalizeRunActivities(events: Record<string, unknown>[]): MemoryRunActivity[] {
  const rows: MemoryRunActivitySource[] = [];
  const toolIndexes = new Map<string, number>();
  let messageIndex = 0;
  for (const event of events) {
    const type = String(event.type ?? "");
    let chunk = "";
    if (type === "message_chunk") chunk = String(event.text ?? "");
    if (type === "message_content_chunk" && typeof event.content === "object" && event.content && "text" in event.content) {
      chunk = String((event.content as { text?: unknown }).text ?? "");
    }
    if (chunk) {
      const previous = rows[rows.length - 1];
      if (previous?.kind === "message") previous.text += chunk;
      else rows.push({ kind: "message", id: `message-${messageIndex++}`, text: chunk });
      continue;
    }
    if (type === "tool_call" || type === "tool_call_v1") {
      const toolEvent = { ...event, type };
      const id = String(event.id ?? `tool-${rows.length}`);
      const previousIndex = toolIndexes.get(id);
      const previous = previousIndex === undefined ? undefined : rows[previousIndex];
      const tool = applyToolCallCreated(previous?.kind === "tool" ? previous.tool : undefined, toolEvent);
      if (previousIndex === undefined) {
        toolIndexes.set(id, rows.length);
        rows.push({ kind: "tool", id: `tool-${id}`, tool });
      } else {
        rows[previousIndex] = { kind: "tool", id: `tool-${id}`, tool };
      }
      continue;
    }
    if (type === "tool_call_update" || type === "tool_call_update_v1") {
      const toolEvent = { ...event, type };
      const id = String(event.id ?? `tool-${rows.length}`);
      const previousIndex = toolIndexes.get(id);
      const previous = previousIndex === undefined ? undefined : rows[previousIndex];
      const previousTool = previous?.kind === "tool" ? previous.tool : undefined;
      if (!canApplyToolCallUpdate(previousTool, toolEvent)) continue;
      const tool = applyToolCallUpdated(previousTool, toolEvent);
      if (previousIndex === undefined) {
        toolIndexes.set(id, rows.length);
        rows.push({ kind: "tool", id: `tool-${id}`, tool });
      } else {
        rows[previousIndex] = { kind: "tool", id: `tool-${id}`, tool };
      }
      continue;
    }
    if (type === "error") {
      rows.push({ kind: "error", id: `error-${rows.length}`, text: String(event.message ?? "Unknown error") });
    }
  }
  return groupRunActivities(rows.filter((row) => row.kind !== "message" || row.text.trim().length > 0));
}

function groupRunActivities(rows: MemoryRunActivitySource[]): MemoryRunActivity[] {
  const grouped: MemoryRunActivity[] = [];
  const segmentGroups = new Map<string, number>();
  for (const row of rows) {
    if (row.kind !== "tool") {
      segmentGroups.clear();
      grouped.push(row);
      continue;
    }
    const key = memoryToolGroupKey(row.tool);
    const existingIndex = segmentGroups.get(key);
    const existing = existingIndex === undefined ? undefined : grouped[existingIndex];
    if (existing?.kind === "tool") {
      existing.tools.push(row.tool);
    } else {
      segmentGroups.set(key, grouped.length);
      grouped.push({ kind: "tool", id: row.id, tools: [row.tool] });
    }
  }
  return grouped;
}

function memoryToolGroupKey(tool: ToolCallMessage) {
  const toolName = memoryToolName(tool);
  if (toolName.includes("memory_create_entity")) return "create-memory";
  if (toolName.includes("memory_delete_entity")) return "delete-memory";
  if (toolName.includes("memory_update_relations")) return "update-relations";
  if (toolName.includes("memory_mark_organization_finished")) return "publish-memory";
  if (toolName.includes("apply_patch") || toolName.includes("edit") || toolName.includes("write")) return "edit-documents";
  if (
    toolName.includes("memory_get_")
    || toolName.includes("read")
    || toolName.includes("glob")
    || toolName.includes("grep")
    || toolName === "rg"
    || toolName === "md"
    || /\.md(?:\b|['"*])/i.test(tool.title)
    || toolName.includes("exec")
    || tool.kind === "search"
    || tool.kind === "execute"
  ) return "review-context";
  const presentation = memoryToolPresentation(tool);
  return `tool:${presentation.title}`;
}

function memoryToolGroupPresentation(tools: ToolCallMessage[]): { title: string; description: string; Icon: typeof Database } {
  if (tools.length === 1) return memoryToolPresentation(tools[0]);
  const key = memoryToolGroupKey(tools[0]);
  const failed = tools.filter((tool) => ["failed", "error", "cancelled", "canceled"].includes(tool.status)).length;
  const completed = tools.filter((tool) => !["running", "in_progress", "pending", "failed", "error", "cancelled", "canceled"].includes(tool.status)).length;
  if (key === "review-context") return { title: "Reviewed project context", description: "Checked pending logs, recent chats, existing Memory, relations, and supporting project files.", Icon: Search };
  if (key === "create-memory") return { title: "Created durable memories", description: `${completed} completed${failed ? `, ${failed} failed` : ""} across ${tools.length} attempts.`, Icon: FileText };
  if (key === "delete-memory") return { title: "Removed durable memories", description: `${tools.length} managed memory documents were reviewed for removal.`, Icon: X };
  if (key === "update-relations") return { title: "Updated memory relations", description: `${tools.length} relation update operations were applied.`, Icon: GitCompare };
  if (key === "edit-documents") return { title: "Updated memory documents", description: `${tools.length} Markdown editing operations were applied.`, Icon: PencilLine };
  const first = memoryToolPresentation(tools[0]);
  return { ...first, description: `${tools.length} related operations.` };
}

function memoryToolGroupStatus(tools: ToolCallMessage[]) {
  const running = tools.filter((tool) => ["running", "in_progress", "pending"].includes(tool.status)).length;
  const failed = tools.filter((tool) => ["failed", "error", "cancelled", "canceled"].includes(tool.status)).length;
  const completed = tools.length - running - failed;
  const parts = [];
  if (completed) parts.push(`${completed} completed`);
  if (failed) parts.push(`${failed} failed`);
  if (running) parts.push(`${running} running`);
  return parts.join(" · ");
}

function memoryToolPresentation(tool: ToolCallMessage): { title: string; description: string; Icon: typeof Database } {
  const toolName = memoryToolName(tool);
  const title = toolInputValue(tool, "title");
  const summary = toolInputValue(tool, "summary");
  const path = toolInputValue(tool, "path") || tool.locations?.[0]?.path;
  const operations = toolInputValue(tool, "operations");
  if (toolName.includes("memory_get_pending_logs")) return { title: "Reviewed pending Memory Logs", description: "Loaded short-term observations waiting to be organized.", Icon: Activity };
  if (toolName.includes("memory_get_recent_chats")) return { title: "Reviewed recent project chats", description: "Collected recent conversation context since the previous organization run.", Icon: Search };
  if (toolName.includes("memory_get_directory")) return { title: "Opened the Memory workspace", description: "Located the managed Markdown documents for this project.", Icon: FolderOpen };
  if (toolName.includes("memory_get_relations")) return { title: "Reviewed existing relations", description: "Compared current links before changing the memory graph.", Icon: Link2 };
  if (toolName.includes("memory_get_entities")) return { title: "Reviewed existing memories", description: "Loaded the current durable-memory snapshot for comparison.", Icon: Database };
  if (toolName.includes("memory_create_entity")) return { title: "Created a durable memory", description: title || "Registered a new managed Markdown document.", Icon: FileText };
  if (toolName.includes("memory_delete_entity")) return { title: "Removed a durable memory", description: title || "Removed a managed memory that was no longer useful.", Icon: X };
  if (toolName.includes("memory_update_relations")) return { title: "Updated memory relations", description: operations ? `${shortStructuredValue(operations)}.` : "Applied the selected links and relation strengths.", Icon: GitCompare };
  if (toolName.includes("memory_mark_organization_finished")) return { title: "Published organized Memory", description: summary || "Validated the snapshot and completed the organization run.", Icon: CircleCheck };
  if (toolName.includes("apply_patch") || toolName.includes("edit") || toolName.includes("write")) return { title: "Updated a memory document", description: path ? compactPath(path) : "Edited managed Markdown content.", Icon: PencilLine };
  if (toolName.includes("read") || toolName.includes("glob") || toolName.includes("grep") || toolName === "rg" || toolName === "md" || /\.md(?:\b|['"*])/i.test(tool.title) || tool.kind === "search") return { title: "Inspected project evidence", description: path ? compactPath(path) : "Read relevant project files and memory documents.", Icon: Search };
  if (toolName.includes("exec") || tool.kind === "execute") return { title: "Inspected the project workspace", description: "Ran a supporting workspace operation; technical output is hidden by default.", Icon: Terminal };
  return { title: humanize(toolName || "Tool activity"), description: "Supporting Agent operation.", Icon: Activity };
}

function memoryToolName(tool: ToolCallMessage) {
  const explicitToolName = toolInputValue(tool, "tool");
  if (explicitToolName) return explicitToolName.toLowerCase();

  // Agent-provided titles are often readable sentences and may contain file
  // extensions (for example, "Search for '*.md' in entities"). Only strip a
  // namespace from identifiers that actually look like qualified tool names.
  const qualifiedToolName = tool.title.match(/(?:^|[/.])([a-z][a-z0-9_-]+)$/i)?.[1];
  return (qualifiedToolName || tool.title).toLowerCase();
}

function toolInputValue(tool: ToolCallMessage, field: string) {
  const normalized = field.toLowerCase();
  return tool.input?.find((item) => item.label.toLowerCase().split("·").pop()?.trim() === normalized)?.value.trim() ?? "";
}

function compactPath(value: string) {
  const parts = value.split(/[\\/]/).filter(Boolean);
  return parts.slice(-3).join("/");
}

function shortStructuredValue(value: string) {
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return `${parsed.length} relation ${plural(parsed.length, "change", "changes")}`;
  } catch { /* readable fallback below */ }
  return truncateText(value.replace(/\s+/g, " "), 120);
}

function truncateText(value: string, maxLength: number) {
  return value.length > maxLength ? `${value.slice(0, maxLength)}\n… remaining details hidden` : value;
}

function readableToolFieldValue(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return value;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" ? JSON.stringify(parsed, null, 2) : String(parsed);
  } catch {
    return value;
  }
}

function readableToolFailure(tool: ToolCallMessage) {
  if (!["failed", "error", "cancelled", "canceled"].includes(tool.status)) return "";
  const raw = tool.content?.trim() ?? "";
  const message = findErrorMessage(parseJsonValue(raw)) || raw;
  const mcpReason = message.match(/MCP error:\s*-?\d+:\s*([^\n]+)/i)?.[1];
  if (mcpReason) return mcpReason.trim();
  const withoutStack = message.split(/\n(?:Stack backtrace|Backtrace):/i)[0];
  const causedBy = withoutStack.split(/\n\s*Caused by:\s*\n/i).pop() ?? withoutStack;
  return truncateText(causedBy.replace(/^tool call error:\s*/i, "").trim(), 800);
}

function parseJsonValue(value: string): unknown {
  if (!value) return value;
  try { return JSON.parse(value); }
  catch { return value; }
}

function findErrorMessage(value: unknown): string {
  if (typeof value === "string") {
    const parsed = parseJsonValue(value);
    if (parsed !== value) return findErrorMessage(parsed);
    return /(?:error|failed|caused by|must be|invalid|denied)/i.test(value) ? value : "";
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const message = findErrorMessage(item);
      if (message) return message;
    }
    return "";
  }
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  if (typeof record.message === "string") return record.message;
  if ("error" in record) {
    const message = findErrorMessage(record.error);
    if (message) return message;
  }
  for (const child of Object.values(record)) {
    const message = findErrorMessage(child);
    if (message) return message;
  }
  return "";
}

/** Buddy's Memory tab (the Buddy side panel's only use of this page). */
export function MemoryPage({ buddy }: { buddy: Buddy }) {
  return <BuddyMemory key={buddy.id} buddy={buddy} />;
}
