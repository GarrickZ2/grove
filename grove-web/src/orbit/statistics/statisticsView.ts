/**
 * View model for Orbit's Statistics page. Pure: turns a StatisticsResponse
 * into zero-filled chart columns, a Monday-first heatmap and KPI deltas.
 *
 * The backend groups `chat_token_usage` with SQLite strftime in the
 * server's local time (`%Y-%m-%d %H`, `%Y-%m-%d`, `%Y-%W`, `%Y-%m`), which
 * is this computer's time when the page runs beside it. It skips empty buckets and
 * stamps each one with its earliest turn. Keys are rebuilt here the same
 * way so every slot of the range gets a column, active or not.
 */

import type { Bucket, HeatmapCell, HeatmapDayCell, TimeseriesBucket } from "../../api/statistics";
import { agentColor } from "../../components/Stats/agentColors";
import { LOCALE } from "../ui/format";
import type { AverageRates } from "../../components/Stats/components/pricing";
import {
  agentOrderOf,
  agentStackValues,
  bucketValue,
  type MetricType,
  type Unit,
} from "../../components/Stats/statsModel";

export const METRIC_LABEL: Record<MetricType, string> = { total: "Total", input: "Input", cached: "Cached", output: "Output" };

const HOUR = 3600;
const DAY = 24 * HOUR;

const pad = (n: number) => String(n).padStart(2, "0");

/** strftime's `%W`: week of the year, Monday first; days before the first Monday are week 00. */
function mondayWeek(d: Date): number {
  const yday = Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 1)) / (DAY * 1000));
  const mondayBased = (d.getDay() + 6) % 7;
  return Math.floor((yday + 7 - mondayBased) / 7);
}

/** The backend's bucket key for a unix-seconds timestamp. */
export function bucketKey(ts: number, bucket: Bucket): string {
  const d = new Date(ts * 1000);
  const ymd = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  switch (bucket) {
    case "hourly": return `${ymd} ${pad(d.getHours())}`;
    case "daily": return ymd;
    case "weekly": return `${d.getFullYear()}-${pad(mondayWeek(d))}`;
    case "monthly": return ymd.slice(0, 7);
  }
}

export interface Slot {
  key: string;
  /** First instant of the slot inside the range (unix seconds). */
  start: number;
  data?: TimeseriesBucket;
}

/** Every bucket slot from `from` to `to`, oldest first, with the API rows attached. */
export function buildSlots(from: number, to: number, bucket: Bucket, rows: TimeseriesBucket[]): Slot[] {
  if (to < from) return [];
  const byKey = new Map(rows.map((row) => [bucketKey(row.bucket_start, bucket), row]));
  const step = bucket === "hourly" ? HOUR : DAY;
  const slots: Slot[] = [];
  // Step from `from` in local time: a step never jumps a whole local hour or
  // day (DST included), and repeats of the same key collapse. `to` itself
  // closes the walk so its partial bucket always gets a column.
  const visit = (at: number) => {
    const key = bucketKey(at, bucket);
    if (slots.length && slots[slots.length - 1].key === key) return;
    slots.push({ key, start: at, data: byKey.get(key) });
  };
  for (let t = from; t < to; t += step) visit(t);
  visit(to);
  return slots;
}

export interface Series {
  id: string;
  label: string;
  color: string;
}

export interface Column {
  start: number;
  /** One value per series, in series order. */
  values: number[];
  total: number;
  turns: number;
}

export interface ChartModel {
  series: Series[];
  columns: Column[];
  /** Largest column total (0 without activity). */
  max: number;
  /** Columns with any activity. */
  active: number;
}

/** Token-type colors: fixed slots 1–3 of the validated categorical palette, per mode. */
export const TOKEN_COLORS: Record<"input" | "cached" | "output", { light: string; dark: string }> = {
  input: { light: "#2a78d6", dark: "#3987e5" },
  cached: { light: "#eb6834", dark: "#d95926" },
  output: { light: "#1baf7a", dark: "#199e70" },
};

