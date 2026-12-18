import { describe, expect, it } from "vitest";
import type { AgentShareItem, KpiData, ModelItem, TimeseriesBucket, TopItem } from "../../api/statistics";
import { computeAverageRates } from "./components/pricing";
import { agentCost, agentStackValues, bucketValue, kpiSplit, kpiValue, valueModels, valueTop } from "./statsModel";

// One agent reports its cost (Claude Code, $0.20), one never does (TraeX).
// TraeX ran two models, in two tasks, on two days.
const models: ModelItem[] = [
  { model: "gpt-5", agent: "traex", tokens: 1_200_000, input_tokens: 200_000, cached_tokens: 900_000, output_tokens: 100_000, turns: 8, cost: 0, unpriced: { input: 200_000, cached: 900_000, output: 100_000 } },
  { model: "gpt-5-mini", agent: "traex", tokens: 600_000, input_tokens: 300_000, cached_tokens: 200_000, output_tokens: 100_000, turns: 4, cost: 0, unpriced: { input: 300_000, cached: 200_000, output: 100_000 } },
  { model: "claude-sonnet-4-5", agent: "claude", tokens: 10_000, input_tokens: 5_000, cached_tokens: 4_000, output_tokens: 1_000, turns: 1, cost: 0.2, unpriced: { input: 0, cached: 0, output: 0 } },
];
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const traexOpen = { input: 500_000, cached: 1_100_000, output: 200_000 };
const kpi: KpiData = {
  turns: 13, tokens_total: 1_810_000, tokens_in: 505_000, tokens_cached: 1_104_000, tokens_out: 201_000,
  agent_compute_secs: 0, avg_tokens_per_turn: 0, avg_duration_secs: 0, p50_duration_secs: 0,
  cost_total: 0.2, unpriced: traexOpen,
};
const agents: AgentShareItem[] = [
  { agent: "traex", turns: 12, tokens: 1_800_000, percent: 92, cost: 0, unpriced: traexOpen },
  { agent: "claude", turns: 1, tokens: 10_000, percent: 8, cost: 0.2, unpriced: { input: 0, cached: 0, output: 0 } },
];
const top: TopItem[] = [
  { id: "a", name: "a", turns: 9, tokens: 1_000_000, input_tokens: 300_000, cached_tokens: 600_000, output_tokens: 100_000, agent_split: [], cost: 0, unpriced: { input: 300_000, cached: 600_000, output: 100_000 } },
  { id: "b", name: "b", turns: 4, tokens: 810_000, input_tokens: 205_000, cached_tokens: 504_000, output_tokens: 101_000, agent_split: [], cost: 0.2, unpriced: { input: 200_000, cached: 500_000, output: 100_000 } },
];
const buckets: TimeseriesBucket[] = [
  { bucket_start: 0, turns: 5, tokens_in: 100_000, tokens_cached: 400_000, tokens_out: 50_000, cost_total: 0, unpriced: { input: 100_000, cached: 400_000, output: 50_000 },
    per_agent: [{ agent: "traex", turns: 5, tokens: 550_000, cost: 0, unpriced: { input: 100_000, cached: 400_000, output: 50_000 } }] },
  { bucket_start: 86_400, turns: 8, tokens_in: 405_000, tokens_cached: 704_000, tokens_out: 151_000, cost_total: 0.2, unpriced: { input: 400_000, cached: 700_000, output: 150_000 },
    per_agent: [
      { agent: "traex", turns: 7, tokens: 1_250_000, cost: 0, unpriced: { input: 400_000, cached: 700_000, output: 150_000 } },
      { agent: "claude", turns: 1, tokens: 10_000, cost: 0.2, unpriced: { input: 0, cached: 0, output: 0 } },
    ] },
];

describe("cost adds up the same in every panel", () => {
  const rates = computeAverageRates(models);
  const modelTotal = sum(valueModels(models, "total", "cost").map((row) => row.displayValue));
  const close = (value: number) => expect(value).toBeCloseTo(modelTotal, 9);

  it("counts the unreported agent in the total, not only the reported one", () => {
    expect(modelTotal).toBeGreaterThan(0.2 + 1);
    close(kpiValue(kpi, "total", "cost", rates));
    const split = kpiSplit(kpi, "cost", rates);
    close(split.input + split.cached + split.output);
  });

  it("agents, tasks and the chart match the models", () => {
    close(sum(agents.map((row) => agentCost(row, rates))));
    close(sum(valueTop(top, "total", "cost", rates).map((row) => row.displayValue)));
    close(sum(buckets.map((b) => bucketValue(b, "total", "cost", rates))));
    close(sum(buckets.flatMap((b) => agentStackValues(b, ["traex", "claude"], "cost", rates))));
  });

  it("keeps a reported cost as reported", () => {
    expect(agentCost(agents[1], rates)).toBe(0.2);
    const claude = valueModels(models, "total", "cost").find((row) => row.agent === "claude");
    expect(claude?.displayValue).toBe(0.2);
  });

  it("falls back to reported-or-estimated for servers without unpriced tokens", () => {
    const old = { ...agents[0], unpriced: undefined };
    expect(agentCost(old, rates)).toBeCloseTo(old.tokens * rates.total, 9);
    expect(kpiValue({ ...kpi, unpriced: undefined }, "total", "cost", rates)).toBe(0.2);
  });
});
