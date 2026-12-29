import { createHash } from "node:crypto";
import { createHttpTransport, proxyEnvironment, type HttpProxyConfig } from "./http-transport.js";
import { isRecord } from "../is-record.js";
import { endpointPrices, type ModelPrices } from "./model-pricing.js";
import { effectiveModel } from "./model-metadata.js";
import { endpointLevels, fitLevel } from "./model-levels.js";
import { modelUserAgent, type ModelClient } from "./model-client.js";
import { endpointLimits, type EndpointLimits } from "./model-limits.js";
import { requestBaseUrl, type ConnectionProfile } from "./connection-profile.js";
import type { FormicandModelApi, PiThinkingLevel } from "./model-settings.js";

type CatalogInput = HttpProxyConfig & {
  model: string;
  baseUrl?: string;
  apiKey?: string;
  api?: FormicandModelApi;
};
/** A model the connection offers, with the reasoning levels its `/models` entry names (#27). */
export interface CatalogModel {
  id: string;
  /** The provider's display name, when its listing has one. */
  name?: string;
  levels?: PiThinkingLevel[];
  reasoning?: boolean;
  /** Context window, largest output and image input, when the entry names them. */
  limits?: EndpointLimits;
  prices?: ModelPrices | null;
}

/** Provider discovery is optional; a failed catalog retains the selected model. */
export async function availableModelIds(input: CatalogInput): Promise<string[]> {
  return (await availableModels(input)).map((model) => model.id);
}

async function fetchCatalog(input: CatalogInput, client?: ModelClient): Promise<CatalogModel[] | undefined> {
  if (!input.baseUrl || !input.apiKey) return undefined;
  const transport = createHttpTransport(proxyEnvironment(input));
  try {
    const anthropic = input.api === "anthropic-messages";
    const root = requestBaseUrl(input.baseUrl, input.api);
    const response = await transport.fetch(`${anthropic ? `${root}/v1` : root}/models`, {
      headers: {
        "user-agent": modelUserAgent(client),
        ...(anthropic
          ? { "x-api-key": input.apiKey, "anthropic-version": "2023-06-01" }
          : { authorization: `Bearer ${input.apiKey}` })
      },
      signal: AbortSignal.timeout(5000),
      redirect: "error"
    });
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    if (!isRecord(body) || !Array.isArray(body.data)) return undefined;
    const entries = body.data
      .filter(isRecord)
      .filter((entry) => {
        const endpoints = entry.supported_endpoint_types;
        return (
          !Array.isArray(endpoints) ||
          endpoints.length === 0 ||
          endpoints.includes(anthropic ? "anthropic" : "openai")
        );
      })
      .map((entry): CatalogModel => {
        const id = typeof entry.id === "string" ? entry.id.trim() : "";
        const levels = endpointLevels(entry);
        const limits = endpointLimits(entry);
        const prices = endpointPrices(entry.pricing);
        const capability = entry.reasoning ?? entry.supports_reasoning;
        const reasoning =
          typeof capability === "boolean"
            ? capability
            : Array.isArray(entry.supported_parameters) && entry.supported_parameters.includes("reasoning")
              ? true
              : undefined;
        const label = entry.display_name ?? entry.name;
        const display = typeof label === "string" ? label.trim().slice(0, 120) : "";
        return {
          id,
          ...(display && display !== id ? { name: display } : {}),
          ...(levels ? { levels } : {}),
          ...(!levels && reasoning !== undefined ? { reasoning } : {}),
          ...(limits ? { limits } : {}),
          ...(prices !== undefined ? { prices } : {})
        };
      })
      .filter(({ id }) => id.length <= 160 && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(id));
    const byId = new Map<string, CatalogModel>();
    for (const entry of entries) {
      const previous = byId.get(entry.id);
      // Gateways can split limits and pricing across rows for the same model.
      if (!previous || entry.levels || entry.limits) byId.set(entry.id, { ...previous, ...entry });
      else if (entry.prices !== undefined) previous.prices = entry.prices;
    }
    return [...byId.values()];
    // eslint-disable-next-line no-restricted-syntax -- 目录发现只是可选的模型列表增强，失败时保留已选模型，请求仍按 input.model 发送
  } catch {
    return undefined;
  } finally {
    await transport.close();
  }
}

/** Cache only the provider's response. A selected id is private to its caller. */
const cache = new Map<string, { at: number; models: CatalogModel[] }>();
const pending = new Map<string, Promise<CatalogModel[] | undefined>>();
const CACHE_MS = 5 * 60_000;

function cacheKey(input: CatalogInput, client: ModelClient = "Formicand") {
  return createHash("sha256")
    .update(
      JSON.stringify([
        client,
        input.api ?? "openai-completions",
        input.baseUrl,
        input.apiKey,
        input.httpProxy,
        input.httpsProxy,
        input.noProxy
      ])
    )
    .digest("hex");
}

function withSelection(input: CatalogInput, entries: CatalogModel[] = []) {
  if (!input.model) return entries;
  const selected = entries.find((entry) => entry.id === input.model) ?? { id: input.model };
  return [selected, ...entries.filter((entry) => entry.id !== input.model)];
}

/** An explicit listing refreshes the same cache used at the next launch. */
export async function availableModels(input: CatalogInput, client?: ModelClient): Promise<CatalogModel[]> {
  const key = cacheKey(input, client);
  let request = pending.get(key);
  if (!request) {
    request = fetchCatalog(input, client)
      .then((models) => {
        if (models) {
          if (!cache.has(key) && cache.size >= 128) cache.delete(cache.keys().next().value ?? "");
          cache.set(key, { at: Date.now(), models });
        }
        return models;
      })
      .finally(() => pending.delete(key));
    pending.set(key, request);
  }
  return withSelection(input, await request);
}

/** For a synchronous view of saved models, never contact a provider or expose its key. */
export function currentCatalog(input: CatalogInput, client?: ModelClient) {
  const hit = cache.get(cacheKey(input, client));
  return hit && Date.now() - hit.at < CACHE_MS ? hit.models : undefined;
}

export async function cachedAvailableModels(
  input: CatalogInput,
  client?: ModelClient
): Promise<CatalogModel[]> {
  const hit = currentCatalog(input, client);
  if (hit) return withSelection(input, hit);
  return availableModels(input, client);
}

export async function modelEntry(input: CatalogInput, client?: ModelClient) {
  const entries = await cachedAvailableModels(input, client);
  return entries.find((entry) => entry.id === input.model);
}

/** Resolve a fresh launch or turn without mutating the saved settings or a turn already in progress. */
export async function withEndpointLimits<
  T extends {
    baseUrl: string;
    apiKey: string;
    model: string;
    profile: ConnectionProfile;
    supportsImages: boolean;
    thinkingLevel: PiThinkingLevel;
    requestedThinkingLevel?: PiThinkingLevel;
  }
>(selection: T, config: HttpProxyConfig = {}): Promise<T & { prices: ModelPrices }> {
  const { baseUrl, model, profile, apiKey } = selection;
  const entry = await modelEntry({ ...config, baseUrl, model, api: profile.api, apiKey });
  const { profile: next, supportsImages, levels, prices } = effectiveModel(selection, entry);
  return {
    ...selection,
    profile: next,
    prices,
    supportsImages,
    thinkingLevel: fitLevel(selection.requestedThinkingLevel ?? selection.thinkingLevel, levels)
  };
}
