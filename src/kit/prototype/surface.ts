import type { Board, PrototypeDocument } from "./schema.js";

type Paint = NonNullable<Board["paints"]>[number];
type Effect = NonNullable<Board["effects"]>[number];
type Surface = Pick<Board, "paints" | "strokePaints" | "effects" | "browserUrl">;

export const objectSampler = "formicand:object";
export const backgroundSampler = "formicand:background";

export function localSampler(value: string) {
  return value === objectSampler || value === backgroundSampler;
}

// Keep directives only when they are complete annotations. Text inside a
// comment must never create a fake sampler declaration or hide a second one.
export function shaderInputs(fragment: string) {
  if (!fragment.length || fragment.length > 8192)
    throw new Error("A fragment shader needs 1–8192 characters.");
  const source = fragment.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, (comment) => {
    const marker = /^\/\*\s*@(resolution|time|mouse)\b/.exec(comment);
    return marker ? "/* @" + marker[1] + " */" : " ";
  });
  if (
    /[#\\[\]]|\b(?:for|while|do|struct|discard|attribute|varying)\b/.test(source) ||
    (source.match(/\{/g)?.length ?? 0) !== 1 ||
    !/\bvoid\s+main\s*\(\s*(?:void\s*)?\)\s*\{[^{}]*\bgl_FragColor\b[^{}]*\}\s*$/.test(source) ||
    source.split(";").length > 96 ||
    source.split("(").length > 144
  )
    throw new Error(
      "Write a single WebGL 1.0 main() setting gl_FragColor, without loops, helpers, arrays or directives."
    );
  const result = new Map<string, { kind: string; binding?: string }>();
  let samplers = 0;
  const declaration =
    /(?:\/\* @(resolution|time|mouse) \*\/\s*)?\buniform\s+(?:(?:lowp|mediump|highp)\s+)?(bool|int|float|vec[234]|sampler2D)\s+([a-zA-Z_]\w{0,63})\s*;/g;
  const rest = source.replace(
    declaration,
    (_match, directive: string | undefined, kind: string, key: string) => {
      if (result.has(key) || ["__proto__", "constructor", "prototype"].includes(key))
        throw new Error("Use distinct shader uniform names.");
      if (kind === "sampler2D" && ++samplers > 4)
        throw new Error("Use at most four sampler2D inputs per fragment shader.");
      const binding = directive || /^(?:u_?|i)?(time|resolution|mouse)$/i.exec(key)?.[1].toLowerCase();
      if (binding && kind !== (binding === "time" ? "float" : "vec2"))
        throw new Error("Use float for time and vec2 for resolution and mouse.");
      result.set(key, { kind, binding });
      return " ";
    }
  );
  if (/\b[iu]?sampler(?:(?:\d|Cube|External|Buffer|Rect|Shadow)\w*)?\b/.test(rest))
    throw new Error("Declare each texture as a separate uniform sampler2D.");
  return result;
}

function check(paint: Paint | Effect, media: PrototypeDocument["media"]) {
  if (paint.type === "mesh_gradient") {
    const count = paint.rows * paint.columns;
    if (paint.colors.length !== count || (paint.points && paint.points.length !== count))
      throw new Error("mesh_gradient needs rows × columns colors and matching points in row order.");
  } else if (paint.type === "shader") {
    const inputs = shaderInputs(paint.fragment);
    const uniforms = paint.uniforms ?? {};
    for (const [key, input] of inputs) {
      if (input.kind !== "sampler2D") continue;
      const value = uniforms[key];
      if (
        !Object.hasOwn(uniforms, key) ||
        typeof value !== "string" ||
        (!localSampler(value) &&
          (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value) || !Object.hasOwn(media ?? {}, value)))
      )
        throw new Error(
          `Bind shader sampler2D ${key} to a design image, ${objectSampler} or ${backgroundSampler}.`
        );
    }
    for (const [key, value] of Object.entries(uniforms)) {
      const input = inputs.get(key);
      if (input?.kind === "sampler2D") continue;
      const size = Number(input?.kind.slice(-1));
      if (
        !input ||
        input.binding ||
        (typeof value === "boolean"
          ? input.kind !== "bool"
          : typeof value === "number"
            ? !["float", "int"].includes(input.kind)
            : typeof value === "string"
              ? ![3, 4].includes(size) || !/^#(?:[a-fA-F0-9]{3}|[a-fA-F0-9]{6}|[a-fA-F0-9]{8})$/.test(value)
              : value.length !== size)
      )
        throw new Error("Check shader uniform " + key + " against its GLSL declaration.");
    }
  }
}

export function checkSurface(item: Surface, media?: PrototypeDocument["media"]) {
  if (item.browserUrl) {
    const url = URL.parse(item.browserUrl);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.origin + url.pathname !== item.browserUrl)
      throw new Error("Browser layers require an HTTP(S) address without credentials, query or fragment.");
  }
  for (const group of [item.paints, item.strokePaints, item.effects])
    for (const part of group ?? []) check(part, media);
}

// Include image uniforms when assigning source credits to a layer.
export function surfaceImages(item: Surface) {
  const keys = new Set<string>();
  for (const group of [item.paints, item.strokePaints, item.effects])
    for (const part of group ?? []) {
      if (part.enabled === false) continue;
      if (part.type === "image") keys.add(part.url);
      if (part.type === "shader")
        for (const value of Object.values(part.uniforms ?? {}))
          if (typeof value === "string" && !localSampler(value) && !value.startsWith("#")) keys.add(value);
    }
  return [...keys];
}
