import type { Board } from "./schema.js";

type Paint = NonNullable<Board["paints"]>[number];

// Imported documents pass the same checks as editor output. Only a bounded,
// single-pass fragment expression runs on the GPU. No include, macro, sampler,
// user-defined function or loop can amplify work.
export function shaderInputs(fragment: string) {
  const source = fragment.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
  if (
    /[#\\[\]]|\b(?:for|while|do|struct|discard|sampler\w*|attribute|varying)\b/.test(source) ||
    (source.match(/\{/g)?.length ?? 0) !== 1 ||
    !/\bvoid\s+main\s*\(\s*(?:void\s*)?\)\s*\{[^{}]*\bgl_FragColor\b[^{}]*\}\s*$/.test(source) ||
    source.split(";").length > 96 ||
    source.split("(").length > 144
  )
    throw new Error(
      "Write a single WebGL 1.0 main() setting gl_FragColor, without loops, helpers, textures or directives."
    );
  const result = new Map<string, { kind: string; binding?: string }>();
  for (const match of fragment
    .replace(/\/\/[^\n]*/g, "")
    .matchAll(
      /(?:\/\*\s*@(resolution|time|mouse)\b[^*]*\*\/\s*)?uniform\s+(?:(?:lowp|mediump|highp)\s+)?(bool|int|float|vec[234])\s+(\w+)\s*;/g
    )) {
    const [, directive, kind, key] = match;
    const binding = directive || /^(?:u_?|i)?(time|resolution|mouse)$/i.exec(key)?.[1].toLowerCase();
    if (binding && kind !== (binding === "time" ? "float" : "vec2"))
      throw new Error("Use float for time and vec2 for resolution and mouse.");
    result.set(key, { kind, binding });
  }
  return result;
}

function check(paint: Paint) {
  if (paint.type === "mesh_gradient") {
    const count = paint.rows * paint.columns;
    if (paint.colors.length !== count || (paint.points && paint.points.length !== count))
      throw new Error("mesh_gradient needs rows × columns colors and matching points in row order.");
  } else if (paint.type === "shader") {
    const inputs = shaderInputs(paint.fragment);
    for (const [key, value] of Object.entries(paint.uniforms ?? {})) {
      const input = inputs.get(key);
      const size = Number(input?.kind.slice(-1));
      if (
        !input ||
        input.binding ||
        (typeof value === "boolean"
          ? input.kind !== "bool"
          : typeof value === "number"
            ? !["float", "int"].includes(input.kind)
            : typeof value === "string"
              ? ![3, 4].includes(size)
              : value.length !== size)
      )
        throw new Error("Check shader uniform " + key + " against its GLSL declaration.");
    }
  }
}

export function checkSurface(item: Pick<Board, "paints" | "strokePaints" | "browserUrl">) {
  if (item.browserUrl) {
    const url = URL.parse(item.browserUrl);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.origin + url.pathname !== item.browserUrl)
      throw new Error("Browser layers require an HTTP(S) address without credentials, query or fragment.");
  }
  item.paints?.forEach(check);
  item.strokePaints?.forEach(check);
}
