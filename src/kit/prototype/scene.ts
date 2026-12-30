import { SceneGraph, type NodeType, type SceneNode } from "@open-pencil/scene-graph";
import { colorToFill } from "@open-pencil/scene-graph/color";
import { Check, Errors } from "typebox/value";
import { checkLayer } from "./check-layer.js";
import {
  boundsSchema,
  documentSchema,
  envelopeSchema,
  maxCoordinate,
  type Board,
  type Layer,
  type PrototypeDocument
} from "./schema.js";
import { maxPrototypeBytes, prototypePath } from "./reference.js";
import { checkSurface } from "./surface.js";
import { upgradeSceneSamplers } from "./legacy.js";
import { clipsFrame } from "./layout.js";

// Both the publishing tool and the read-only renderer compile the same restricted
// document. Never spread a file's properties into a SceneNode or execute its text.
export { maxPrototypeBytes };
export function parsePrototype(json: string, path: string) {
  return buildScene(readPrototype(json, path));
}

// Compare against the already validated, bounded shape. This also handles
// nested padding, layout, paint objects and arrays of gradient stops.
export function sameValue(old: unknown, next: unknown): boolean {
  if (old === next) return true;
  if (
    !old ||
    !next ||
    typeof old !== "object" ||
    typeof next !== "object" ||
    Array.isArray(old) !== Array.isArray(next)
  )
    return false;
  const keys = Object.keys(old);
  return (
    keys.length === Object.keys(next).length &&
    keys.every((key) => Object.hasOwn(next, key) && sameValue(Reflect.get(old, key), Reflect.get(next, key)))
  );
}

function matchesWithNewBounds(old: Layer, next: unknown) {
  if (!Check(boundsSchema, next)) return false;
  const { x, y, width, height } = next;
  return sameValue({ ...old, x, y, width, height }, next);
}

function validDocument(
  data: unknown,
  known?: ReadonlyMap<string, Layer>,
  moved?: Set<string>
): data is PrototypeDocument {
  if (!Check(envelopeSchema, data)) return false;
  for (const board of data.boards) {
    for (const [i, layer] of board.layers.entries()) {
      if (!layer || typeof layer !== "object" || !("id" in layer) || typeof layer.id !== "string")
        return false;
      const old = known?.get(layer.id);
      if (old && sameValue(old, layer)) {
        board.layers[i] = old;
      } else if (old && moved && matchesWithNewBounds(old, layer)) {
        moved.add(old.id);
      } else if (!checkLayer(layer)) return false;
    }
  }
  return true;
}

// The live canvas already owns a graph. Validate the published document
// against the same rules without allocating another graph on handoff.
export function readPrototype(
  json: string,
  path: string,
  known?: ReadonlyMap<string, Layer>,
  moved?: Set<string>
) {
  // A UTF-16 code unit needs at most three UTF-8 bytes, even for unpaired surrogates.
  if (json.length * 3 > maxPrototypeBytes && new TextEncoder().encode(json).length > maxPrototypeBytes)
    throw new Error("Prototype exceeds 40 MiB.");
  const data: unknown = JSON.parse(json);
  if (!validDocument(data, known, moved)) {
    upgradeSceneSamplers(data);
    if (!validDocument(data, known, moved)) {
      const error = Errors(documentSchema, data)[0];
      throw new Error(`Invalid prototype at ${error.instancePath}: ${error.message}`);
    }
  }
  if (prototypePath(data) !== path) throw new Error("Prototype identity does not match the artifact.");
  validateStructure(data);
  return data;
}

export function nodeType(layer: Layer): NodeType {
  switch (layer.type) {
    case "text":
      return "TEXT";
    case "frame":
      return "FRAME";
    case "ellipse":
      return "ELLIPSE";
    case "polygon":
    case "path":
      return "VECTOR";
    // The renderer draws glyphs and native controls inside these bounds.
    // A paintless RECTANGLE is click-through in OpenPencil.
    case "input":
    case "radio":
    case "checkbox":
    case "switch":
    case "icon":
    case "button":
      return "SHAPE_WITH_TEXT";
    default:
      return layer.text ? "SHAPE_WITH_TEXT" : "RECTANGLE";
  }
}

function strokes({ stroke, strokeWidth }: Pick<Layer, "stroke" | "strokeWidth">): SceneNode["strokes"] {
  return stroke ? [{ ...colorToFill(stroke), weight: strokeWidth ?? 1, align: "INSIDE" }] : [];
}

