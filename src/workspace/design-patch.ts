import { maxAssetBytes } from "../kit/prototype/schema.js";
import { Check } from "typebox/value";
import { executeParameters, type ExecuteRequest } from "../kit/prototype/design-tools.js";
import { DesignError } from "./design-document.js";
import { maxScriptBytes } from "./design-script.js";

function invalid(code: string, message: string) {
  return new DesignError([{ phase: "input", code, message }]);
}

export function checkBatchSize(input: string) {
  if (!input.trim() || Buffer.byteLength(input) > maxScriptBytes)
    throw invalid("input_size", "Send one non-empty batch up to 96 KiB.");
}

export function patch(
  original: string,
  edits: NonNullable<ExecuteRequest["edits"]>,
  asset?: { interrupted?: () => boolean }
) {
  let source = original;
  for (const [index, { find, replace, all }] of edits.entries()) {
    if (asset?.interrupted?.()) throw new Error("Drawing batch cancelled or out of time.");
    const at = source.indexOf(find);
    if (!find || at < 0) {
      const prefix = /^\s*[\w.]+\s*[:(]/.exec(find)?.[0].trim();
      const pos = prefix ? original.indexOf(prefix) : -1;
      const nearby = pos < 0 ? undefined : original.slice(0, pos).split("\n");
      throw new DesignError([
        {
          phase: "input",
          code: "edit_not_found",
          path: "edits[" + index + "].find",
          line: nearby?.length,
          column: nearby ? nearby.at(-1)!.length + 1 : undefined,
          message:
            "No exact match for " +
            JSON.stringify(find.slice(0, 90)) +
            ". No edits applied. Correct or remove this entry and resend the edit list."
        }
      ]);
    }
    const second = source.indexOf(find, at + 1);
    if (!all && second >= 0)
      throw invalid(
        "ambiguous_edit",
        "Match unique text or set all:true. Matches near " +
          [at, second].map((pos) => source.slice(Math.max(0, pos - 18), pos + 40)).join(" … ")
      );
    if (
      all &&
      replace.length > find.length &&
      source.length + (source.split(find).length - 1) * (replace.length - find.length) >
        (asset ? maxAssetBytes : maxScriptBytes)
    )
      throw invalid("input_size", "Replacement exceeds the batch size limit.");
    source = all
      ? source.replaceAll(find, () => replace)
      : source.slice(0, at) + replace + source.slice(at + find.length);
    if (asset) {
      if (Buffer.byteLength(source) > maxAssetBytes) throw invalid("input_size", "Asset exceeds 1 MiB.");
    } else checkBatchSize(source);
  }
  return source;
}

export function editAsset(original: string, edits: unknown, interrupted?: () => boolean) {
  if (!Check(executeParameters.properties.edits, edits) || !edits.length)
    throw new Error("EditAsset expects [{find,replace,all?}].");
  return patch(original, edits, { interrupted });
}
