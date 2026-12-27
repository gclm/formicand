import {
  clampThinkingLevel,
  getCurrentTools,
  type Model,
  type Api,
  type ProviderStreams
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { createHttpTransport } from "./http-transport.js";
import { withModelCache } from "./model-cache.js";
import { modelUserAgent, type ModelClient } from "./model-client.js";
import { needsResponsesForTools } from "./openai-tools.js";
import type { FormicandModelApi, PiThinkingLevel } from "./model-settings.js";

/** Use the same capability clamping as the Pi coding-agent Main session. */
export function modelThinkingLevel(model: Model<Api>, level: PiThinkingLevel): PiThinkingLevel {
  return clampThinkingLevel(model, level);
}

/** Shared serialization policy for both apps' sessions, background requests and probes. */
export function createModelStreams(
  api: FormicandModelApi,
  { client, ...cache }: { client?: ModelClient; supportsPromptCacheKey: boolean; sessionId?: string } = {
    supportsPromptCacheKey: false
  }
): ProviderStreams {
  const userAgent = { custom: modelUserAgent(client) };
  // Cache keys and usage counters are OpenAI wire fields; Anthropic requests go to Pi unchanged.
  const streams =
    api === "anthropic-messages"
      ? anthropicMessagesApi()
      : withModelCache(api === "openai-responses" ? openAIResponsesApi() : openAICompletionsApi(), cache);
  let responses: ProviderStreams | undefined;
  const wrap =
    (method: "stream" | "streamSimple"): ProviderStreams["streamSimple"] =>
    (model, context, options) => {
      let selected = streams;
      if (needsResponsesForTools(model) && getCurrentTools(context.messages).length) {
        responses ??= withModelCache(openAIResponsesApi(), cache);
        selected = responses;
        const compat = model.compat;
        model = {
          ...model,
          api: "openai-responses",
          reasoning: !(
            compat &&
            "supportsReasoningEffort" in compat &&
            compat.supportsReasoningEffort === false
          ),
          // Let Pi emit strict:false for ordinary tools. Omission can make
          // Responses turn optional parameters into required fields.
          compat: { supportsDeveloperRole: false, supportsStrictMode: true }
        };
      }
      return selected[method](
        {
          ...model,
          // Pi uses null both to hide a selectable level and to omit its wire value.
          // Keep off selectable in the registered model; apply null only at serialization.
          thinkingLevelMap: { ...model.thinkingLevelMap, off: null }
        },
        context,
        { ...options, identity: { ...options?.identity, userAgent } }
      );
    };
  return { ...streams, stream: wrap("stream"), streamSimple: wrap("streamSimple") };
}

/** One isolated text response. No session history, tools, credentials inherited from a provider, or tool loop. */
export async function completeWithoutTools(
  model: Model<FormicandModelApi>,
  input: { client: ModelClient; apiKey: string; systemPrompt: string; text: string; signal: AbortSignal }
) {
  const transport = createHttpTransport();
  try {
    const streams = createModelStreams(model.api, { client: input.client, supportsPromptCacheKey: false });
    const response = await streams
      .streamSimple(
        model,
        normalizeContext({
          systemPrompt: input.systemPrompt,
          messages: [{ role: "user", content: input.text, timestamp: Date.now() }]
        }),
        {
          apiKey: input.apiKey,
          signal: input.signal,
          maxTokens: Math.min(8192, model.maxTokens),
          maxRetries: 0,
          fetch: (request, init) => transport.fetch(request, init)
        }
      )
      .result();
    if (response.stopReason !== "stop" || response.content.some((part) => part.type === "toolCall"))
      throw new Error("模型未返回完整文本");
    return response.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
  } finally {
    await transport.close();
  }
}
