import { backgroundSampler, objectSampler } from "./surface.js";

// Older designs can contain these bindings in saved surfaces, scripts and theme values.
export function currentSampler(value: unknown) {
  if (value === "pencil:object") return objectSampler;
  if (value === "pencil:background") return backgroundSampler;
  return value;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function upgradePaint(value: unknown) {
  if (!record(value) || value.type !== "shader" || !record(value.uniforms)) return;
  for (const [key, input] of Object.entries(value.uniforms)) {
    const binding = currentSampler(input);
    if (binding !== input) value.uniforms[key] = binding;
  }
}

// Only retry a failed scene validation. Current files keep the fast path for live updates.
export function upgradeSceneSamplers(data: unknown) {
  if (!record(data) || !Array.isArray(data.boards)) return;
  function layer(item: unknown) {
    if (!record(item)) return;
    for (const paints of [item.paints, item.strokePaints, item.effects])
      if (Array.isArray(paints)) paints.forEach(upgradePaint);
  }
  for (const board of data.boards) {
    layer(board);
    if (record(board) && Array.isArray(board.layers)) board.layers.forEach(layer);
  }
}

// Authoring data is depth-checked by the caller. Never visit metadata or script inputs.
export function upgradeNodeSamplers(props: unknown) {
  if (!record(props)) return;
  for (const paint of [props.fill, props.stroke, props.effect]) {
    if (Array.isArray(paint)) paint.forEach(upgradePaint);
    else upgradePaint(paint);
  }
  if (record(props.descendants)) Object.values(props.descendants).forEach(upgradeNodeSamplers);
  if (Array.isArray(props.children)) props.children.forEach(upgradeNodeSamplers);
}

// Helpers in a resumed drawing session may still ask for the original preset keys.
export function legacyAssetKey(name: string) {
  if (!name.startsWith("pencil://")) return;
  const key = name.slice("pencil://".length);
  return key === "shaders/pencil-sketch.glsl" ? "shaders/graphite-sketch.glsl" : key;
}

// Only the renamed built-in shader uses this mapping. Embedded GLSL keeps its own uniforms.
export function upgradeSketchControls(uniforms: Record<string, unknown>) {
  if (!Object.hasOwn(uniforms, "u_pencil")) return;
  if (!Object.hasOwn(uniforms, "u_graphite")) uniforms.u_graphite = uniforms.u_pencil;
  delete uniforms.u_pencil;
}

export const legacyScriptParameter = "pencil";
