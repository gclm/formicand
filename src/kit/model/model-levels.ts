import { isRecord } from "../is-record.js";
import { modelsDevModel } from "./models-dev.js";
import type { PiThinkingLevel } from "./model-settings.js";

/**
 * The reasoning levels a model accepts (#27). Models differ: one offers off,
 * high and max, another only low to high. The levels come from, in order:
 *
 * 1. the provider's own `/models` entry, when it says (`reasoning_levels`,
 *    `supported_reasoning_levels`, `reasoning: false`);
 * 2. the levels chosen on the connection, when they were narrowed;
 * 3. models.dev, at the provider with the connection's address or, when that
 *    one does not list the model, the same model at other providers
 *    (`models-dev.ts`);
 * 4. every level.
 *
 * Only levels Pi can send are kept; anything else a provider names is ignored.
 */
export const ALL_LEVELS: readonly PiThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
];
/** The levels offered when nothing narrows them; `minimal` is kept only for old settings. */
export const DEFAULT_LEVELS: readonly PiThinkingLevel[] = ["off", "low", "medium", "high", "xhigh", "max"];

export type LevelSource = "endpoint" | "catalog" | "manual";
export interface ModelLevels {
  levels: PiThinkingLevel[];
  source: LevelSource;
}

const known = (value: unknown): value is PiThinkingLevel =>
  typeof value === "string" && (ALL_LEVELS as readonly string[]).includes(value);

/** Pi's order, without duplicates or unknown names; undefined when none remain. */
export function orderedLevels(values: readonly unknown[]): PiThinkingLevel[] | undefined {
  const levels = ALL_LEVELS.filter((level) => values.includes(level));
  return levels.length ? levels : undefined;
}

/** What one `/models` entry says about reasoning, or undefined when it says nothing. */
export function endpointLevels(entry: unknown): PiThinkingLevel[] | undefined {
  if (!isRecord(entry)) return undefined;
  const value = entry;
  if (value.reasoning === false || value.supports_reasoning === false) return ["off"];
  const options = Array.isArray(value.reasoning_options) ? value.reasoning_options.filter(isRecord) : [];
  const effort = options.find((item) => item.type === "effort");
  const lists = [
    value.reasoning_levels,
    value.supported_reasoning_levels,
    value.reasoning_supported_efforts,
    effort?.values
  ].filter(Array.isArray);
  for (const list of lists) {
    const names = (list as unknown[]).map((item) =>
      item && typeof item === "object" ? (item as Record<string, unknown>).effort : item
    );
    const levels = orderedLevels(names.filter(known));
    if (levels) return levels;
  }
  return undefined;
}

/** A saved subset can narrow a provider's levels, never add an unsupported one. */
export function modelLevels(
  input: {
    baseUrl: string;
    model: string;
    endpoint?: readonly PiThinkingLevel[];
    manual?: readonly PiThinkingLevel[];
  },
  catalog: readonly PiThinkingLevel[] | null | undefined = modelsDevModel(input.baseUrl, input.model)?.levels
): ModelLevels {
  const { endpoint, manual } = input;
  if (endpoint?.length) {
    const narrowed = endpoint.filter((level) => manual?.includes(level));
    return { levels: narrowed.length ? narrowed : [...endpoint], source: "endpoint" };
  }
  if (manual?.length) return { levels: [...manual], source: "manual" };
  if (catalog) return { levels: [...catalog], source: "catalog" };
  return { levels: [...DEFAULT_LEVELS], source: "manual" };
}

/**
 * The levels a saved model offers: none but off when its service takes no
 * reasoning settings, else the levels chosen on the connection, else what
 * models.dev says, else every level. The composer offers these, and a level
 * chosen elsewhere (a role's or the connection's default) is fitted to them.
 */
export function offeredLevels(
  baseUrl: string,
  model: string,
  settings: {
    supportsReasoningEffort: boolean;
    autoReasoning?: boolean;
    reasoningLevels?: readonly PiThinkingLevel[];
  }
): PiThinkingLevel[] {
  const metadata = modelsDevModel(baseUrl, model);
  const sends = settings.autoReasoning
    ? (metadata?.reasoning ?? settings.supportsReasoningEffort)
    : settings.supportsReasoningEffort;
  if (!sends) return ["off"];
  return [...(settings.reasoningLevels ?? metadata?.levels ?? DEFAULT_LEVELS)];
}

/** The level itself when offered, else the next one up, else the next one down, as Pi clamps. */
export function fitLevel(level: PiThinkingLevel, levels: readonly PiThinkingLevel[]): PiThinkingLevel {
  if (levels.includes(level)) return level;
  const at = ALL_LEVELS.indexOf(level);
  return (
    ALL_LEVELS.slice(at + 1).find((next) => levels.includes(next)) ??
    ALL_LEVELS.slice(0, at)
      .reverse()
      .find((next) => levels.includes(next)) ??
    "off"
  );
}
