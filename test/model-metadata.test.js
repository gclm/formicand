import assert from "node:assert/strict";
import test from "node:test";
import { brainModel } from "../dist/agent/brain/launch.js";
import { delegatedEnv } from "../dist/src/dashboard/subagent-backend.js";
import {
  availableModels,
  cachedAvailableModels,
  modelEntry,
  withEndpointLimits
} from "../dist/src/kit/model/model-catalog.js";
import { launchPrices } from "../dist/src/kit/model/model-pricing.js";
import { createFormicandModel } from "../dist/src/kit/model/model-profile.js";
import { NEW_CONNECTION_PROFILE } from "../dist/src/kit/model/connection-profile.js";
import { describeModel, resolveModelMetadata } from "../dist/src/kit/model/model-metadata.js";
import { modelsDevModel, trimModelsDev, useModelsDevTable } from "../dist/src/kit/model/models-dev.js";

const api = "openai-completions";
const baseUrl = "https://catalog.example.test/plan/v1";
const model = "example-one";
const connection = { api, model, baseUrl };
const selection = {
  ...connection,
  apiKey: "test-account",
  role: "main",
  source: "host",
  profile: {
    ...NEW_CONNECTION_PROFILE,
    api,
    autoReasoning: true,
    autoLimits: ["contextWindow", "maxTokens", "images"]
  },
  supportsImages: false,
  thinkingLevel: "off",
  requestedThinkingLevel: "medium"
};
const catalog = trimModelsDev({
  fixture: {
    api: baseUrl,
    models: {
      [model]: {
        cost: { input: 1.5, output: 6, cache_read: 0.25, cache_write: 2.5 },
        limit: { context: 128000, output: 18000 },
        modalities: { input: ["text", "image"] },
        reasoning: true,
        reasoning_options: [{ type: "effort", values: ["low", "high"] }]
      },
      unknown: {},
      plain: { reasoning: false, modalities: { input: ["text"] } }
    }
  }
});
function useCatalog(t) {
  useModelsDevTable(catalog);
  t.after(() => useModelsDevTable(undefined));
}

test("missing, explicit false and an unrelated gateway path are distinct", (t) => {
  useCatalog(t);
  assert.deepEqual(modelsDevModel(baseUrl, "unknown"), {});
  assert.deepEqual(modelsDevModel(baseUrl, "plain"), { images: false, reasoning: false, levels: ["off"] });
  const relay = resolveModelMetadata(baseUrl.replace("/plan/", "/other/"), model);
  assert.deepEqual(relay.limits, {});
  assert.deepEqual(relay.prices, {});
  assert.deepEqual(relay.levels, ["off", "low", "high"]);
  assert.equal(
    resolveModelMetadata(baseUrl, "plain", { id: "plain", reasoning: true }).levels.includes("high"),
    true
  );
  const limited = {
    id: model,
    limits: { contextWindow: 64000, maxOutputTokens: 60000, images: false },
    levels: ["low", "high"]
  };
  assert.deepEqual(resolveModelMetadata(baseUrl, model, limited, ["off", "high"]).levels, ["high"]);
  assert.deepEqual(resolveModelMetadata(baseUrl, model, limited, ["off"]).levels, ["low", "high"]);
  const description = describeModel(baseUrl, limited);
  assert.equal(description.maxTokens, 60000);
  assert.equal(description.automaticMaxTokens, 32000);
  assert.equal(brainModel(connection, limited).maxTokens, 32000);
});

test("provider discovery coalesces by account and protocol, retries failures and never shares a selected fallback", async (t) => {
  let count = 0;
  const input = {
    model: "missing-a",
    baseUrl: "https://discovery.example.test",
    apiKey: "sample-account",
    api: "anthropic-messages"
  };
  t.mock.method(globalThis, "fetch", async () => {
    if (++count === 1) return new Response("", { status: 503 });
    return Response.json({
      data: [
        null,
        { id: "chat", supported_endpoint_types: ["openai"] },
        {
          id: "messages",
          supported_endpoint_types: ["anthropic"],
          top_provider: { context_length: 96000, max_completion_tokens: 6000 },
          architecture: { input_modalities: ["text"] },
          reasoning_options: [{ type: "effort", values: ["low", "high"] }]
        }
      ]
    });
  });
  assert.deepEqual(await cachedAvailableModels(input), [{ id: "missing-a" }]);
  const [a, b] = await Promise.all([
    cachedAvailableModels(input),
    cachedAvailableModels({ ...input, model: "missing-b" })
  ]);
  assert.deepEqual(
    a.map((row) => row.id),
    ["missing-a", "messages"]
  );
  assert.deepEqual(
    b.map((row) => row.id),
    ["missing-b", "messages"]
  );
  assert.deepEqual(await modelEntry({ ...input, model: "messages" }), {
    id: "messages",
    levels: ["low", "high"],
    limits: { contextWindow: 96000, maxOutputTokens: 6000, images: false }
  });
  assert.equal(count, 2);
  assert.deepEqual(await cachedAvailableModels({ ...input, api, model: "chat" }), [{ id: "chat" }]);
  await cachedAvailableModels({ ...input, apiKey: "second-account" });
  assert.equal(count, 4);
  await availableModels(input);
  assert.equal(count, 5, "a manual list fetch bypasses the cache");
});

