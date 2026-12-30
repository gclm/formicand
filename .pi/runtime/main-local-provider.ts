import { randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type ProviderStreams
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isRecord } from "../../dist/src/kit/is-record.js";
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS } from "../../dist/src/kit/model/model-settings.js";
import { LocalFailure, mainLocalProvider, type LocalLaunch } from "../../dist/src/local-agents/launch.js";
import {
  mainInput,
  mainTools,
  mainWindowStart,
  activeCall,
  toolReply
} from "../../dist/src/local-agents/main-context.js";
import { startLocalTurn, type MainTurn } from "../../dist/src/local-agents/main-turn.js";
import { PROGRAM_LABELS } from "../../dist/src/local-agents/selection.js";

const activity = channel("formicand.main.local");

function responseStream(stream: AssistantMessageEventStream, message: AssistantMessage) {
  const blocks = message.content;
  function endBlock() {
    const last = blocks.at(-1);
    const contentIndex = blocks.length - 1;
    if (last?.type === "text")
      stream.push({ type: "text_end", contentIndex, content: last.text, partial: message });
    if (last?.type === "thinking")
      stream.push({ type: "thinking_end", contentIndex, content: last.thinking, partial: message });
  }
  function append(delta: string, thinking = false) {
    const type = thinking ? "thinking" : "text";
    if (blocks.at(-1)?.type !== type) {
      endBlock();
      blocks.push(thinking ? { type: "thinking", thinking: "" } : { type: "text", text: "" });
      stream.push({
        type: thinking ? "thinking_start" : "text_start",
        contentIndex: blocks.length - 1,
        partial: message
      });
    }
    const block = blocks.at(-1);
    if (block?.type === "text") block.text += delta;
    if (block?.type === "thinking") block.thinking += delta;
    stream.push({
      type: thinking ? "thinking_delta" : "text_delta",
      contentIndex: blocks.length - 1,
      delta,
      partial: message
    });
  }
  function event(raw: Record<string, unknown>) {
    const delta = raw.assistantMessageEvent;
    if (raw.type === "message_update" && isRecord(delta) && typeof delta.delta === "string")
      append(delta.delta, delta.type === "thinking_delta");
    if (raw.type === "message_end" && isRecord(raw.message) && isRecord(raw.message.usage)) {
      const usage = raw.message.usage;
      for (const key of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const)
        if (typeof usage[key] === "number") message.usage[key] += usage[key];
      if (isRecord(usage.cost) && typeof usage.cost.total === "number")
        message.usage.cost.total += usage.cost.total;
    }
    if (typeof raw.type === "string" && raw.type.startsWith("tool_execution_")) {
      // Only native tools reach this path. Pi emits its own events for MCP requests.
      activity.publish(raw);
    }
  }
  function finish(answer: string) {
    const last = blocks.at(-1);
    if (answer && last?.type !== "text") append(answer);
    else if (answer && last?.type === "text" && answer.startsWith(last.text) && answer !== last.text)
      append(answer.slice(last.text.length));
    endBlock();
    // Some CLIs also stream status text. Their completed reply is authoritative.
    if (answer)
      message.content = [
        ...blocks.filter((block) => block.type === "thinking"),
        { type: "text", text: answer }
      ];
    stream.push({ type: "done", reason: "stop", message });
  }
  return { event, finish, endBlock };
}

type Location = Pick<MainTurn, "cwd" | "scope">;
type NativeTurn = Location & {
  windowStart: number;
  process: ReturnType<typeof startLocalTurn>;
  responseId: string;
  pending?: string;
  known: Set<string>;
};

/** A native exchange can span several Pi requests. Yield one tool call to Pi,
 * then answer the waiting MCP client from the following request's transcript. */
