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
