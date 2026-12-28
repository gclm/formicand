import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Attachment } from "./reply-files.js";
import type { Provider } from "./transport.js";
import { chatText, privateParts } from "./private-reply.js";

const base = { work: z.uuid(), run: z.uuid() };
export const questionView = z.object({
  kind: z.literal("question"),
  title: z.string(),
  continuation: z.literal(true).optional(),
  ...base,
  question: z.string().min(1),
  token: z.uuid(),
  options: z.array(z.string().min(1).max(300)).min(1).max(12)
});
export const presentation = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("markdown") }),
  questionView,
  z.object({ kind: z.literal("progress"), initial: z.number(), ...base }),
  z.object({
    kind: z.literal("update"),
    message: z.string().min(1),
    parent: z.number().int(),
    closed: z.boolean()
  })
]);
export type Presentation = z.infer<typeof presentation>;
export type QuestionView = z.infer<typeof questionView>;
export type Part = { text: string; attachment?: Attachment; view?: Presentation };
export type ChoiceClick = { peer: string; chat: string; message: string; value: string };

export function questionParts(
  provider: Provider,
  body: string,
  data: Pick<QuestionView, "work" | "run" | "question" | "options">
): Part[] {
  const numbered = data.options.map((name, i) => String(i + 1) + ". " + chatText(name));
  const how =
    provider.id === "slack"
      ? "在这条消息的线程里回复选项编号。"
      : provider.id === "weixin"
        ? "请回复选项内容。"
        : "引用这条消息回复选项编号，也可以直接说明你的选择。";
  const text = [body, ...numbered, how].join("\n");
  const view: QuestionView = { kind: "question", title: chatText(body), ...data, token: randomUUID() };
  const parts = privateParts({ ...provider, markdown: false }, text, []);
  // All parts of a long question refer to the same answer set.
  return parts.map((part, i) => ({
    ...part,
    view: i === parts.length - 1 ? view : { ...view, continuation: true }
  }));
}

export function choices(view: QuestionView) {
  return view.options.map((option, i) => ({
    text:
      option.length > 32 || chatText(option) !== option || /[\r\n]/.test(option)
        ? "选项 " + String(i + 1)
        : String(i + 1) + ". " + option,
    value: view.token + "/" + String(i + 1)
  }));
}