export function attributes(layer: Layer): Partial<SceneNode> {
  const button = layer.type === "button";
  const color =
    layer.type === "text"
      ? (layer.color ?? layer.fill ?? "#1C2028")
      : (layer.fill ?? (layer.gradient ? layer.gradient.stops[0].color : button ? "#22252A" : undefined));
  return {
    x: layer.x,
    y: layer.y,
    rotation: layer.rotation ?? 0,
    flipX: layer.flipX ?? false,
    flipY: layer.flipY ?? false,
    width: layer.width,
    height: layer.height,
    name: layer.name?.trim() || layer.text?.trim().slice(0, 80) || layer.id,
    text: layer.text ?? "",
    fontSize: layer.fontSize ?? 14,
    fontWeight: layer.fontWeight ?? (button ? 550 : 400),
    textAlignHorizontal:
      layer.align === "right"
        ? "RIGHT"
        : layer.align === "center" || (!layer.align && button)
          ? "CENTER"
          : "LEFT",
    fills: color ? [colorToFill(color)] : [],
    strokes: strokes(layer),
    cornerRadius: layer.radius ?? (button ? 9 : 0),
    opacity: layer.opacity ?? 1,
    visible: !layer.hidden,
    clipsContent: clipsFrame(layer)
  };
}
export function boardAttributes(board: Board, x: number): Partial<SceneNode> {
  return {
    name: board.name,
    x,
    y: board.y ?? 0,
    width: board.width,
    height: board.height,
    visible: !board.hidden,
    flipX: board.flipX ?? false,
    flipY: board.flipY ?? false,
    clipsContent: true,
    fills: [colorToFill(board.fill ?? "#FFFFFF")],
    strokes: strokes(board),
    cornerRadius: board.radius ?? 10
  };
}
export function buildScene(doc: PrototypeDocument) {
  const graph = new SceneGraph();
  const page = graph.getPages()[0];
  graph.updateNode(page.id, { name: doc.title });
  const layers = new Map<string, Layer>();
  let nextX = 0;
  for (const board of doc.boards) {
    const x = board.x ?? nextX;
    nextX = Math.max(nextX, x + board.width + 104);
    graph.createNode("FRAME", page.id, boardAttributes(board, x), board.id);
    for (const layer of board.layers) {
      graph.createNode(nodeType(layer), layer.parent ?? board.id, attributes(layer), layer.id);
      layers.set(layer.id, layer);
    }
  }
  const specs = new Map(doc.boards.map((board) => [board.id, board]));
  return { graph, page, doc, layers, specs, boards: graph.getChildren(page.id) };
}

export function validateElementCount(boards: readonly { layers: readonly unknown[] }[]) {
  const count = boards.reduce((total, board) => total + board.layers.length, boards.length);
  if (count > 5000)
    throw new Error(
      `Prototype has ${count} elements (maximum 5000 including boards). Reduce the number of boards or layers.`
    );
}

type BrokenLink = { id: string; field: string; target: string };
export function validateStructure(doc: PrototypeDocument, reportLinks?: (links: BrokenLink[]) => never) {
  validateElementCount(doc.boards);
  const broken: BrokenLink[] = [];
  const boardIds = new Set(doc.boards.map((b) => b.id));
  const ids = new Set<string>();
  function unique(id: string) {
    if (ids.has(id)) throw new Error(`Duplicate prototype id: ${id}`);
    ids.add(id);
  }
  let nextX = 0;
  for (const board of doc.boards) {
    unique(board.id);
    checkSurface(board, doc.media);
    if (!board.name.trim()) throw new Error("Name each artboard.");
    const x = board.x ?? nextX;
    if (x > maxCoordinate)
      throw new Error(`Auto-position exceeds the coordinate range. Give board ${board.id} explicit x and y.`);
    nextX = Math.max(nextX, x + board.width + 104);
    const parents = new Map([[board.id, 0]]);
    const local = new Set<string>();
    const controls = new Set<string>();
    for (const layer of board.layers) {
      unique(layer.id);
      checkSurface(layer, doc.media);
      const parent = layer.parent ?? board.id;
      const depth = parents.get(parent);
      if (depth === undefined || depth >= 24)
        throw new Error(`Invalid or too deeply nested parent ${parent} for ${layer.id}`);
      if (layer.type === "frame") parents.set(layer.id, depth + 1);
      if (layer.type === "radio" && !layer.group) throw new Error(`Missing radio group: ${layer.id}`);
      if (layer.type === "path" && !layer.path) throw new Error(`Missing path data: ${layer.id}`);
      if (layer.type === "icon" && !layer.icon) throw new Error(`Missing icon: ${layer.id}`);
      if (["radio", "switch", "checkbox"].includes(layer.type)) {
        controls.add(layer.id);
        if (layer.group) controls.add(layer.group);
      }
      local.add(layer.id);
    }
    for (const layer of board.layers) {
      for (const field of ["toggle", "alternate", "anchorTo", "focusBoard", "enabledBy"] as const) {
        const target = layer[field];
        if (!target) continue;
        const allowed = field === "focusBoard" ? boardIds : field === "enabledBy" ? controls : local;
        if (allowed.has(target)) continue;
        if (!reportLinks) throw new Error(`Unknown interaction target for ${layer.id}`);
        broken.push({ id: layer.id, field, target });
      }
    }
  }
  if (broken.length) reportLinks?.(broken);
}
