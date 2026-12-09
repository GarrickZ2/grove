// Form state shared by Automation editors: the Workbench dialog and Orbit's
// inline editor (and the Buddy routine dialog built on it). It seeds from a
// row, loads what the pickers list, and turns the fields into an upsert.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import cronstrue from "cronstrue";
import type { Buddy } from "../../api/buddies";
import { useAgentCatalogRevision } from "../../hooks/useAgentCatalogRevision";
import { agentOptions } from "../ui/AgentPicker";
import type { ComboboxOption } from "../ui/Combobox";
import { useACPAvailability } from "../Tasks/TaskView/useACPAvailability";
import { useProject } from "../../context";
import { getBranches, listChats, listTasks } from "../../api";
import { listInstalledAgentConfigs, type InstalledAgentConfig } from "../../api/marketplace";
import { configForAgent, reconcileAgentConfig } from "../../utils/agentConfig";
import type { AgentConfigSelection, Automation, AutomationUpsert, ScheduleWindow, TargetMode } from "../../api/automations";
import type { ChatSessionResponse, TaskResponse } from "../../api/tasks";
import { describeAutomationSchedule, describeWindow } from "./automationFormat";

export type ScheduleKind = "once" | "hourly" | "daily" | "weekly" | "custom";

interface FormOptions {
  projectId: string;
  initial?: Automation | null;
  buddy?: Buddy;
  /** Load and seed only while the editor is shown. */
  active: boolean;
  /** Seed from `initial` but for a fresh run: a one-time run moves to tomorrow, a window is cleared. */
  reschedule?: boolean;
}

export function detectScheduleKind(cron: string): ScheduleKind {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return "custom";
  const [m, h, dom, mon, dow] = parts;
  if (dom === "*" && mon === "*" && dow === "*" && h.startsWith("*/") && /^\d+$/.test(m)) {
    return "hourly";
  }
  if (dom === "*" && mon === "*" && dow === "*" && /^\d+$/.test(h) && /^\d+$/.test(m)) {
    return "daily";
  }
  if (dom === "*" && mon === "*" && /^\d+$/.test(h) && /^\d+$/.test(m) && dow !== "*") {
    return "weekly";
  }
  return "custom";
}

export function toDateInput(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function fromDateInput(value: string, hour = 0, minute = 0, second = 0): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), hour, minute, second);
  return Math.floor(d.getTime() / 1000);
}

function buildHourlyCron(everyN: number, minute: number): string {
  const m = Math.max(0, Math.min(59, minute));
  // HOURLY_OPTIONS is already restricted to divisors of 24; this clamp
  // just defends against direct callers passing nonsense values. We
  // don't snap to a divisor here because that would silently change the
  // user's choice — the option list is the place that enforces the
  // uniform-interval invariant.
  const n = Math.max(1, everyN);
  return `${m} */${n} * * *`;
}

function buildDailyCron(hour: number, minute: number): string {
  return `${Math.max(0, Math.min(59, minute))} ${Math.max(0, Math.min(23, hour))} * * *`;
}

function buildWeeklyCron(days: number[], hour: number, minute: number): string {
  const dow = days.length ? [...new Set(days)].sort((a, b) => a - b).join(",") : "*";
  return `${Math.max(0, Math.min(59, minute))} ${Math.max(0, Math.min(23, hour))} * * ${dow}`;
}

/// Parse an integer, returning the fallback when the string isn't a finite
/// number. `parseInt("abc") || 0` looks similar but treats `0` as falsy and
/// would clobber a legitimate zero with the fallback — use Number.isFinite
/// to discriminate "couldn't parse" from "parsed to zero".
function parseIntSafe(s: string, fallback: number): number {
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) ? n : fallback;
}

export function describeCron(cron: string): { text: string; valid: boolean } {
  try {
    return { text: cronstrue.toString(cron, { use24HourTimeFormat: true }), valid: true };
  } catch {
    return { text: "Invalid cron expression", valid: false };
  }
}

