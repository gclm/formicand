import { isRecord } from "../is-record.js";
import { RequestInputError } from "../request-input-error.js";

/** USD per million tokens. Zero is an explicit rate, missing means unquoted. */
export const PRICE_FIELDS = ["input", "output", "cacheRead", "cacheWrite"] as const;
type PriceField = (typeof PRICE_FIELDS)[number];
export type ModelPrices = Partial<Record<PriceField, number>>;
export type ModelPriceSources = Partial<Record<PriceField, "manual" | "endpoint" | "catalog">>;

function rate(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
  );
}

export function validPrices(value: unknown): value is ModelPrices {
  return (
    isRecord(value) &&
    Object.entries(value).every(([name, v]) => PRICE_FIELDS.some((field) => field === name) && rate(v))
  );
}

/** Null or an empty set restores discovery for all four rates. */
export function parsePriceOverrides(value: unknown): ModelPrices | undefined {
  if (value === undefined || value === null) return undefined;
  if (!validPrices(value)) throw new RequestInputError("模型单价须为非负数字，单位为美元/百万 tokens");
  return Object.keys(value).length ? value : undefined;
}

export function catalogPrices(cost: unknown): ModelPrices | undefined {
  if (!isRecord(cost)) return undefined;
  const prices: ModelPrices = {};
  if (rate(cost.input)) prices.input = cost.input;
  if (rate(cost.output)) prices.output = cost.output;
  if (rate(cost.cache_read)) prices.cacheRead = cost.cache_read;
  if (rate(cost.cache_write)) prices.cacheWrite = cost.cache_write;
  return Object.keys(prices).length ? prices : undefined;
}

/** OpenRouter-compatible /models quotes USD per token, often as decimal strings.
 * A dynamic router (-1) or a different currency has no comparable fixed quote. */
export function endpointPrices(pricing: unknown): ModelPrices | null | undefined {
  if (!isRecord(pricing)) return undefined;
  if (
    (pricing.currency !== undefined && pricing.currency !== "USD") ||
    [pricing.prompt, pricing.completion].some((value) => value === -1 || value === "-1")
  )
    return null;
  const prices: ModelPrices = {};
  const keys = {
    input: "prompt",
    output: "completion",
    cacheRead: "input_cache_read",
    cacheWrite: "input_cache_write"
  };
  for (const field of PRICE_FIELDS) {
    const raw = pricing[keys[field]];
    const token =
      typeof raw === "string" && /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) ? Number(raw) : raw;
    if (rate(token)) {
      const million = Number((token * 1_000_000).toPrecision(15));
      if (rate(million)) prices[field] = million;
    }
  }
  return Object.keys(prices).length ? prices : undefined;
}

export function resolvePrices(catalog?: ModelPrices, endpoint?: ModelPrices | null, manual?: ModelPrices) {
  const prices: ModelPrices = {};
  const priceSources: ModelPriceSources = {};
  for (const field of PRICE_FIELDS) {
    const value = manual?.[field] ?? endpoint?.[field] ?? (endpoint === null ? undefined : catalog?.[field]);
    if (value === undefined) continue;
    prices[field] = value;
    priceSources[field] =
      manual?.[field] !== undefined ? "manual" : endpoint?.[field] !== undefined ? "endpoint" : "catalog";
  }
  return { prices, priceSources };
}

export function launchPrices(env: NodeJS.ProcessEnv): ModelPrices | undefined {
  const raw = env.FORMICAND_MODEL_PRICES;
  if (raw === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (validPrices(value)) return value;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw new RequestInputError("FORMICAND_MODEL_PRICES 格式不合法");
}
