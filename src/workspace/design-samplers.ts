import { currentSampler, upgradeSketchControls } from "../kit/prototype/legacy.js";
import { backgroundSampler, localSampler, objectSampler, shaderInputs } from "../kit/prototype/surface.js";
import { shaderLibrary } from "./design-shader-library.js";
import { object, record, type Source, type Props } from "./design-document.js";

// Sampler references cross the same boundary as an image paint. Neither a
// fragment nor a string in an unrelated uniform is a request for bytes.
export function shaderProgram(source: Source, paint: Props) {
  const path = paint.url;
  if (
    typeof path !== "string" ||
    !/\.(?:glsl|frag)$/.test(path) ||
    !source.assets ||
    !Object.hasOwn(source.assets, path)
  )
    throw new Error("Use WriteAsset('shaders/name.glsl',code) before setting the shader url.");
  if (Object.hasOwn(paint, "fragment"))
    throw new Error("Choose a shader url from WriteAsset. Inline fragments are not accepted.");
  const fragment = source.assets[path];
  const inputs = shaderInputs(fragment);
  const uniforms = paint.uniforms === undefined ? {} : record(paint.uniforms, "shader uniforms");
  if (fragment === shaderLibrary["shaders/graphite-sketch.glsl"]) upgradeSketchControls(uniforms);
  const samplers = [];
  for (const [key, input] of inputs) if (input.kind === "sampler2D") samplers.push(key);
  return { fragment, uniforms, samplers };
}

// Imported content and generated layers may reuse pixels but cannot start
// an image job. Tokens are resolved and checked when compiling each theme.
export function requireLocalSamplers(source: Source, paint: Props) {
  const { uniforms, samplers } = shaderProgram(source, paint);
  for (const name of samplers) {
    const value = currentSampler(uniforms[name]);
    if (
      typeof value === "string" &&
      !localSampler(value) &&
      !value.startsWith("$") &&
      !Object.hasOwn(source.media ?? {}, value)
    )
      throw new Error(
        "Use an embedded design image or local compositor input in generated or imported shaders."
      );
  }
}

// A document is published once with inert pending references and again after
// the image job resolves. Preserve valid bindings in both versions, without
// copying a raw URL to the preview or exposing a synthetic image in source.
const transparent =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4AWMAAQAABQABNtCI3QAAAABJRU5ErkJggg==";
export function shaderResolver(source: Source, draft: boolean) {
  let media = source.media;
  let provisional = false;
  function resolve(value: unknown, effect: boolean) {
    if (!object(value) || value.type !== "shader") return value;
    const program = shaderProgram(source, value);
    const uniforms = { ...program.uniforms };
    for (const key of program.samplers) {
      if (effect && key === "u_image" && !Object.hasOwn(uniforms, key)) uniforms[key] = objectSampler;
      const binding = currentSampler(uniforms[key]);
      if (typeof binding !== "string" || !binding)
        throw new Error(`Bind sampler2D ${key} to a design image, ${objectSampler} or ${backgroundSampler}.`);
      if (localSampler(binding)) {
        uniforms[key] = binding;
        continue;
      }
      let input =
        source.resources && Object.hasOwn(source.resources, binding)
          ? source.resources[binding].url
          : binding;
      if (!Object.hasOwn(source.media ?? {}, input)) {
        const info = source.images?.[input];
        if (!/^pending_[0-9a-f]{24}$/.test(input) || !info || info.status === "ready") {
          // Bounds and Get may run before prepareMedia. Never reuse this
          // provisional layout for validation or saving after the script.
          if (!draft)
            throw new Error("Missing shader image for " + key + ". Use a resolved image in variables.");
          provisional = true;
          input = "pending_shader";
        }
        if (!media || media === source.media) media = { ...source.media };
        media[input] = transparent;
      }
      uniforms[key] = input;
    }
    return { ...value, fragment: program.fragment, ...(program.samplers.length ? { uniforms } : {}) };
  }
  return {
    resolve,
    get media() {
      return media;
    },
    get provisional() {
      return provisional;
    }
  };
}