export function useAutomationForm({ projectId, initial, buddy, active, reschedule = false }: FormOptions) {
  const catalogRevision = useAgentCatalogRevision();
  const { selectedProject } = useProject();
  const isStudio = selectedProject?.projectType === "studio";
  const { baseAgents, customAgents, customAgentPersonas, acpAvailabilityLoaded } =
    useACPAvailability();

  // Filter to agents the user actually has available — same pattern TaskChat
  // uses for its new-chat picker. Personas are passed separately so the
  // picker can offer "Claude with my XYZ config" as a single click.
  const availableAgentOptions = useMemo(() => {
    if (!acpAvailabilityLoaded) {
      return [];
    }
    return baseAgents
      .filter((b) => b.available)
      .map((b) => {
        const local = agentOptions.find((a) => a.value === b.id || a.id === b.id);
        const opt = local ?? { id: b.id, label: b.display_name, value: b.id };
        return { ...opt, label: b.display_name, value: b.id };
      });
  }, [baseAgents, acpAvailabilityLoaded]);

  // ── form state ────────────────────────────────────────────────────────
  const [name, setName] = useState("");
  const [eventTriggers, setEventTriggers] = useState(initial?.event_triggers?.join(", ") ?? "");
  const [enabled, setEnabled] = useState(true);
  const [prompt, setPrompt] = useState("");

  const [taskMode, setTaskMode] = useState<TargetMode>("new");
  const [taskId, setTaskId] = useState<string>("");
  const [newTaskName, setNewTaskName] = useState("");
  const [newTaskTarget, setNewTaskTarget] = useState("");

  const [sessionMode, setSessionMode] = useState<TargetMode>("new");
  const [chatId, setChatId] = useState<string>("");
  const [newSessionAgent, setNewSessionAgent] = useState("");
  const [agentConfig, setAgentConfig] = useState<AgentConfigSelection>({
    source: "default",
  });

  const [scheduleKind, setScheduleKind] = useState<ScheduleKind>("daily");
  const [hourlyN, setHourlyN] = useState(1);
  const [hourlyMinute, setHourlyMinute] = useState(0);
  const [dailyHour, setDailyHour] = useState(9);
  const [dailyMinute, setDailyMinute] = useState(0);
  const [weeklyDays, setWeeklyDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [weeklyHour, setWeeklyHour] = useState(9);
  const [weeklyMinute, setWeeklyMinute] = useState(0);
  const [customCron, setCustomCron] = useState("0 9 * * *");
  const [onceDate, setOnceDate] = useState("");
  const [onceHour, setOnceHour] = useState(9);
  const [onceMinute, setOnceMinute] = useState(0);
  // Recurring window, as local date strings; empty = unbounded.
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");

  // ── async loaded data ─────────────────────────────────────────────────
  const [tasks, setTasks] = useState<TaskResponse[]>([]);
  const [chats, setChats] = useState<ChatSessionResponse[]>([]);
  const [installedAgents, setInstalledAgents] = useState<InstalledAgentConfig[]>([]);
  const [agentConfigsLoading, setAgentConfigsLoading] = useState(false);
  const [agentConfigsError, setAgentConfigsError] = useState<string | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [isLoadingBranches, setIsLoadingBranches] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ── seed from `initial` when the editor shows a row ─────────────────
  // Keyed by the row's id, not the object: a refresh hands over a new
  // object for the same row, and that must not wipe what is being edited.
  // A layout effect, so the first paint already shows the row.
  const seedKey = active ? `${initial?.id ?? "new"}:${reschedule ? "again" : "edit"}` : null;
  const seedFrom = useRef({ initial, branch: selectedProject?.currentBranch });
  useLayoutEffect(() => {
    seedFrom.current = { initial, branch: selectedProject?.currentBranch };
  });
  useLayoutEffect(() => {
    const { initial, branch } = seedFrom.current;
    if (seedKey !== null) {
      if (initial) {
        setName(initial.name);
        setEventTriggers(initial.event_triggers?.join(", ") ?? "");
        setEnabled(initial.enabled);
        setPrompt(initial.prompt);
        setTaskMode(initial.task_mode);
        setTaskId(initial.task_id ?? "");
        setNewTaskName(initial.task_template?.name ?? "");
        setNewTaskTarget(initial.task_template?.target ?? "");
        setSessionMode(initial.session_mode === "buddy_active" ? "existing" : initial.session_mode);
        setChatId(initial.chat_id ?? "");
        setNewSessionAgent(initial.session_template?.agent ?? "");
        setAgentConfig(initial.agent_config);
        const kind = detectScheduleKind(initial.schedule_cron);
        setScheduleKind(kind);
        const parts = initial.schedule_cron.trim().split(/\s+/);
        if (kind === "hourly" && parts.length === 5) {
          setHourlyMinute(parseIntSafe(parts[0], 0));
          // Parse `*/N`. parseIntSafe falls back to N=1 + scheduleKind=custom
          // when the field doesn't look like a step expression — guards
          // against cron strings the detector misclassifies as hourly.
          const stepRaw = parts[1].startsWith("*/") ? parts[1].slice(2) : "";
          const parsedN = Number.parseInt(stepRaw, 10);
          if (Number.isFinite(parsedN) && parsedN > 0) {
            setHourlyN(parsedN);
          } else {
            setScheduleKind("custom");
            setHourlyN(1);
          }
        } else if (kind === "daily" && parts.length === 5) {
          setDailyHour(parseIntSafe(parts[1], 0));
          setDailyMinute(parseIntSafe(parts[0], 0));
        } else if (kind === "weekly" && parts.length === 5) {
          setWeeklyHour(parseIntSafe(parts[1], 0));
          setWeeklyMinute(parseIntSafe(parts[0], 0));
          setWeeklyDays(parts[4].split(",").map((d) => parseIntSafe(d, 0)));
        }
        setCustomCron(initial.schedule_cron || "0 9 * * *");
        if (initial.run_once_at) {
          const at = new Date(initial.run_once_at * 1000);
          setScheduleKind("once");
          setOnceDate(toDateInput(initial.run_once_at));
          setOnceHour(at.getHours());
          setOnceMinute(at.getMinutes());
        } else {
          setOnceDate(toDateInput(Date.now() / 1000 + 86400));
          setOnceHour(9);
          setOnceMinute(0);
        }
        setStartDate(initial.starts_at ? toDateInput(initial.starts_at) : "");
        setEndDate(initial.ends_at ? toDateInput(initial.ends_at) : "");
      } else {
        setName("");
        setEventTriggers("");
        setEnabled(true);
        setPrompt("");
        setTaskMode("new");
        setTaskId("");
        setNewTaskName("");
        setNewTaskTarget(branch || "main");
        setSessionMode("new");
        setChatId("");
        setNewSessionAgent("");
        setAgentConfig({ source: "default" });
        setScheduleKind("daily");
        setHourlyN(1);
        setHourlyMinute(0);
        setDailyHour(9);
        setDailyMinute(0);
        setWeeklyDays([1, 2, 3, 4, 5]);
        setWeeklyHour(9);
        setWeeklyMinute(0);
        setCustomCron("0 9 * * *");
        setOnceDate(toDateInput(Date.now() / 1000 + 86400));
        setOnceHour(9);
        setOnceMinute(0);
        setStartDate("");
        setEndDate("");
      }
      if (initial && reschedule) {
        setEnabled(true);
        setStartDate("");
        setEndDate("");
        if (initial.run_once_at) setOnceDate(toDateInput(Date.now() / 1000 + 86400));
      }
      setError(null);
    }
  }, [seedKey, reschedule]);

  // Capability snapshots are persisted by the Agent marketplace, so loading
  // them is fast and does not need to start an Agent just to build this form.
  useEffect(() => {
    if (!active || buddy) return;
    let alive = true;
    void Promise.resolve().then(() => {
      if (!alive) return;
      setAgentConfigsLoading(true);
      setAgentConfigsError(null);
      listInstalledAgentConfigs()
        .then((agents) => {
          if (alive) setInstalledAgents(agents);
        })
        .catch((reason) => {
          if (!alive) return;
          setInstalledAgents([]);
          setAgentConfigsError(
            reason instanceof Error ? reason.message : String(reason),
          );
        })
        .finally(() => {
          if (alive) setAgentConfigsLoading(false);
        });
    });
    return () => {
      alive = false;
    };
  }, [active, catalogRevision, buddy]);

  // Load tasks for the "existing" picker.
  useEffect(() => {
    if (!active || buddy || taskMode !== "existing") return;
    let alive = true;
    listTasks(projectId)
      .then((data) => {
        if (alive) setTasks(data);
      })
      .catch(() => {
        if (alive) setTasks([]);
      });
    return () => {
      alive = false;
    };
  }, [active, taskMode, projectId, buddy]);

  // Load chats for the "existing" picker. Depend on the resolved task id
  // (either an existing task selection or — once new task is created at
  // run time — there's no chat list available, hence we only do this for
  // existing-task + existing-session combos).
  useEffect(() => {
    let alive = true;
    if (!active || buddy || sessionMode !== "existing" || !taskId) {
      void Promise.resolve().then(() => {
        if (alive) setChats([]);
      });
      return () => {
        alive = false;
      };
    }
    listChats(projectId, taskId)
      .then((cs) => {
        if (alive) setChats(cs);
      })
      .catch(() => {
        if (alive) setChats([]);
      });
    return () => {
      alive = false;
    };
  }, [active, sessionMode, taskId, projectId, buddy]);

  // Branch list for the New Task → Target Branch picker. setState calls
  // (including the loading flag) are deferred to a microtask so they don't
  // trip `react-hooks/set-state-in-effect`.
  useEffect(() => {
    if (!active || buddy || isStudio || taskMode !== "new") return;
    let alive = true;
    void Promise.resolve().then(() => {
      if (!alive) return;
      setIsLoadingBranches(true);
      getBranches(projectId, "local")
        .then((res) => {
          if (alive) setBranches(res.branches.map((b) => b.name));
        })
        .catch(() => {
          if (alive) setBranches([]);
        })
        .finally(() => {
          if (alive) setIsLoadingBranches(false);
        });
    });
    return () => {
      alive = false;
    };
  }, [active, taskMode, projectId, isStudio, buddy]);

  // ── derived: assembled cron ──────────────────────────────────────────
  const cronExpr = useMemo(() => {
    switch (scheduleKind) {
      case "once":
        return "";
      case "hourly":
        return buildHourlyCron(hourlyN, hourlyMinute);
      case "daily":
        return buildDailyCron(dailyHour, dailyMinute);
      case "weekly":
        return buildWeeklyCron(weeklyDays, weeklyHour, weeklyMinute);
      case "custom":
        return customCron;
    }
  }, [
    scheduleKind,
    hourlyN,
    hourlyMinute,
    dailyHour,
    dailyMinute,
    weeklyDays,
    weeklyHour,
    weeklyMinute,
    customCron,
  ]);

  const cronInfo = useMemo(() => describeCron(cronExpr), [cronExpr]);

  const scheduleWindow: ScheduleWindow = useMemo(() => {
    if (scheduleKind === "once") {
      return { run_once_at: fromDateInput(onceDate, onceHour, onceMinute) };
    }
    return {
      starts_at: startDate ? fromDateInput(startDate) : undefined,
      ends_at: endDate ? fromDateInput(endDate, 23, 59, 59) : undefined,
    };
  }, [scheduleKind, onceDate, onceHour, onceMinute, startDate, endDate]);

  const scheduleInfo = useMemo(() => {
    if (scheduleKind === "once") {
      return scheduleWindow.run_once_at
        ? { text: describeAutomationSchedule({ schedule_cron: "", ...scheduleWindow }), valid: true }
        : { text: "Pick a date", valid: false };
    }
    if (!cronInfo.valid) return cronInfo;
    const window = describeWindow(scheduleWindow);
    return { text: window ? `${cronInfo.text}, ${window}` : cronInfo.text, valid: true };
  }, [scheduleKind, scheduleWindow, cronInfo]);

  // ── option lists for Combobox ─────────────────────────────────────────
  // Task options for the Existing-task picker. `listTasks` doesn't return the
  // pseudo Local Task (it's a worktree-less synthetic row), so we synthesise
  // an option for it at the top whenever the project has a current branch
  // (i.e. is a coding project — Studio projects don't have a Local Task).
  // The id `_local` matches `tasks::LOCAL_TASK_ID` on the backend, so the
  // executor's `tasks::get_task` lookup resolves directly.
  const taskOptions: ComboboxOption[] = useMemo(() => {
    const opts: ComboboxOption[] = [];
    if (selectedProject && selectedProject.projectType !== "studio") {
      opts.push({
        id: "_local",
        label: `${selectedProject.name} (Local)`,
        value: "_local",
      });
    }
    for (const t of tasks) {
      if (t.id === "_local") continue; // dedupe — should never appear but be safe
      opts.push({
        id: t.id,
        label: t.name + (t.is_local ? "  ·  local" : ""),
        value: t.id,
      });
    }
    return opts;
  }, [tasks, selectedProject]);

  const chatOptions: ComboboxOption[] = useMemo(
    () =>
      chats.map((c) => ({
        id: c.id,
        label: `${c.title}  ·  ${c.agent}`,
        value: c.id,
      })),
    [chats],
  );

  const activeSessionAgent = sessionMode === "new"
    ? newSessionAgent
    : chats.find((chat) => chat.id === chatId)?.agent ?? "";
  const configAgentId = agentConfig.agent_id || activeSessionAgent;
  const selectedInstalledAgent = installedAgents.find(
    (agent) => agent.id === configAgentId,
  );
  const selectedCapability = selectedInstalledAgent?.capability_snapshot;
  const configOptions = selectedCapability?.uses_config_options
    ? selectedCapability.config_options ?? []
    : [];
  const legacyModes = selectedCapability?.modes?.available ?? [];
  const effectiveAgentConfig = selectedInstalledAgent
    ? reconcileAgentConfig(agentConfig, selectedInstalledAgent)
    : agentConfig;

  function configSelectionForAgentId(agentId: string): AgentConfigSelection {
    const installed = installedAgents.find((agent) => agent.id === agentId);
    return installed
      ? configForAgent(installed)
      : { source: "default", agent_id: agentId || undefined };
  }

  function selectAgentConfig(agentId: string) {
    setAgentConfig(configSelectionForAgentId(agentId));
  }

  function handleSessionModeChange(mode: TargetMode) {
    setSessionMode(mode);
    const agentId = mode === "new"
      ? newSessionAgent
      : chats.find((chat) => chat.id === chatId)?.agent ?? "";
    setAgentConfig(configSelectionForAgentId(agentId));
  }

  /** The upsert for these fields, or why they can't be saved yet. */
  function build(): { payload: AutomationUpsert; error?: undefined } | { payload?: undefined; error: string } {
    if (!name.trim()) return { error: "Name is required" };
    if (!prompt.trim()) return { error: "Prompt is required" };
    const nowSeconds = Date.now() / 1000;
    if (scheduleKind === "once") {
      if (!scheduleWindow.run_once_at) return { error: "Pick a date for the one-time run" };
      if (enabled && scheduleWindow.run_once_at <= nowSeconds) return { error: "Pick a time in the future" };
    } else {
      if (!cronInfo.valid) return { error: "Invalid cron expression" };
      const { starts_at, ends_at } = scheduleWindow;
      if (starts_at && ends_at && starts_at >= ends_at) return { error: "End date must be on or after the start date" };
      if (enabled && ends_at && ends_at <= nowSeconds) return { error: "End date is in the past" };
    }
    if (!buddy && taskMode === "existing" && !taskId) return { error: "Pick an existing task" };
    if (!buddy && taskMode === "new" && !newTaskName.trim()) return { error: "Task name is required" };
    if (!buddy && sessionMode === "existing" && !chatId) return { error: "Pick an existing session" };
    if (!buddy && sessionMode === "new" && !newSessionAgent.trim()) return { error: "Agent is required" };
    return {
      payload: {
        name: name.trim(),
        enabled,
        agent_config: buddy?.agent_config ?? effectiveAgentConfig,
        task_mode: buddy ? "existing" : taskMode,
        task_id: buddy ? buddy.local_task_id : taskMode === "existing" ? taskId : undefined,
        task_template:
          !buddy && taskMode === "new"
            ? { name: newTaskName.trim(), target: newTaskTarget.trim() || undefined }
            : undefined,
        session_mode: buddy ? "buddy_active" : sessionMode,
        chat_id: buddy ? undefined : sessionMode === "existing" ? chatId : undefined,
        session_template: !buddy && sessionMode === "new" ? { agent: newSessionAgent.trim() } : undefined,
        prompt,
        schedule_cron: cronExpr,
        ...scheduleWindow,
        event_triggers: buddy
          ? eventTriggers.split(",").map((value) => value.trim()).filter(Boolean)
          : initial?.event_triggers ?? [],
      },
    };
  }

  return {
    isStudio, customAgents, customAgentPersonas, availableAgentOptions,
    name, setName, eventTriggers, setEventTriggers, enabled, setEnabled, prompt, setPrompt,
    taskMode, setTaskMode, taskId, setTaskId, newTaskName, setNewTaskName, newTaskTarget, setNewTaskTarget,
    sessionMode, chatId, setChatId, newSessionAgent, setNewSessionAgent, agentConfig, setAgentConfig,
    scheduleKind, setScheduleKind, hourlyN, setHourlyN, hourlyMinute, setHourlyMinute,
    dailyHour, setDailyHour, dailyMinute, setDailyMinute,
    weeklyDays, setWeeklyDays, weeklyHour, setWeeklyHour, weeklyMinute, setWeeklyMinute,
    customCron, setCustomCron, onceDate, setOnceDate, onceHour, setOnceHour, onceMinute, setOnceMinute,
    startDate, setStartDate, endDate, setEndDate,
    tasks, chats, installedAgents, agentConfigsLoading, agentConfigsError, branches, isLoadingBranches,
    error, setError,
    cronExpr, cronInfo, scheduleWindow, scheduleInfo, taskOptions, chatOptions,
    activeSessionAgent, configAgentId, selectedInstalledAgent, configOptions, legacyModes, effectiveAgentConfig,
    selectAgentConfig, handleSessionModeChange, build,
  };
}
