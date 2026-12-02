import { describe, expect, it } from "vitest";
import type { TimeseriesBucket } from "../../api/statistics";
import { computeAverageRates } from "../../components/Stats/components/pricing";
import {
  axisLabel,
  bucketKey,
  buildChart,
  buildHeat,
  HEAT_STOPS,
  heatColor,
  heatRowName,
  hourSpan,
  buildSlots,
  deltaOf,
  niceTicks,
  xLabelIndices,
} from "./statisticsView";

const ts = (iso: string) => Date.parse(iso) / 1000;
const row = (iso: string, perAgent: [string, number][], turns = 1): TimeseriesBucket => ({
  bucket_start: ts(iso),
  turns,
  tokens_in: perAgent.reduce((sum, [, n]) => sum + n, 0),
  tokens_cached: 0,
  tokens_out: 0,
  cost_total: 0,
  per_agent: perAgent.map(([agent, tokens]) => ({ agent, tokens, turns: 1, cost: 0 })),
});
const rates = computeAverageRates([]);

describe("bucketKey", () => {
  it("matches SQLite strftime in local time", () => {
    expect(bucketKey(ts("2026-11-01T23:30:00"), "hourly")).toBe("2026-11-01 23");
    expect(bucketKey(ts("2026-11-01T23:30:00"), "daily")).toBe("2026-11-01");
    expect(bucketKey(ts("2026-11-01T23:30:00"), "monthly")).toBe("2026-11");
    // %W: Jan 1 2026 is a Thursday, so it sits in week 00 until Monday Jan 5.
    expect(bucketKey(ts("2026-01-04T12:00:00"), "weekly")).toBe("2026-00");
    expect(bucketKey(ts("2026-01-05T00:00:00"), "weekly")).toBe("2026-01");
    expect(bucketKey(ts("2026-11-01T12:00:00"), "weekly")).toBe("2026-43");
  });
});

describe("buildSlots", () => {
  it("zero-fills every bucket of the window and attaches the API rows", () => {
    const from = ts("2026-10-26T10:00:00");
    const to = ts("2026-11-01T10:00:00");
    const slots = buildSlots(from, to, "daily", [row("2026-11-01T00:20:00", [["codex", 500]])]);
    expect(slots).toHaveLength(7);
    expect(slots[0]).toMatchObject({ key: "2026-10-26", start: from });
    expect(slots[6].key).toBe("2026-11-01");
    expect(slots.filter((slot) => slot.data)).toHaveLength(1);
  });

  it("collapses days into week and month slots", () => {
    const from = ts("2026-10-01T00:00:00");
    const to = ts("2026-11-01T00:00:00");
    expect(buildSlots(from, to, "monthly", []).map((slot) => slot.key)).toEqual(["2026-10", "2026-11"]);
    expect(buildSlots(from, to, "weekly", []).length).toBe(5);
    expect(buildSlots(from, from + 24 * 3600 - 1, "hourly", [])).toHaveLength(24);
  });
});

describe("buildChart", () => {
  const slots = buildSlots(ts("2026-10-30T00:00:00"), ts("2026-11-01T12:00:00"), "daily", [
    row("2026-10-30T09:00:00", [["claude", 100], ["codex", 300]], 3),
    row("2026-11-01T09:00:00", [["codex", 50]]),
  ]);

  it("stacks Total per agent, heaviest agent first", () => {
    const chart = buildChart(slots, "total", "token", rates, false);
    expect(chart.series.map((s) => s.id)).toEqual(["codex", "claude"]);
    expect(chart.columns.map((c) => c.values)).toEqual([[300, 100], [0, 0], [50, 0]]);
    expect(chart.columns.map((c) => c.turns)).toEqual([3, 0, 1]);
    expect(chart.max).toBe(400);
    expect(chart.active).toBe(2);
  });

  it("draws a single layer for one token type", () => {
    const chart = buildChart(slots, "input", "token", rates, true);
    expect(chart.series).toHaveLength(1);
    expect(chart.columns.map((c) => c.total)).toEqual([400, 0, 50]);
  });

  it("keeps a bucket's total when it has no per-agent split", () => {
    const bare = { ...row("2026-10-31T09:00:00", [["x", 70]]), per_agent: [] };
    const chart = buildChart(buildSlots(ts("2026-10-31T00:00:00"), ts("2026-10-31T12:00:00"), "daily", [bare]), "total", "token", rates, false);
    expect(chart.series.map((s) => s.id)).toEqual(["_other"]);
    expect(chart.columns[0].total).toBe(70);
  });
});

