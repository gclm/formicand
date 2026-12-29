import type { BrowserUse } from "../../../dist/src/kit/browser/browser-use.js";
import type { ContextEvent, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Check, Errors } from "typebox/value";
import type { TSchema } from "typebox";
import {
  contextParameters,
  executeParameters,
  helpParameters,
  styleParameters
} from "../../../dist/src/kit/prototype/design-tools.js";
import { argumentFailure } from "../../../dist/src/kit/prototype/design-arguments.js";
import { PrototypeBrowser } from "../../../dist/src/workspace/prototype-browser.js";
import { readDesignImageSettings } from "../../../dist/src/runtime/image-settings.js";
import { designServices } from "../../../dist/src/workspace/design-providers.js";
import { forgetEdit } from "../../../dist/src/workspace/design-undo.js";
import { reviewForMessage, type ReviewScope } from "../../../dist/src/kit/prototype/review.js";
import type { FormicandToolContext } from "../extension.ts";

const truncatedEdit =
  "This design call was truncated and not executed. Earlier saved edits are intact. Split the work into smaller calls. Send only the first self-contained section now, reusing saved IDs and helpers.";

const schemas = new Map<string, TSchema>([
  ["design_execute", executeParameters],
  ["design_context", contextParameters],
  ["design_help", helpParameters],
  ["design_style", styleParameters]
] as const);

function json(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }], details: data };
}