export function tokenColor(kind: "input" | "cached" | "output", dark: boolean): string {
  return dark ? TOKEN_COLORS[kind].dark : TOKEN_COLORS[kind].light;
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

/** An agent's brand color, lifted on dark surfaces where near-black marks would vanish. */
export function chartAgentColor(agent: string, dark: boolean): string {
  const base = agentColor(agent);
  if (dark && luminance(base) < 0.06) return `color-mix(in oklab, ${base} 40%, #ffffff)`;
  return base;
}

/**
 * Total stacks one layer per agent (heaviest at the base); input / cached /
 * output have no per-agent split in the timeseries, so they draw one layer.
 */
export function buildChart(
  slots: Slot[],
  metric: MetricType,
  unit: Unit,
  rates: AverageRates,
  dark: boolean,
  agentLabel: (agent: string) => string = (agent) => agent,
): ChartModel {
  const rows = slots.flatMap((slot) => (slot.data ? [slot.data] : []));
  let series: Series[];
  let valuesOf: (row: TimeseriesBucket) => number[];
  if (metric === "total") {
    const order = agentOrderOf(rows);
    series = order.map((agent) => ({ id: agent, label: agentLabel(agent), color: chartAgentColor(agent, dark) }));
    // A bucket without a per-agent split still has a total; keep it visible.
    valuesOf = (row) => (row.per_agent.length ? agentStackValues(row, order, unit, rates) : order.map(() => 0));
    if (rows.some((row) => !row.per_agent.length && bucketValue(row, metric, unit, rates) > 0)) {
      series = [...series, { id: "_other", label: "Other", color: dark ? "#8a8984" : "#a3a29d" }];
      const inner = valuesOf;
      valuesOf = (row) => [...inner(row), row.per_agent.length ? 0 : bucketValue(row, metric, unit, rates)];
    }
  } else {
    series = [{ id: metric, label: metric === "cached" ? "Cached" : metric === "input" ? "Input" : "Output", color: tokenColor(metric, dark) }];
    valuesOf = (row) => [bucketValue(row, metric, unit, rates)];
  }

  const columns = slots.map((slot) => {
    const values = slot.data ? valuesOf(slot.data) : series.map(() => 0);
    return { start: slot.start, values, total: values.reduce((sum, v) => sum + v, 0), turns: slot.data?.turns ?? 0 };
  });
  const max = Math.max(0, ...columns.map((column) => column.total));
  return { series, columns, max, active: columns.filter((column) => column.total > 0).length };
}

/** Clean y-axis ticks: 0 … top in `count` equal steps of 1, 2, 2.5 or 5 × 10ⁿ. */
/** A value label shortened for an axis tick: trailing zeros go ("200.00M" → "200M", "$1.50" → "$1.5"). */
export function axisLabel(label: string): string {
  return label.replace(/(\.\d*?)0+(?=\D*$)/, "$1").replace(/\.(?=\D*$)/, "");
}

export function niceTicks(max: number, count = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw) ?? 10 * mag;
  const steps = Math.max(1, Math.ceil(max / step - 1e-9));
  return Array.from({ length: steps + 1 }, (_, i) => i * step);
}

/** Indices of up to `max` evenly spaced x-axis labels, always including both ends. */
export function xLabelIndices(n: number, max: number): number[] {
  if (n <= 0) return [];
  if (n <= max) return Array.from({ length: n }, (_, i) => i);
  const stride = Math.ceil((n - 1) / (max - 1));
  const out: number[] = [];
  for (let i = 0; i < n; i += stride) out.push(i);
  // Drop the last regular tick when it would crowd the final label.
  if (out[out.length - 1] !== n - 1) {
    if (n - 1 - out[out.length - 1] < stride / 2) out.pop();
    out.push(n - 1);
  }
  return out;
}

