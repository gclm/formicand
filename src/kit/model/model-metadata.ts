import type { CatalogModel } from "./model-catalog.js";
import type { ConnectionProfile } from "./connection-profile.js";
import { modelLevels } from "./model-levels.js";
import { applyEndpointLimits, outputLimit, type EndpointLimits } from "./model-limits.js";
import { DEFAULT_CONTEXT_WINDOW, type PiThinkingLevel } from "./model-settings.js";
import { modelsDevModel } from "./models-dev.js";

/** Missing capabilities may fall back to the catalog. An explicit false is authoritative. */
export function resolveModelMetadata(
  baseUrl: string,
  model: string,
  endpoint?: CatalogModel,
  manual?: readonly PiThinkingLevel[]
) {
  const known = modelsDevModel(baseUrl, model);
  const source = (provided: unknown, catalog: unknown) =>
    provided !== undefined ? "endpoint" : catalog !== undefined ? "catalog" : undefined;
  const contextWindow = endpoint?.limits?.contextWindow ?? known?.contextWindow;
  const maxOutputTokens = endpoint?.limits?.maxOutputTokens ?? known?.maxTokens;
  const images = endpoint?.limits?.images ?? known?.images;
  const declared = endpoint?.reasoning ?? endpoint?.levels?.some((level) => level !== "off");
  const reasoning = declared ?? known?.reasoning;
  const limits: EndpointLimits = {
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
    ...(images !== undefined ? { images } : {})
  };
  const catalogLevels = declared && known?.reasoning === false ? undefined : known?.levels;
  const levels = modelLevels({ baseUrl, model, endpoint: endpoint?.levels, manual }, catalogLevels ?? null);
  return {
    name: endpoint?.name ?? known?.name,
    reasoning,
    limits,
    ...levels,
    catalogLevels,
    sources: {
      contextWindow: source(endpoint?.limits?.contextWindow, known?.contextWindow),
      maxTokens: source(endpoint?.limits?.maxOutputTokens, known?.maxTokens),
      images: source(endpoint?.limits?.images, known?.images),
      reasoning: source(declared, known?.reasoning)
    }
  };
}

/** The settings view and a new turn resolve a fresh copy, leaving manual choices and the active turn intact. */
export function effectiveModel(
  selection: { baseUrl: string; model: string; profile: ConnectionProfile; supportsImages: boolean },
  entry?: CatalogModel
) {
  const meta = resolveModelMetadata(
    selection.baseUrl,
    selection.model,
    entry,
    selection.profile.reasoningLevels
  );
  const { profile, supportsImages } = applyEndpointLimits(selection, meta.limits);
  if (profile.autoReasoning && meta.reasoning !== undefined) profile.supportsReasoningEffort = meta.reasoning;
  const levels: PiThinkingLevel[] = profile.supportsReasoningEffort ? meta.levels : ["off"];
  return { profile, supportsImages, levels };
}

/** Keep the advertised maximum separate from the automatic budget used when adding a model. */
export function describeModel(baseUrl: string, entry: CatalogModel) {
  const { name, reasoning, limits } = resolveModelMetadata(baseUrl, entry.id, entry);
  return {
    id: entry.id,
    ...(name && name !== entry.id ? { name } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(limits.images !== undefined ? { images: limits.images } : {}),
    ...(limits.contextWindow ? { contextWindow: limits.contextWindow } : {}),
    ...(limits.maxOutputTokens
      ? {
          maxTokens: limits.maxOutputTokens,
          automaticMaxTokens: outputLimit(
            limits.maxOutputTokens,
            limits.contextWindow ?? DEFAULT_CONTEXT_WINDOW
          )
        }
      : {})
  };
}