export function registerMainLocalProvider(
  pi: ExtensionAPI,
  input: {
    launch: LocalLaunch;
    workspaceRoot: string;
    taskId: string;
    runId: string;
    location(): Location;
  }
) {
  const { launch, workspaceRoot, taskId, runId } = input;
  const provider = mainLocalProvider(launch.program);
  let active: NativeTurn | undefined;
  let closing: Promise<void> | undefined;
  function close() {
    if (active) {
      closing = active.process.close();
      active = undefined;
    }
    return closing;
  }
  pi.on("agent_settled", close);
  pi.on("session_shutdown", close);

  const streamSimple: ProviderStreams["streamSimple"] = (model, context, options) => {
    const stream = createAssistantMessageEventStream();
    const message: AssistantMessage = {
      role: "assistant",
      api: model.api,
      provider,
      model: model.id,
      timestamp: Date.now(),
      content: [],
      stopReason: "stop",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
      }
    };
    const response = responseStream(stream, message);
    const signal = options?.signal;
    let owner = false;
    const cancel = () => {
      if (owner) void close();
    };
    async function run() {
      signal?.throwIfAborted();
      const { messages } = context;
      const tools = getCurrentTools(messages);
      if (!tools.length) throw new LocalFailure("本机程序只处理主对话，请为辅助任务配置 API 模型。");
      owner = true;
      const location = input.location();
      // A tool can move Maestro into another checkout or a fresh context
      // window. Retire the old process before it runs another native command.
      if (
        active &&
        (active.cwd !== location.cwd ||
          active.scope !== location.scope ||
          active.windowStart !== mainWindowStart(messages))
      )
        await close();
      signal?.throwIfAborted();
      if (active?.pending) {
        const turn = active;
        const result = toolReply(messages, active.pending, tools, active.known);
        if (!result) throw new LocalFailure("本机程序没有收到上一步的工具结果，请重新发送。");
        const id = active.pending;
        await options?.onPayload?.({ id, result }, model);
        signal?.throwIfAborted();
        turn.process.result(id, result);
        turn.pending = undefined;
      } else {
        const request = { prompt: getCurrentSystemPrompt(messages), ...mainInput(messages) };
        const payload = await options?.onPayload?.(request, model);
        signal?.throwIfAborted();
        const responseId = randomUUID();
        const source = isRecord(payload) ? payload : request;
        const child = startLocalTurn({
          ...request,
          ...(typeof source.prompt === "string" ? { prompt: source.prompt } : {}),
          ...(typeof source.brief === "string" ? { brief: source.brief } : {}),
          workspaceRoot,
          taskId,
          runId,
          ...location,
          launch,
          responseId,
          tools: mainTools(tools)
        });
        active = {
          ...location,
          windowStart: request.windowStart,
          process: child,
          responseId,
          known: new Set(tools.map((tool) => tool.name))
        };
      }
      const turn = active;
      await options?.onResponse?.({ status: 200, headers: {} }, model);
      stream.push({ type: "start", partial: message });
      for (;;) {
        const frame = await turn.process.next();
        signal?.throwIfAborted();
        if (frame.type === "event") response.event(frame.event);
        if (frame.type === "error") {
          if (frame.exhausted) activity.publish({ type: "formicand_local_limit", limit: frame.exhausted });
          throw new LocalFailure(frame.error);
        }
        if (frame.type === "call") {
          const call = activeCall(frame.name, frame.args, tools);
          if (!call) {
            turn.process.result(frame.id, {
              isError: true,
              content: [{ type: "text", text: "Tool unavailable. Check enable_tools or tool_search." }]
            });
            continue;
          }
          turn.pending = frame.id;
          response.endBlock();
          const toolCall = { type: "toolCall" as const, id: frame.id, ...call };
          const contentIndex = message.content.length;
          message.content.push(toolCall);
          message.stopReason = "toolUse";
          stream.push({ type: "toolcall_start", contentIndex, partial: message });
          stream.push({
            type: "toolcall_delta",
            contentIndex,
            delta: JSON.stringify(call.arguments),
            partial: message
          });
          stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: message });
          stream.push({ type: "done", reason: "toolUse", message });
          return;
        }
        if (frame.type === "done") {
          await close();
          message.responseId = turn.responseId;
          response.finish(frame.text);
          return;
        }
      }
    }
    signal?.addEventListener("abort", cancel, { once: true });
    void run()
      .catch(async (error: unknown) => {
        if (owner) await close();
        message.stopReason = signal?.aborted ? "aborted" : "error";
        if (!(error instanceof LocalFailure) && !signal?.aborted)
          console.error("[Formicand] Local Maestro failed", error instanceof Error ? error.name : "Error");
        message.errorMessage = signal?.aborted
          ? "本机程序已取消。"
          : error instanceof LocalFailure
            ? error.message
            : "本机程序运行失败，请在设置中重新检测。";
        stream.push({ type: "error", reason: message.stopReason, error: message });
      })
      .finally(() => signal?.removeEventListener("abort", cancel));
    return stream;
  };
  pi.registerProvider(provider, {
    name: PROGRAM_LABELS[launch.program],
    baseUrl: "local://" + launch.program,
    // Pi requires a key to select a custom provider. The adapter authenticates
    // in the native process and sends no HTTP requests using this marker.
    apiKey: "formicand-local",
    api: "formicand-local",
    streamSimple,
    models: [
      {
        id: launch.model,
        name: launch.model,
        reasoning: true,
        thinkingLevelMap: { xhigh: "xhigh", max: "max" },
        input: ["text", "image"],
        contextWindow: DEFAULT_CONTEXT_WINDOW,
        maxTokens: DEFAULT_MAX_TOKENS,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      }
    ]
  });
}