/** Axis (short) or tooltip (full) label for a slot, in local time like the buckets. */
export function slotLabel(start: number, bucket: Bucket, full: boolean, multiDay = false): string {
  const d = new Date(start * 1000);
  switch (bucket) {
    case "hourly":
      if (full) return `${d.toLocaleDateString(LOCALE, { weekday: "short", month: "short", day: "numeric" })} · ${pad(d.getHours())}:00`;
      // Over several days the date says more than the hour on an axis tick.
      return multiDay ? d.toLocaleDateString(LOCALE, { month: "short", day: "numeric" }) : `${pad(d.getHours())}:00`;
    case "daily":
      return full
        ? d.toLocaleDateString(LOCALE, { weekday: "long", month: "short", day: "numeric" })
        : d.toLocaleDateString(LOCALE, { month: "short", day: "numeric" });
    case "weekly":
      return full
        ? `Week of ${d.toLocaleDateString(LOCALE, { month: "short", day: "numeric", year: "numeric" })}`
        : d.toLocaleDateString(LOCALE, { month: "short", day: "numeric" });
    case "monthly":
      return d.toLocaleDateString(LOCALE, full ? { month: "long", year: "numeric" } : { month: "short" });
  }
}

// ── Heatmap ─────────────────────────────────────────────────────────────

/** Rows Monday-first; the API's weekday is 0 = Sunday. */
export const HEAT_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Ranges up to a week get one row per date; longer ones fold into weekdays. */
const DATE_ROWS_MAX = 7 * DAY + HOUR;

export interface HeatRow {
  /** `12-01` for a date, `Mon` for a weekday. */
  name: string;
  /** The weekday beside a date; empty for weekday rows. */
  sub: string;
  /** 24 turn counts; null for an hour outside the range. */
  cells: (number | null)[];
  total: number;
}

export interface HeatModel {
  rows: HeatRow[];
  total: number;
  /** Turns that reach the deepest color. */
  scale: number;
  peak: { row: number; hour: number; turns: number } | null;
}

/**
 * The deepest color needs at least this many turns in an hour, so a quiet
 * range (a peak of 4) does not paint itself as busy.
 */
const SCALE_FLOOR = 30;

const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Rows for the heatmap: dates in the window for a week or less, else weekdays. */
export function buildHeat(cells: HeatmapCell[], days: HeatmapDayCell[], window?: { from: number; to: number }): HeatModel {
  let rows: HeatRow[];
  if (window && window.to - window.from <= DATE_ROWS_MAX) {
    const byKey = new Map<string, number>();
    for (const cell of days) byKey.set(`${cell.date} ${cell.hour}`, (byKey.get(`${cell.date} ${cell.hour}`) ?? 0) + cell.turns);
    rows = [];
    const first = new Date(window.from * 1000);
    for (let day = new Date(first.getFullYear(), first.getMonth(), first.getDate()); day.getTime() / 1000 <= window.to; day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) {
      const date = ymd(day);
      const hours = Array.from({ length: 24 }, (_, hour) => {
        const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour).getTime() / 1000;
        return start + HOUR > window.from && start <= window.to ? byKey.get(`${date} ${hour}`) ?? 0 : null;
      });
      rows.push({ name: date.slice(5), sub: HEAT_DAYS[(day.getDay() + 6) % 7], cells: hours, total: 0 });
    }
  } else {
    rows = HEAT_DAYS.map((name) => ({ name, sub: "", cells: Array.from({ length: 24 }, () => 0), total: 0 }));
    for (const cell of cells) {
      if (cell.hour < 0 || cell.hour > 23 || cell.weekday < 0 || cell.weekday > 6) continue;
      const row = rows[(cell.weekday + 6) % 7];
      row.cells[cell.hour] = (row.cells[cell.hour] ?? 0) + cell.turns;
    }
  }
  let total = 0;
  let peak: HeatModel["peak"] = null;
  rows.forEach((row, index) => {
    row.total = row.cells.reduce<number>((sum, turns) => sum + (turns ?? 0), 0);
    total += row.total;
    row.cells.forEach((turns, hour) => {
      if (turns && (!peak || turns > peak.turns)) peak = { row: index, hour, turns };
    });
  });
  const top = (peak as HeatModel["peak"])?.turns ?? 0;
  return { rows, total, peak, scale: Math.max(top, SCALE_FLOOR) };
}

