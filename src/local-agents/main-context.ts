import type { Message, Tool } from "@earendil-works/pi-ai";
import { z } from "zod";
import { LocalFailure } from "./launch.js";
import type { MainTurn } from "./main-turn.js";

function text(message: Message): string {
  if (message.role === "system") return "";
  if (typeof message.content === "string") return message.content;
  return message.content
    .map((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "toolCall") return block.name + " " + JSON.stringify(block.arguments);
      if (block.type === "image") return "[image]";
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

export const mainWindowStart = (messages: Message[]) =>
  messages.find((message) => message.role === "user")?.timestamp ?? 0;

/** The native thread holds completed turns. On a new thread, seed it with the
 * visible Pi branch, never with private reasoning or old system prompts. */
export function mainInput(messages: Message[]) {
  let last = messages.length - 1;
  while (last >= 0 && messages[last]?.role !== "assistant") last--;
  const previous = last >= 0 ? messages[last] : undefined;
  const current = messages.slice(last + 1).filter((message) => message.role !== "system");
  const images: MainTurn["images"] = [];
  for (const message of current) {
    if (typeof message.content === "string") continue;
    for (const block of message.content) {
      if (block.type !== "image") continue;
      const { data, mimeType } = block;
      if (
        mimeType !== "image/png" &&
        mimeType !== "image/jpeg" &&
        mimeType !== "image/webp" &&
        mimeType !== "image/gif"
      )
        throw new LocalFailure("本机程序不支持这种图片格式，请改用 PNG、JPEG、WebP 或 GIF。");
      images.push({ data, mimeType });
    }
  }
  const history: string[] = [];
  let budget = 512 * 1024;
  for (let index = last; index >= 0 && budget > 0; index--) {
    const message = messages[index];
    if (message.role === "system") continue;
    const value = text(message);
    if (!value) continue;
    const name = message.role === "toolResult" ? "tool " + message.toolName : message.role;
    const entry = name + ": " + value.slice(-budget);
    history.push(entry);
    budget -= entry.length;
  }
  return {
    previousId:
      previous?.role === "assistant" && previous.stopReason === "stop" ? previous.responseId : undefined,
    windowStart: mainWindowStart(messages),
    history: history.length
      ? "Previous conversation on the current Formicand branch:\n" +
        history.reverse().join("\n\n") +
        "\n\nCurrent input:"
      : "",
    brief:
      current.map(text).filter(Boolean).join("\n\n") ||
      "Continue the current Formicand task from the last recorded step.",
    images
  };
}

// Local clients cache tools/list for an entire exchange. Newly discovered
// tools use a stable entry, and Pi remains the authority on the active set.
export const DYNAMIC_TOOL = "call_enabled_tool";
export function mainTools(tools: Tool[]): MainTurn["tools"] {
  return [
    ...tools.map(({ name, description, parameters }) => ({
      name,
      description,
      parameters: { ...parameters }
    })),
    {
      name: DYNAMIC_TOOL,
      description:
        "Call a tool newly exposed by enable_tools or tool_search. Use the exact name and arguments from the returned schema.",
      parameters: {
        type: "object",
        properties: { name: { type: "string" }, arguments: { type: "object", additionalProperties: true } },
        required: ["name", "arguments"],
        additionalProperties: false
      }
    }
  ];
}

export function activeCall(name: string, args: Record<string, unknown>, tools: Tool[]) {
  if (name === DYNAMIC_TOOL) {
    if (typeof args.name !== "string") return;
    name = args.name;
    const input = z.record(z.string(), z.unknown()).safeParse(args.arguments);
    if (!input.success) return;
    args = input.data;
  }
  return tools.some((tool) => tool.name === name)
    ? { name, arguments: z.record(z.string(), z.json()).parse(args) }
    : undefined;
}

export function toolReply(messages: Message[], id: string, tools: Tool[], known: Set<string>) {
  const index = messages.findIndex((item) => item.role === "toolResult" && item.toolCallId === id);
  if (index < 0) return;
  const result = messages[index];
  if (result.role !== "toolResult") return;
  const extra = messages
    .slice(index + 1)
    .filter((item) => item.role === "user")
    .flatMap((item) =>
      typeof item.content === "string" ? [{ type: "text" as const, text: item.content }] : item.content
    );
  const added = tools.filter((tool) => !known.has(tool.name));
  if (added.length) {
    extra.push({
      type: "text",
      text: "New tools available via " + DYNAMIC_TOOL + ": " + JSON.stringify(added)
    });
    for (const tool of added) known.add(tool.name);
  }
  return {
    content: [...result.content, ...extra],
    isError: result.isError
  };
}