describe("axes", () => {
  it("rounds the top tick up to a clean step", () => {
    expect(niceTicks(538_300)).toEqual([0, 200_000, 400_000, 600_000]);
    expect(niceTicks(400)).toEqual([0, 100, 200, 300, 400]);
    expect(niceTicks(0)).toEqual([0, 1]);
  });

  it("spaces x labels and keeps both ends", () => {
    expect(xLabelIndices(7, 7)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const many = xLabelIndices(168, 7);
    expect(many[0]).toBe(0);
    expect(many[many.length - 1]).toBe(167);
    expect(many.length).toBeLessThanOrEqual(8);
  });
});

describe("heatmap", () => {
  const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime() / 1000;

  it("folds long ranges into Monday-first weekdays and finds the peak", () => {
    const heat = buildHeat([{ weekday: 0, hour: 0, turns: 4 }, { weekday: 1, hour: 9, turns: 12 }], [], { from: 0, to: 30 * 86400 });
    expect(heat.rows.map((row) => row.name)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(heat.rows[6].cells[0]).toBe(4);
    expect(heat.rows[0].cells[9]).toBe(12);
    expect(heat.total).toBe(16);
    expect(heat.peak).toEqual({ row: 0, hour: 9, turns: 12 });
    expect(buildHeat([], [], undefined).peak).toBeNull();
  });

  it("shows only the dates a 24h window touches, hiding hours outside it", () => {
    const window = { from: local(2026, 12, 1, 9, 20), to: local(2026, 12, 2, 9, 20) };
    const heat = buildHeat([], [{ date: "2026-12-01", hour: 16, turns: 7 }, { date: "2026-12-02", hour: 3, turns: 2 }], window);
    expect(heat.rows.map((row) => `${row.name} ${row.sub}`)).toEqual(["12-01 Tue", "12-02 Wed"]);
    expect(heat.rows[0].cells[8]).toBeNull();
    expect(heat.rows[0].cells[9]).toBe(0);
    expect(heat.rows[0].cells[16]).toBe(7);
    expect(heat.rows[1].cells[9]).toBe(0);
    expect(heat.rows[1].cells[10]).toBeNull();
    expect(heat.rows[1].total).toBe(2);
    expect(heatRowName(heat.rows[0])).toBe("12-01 Tue");
  });

  it("gives a week one row per date", () => {
    const heat = buildHeat([], [], { from: local(2026, 11, 25, 9), to: local(2026, 12, 2, 9) });
    expect(heat.rows).toHaveLength(8);
    expect(heat.rows[0].name).toBe("11-25");
  });

  it("scales color to the peak, but never below a floor", () => {
    expect(buildHeat([{ weekday: 1, hour: 9, turns: 4 }], [], undefined).scale).toBe(30);
    expect(buildHeat([{ weekday: 1, hour: 9, turns: 46 }], [], undefined).scale).toBe(46);
  });

  it("mixes from the Less color to the More color", () => {
    expect(heatColor(0, true)).toBe(HEAT_STOPS.dark[0]);
    expect(heatColor(1, true)).toBe(HEAT_STOPS.dark[1]);
    expect(heatColor(1, false)).toBe(HEAT_STOPS.light[1]);
    expect(heatColor(0.5, true)).not.toBe(heatColor(0.6, true));
    expect(hourSpan(23)).toBe("23:00–00:00");
  });
});

describe("deltaOf", () => {
  it("signs the change versus the previous window", () => {
    expect(deltaOf(118, 100)).toEqual({ text: "+18%", dir: 1 });
    expect(deltaOf(95, 100)).toEqual({ text: "−5.0%", dir: -1 });
    expect(deltaOf(5, 0)).toEqual({ text: "new", dir: 1 });
    expect(deltaOf(0, 0)).toBeNull();
    expect(deltaOf(5, undefined)).toBeNull();
  });
});

describe("axisLabel", () => {
  it("drops trailing zeros but keeps the unit", () => {
    expect(axisLabel("200.00M")).toBe("200M");
    expect(axisLabel("1.50M")).toBe("1.5M");
    expect(axisLabel("$500.00")).toBe("$500");
    expect(axisLabel("$1.5k")).toBe("$1.5k");
    expect(axisLabel("$0.250")).toBe("$0.25");
    expect(axisLabel("100")).toBe("100");
  });
});
