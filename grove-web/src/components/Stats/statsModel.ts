/**
 * Statistics value model shared by the Workbench page and Orbit's
 * Statistics page: range/bucket presets and the token-or-cost value of
 * each API row under a metric. Everything here is pure.
 *
 * Cost: what agents reported, plus the turns they reported none for,
 * estimated from the pricing table (see ./components/pricing.ts).
 */

import type {
  Bucket,
  KpiData,
  ModelItem,
  TimeseriesBucket,
  TopItem,
  Unpriced,
} from "../../api/statistics";
import { getModelRates, type AverageRates } from "./components/pricing";

export type MetricType = "total" | "input" | "cached" | "output";
export type Unit = "token" | "cost";
export type Scope = "global" | "project";

// ── Range & bucket presets ──────────────────────────────────────────────

export type RangeId = "24h" | "7d" | "30d" | "90d" | "1y";

export const RANGE_SECS: Record<RangeId, number> = {
  "24h": 24 * 3600,
  "7d": 7 * 24 * 3600,
  "30d": 30 * 24 * 3600,
  "90d": 90 * 24 * 3600,
  "1y": 365 * 24 * 3600,
};

export const RANGE_OPTIONS: { id: RangeId; label: string }[] = [
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
  { id: "90d", label: "90d" },
  { id: "1y", label: "1y" },
];

export const BUCKET_OPTIONS: { id: Bucket; label: string }[] = [
  { id: "hourly", label: "Hourly" },
  { id: "daily", label: "Daily" },
  { id: "weekly", label: "Weekly" },
  { id: "monthly", label: "Monthly" },
];

/**
 * Bucket compatibility matrix:
 *   - 24h: only Hourly makes sense (Daily would be 1 point)
 *   - 7d:  Hourly produces 168 buckets — fine. Daily preferred. Weekly/Monthly too coarse.
 *   - 30d: Hourly = 720 buckets, allowed but heavy. Daily/Weekly are sweet spot.
 *   - 90d: Hourly disabled (renders too many points). Daily/Weekly/Monthly OK.
 *   - 1y:  Hourly disabled. Daily allowed but dense. Weekly/Monthly preferred.
 */
export const ALLOWED_BUCKETS: Record<RangeId, Bucket[]> = {
  "24h": ["hourly"],
  "7d": ["hourly", "daily"],
  "30d": ["hourly", "daily", "weekly"],
  "90d": ["daily", "weekly", "monthly"],
  "1y": ["daily", "weekly", "monthly"],
};

export const DEFAULT_BUCKET: Record<RangeId, Bucket> = {
  "24h": "hourly",
  "7d": "daily",
  "30d": "daily",
  "90d": "weekly",
  "1y": "monthly",
};

// ── Values ──────────────────────────────────────────────────────────────
//
// One rule for cost everywhere: what the agents reported, plus the tokens of
// turns that came without a cost, priced at the rates. The page prices those
// tokens at the period's average rates (taken from the models), so the
// models, the agents, the tasks, the chart and the total all add up to the
// same amount.

type Rates = { input: number; cached: number; output: number };
type Split = { input: number; cached: number; output: number };

const ZERO: Split = { input: 0, cached: 0, output: 0 };

/**
 * The tokens left to price. Older servers send no `unpriced`: there a row
 * with a reported cost counts as priced and one without as not.
 */
function unpricedOf(cost: number, unpriced: Unpriced | undefined, tokens: Split): Split {
  return unpriced ?? (cost > 0 ? ZERO : tokens);
}

/** Cost of `tokens` at `rates`, per token type. */
function priceOf(tokens: Split, rates: Rates): Split {
  return { input: tokens.input * rates.input, cached: tokens.cached * rates.cached, output: tokens.output * rates.output };
}

/**
 * A row's cost by token type: its unpriced tokens at `rates`, plus the
 * reported cost spread over the rest of its tokens by what they would cost.
 */
export function costSplit(tokens: Split, cost: number, unpriced: Unpriced | undefined, rates: Rates): Split {
  const open = unpricedOf(cost, unpriced, tokens);
  const out = priceOf(open, rates);
  if (cost > 0) {
    const priced = priceOf({
      input: Math.max(0, tokens.input - open.input),
      cached: Math.max(0, tokens.cached - open.cached),
      output: Math.max(0, tokens.output - open.output),
    }, rates);
    const weight = priced.input + priced.cached + priced.output;
    out.input += weight > 0 ? (cost * priced.input) / weight : cost / 3;
    out.cached += weight > 0 ? (cost * priced.cached) / weight : cost / 3;
    out.output += weight > 0 ? (cost * priced.output) / weight : cost / 3;
  }
  return out;
}