/** "12-01 Tue" or "Mon". */
export function heatRowName(row: HeatRow): string {
  return row.sub ? `${row.name} ${row.sub}` : row.name;
}

/** "16:00–17:00". */
export function hourSpan(hour: number): string {
  return `${pad(hour)}:00–${pad((hour + 1) % 24)}:00`;
}

/** Less → More: light to deep blue, per mode. */
export const HEAT_STOPS = {
  light: ["#cde2fb", "#104281"],
  dark: ["#c2dbfa", "#1d4fc4"],
} as const;

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => Math.max(0, Math.min(255, Math.round((c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055) * 255)));

function oklab(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => toLinear(c / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromOklab([L, A, B]: number[]): string {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return `#${[
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034357094 * m + 1.707695618 * s,
  ].map((c) => toSrgb(c).toString(16).padStart(2, "0")).join("")}`;
}

/** The color for `t` (0 = less, 1 = more), mixed evenly to the eye. */
export function heatColor(t: number, dark: boolean): string {
  const [a, b] = (dark ? HEAT_STOPS.dark : HEAT_STOPS.light).map(oklab);
  const k = Math.max(0, Math.min(1, t));
  return fromOklab(a.map((v, i) => v + (b[i] - v) * k));
}

/** Multiplies a hex color's channels, for the shaded sides of a 3D bar. */
export function shadeHex(hex: string, factor: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `#${[(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.max(0, Math.min(255, Math.round(c * factor))).toString(16).padStart(2, "0")).join("")}`;
}

// ── KPIs ────────────────────────────────────────────────────────────────

export interface Delta {
  text: string;
  dir: 1 | -1 | 0;
}

/** Signed change versus the previous window; null when there's nothing to compare. */
export function deltaOf(current: number | undefined, previous: number | undefined): Delta | null {
  if (current == null || previous == null) return null;
  if (previous === 0) return current === 0 ? null : { text: "new", dir: 1 };
  const pct = ((current - previous) / previous) * 100;
  if (Math.abs(pct) < 0.5) return { text: "±0%", dir: 0 };
  return { text: `${pct > 0 ? "+" : "−"}${Math.abs(pct) >= 10 ? Math.round(Math.abs(pct)) : Math.abs(pct).toFixed(1)}%`, dir: pct > 0 ? 1 : -1 };
}

/** Per-hour for a 24h window, per-day otherwise: the unit and how many fit in the window. */
export function rateLabel(rangeSecs: number): { per: string; divisor: number } {
  return rangeSecs <= DAY ? { per: "hour", divisor: rangeSecs / HOUR } : { per: "day", divisor: rangeSecs / DAY };
}

// ── Top list targets ────────────────────────────────────────────────────

interface TaskOwner {
  id: string;
  tasks: { id: string; status: string }[];
  localTask?: { id: string } | null;
}

export type TopTarget =
  | { kind: "task"; projectId: string; taskId: string }
  | { kind: "none"; reason?: string };

/**
 * What a "By task" row opens. Rows come from usage history, so a task may
 * be archived or deleted since; those stay inert and say why. All-projects
 * rows are projects, which carry no task to open.
 */
export function topRowTarget(scope: "global" | "project", rowId: string, project: TaskOwner | null | undefined): TopTarget {
  if (scope !== "project" || !project) return { kind: "none" };
  if (rowId === "_local" || project.localTask?.id === rowId) return { kind: "task", projectId: project.id, taskId: rowId };
  const task = project.tasks.find((item) => item.id === rowId);
  if (!task) return { kind: "none", reason: "This task no longer exists" };
  if (task.status === "archived") return { kind: "none", reason: "This task is archived" };
  return { kind: "task", projectId: project.id, taskId: rowId };
}
