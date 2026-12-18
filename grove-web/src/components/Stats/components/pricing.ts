import type { ModelItem } from "../../../api/statistics";

export interface ModelRates {
  input: number;      // per token in USD
  cached: number;     // per token in USD
  output: number;     // per token in USD
}

// Pricing per 1M tokens in USD.
//
// NOTE: This table is the fallback used when an agent doesn't report
// `cost_amount` directly. Keep model keys SPECIFIC-FIRST — matching is
// substring-based and we sort by key length descending below, so listing
// "claude-3-5-sonnet" before "claude-3-sonnet" ensures the more-specific
// price wins. New models need to be added explicitly; otherwise they fall
// to DEFAULT_RATES (which under-estimates real costs).
const PRICING_PER_MILLION: Record<string, ModelRates> = {
  // Anthropic — current generation
  "claude-opus-4-7": { input: 15.00, cached: 1.50, output: 75.00 },
  "claude-opus-4-6": { input: 15.00, cached: 1.50, output: 75.00 },
  "claude-opus-4": { input: 15.00, cached: 1.50, output: 75.00 },
  "claude-sonnet-4-6": { input: 3.00, cached: 0.30, output: 15.00 },
  "claude-sonnet-4-5": { input: 3.00, cached: 0.30, output: 15.00 },
  "claude-sonnet-4": { input: 3.00, cached: 0.30, output: 15.00 },
  "claude-haiku-4-5": { input: 1.00, cached: 0.10, output: 5.00 },
  "claude-haiku-4": { input: 1.00, cached: 0.10, output: 5.00 },
  "claude-3-7-sonnet": { input: 3.00, cached: 0.30, output: 15.00 },
  "claude-3-5-sonnet": { input: 3.00, cached: 0.30, output: 15.00 },
  "claude-3-5-haiku": { input: 0.80, cached: 0.08, output: 4.00 },
  "claude-3-opus": { input: 15.00, cached: 1.50, output: 75.00 },
  "claude-3-haiku": { input: 0.25, cached: 0.03, output: 1.25 },
  // Google Gemini
  "gemini-2.5-pro": { input: 1.25, cached: 0.3125, output: 10.00 },
  "gemini-2.5-flash": { input: 0.30, cached: 0.075, output: 2.50 },
  "gemini-1.5-pro": { input: 1.25, cached: 0.3125, output: 5.00 },
  "gemini-1.5-flash": { input: 0.075, cached: 0.01875, output: 0.30 },
  // OpenAI — current generation
  "gpt-5-mini": { input: 0.25, cached: 0.025, output: 2.00 },
  "gpt-5": { input: 1.25, cached: 0.125, output: 10.00 },
  "gpt-4.1-mini": { input: 0.40, cached: 0.10, output: 1.60 },
  "gpt-4.1": { input: 2.00, cached: 0.50, output: 8.00 },
  "gpt-4o-mini": { input: 0.150, cached: 0.075, output: 0.60 },
  "gpt-4o": { input: 2.50, cached: 1.25, output: 10.00 },
  "o3-mini": { input: 1.10, cached: 0.55, output: 4.40 },
  "o3": { input: 2.00, cached: 0.50, output: 8.00 },
  "o1-mini": { input: 3.00, cached: 0.50, output: 12.00 },
  "o1": { input: 15.00, cached: 7.50, output: 60.00 },
  // DeepSeek
  "deepseek-chat": { input: 0.14, cached: 0.014, output: 0.28 },
  "deepseek-coder": { input: 0.14, cached: 0.014, output: 0.28 },
};

// Sort keys by length descending so substring matching prefers the most
// specific entry — without this, `gpt-4o-mini` would match `gpt-4o` first
// (16× over-estimate on mini's cost) and `claude-sonnet-4-5` would match
// `claude-sonnet-4` first, etc.
const PRICING_KEYS_BY_LENGTH = Object.keys(PRICING_PER_MILLION).sort(
  (a, b) => b.length - a.length,
);

const DEFAULT_RATES: ModelRates = {
  input: 1.50 / 1_000_000,
  cached: 0.375 / 1_000_000,
  output: 6.00 / 1_000_000,
};

export function getModelRates(modelName: string): ModelRates {
  const name = modelName.toLowerCase();
  for (const key of PRICING_KEYS_BY_LENGTH) {
    if (name.includes(key)) {
      const rates = PRICING_PER_MILLION[key];
      return {
        input: rates.input / 1_000_000,
        cached: rates.cached / 1_000_000,
        output: rates.output / 1_000_000,
      };
    }
  }
  return DEFAULT_RATES;
}

export interface AverageRates {
  input: number;
  cached: number;
  output: number;
  total: number;
}

/**
 * The period's rates per token type: each model's tokens that came without a
 * reported cost, at that model's rates, averaged. Pricing every other row's
 * unpriced tokens at these makes the rows add up to the models' total.
 */
export function computeAverageRates(models: ModelItem[]): AverageRates {
  const fallbackTotal = (DEFAULT_RATES.input + DEFAULT_RATES.cached + DEFAULT_RATES.output) / 3;
  const sums = { input: [0, 0], cached: [0, 0], output: [0, 0] } as Record<"input" | "cached" | "output", [number, number]>;
  // Without any unpriced tokens (every agent reports cost) the rates only
  // shape how reported cost splits by type, so weigh all tokens instead.
  const anyUnpriced = models.some((m) => (m.unpriced ? m.unpriced.input + m.unpriced.cached + m.unpriced.output > 0 : m.cost <= 0));
  for (const m of models) {
    const rates = getModelRates(m.model || m.agent);
    const all = { input: m.input_tokens, cached: m.cached_tokens, output: m.output_tokens };
    const open = !anyUnpriced ? all : m.unpriced ?? (m.cost > 0 ? { input: 0, cached: 0, output: 0 } : all);
    for (const kind of ["input", "cached", "output"] as const) {
      sums[kind][0] += open[kind];
      sums[kind][1] += open[kind] * rates[kind];
    }
  }
  const rate = (kind: "input" | "cached" | "output") => (sums[kind][0] > 0 ? sums[kind][1] / sums[kind][0] : DEFAULT_RATES[kind]);
  const tokens = sums.input[0] + sums.cached[0] + sums.output[0];
  const cost = sums.input[1] + sums.cached[1] + sums.output[1];
  return {
    input: rate("input"),
    cached: rate("cached"),
    output: rate("output"),
    total: tokens > 0 ? cost / tokens : fallbackTotal,
  };
}