test("Main and both delegated paths use the same facts without altering the launch selection", async (t) => {
  useCatalog(t);
  let data = [{ id: model }];
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }));
  const before = structuredClone(selection);
  const resolved = await withEndpointLimits(selection);
  assert.equal(resolved.profile.mainMaxTokens, 18000);
  assert.equal(resolved.profile.contextWindow, 128000);
  assert.equal(resolved.thinkingLevel, "high");
  assert.equal(resolved.supportsImages, true);
  assert.equal(brainModel(connection, { id: model }).maxTokens, 18000);
  const input = {
    role: "executor",
    delegation: { role: "executor" },
    config: {},
    projectRoot: "/fixture",
    taskId: "task",
    runId: "run",
    agentId: "agent",
    callId: "call",
    grants: [],
    resolveMainModel: () => selection
  };
  for (const bound of [selection, undefined]) {
    const { env, snapshot } = await delegatedEnv(input, bound);
    assert.deepEqual(launchPrices(env), { input: 1.5, output: 6, cacheRead: 0.25, cacheWrite: 2.5 });
    assert.equal(env.FORMICAND_CONTEXT_WINDOW, "128000");
    assert.equal(env.FORMICAND_MAX_TOKENS, "18000");
    assert.equal(env.FORMICAND_SUPPORTS_IMAGES, "1");
    assert.equal(env.FORMICAND_REASONING_EFFORT, "high");
    assert.equal(snapshot.thinkingLevel, "high");
    assert.equal(JSON.stringify(snapshot).includes(selection.apiKey), false);
  }
  data = [{ id: model, reasoning: false, supports_images: false, context_length: 12000 }];
  const [entry] = await availableModels(selection);
  const fresh = await withEndpointLimits(selection);
  assert.equal(fresh.profile.mainMaxTokens, 6000);
  assert.equal(fresh.supportsImages, false);
  assert.equal(fresh.thinkingLevel, "off");
  assert.equal(brainModel(connection, entry).maxTokens, 6000);
  assert.equal(brainModel(connection, entry).images, false);
  assert.equal(resolved.profile.mainMaxTokens, 18000);
  assert.deepEqual(selection, before);
});

test("Pi, Queen and settings agree on per-million rates, manual zeroes and partial provider quotes", async (t) => {
  useCatalog(t);
  const input = {
    ...selection,
    apiKey: "pricing-account",
    profile: { ...selection.profile, priceOverrides: { input: 0 } }
  };
  let pricing = {
    prompt: "0.0000035",
    completion: 1.25e-5,
    input_cache_read: "0",
    input_cache_write: "invalid"
  };
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      data: [
        { id: model, context_length: 48000 },
        { id: model, pricing }
      ]
    })
  );
  const [entry] = await availableModels(input);
  assert.equal(entry.limits.contextWindow, 48000);
  const automatic = { input: 3.5, output: 12.5, cacheRead: 0, cacheWrite: 2.5 };
  assert.deepEqual(describeModel(baseUrl, entry).prices, automatic);
  assert.deepEqual(brainModel(connection, entry).prices, automatic);
  const resolved = await withEndpointLimits(input);
  assert.deepEqual(resolved.prices, { ...automatic, input: 0 });
  assert.deepEqual(
    resolveModelMetadata(baseUrl, model, entry, undefined, input.profile.priceOverrides).priceSources,
    { input: "manual", output: "endpoint", cacheRead: "endpoint", cacheWrite: "catalog" }
  );
  assert.deepEqual(
    createFormicandModel({ ...resolved, supportsReasoningEffort: false }).cost,
    resolved.prices
  );
  pricing = { prompt: "0.000001", input_cache_write: "0.00000009" };
  await availableModels(input);
  assert.deepEqual((await withEndpointLimits(input)).prices, {
    input: 0,
    output: 6,
    cacheRead: 0.25,
    cacheWrite: 0.09
  });
  assert.equal(resolved.prices.output, 12.5);
  for (pricing of [
    { prompt: "-1", completion: "-1" },
    { prompt: "0.008", currency: "EUR" }
  ]) {
    const [dynamic] = await availableModels(input);
    assert.equal(describeModel(baseUrl, dynamic).prices, undefined);
    const choice = await withEndpointLimits(input);
    assert.deepEqual(choice.prices, { input: 0 });
    assert.equal(createFormicandModel({ ...choice, supportsReasoningEffort: false }).cost.output, 0);
  }
  for (const invalid of ["{", "[]", '{"input":-1}', '{"output":1e999}'])
    assert.throws(() => launchPrices({ FORMICAND_MODEL_PRICES: invalid }), /格式不合法/);
});
test("conflicting plans for one endpoint only supply prices they agree on", (t) => {
  const plan = (cost) => ({ api: baseUrl, models: { [model]: { cost } } });
  const free = plan({ input: 0, output: 0, cache_read: 0, cache_write: -5 });
  const metered = plan({ input: 3, output: 15, cache_read: 0, cache_write: 0.1 });
  t.after(() => useModelsDevTable(undefined));
  for (const source of [
    { free, metered },
    { metered, free }
  ]) {
    const table = trimModelsDev(source);
    const before = structuredClone(table);
    useModelsDevTable(table);
    assert.deepEqual(modelsDevModel(baseUrl, model).prices, { cacheRead: 0 });
    assert.deepEqual(table, before);
  }
});
