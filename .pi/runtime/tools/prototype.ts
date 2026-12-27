import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PrototypeBrowser } from "../../../dist/src/workspace/prototype-browser.js";
import { reviewForMessage, type ReviewScope } from "../../../dist/src/kit/prototype/review.js";
import { designParameters } from "../../../dist/src/kit/prototype/schema.js";
import type { FormicandToolContext } from "../extension.ts";

export function registerPrototypeTool(pi: ExtensionAPI, context: FormicandToolContext) {
  const browser = new PrototypeBrowser(context.workspaceRoot);
  let review: ReviewScope | undefined;
  // Main unwraps queued prompts before this hook. Several requests can share
  // a resident process. Only the most recent user message scopes its tools.
  pi.on("context", ({ messages }) => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const scope = reviewForMessage(messages[i]);
      if (scope === undefined) continue;
      review = scope ?? undefined;
      break;
    }
  });
  pi.on("agent_settled", () => {
    review = undefined;
    return browser.close();
  });
  pi.on("session_shutdown", () => browser.close());
  pi.registerTool({
    name: "design_prototype",
    label: "Design Prototype",
    executionMode: "sequential",
    description:
      "Design interactive OpenPencil prototypes. Before a new design or redesign, choose a composition for the user's task. Call style to list directions, then style with a name and topics for design guides and values. Use guide for extra topics. Edits follow the original.",
    promptGuidelines: [
      "Stream action first. create needs title and boards (id, name, pixel width/height, then layers). Max 5000 elements including boards. Give each a unique stable id. Use parent for an earlier frame. Prefer row/column layout. In flow omit x/y, otherwise give both relative to parent. Use pixels or hug/fill modes. Use layout.padding on containers and padding on labels.",
      "Use hex color for text, fill for surfaces and icons. Pick one icon library, e.g. lucide. Default Material Symbols Rounded. Search icons by query. Use toggle, focusBoard, radio group and enabledBy for real interactions.",
      "list finds versions. inspect takes artifactPath and optional boardId. Batch comments in one revise on the latest artifactPath. Limit edits and repairs to marked boards. Chat can change any board. Use changes by id, remove ids or replace/add boards. Cards appear automatically.",
      "Check layoutIssues, iconSubstitutions and rendered images before replying. For readable crops call screenshot with artifactPath, nodeIds and detail:true. Trace choices to a visible result, check data labels, fix defects and recheck. Never claim unseen visuals."
    ],
    parameters: designParameters,
    async execute(_id, params, signal, update, ctx) {
      const { designPrototype } = await import("../../../dist/src/workspace/prototype.js");
      const images: { type: "image"; mimeType: "image/png"; data: string }[] = [];
      const supportsImages = ctx.model?.input.includes("image") ?? context.supportsImages;
      const result = await designPrototype(
        { workspaceRoot: context.workspaceRoot, taskId: context.taskId, runId: context.mainRunId },
        params,
        {
          signal,
          browser,
          review,
          onPublished: (receipt) => update?.({ content: [], details: { published: true, ...receipt } }),
          onImage: supportsImages
            ? (bytes) => images.push({ type: "image", mimeType: "image/png", data: bytes.toString("base64") })
            : undefined
        }
      );
      return { content: [{ type: "text", text: JSON.stringify(result) }, ...images], details: result };
    }
  });
}
