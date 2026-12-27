import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { designParameters } from "../../../dist/src/kit/prototype/schema.js";
import type { FormicandToolContext } from "../extension.ts";

export function registerPrototypeTool(pi: ExtensionAPI, context: FormicandToolContext) {
  pi.registerTool({
    name: "design_prototype",
    label: "Design Prototype",
    executionMode: "sequential",
    description:
      "Create interactive OpenPencil prototypes. create needs title and boards (id, name, pixel width/height, layers). Each design allows up to 5000 elements total, including boards. Prefer layout on boards and frames. Use unique stable ids and parent to nest under an earlier frame. Omit x/y in flow. Otherwise supply both, relative to parent. Set width/height in px or use widthMode/heightMode hug or fill. Use padding for labels and buttons, layout.padding for containers. Colors are #RGB, #RRGGBB or #RRGGBBAA. Use color for text, fill or gradient for backgrounds. Use icon layers instead of emoji. Set library on each icon, keeping one set per design, e.g. library lucide with icon layout-dashboard or box. Use fill for tint. Default Material Symbols Rounded, weight 200. Search via action icons with query, optional library and offset. Check iconSubstitutions for replacements. Controls can toggle a layer or focusBoard. Use group for radios and enabledBy for dependent buttons. list finds versions. inspect takes artifactPath and optional boardId. revise the latest artifactPath with changes by id, remove ids or whole boards to add/replace. One revision per review batch. The card appears automatically. Check layoutIssues on create/revise and correct overflow or clipped text.",
    promptSnippet: "Build or revise a multi-board prototype in the current conversation",
    promptGuidelines: [
      "For live previews, write action first, then title or artifactPath. Give board geometry and layout before layers. Emit complete layers in paint order. Prefer changes by id for local edits.",
      'Use layout {"direction":"row","gap":8,"align":"center"} for a toolbar, column for a stack. Use position "absolute" with x/y for overlays. Hug text wraps to fit. Layout frames show overflow unless clip is true. For reviews, inspect the referenced boards and keep their IDs.'
    ],
    parameters: designParameters,
    async execute(_id, params) {
      const { designPrototype } = await import("../../../dist/src/workspace/prototype.js");
      const result = await designPrototype(
        { workspaceRoot: context.workspaceRoot, taskId: context.taskId, runId: context.mainRunId },
        params
      );
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    }
  });
}
