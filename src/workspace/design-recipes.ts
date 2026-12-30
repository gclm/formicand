import { parse } from "acorn";
import { requireLocalSamplers } from "./design-samplers.js";
import { legacyAssetKey, legacyScriptParameter, upgradeNodeSamplers } from "../kit/prototype/legacy.js";
import { assetPattern } from "../kit/prototype/schema.js";
import { shaderLibrary } from "./design-shader-library.js";
import { scriptLibrary } from "./design-script-library.js";
import type { PrototypeDocument } from "../kit/prototype/schema.js";
import { checkData, object, record, type Props, type Source } from "./design-document.js";
import { QuickJS } from "./design-script.js";
import { Variables, type Theme } from "./design-variables.js";

const assetName = new RegExp(assetPattern);
export function assetPath(path: unknown) {
  if (typeof path !== "string" || !assetName.test(path))
    throw new Error(
      "Choose a relative .js, .mjs, .glsl, .frag, .json, .svg or .txt asset with no hidden folders."
    );
  return path;
}

export function readAsset(source: Source, name: unknown) {
  const key =
    typeof name !== "string"
      ? undefined
      : name.startsWith("formicand://")
        ? name.slice("formicand://".length)
        : legacyAssetKey(name);
  if (key !== undefined) {
    for (const library of [scriptLibrary, shaderLibrary])
      if (Object.hasOwn(library, key)) return library[key];
    throw new Error(
      "Unknown built-in asset. Read scripts-and-shaders.md to choose an available script or shader."
    );
  }
  const path = assetPath(name);
  const code = source.assets?.[path];
  if (code === undefined) throw new Error("Missing " + path + ". Use WriteAsset first.");
  return code;
}

// A saved recipe can redeclare the original argument with var. A new one can
// use the same word as a local constant. Let the parser distinguish the scopes.
function recipeParameter(code: string) {
  if (!code.includes(legacyScriptParameter)) return "";
  try {
    parse("function draw(" + legacyScriptParameter + "){\n" + code + "\n}", { ecmaVersion: "latest" });
    return legacyScriptParameter;
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
    // QuickJS remains responsible for reporting invalid drawing scripts.
    return "";
  }
}

// Only explicit drawing operations run a recipe. A saved scene already contains
// its output. Never expose the editor bridge, a file path or network IO to it.
export function drawRecipe(source: Source, props: Props, theme: Theme, interrupted?: () => boolean) {
  if (interrupted?.()) throw new Error("Drawing batch cancelled or out of time.");
  const code = readAsset(source, assetPath(props.scriptUri));
  if (!/[.]m?js$/.test(String(props.scriptUri))) throw new Error("Use a .js or .mjs asset on a script node.");
  const { width, height } = props;
  if (typeof width !== "number" || typeof height !== "number" || width <= 0 || height <= 0)
    throw new Error("Script nodes need positive pixel width and height.");
  const variables = new Variables(source.variables);
  const input = variables.resolve(record(props.inputs ?? {}, "script inputs"), {
    ...variables.defaults,
    ...theme
  });
  const args = JSON.stringify({ width, height, input });
  const parameter = recipeParameter(code);
  const deadline = performance.now() + 160;
  const program = [
    '"use strict";',
    "let seed=17; Math.random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);",
    "const formicand=" + args + ";",
    "JSON.stringify((function(" + parameter + "){",
    code,
    "})(formicand))"
  ].join("\n");
  const out = QuickJS.evalCode(program, {
    memoryLimitBytes: 12 * 1024 * 1024,
    maxStackSizeBytes: 128 * 1024,
    shouldInterrupt: () => performance.now() > deadline || !!interrupted?.()
  });
  if (typeof out !== "string" || out.length > 512 * 1024)
    throw new Error("Return a bounded array of layers from the script.");
  const result: unknown = JSON.parse(out);
  checkData(result);
  if (!Array.isArray(result)) throw new Error("A script must return a layer array.");
  // A generated shape can reference an embedded image, but cannot initiate
  // resource loads or install another script.
  function check(value: unknown) {
    if (Array.isArray(value)) for (const v of value) check(v);
    else if (object(value)) {
      if (value.type === "shader") requireLocalSamplers(source, value);
      if (
        value.type === "script" ||
        value.type === "browser" ||
        Object.hasOwn(value, "browserUrl") ||
        value.type === "page" ||
        value.type === "ref" ||
        (value.type === "image" &&
          (typeof value.url !== "string" || !Object.hasOwn(source.media ?? {}, value.url)))
      )
        throw new Error("Scripts return drawing layers and embedded media only.");
      for (const child of Object.values(value)) check(child);
    }
  }
  result.forEach(upgradeNodeSamplers);
  check(result);
  return result.map((v) => record(v, "script layer"));
}

function activeShaders(doc: PrototypeDocument) {
  const programs = new Map<string, string>();
  for (const board of doc.boards)
    for (const item of [board, ...board.layers])
      for (const paints of [item.paints, item.strokePaints, item.effects])
        for (const paint of paints ?? [])
          if (paint.type === "shader") programs.set(paint.fragment, paint.url);
  return programs;
}

// A stored asset can be used for the first time in a later edit. Compare
// active programs so unrelated edits don't start a renderer.
export async function validateShaders(
  doc: PrototypeDocument,
  previous: PrototypeDocument,
  task: import("./prototype.js").Task,
  preview: import("./prototype-snapshot.js").Preview
) {
  const pending = activeShaders(doc);
  if (pending.size) for (const program of activeShaders(previous).keys()) pending.delete(program);
  if (!pending.size) return;
  const { PrototypeBrowser } = await import("./prototype-browser.js");
  const renderer = preview.browser ?? new PrototypeBrowser(task.workspaceRoot, 0);
  await renderer.capture({ width: 16, height: 16 }, preview.signal, async (page) => {
    const issue = await page.evaluate(
      (programs) => {
        const gl = document.createElement("canvas").getContext("webgl");
        if (!gl) return "Shader compilation requires WebGL.";
        for (const [fragment, path] of programs) {
          const shader = gl.createShader(gl.FRAGMENT_SHADER)!;
          gl.shaderSource(shader, "precision highp float;\n" + fragment);
          gl.compileShader(shader);
          const ok = gl.getShaderParameter(shader, gl.COMPILE_STATUS);
          const message = gl.getShaderInfoLog(shader);
          gl.deleteShader(shader);
          if (!ok) return path + " " + (message ?? "Cannot compile fragment").slice(0, 240);
        }
      },
      [...pending]
    );
    if (issue) throw new Error(issue);
    return [];
  });
}