export function registerDesignTools(
  pi: ExtensionAPI,
  context: FormicandToolContext,
  getWebBrowser: () => BrowserUse | undefined
) {
  const browser = new PrototypeBrowser(context.workspaceRoot);
  let review: ReviewScope | undefined;
  pi.on("session_shutdown", () => browser.close());
  const task = { workspaceRoot: context.workspaceRoot, taskId: context.taskId, runId: context.mainRunId };
  const failed = new Set<string>();
  pi.on("tool_result", (event) => {
    if (failed.delete(event.toolCallId)) return { isError: true };
  });

  // Pi validates after message_end and before tool_call. At this boundary a
  // broken JSON envelope still contains the entire provider echo. A rejected
  // call stays rejected, with a small diagnostic in the transcript and retry.
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant") return;
    const content = message.content.map((part) => {
      if (part.type !== "toolCall") return part;
      const schema = schemas.get(part.name);
      if (!schema) return part;
      let failure = part.argumentsError ? argumentFailure(part.argumentsError) : undefined;
      if (message.stopReason === "length")
        failure = part.name === "design_execute" ? truncatedEdit : "Truncated query. Ask for less at a time.";
      else if (!failure && !Check(schema, part.arguments)) {
        const err = Errors(schema, part.arguments)[0];
        failure =
          ("Invalid design arguments at " + (err.instancePath || "/") + ": " + err.message).slice(0, 320) +
          ". Resend the last short batch.";
      }
      if (!failure) return part;
      return { ...part, arguments: {}, argumentsError: failure };
    });
    if (content.some((part, index) => part !== message.content[index]))
      return { message: { ...message, content } };
  });

  // Keep provider history small after an executed batch. Pi retains the
  // original, valid call for inspection. The guest source and failed edits
  // are recoverable by ID without sending the full script on every turn.
  pi.on("context", ({ messages }) => {
    // A resident process can receive several unrelated user requests.
    for (let i = messages.length - 1; i >= 0; i--) {
      const scope = reviewForMessage(messages[i]);
      if (scope === undefined) continue;
      review = scope ?? undefined;
      break;
    }
    const completed = new Set(
      messages.flatMap((m) =>
        m.role === "toolResult" && m.toolName === "design_execute" ? [m.toolCallId] : []
      )
    );
    if (!completed.size) return;
    // Pi skips tool execution and generates its own retry on a length stop.
    // Override that retry only in provider context for the matching design call.
    const truncated = new Set<string>();
    const compact: ContextEvent["messages"] = messages.map((m) => {
      if (
        m.role === "toolResult" &&
        m.toolName === "design_execute" &&
        truncated.delete(m.toolCallId) &&
        m.isError
      )
        return { ...m, content: [{ type: "text", text: truncatedEdit }] };
      if (m.role !== "assistant") return m;
      const content = m.content.map((part) => {
        if (part.type !== "toolCall" || part.name !== "design_execute" || !completed.has(part.id))
          return part;
        if (m.stopReason === "length") {
          truncated.add(part.id);
          return { ...part, arguments: {}, argumentsError: truncatedEdit };
        }
        const args = part.arguments;
        const bytes = Buffer.byteLength(JSON.stringify(args));
        if (bytes <= 4096) return part;
        const description = typeof args.description === "string" ? args.description.slice(0, 120) : undefined;
        const doc = typeof args.doc === "string" ? args.doc.slice(0, 32) : undefined;
        // Do not put placeholders in the script field. Models can copy them
        // as the next batch even when they are only a comment.
        const summary: Record<string, string> = {
          description: description || "Earlier batch (" + bytes + " bytes). See its result for IDs."
        };
        if (doc) summary.doc = doc;
        return { ...part, arguments: summary };
      });
      return content.some((p, i) => p !== m.content[i]) ? { ...m, content } : m;
    });
    if (compact.some((m, i) => m !== messages[i])) return { messages: compact };
  });

  pi.registerTool({
    name: "design_context",
    label: "Design Context",
    executionMode: "sequential",
    description:
      "Resume an edit or comment. Lists boards, named IDs, refs, components, slots, pending links and selection. Use {editId,line,offset} for a failed line.",
    parameters: contextParameters,
    async execute(_id, params) {
      const { designContext } = await import("../../../dist/src/workspace/design.js");
      const result = await designContext(task, params, {
        review,
        services: designServices(context.web, await readDesignImageSettings())
      });
      return json(result);
    }
  });
  pi.registerTool({
    name: "design_help",
    label: "Design Help",
    executionMode: "sequential",
    description:
      "Query related topics together for fields and JS examples, e.g. 'ellipse,ruler,radar,paints', 'component,variants,slot' or 'views,overlay,Play'.",
    parameters: helpParameters,
    async execute(_id, params) {
      const { designHelp } = await import("../../../dist/src/workspace/design-help.js");
      return json(await designHelp(params));
    }
  });
  pi.registerTool({
    name: "design_style",
    label: "Design Style",
    executionMode: "sequential",
    description:
      "Before a new design, use topics like ['web-app','charts'] for compositions and guidance. A name returns type, colour and an example. Follow user references.",
    parameters: styleParameters,
    async execute(_id, params) {
      const { designStyle } = await import("../../../dist/src/workspace/design-help.js");
      return json(designStyle(params));
    }
  });
  pi.registerTool({
    name: "design_execute",
    label: "Design",
    executionMode: "sequential",
    description:
      "Draw one section or screen per JS batch. Start with the main object in use, inspect it, then complete requested destinations. Example: home=Insert(page,{name:'Mixer',width:1200,layout:'vertical'}); Insert(home,{name:'Track',type:'text',content:'Guitar'}); TakeScreenshot([home]). Insert defaults to a frame. Edits autosave. IDs persist. Data and helpers last for this run. Use Copy, Move, Replace, Update, Delete, SetVariables, Print(Names(home)) and Get(id). Play(home) checks links. Export on request. Use paths from Assets() directly in fill.url. Generate('stock',id,'subject') tries enabled libraries. See design_help for image options. On failure call next.tool with next.arguments. To patch use {editId,edits:[{find,replace}]}, omitting input.",
    parameters: executeParameters,
    async execute(callId, params, signal, update, ctx) {
      const { executeDesign } = await import("../../../dist/src/workspace/design.js");
      const images: { type: "image"; mimeType: "image/png"; data: string }[] = [];
      const supportsImages = ctx.model?.input.includes("image") ?? context.supportsImages;
      const result: Record<string, unknown> = await executeDesign(task, params, {
        signal,
        services: designServices(context.web, await readDesignImageSettings()),
        browser,
        webBrowser: getWebBrowser(),
        review,
        callId,
        onImage: supportsImages
          ? (bytes) => images.push({ type: "image", mimeType: "image/png", data: bytes.toString("base64") })
          : undefined,
        onSaved: (doc, saved) => {
          // Send only file metadata, never boards or images in the run log.
          update?.({ content: [], details: { ...saved, doc: doc.id, saved: true } });
        }
      });
      const isError = result.status === "rolled_back";
      if (isError) failed.add(callId);
      const { sha256: _digest, artifactId: _artifact, ...reply } = result;
      return {
        content: [{ type: "text", text: JSON.stringify(reply) }, ...images],
        details: result,
        ...(isError ? { isError: true } : {})
      };
    }
  });
  pi.on("agent_settled", () => {
    failed.clear();
    forgetEdit(task);
    review = undefined;
    return browser.close();
  });
}