/** Whole cost of a row that has no token split (an agent's share). */
export function agentCost(row: { cost: number; tokens: number; unpriced?: Unpriced }, rates: AverageRates): number {
  if (row.unpriced) {
    const open = priceOf(row.unpriced, rates);
    return row.cost + open.input + open.cached + open.output;
  }
  return row.cost > 0 ? row.cost : row.tokens * rates.total;
}

function pick(split: Split, metricType: MetricType): number {
  return metricType === "total" ? split.input + split.cached + split.output : split[metricType];
}

/** A period's KPI value for the metric, in tokens or cost. */
export function kpiValue(
  k: KpiData | undefined,
  metricType: MetricType,
  unit: Unit,
  averageRates: AverageRates,
): number {
  if (!k) return 0;
  if (unit === "cost") return pick(kpiSplit(k, unit, averageRates), metricType);
  return metricType === "total" ? k.tokens_total : pick({ input: k.tokens_in, cached: k.tokens_cached, output: k.tokens_out }, metricType);
}

/** Input / cached / output parts of a period, in tokens or cost. */
export function kpiSplit(
  kpi: KpiData,
  unit: Unit,
  averageRates: AverageRates,
): { input: number; cached: number; output: number } {
  const tokens = { input: kpi.tokens_in, cached: kpi.tokens_cached, output: kpi.tokens_out };
  return unit === "cost" ? costSplit(tokens, kpi.cost_total, kpi.unpriced, averageRates) : tokens;
}

/** A timeseries bucket's value for the metric (single layer, all agents). */
export function bucketValue(b: TimeseriesBucket, m: MetricType, u: Unit, r: AverageRates): number {
  const tokens = { input: b.tokens_in, cached: b.tokens_cached, output: b.tokens_out };
  return pick(u === "cost" ? costSplit(tokens, b.cost_total, b.unpriced, r) : tokens, m);
}

/** Agents ordered by total tokens across the series, heaviest first. */
export function agentOrderOf(buckets: TimeseriesBucket[]): string[] {
  const totals = new Map<string, number>();
  for (const b of buckets) {
    for (const a of b.per_agent) {
      totals.set(a.agent, (totals.get(a.agent) ?? 0) + a.tokens);
    }
  }
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k);
}

/** Per-agent values of one bucket, in `agentOrder`, for the Total metric. */
export function agentStackValues(
  b: TimeseriesBucket,
  agentOrder: string[],
  unit: Unit,
  averageRates: AverageRates,
): number[] {
  const map = new Map(b.per_agent.map((a) => [a.agent, a]));
  return agentOrder.map((agent) => {
    const row = map.get(agent);
    if (!row) return 0;
    return unit === "cost" ? agentCost(row, averageRates) : row.tokens;
  });
}

export interface ValuedRow {
  v_total: number;
  v_in: number;
  v_cached: number;
  v_out: number;
  /** The metric's value — what the row is ranked and drawn by. */
  displayValue: number;
}

function valued(
  row: { tokens: number; input_tokens: number; cached_tokens: number; output_tokens: number; cost: number; unpriced?: Unpriced },
  rates: Rates,
  metricType: MetricType,
  unit: Unit,
): ValuedRow {
  const tokens = { input: row.input_tokens, cached: row.cached_tokens, output: row.output_tokens };
  const split = unit === "cost" ? costSplit(tokens, row.cost, row.unpriced, rates) : tokens;
  const v_total = unit === "cost" ? split.input + split.cached + split.output : row.tokens;
  const displayValue = metricType === "total" ? v_total : split[metricType];
  return { v_total, v_in: split.input, v_cached: split.cached, v_out: split.output, displayValue };
}

/** Models valued at their own rates, largest first. */
export function valueModels(items: ModelItem[], metricType: MetricType, unit: Unit): (ModelItem & ValuedRow)[] {
  const enriched = items.map((it) => ({ ...it, ...valued(it, getModelRates(it.model || it.agent), metricType, unit) }));
  return enriched.sort((a, b) => b.displayValue - a.displayValue);
}

/** Top projects / tasks valued at the period's average rates, largest first. */
export function valueTop(items: TopItem[], metricType: MetricType, unit: Unit, averageRates: AverageRates): (TopItem & ValuedRow)[] {
  const enriched = items.map((it) => ({ ...it, ...valued(it, averageRates, metricType, unit) }));
  return enriched.sort((a, b) => b.displayValue - a.displayValue);
}
