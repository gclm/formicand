import { isRecord } from "../is-record.js";
import { outputLimit } from "./output-limit.js";
import { RequestInputError } from "../request-input-error.js";
import type { ConnectionProfile } from "./connection-profile.js";
import { DEFAULT_CONTEXT_WINDOW } from "./model-settings.js";

/** The new-connection output default (`NEW_CONNECTION_PROFILE`), kept here to avoid an import cycle. */
const DEFAULT_OUTPUT_TOKENS = 8192;

/**
 * A model's own limits from the provider's `/models` entry (#27): the context
 * window, the largest output and whether it reads images. They are the model's
 * defaults; a value filled in by hand on the connection wins.
 */
export interface EndpointLimits {
  contextWindow?: number;
  maxOutputTokens?: number;
  images?: boolean;
}

/** The connection fields that can follow the endpoint. */
export const LIMIT_FIELDS = ["contextWindow", "maxTokens", "images"] as const;
export type LimitField = (typeof LIMIT_FIELDS)[number];

const positive = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;

/** What one `/models` entry says about its limits, or undefined when it says nothing. */
export function endpointLimits(entry: unknown): EndpointLimits | undefined {
  if (!isRecord(entry)) return undefined;
  const value = entry;
  const nested = (item: unknown) => (isRecord(item) ? item : undefined);
  const top = nested(value.top_provider);
  const contextWindow =
    positive(value.context_window) ??
    positive(value.context_length) ??
    positive(value.max_context_length) ??
    positive(top?.context_length) ??
    positive(value.max_model_len) ??
    positive(value.inputTokenLimit);
  const maxOutputTokens =
    positive(value.max_output_tokens) ??
    positive(value.max_completion_tokens) ??
    positive(value.max_tokens) ??
    positive(top?.max_completion_tokens) ??
    positive(value.outputTokenLimit);
  const input =
    nested(value.modalities)?.input ?? nested(value.architecture)?.input_modalities ?? value.input_modalities;
  const images = Array.isArray(input)
    ? input.includes("image")
    : typeof value.supports_images === "boolean"
      ? value.supports_images
      : undefined;
  const limits: EndpointLimits = {
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
    ...(images === undefined ? {} : { images })
  };
  return Object.keys(limits).length ? limits : undefined;
}

/** A saved choice of which fields follow the endpoint: known names, no repeats. */
export function parseAutoLimits(value: unknown): LimitField[] {
  if (
    !Array.isArray(value) ||
    !value.every((field) => (LIMIT_FIELDS as readonly unknown[]).includes(field)) ||
    new Set(value).size !== value.length
  )
    throw new RequestInputError("autoLimits 只能列出 contextWindow、maxTokens、images");
  return LIMIT_FIELDS.filter((field) => value.includes(field));
}

/**
 * The fields that follow the endpoint. A connection saved before this choice
 * existed counts a field as untouched while it still holds the new-connection
 * default, so a value someone changed by hand keeps winning.
 */
export function autoLimitFields(profile: ConnectionProfile, supportsImages: boolean): LimitField[] {
  if (profile.autoLimits) return profile.autoLimits;
  return LIMIT_FIELDS.filter((field) =>
    field === "contextWindow"
      ? profile.contextWindow === DEFAULT_CONTEXT_WINDOW
      : field === "maxTokens"
        ? profile.mainMaxTokens === DEFAULT_OUTPUT_TOKENS &&
          profile.subagentMaxTokens === DEFAULT_OUTPUT_TOKENS
        : !supportsImages
  );
}

export { outputLimit };

/** A connection's limits for one model, with the endpoint's values where the field follows it. */
export function applyEndpointLimits<T extends { profile: ConnectionProfile; supportsImages: boolean }>(
  selection: T,
  limits: EndpointLimits | undefined
): T {
  if (!limits) return selection;
  const auto = autoLimitFields(selection.profile, selection.supportsImages);
  const profile = { ...selection.profile };
  let supportsImages = selection.supportsImages;
  if (auto.includes("contextWindow") && limits.contextWindow) profile.contextWindow = limits.contextWindow;
  if (auto.includes("maxTokens")) {
    profile.mainMaxTokens = outputLimit(
      limits.maxOutputTokens ?? profile.mainMaxTokens,
      profile.contextWindow
    );
    profile.subagentMaxTokens = outputLimit(
      limits.maxOutputTokens ?? profile.subagentMaxTokens,
      profile.contextWindow
    );
  }
  if (auto.includes("images") && limits.images !== undefined) supportsImages = limits.images;
  return { ...selection, profile, supportsImages };
}
