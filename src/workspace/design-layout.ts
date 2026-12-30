import { checkSurface, surfaceImages } from "../kit/prototype/surface.js";
import { shaderResolver } from "./design-samplers.js";
import { createHash } from "node:crypto";
import { designFormat, designTitleFileName } from "../kit/prototype/reference.js";
import * as engine from "@open-pencil/taffy";
import { Check, Errors } from "typebox/value";
import { Compile } from "typebox/compile";
import type { TSchema } from "typebox";
import { designFonts, anchorBox, boxedLayer, fontLineHeight, paintError } from "../kit/prototype/layout.js";
import {
  boardSchema,
  documentSchema,
  inputLayerSchema,
  type Board,
  type Layer,
  type PrototypeDocument
} from "../kit/prototype/schema.js";
import { prototypeIcons } from "../kit/prototype/icons.js";
import { buildScene, validateStructure, maxPrototypeBytes } from "../kit/prototype/scene.js";
import { visualBounds } from "../kit/prototype/visual-bounds.js";
import { systemFaceAvailable, systemFontsReady } from "./design-system-fonts.js";
import { layoutBoard, layoutIssues } from "./prototype-layout.js";
import { accessibilityIssues } from "./design-accessibility.js";
import {
  pageRoot,
  childrenOf,
  DesignError,
  treeOrder,
  linkKeys,
  record,
  object,
  type Source,
  type Props,
  type NodeEntry,
  type Problem
} from "./design-document.js";

import { Variables } from "./design-variables.js";
import { derived, expandInstances } from "./design-components.js";
// Get after an edit must remeasure the scene. Compile the static schemas
// once rather than interpreting the entire schema for every layer and read.
const validBoard = Compile(boardSchema);
const validLayer = Compile(inputLayerSchema);
const validDocument = Compile(documentSchema);
export type Catalog = ReturnType<typeof prototypeIcons>;
export type Pending = { from: string; field: string; target: string };
type Rect = { x: number; y: number; width: number; height: number };
type Geometry = {
  bounds: Rect;
  boardBounds: Rect;
  worldBounds: Rect;
  board: string;
  index: number;
  problems?: string[];
};
const frameKeys = [
  "color",
  "layout",
  "gap",
  "padding",
  "wrap",
  "columns",
  "alignItems",
  "justifyContent",
  "clip"
];
const entityFields = ["context", "metadata", "enabled", "flipX", "flipY"];
const common = [
  "name",
  "x",
  "y",
  "width",
  "height",
  "fill",
  "stroke",
  "strokeWidth",
  "strokeAlignment",
  "strokeDash",
  "strokeLinecap",
  "strokeLinejoin",
  "effect",
  "mask",
  "theme",
  ...entityFields,
  "cornerRadius",
  "radius",
  "shadow",
  "gradient",
  "placeholder",
  "reusable"
];
const layerKeys = [
  "rotation",
  "margin",
  "marginTop",
  "marginRight",
  "marginBottom",
  "marginLeft",
  "position",
  "layoutPosition",
  "opacity",
  "hidden",
  "toggle",
  "alternate",
  "focusBoard",
  "enabledBy",
  "anchorTo",
  "placement",
  "offset"
];
const fontKeys = [
  "fontSize",
  "fontFamily",
  "fontWeight",
  "fontStyle",
  "textAlignVertical",
  "underline",
  "strikethrough",
  "lineHeight",
  "lineHeightPx",
  "letterSpacing",
  "textAlign",
  "align",
  "color",
  "padding",
  "content",
  "text"
];
const iconKeys = ["icon", "library", "weight"];
const toggleKeys = ["group", "checked", "activeFill"];
const kinds: Record<string, string[]> = {
  frame: frameKeys,
  rectangle: [],
  rect: [],
  ellipse: ["innerRadius", "sweepAngle", "startAngle"],
  polygon: ["polygonCount"],
  path: ["path", "geometry", "viewBox", "fillRule"],
  text: [...fontKeys, "textGrowth"],
  button: [...fontKeys, ...iconKeys, "iconPosition", "activeFill", "activeColor", "activeIcon"],
  icon: [...iconKeys, "color", "iconFontFamily", "iconFontName"],
  icon_font: [...iconKeys, "color", "iconFontFamily", "iconFontName"],
  input: fontKeys,
  checkbox: [...fontKeys, ...toggleKeys],
  radio: [...fontKeys, ...toggleKeys],
  switch: [...fontKeys, ...toggleKeys]
};
export const designOptions: Record<string, readonly string[]> = {
  layout: ["horizontal", "vertical", "grid", "none"],
  alignItems: ["start", "center", "end", "stretch", "baseline"],
  justifyContent: ["start", "center", "end", "space_between", "space_around", "space_evenly"],
  textGrowth: ["auto", "fixed-width", "fixed-width-height"],
  position: ["flow", "absolute"],
  placement: ["top", "bottom", "left", "right"],
  iconPosition: ["left", "right"],
  textAlign: ["left", "center", "right", "justify"],
  textAlignVertical: ["top", "middle", "bottom"]
};
const propertyTypes: Record<string, string | readonly string[]> = {
  name: "layer name, 1–100 characters",
  context: "authoring context string, retained by Get",
  metadata: "JSON object retained by Get, never executed or rendered",
  enabled: "boolean, false hides the node and its descendants",
  flipX: "boolean, mirror horizontally about the local center",
  flipY: "boolean, mirror vertically about the local center",
  placeholder: "boolean, clear before delivery",
  reusable: "boolean | variant axes | variant selection",
  slot: "[] | recommended component IDs",
  ref: "reusable ID",
  variant: "{axis:value}",
  descendants: "{childNameOrId:patch}",
  width: "px | fill_container | fit_content",
  height: "px | fill_container | fit_content",
  fill: "hex | paint | paint[]",
  stroke: "hex | paint | paint[]",
  strokeWidth: "px | CSS sides | {top,right,bottom,left}",
  strokeAlignment: ["inner", "center", "outer"],
  strokeDash: "dash and gap lengths in px[]",
  strokeLinecap: ["butt", "round", "square"],
  strokeLinejoin: ["miter", "round", "bevel"],
  effect: "effect | effect[]",
  mask: "ellipse | {geometry,viewBox}",
  cornerRadius: "px | [topLeft,topRight,bottomRight,bottomLeft]",
  padding: "px | CSS sides",
  margin: "px | CSS sides",
  fontWeight: "100..900 | weight name",
  fontFamily: "family name",
  fontSize: "px",
  lineHeight: "multiplier",
  lineHeightPx: "px",
  content: "string",
  text: "alias of content",
  color: "hex",
  activeFill: "hex",
  activeColor: "hex",
  activeIcon: "icon name, requires icon",
  rotation: "degrees",
  x: "px",
  y: "px",
  opacity: "0..1",
  clip: "boolean",
  columns: "integer 1..100",
  gap: "px, negative overlaps adjacent children",
  wrap: "boolean",
  hidden: "boolean",
  focusBoard: "board ID | @name",
  toggle: "layer ID",
  alternate: "opposite layer ID",
  icon: "icon name",
  innerRadius: "0..1 fraction of outer radius",
  startAngle: "-360..360 degrees, 0 right, 90 up",
  sweepAngle: "-360..360 degrees, positive counterclockwise",
  polygonCount: "integer 3..1024",
  fillRule: ["nonzero", "evenodd"],
  geometry: "SVG path",
  viewBox: "[x,y,w,h]",
  url: "task artifact path from Assets() (e.g. ./hero.png) | attachment:<uploadId> | asset ID | public HTTPS",
  mode: "cover | contain | stretch"
};
// Assembly fields are resolved before layout validation. Keep the input
// reference separate so describing a ref never relaxes the layer schema.
const assemblyFields: Record<string, string[]> = {
  group: ["name", "x", "y", "width", "height", "children"],
  script: ["name", "scriptUri", "inputs", "width", "height"],
  browser: ["name", "url", "pageId", "width", "height", "deviceId", "zoom", "scrollX", "scrollY"],
  note: ["name", "x", "y", "width", "height", "color", "content"],
  image: ["url", "mode", "width", "height", "cornerRadius"],
  ref: ["name", "ref", "variant", "descendants", "width", "height"],
  variants: ["name", "reusable", "layout", "gap", "padding", "width", "height"]
};
export function fieldHelp(kind: string) {
  const fields = Object.hasOwn(assemblyFields, kind)
    ? [...assemblyFields[kind], ...entityFields]
    : designFields(kind);
  if (!fields) return;
  if (kind === "frame") fields.push("slot");
  const defaults: Props = {};
  if (kind === "frame")
    Object.assign(defaults, { layout: "horizontal", gap: 0, alignItems: "start", justifyContent: "start" });
  if (kind === "text")
    defaults.textGrowth = "auto without width, fixed-width with width, fixed-width-height with both";
  if (kind === "button") Object.assign(defaults, { iconPosition: "left", padding: [10, 16] });
  if (kind === "image") defaults.mode = "cover";
  if (kind === "browser")
    Object.assign(defaults, { deviceId: "responsive", zoom: 1, scrollX: 0, scrollY: 0 });
  if (kind === "input") Object.assign(defaults, { width: 240, height: 40 });
  if (kind === "icon" || kind === "icon_font")
    Object.assign(defaults, { width: 24, height: 24, library: "lucide" });
  if (["rect", "rectangle", "ellipse", "path", "polygon"].includes(kind))
    Object.assign(defaults, { size: "supply width and height", rotation: 0 });
  if (kind === "ellipse") Object.assign(defaults, { innerRadius: 0, startAngle: 0, sweepAngle: 360 });
  const types = Object.fromEntries(
    fields
      .filter((key) => Object.hasOwn(designOptions, key) || Object.hasOwn(propertyTypes, key))
      .map((key) => [key, Object.hasOwn(designOptions, key) ? designOptions[key] : propertyTypes[key]])
  );
  if (kind === "browser")
    Object.assign(types, {
      deviceId: ["responsive", "phone", "tablet-landscape"],
      zoom: "positive scale",
      scrollX: "CSS pixels",
      scrollY: "CSS pixels"
    });
  return { fields, defaults, types };
}
export function designFields(kind: string) {
  return Object.hasOwn(kinds, kind) ? [...new Set([...common, ...layerKeys, ...kinds[kind]])] : undefined;
}

function invalid(schema: TSchema, value: unknown) {
  const e = Errors(schema, value)[0];
  return (e.instancePath || "node") + " " + e.message;
}

function fieldError(path: string, message: string, hint?: string, code = "invalid_field"): never {
  throw new DesignError([{ phase: "validation", code, path, message, hint }]);
}

function schemaErrors(schema: TSchema, value: unknown): never {
  const problems: Problem[] = [];
  for (const e of Errors(schema, value)) {
    const path = e.instancePath
      .replace(/^\//, "")
      .replaceAll("/", ".")
      .replace(/^layout\.align$/, "alignItems")
      .replace(/^layout\.justify$/, "justifyContent");
    if (problems.some((p) => p.path === path)) continue;
    const hint =
      path === "fontFamily"
        ? "Use sans, text, serif or mono. No external font downloads."
        : path === "shadow"
          ? "Use true or {x:0,y:8,blur:16,color:'#12121233'}."
          : path === "alignItems"
            ? "Use start, center, end, stretch or baseline."
            : path === "justifyContent"
              ? "Use start, center, end, space_between, space_around or space_evenly."
              : path === "width" || path === "height"
                ? "Use a value in (0, 16384] or a compatible flexible dimension."
                : ["color", "stroke", "fill"].includes(path)
                  ? "Use a hex color such as #AA492B."
                  : undefined;
    problems.push({
      phase: "validation",
      code: "invalid_field",
      path,
      message:
        (path || "node") +
        " " +
        e.message +
        (object(value) && path
          ? " (received " +
            String(
              path.split(".").reduce<unknown>((v, k) => (object(v) ? v[k] : undefined), value) ??
                (object(value.layout) ? value.layout[path === "alignItems" ? "align" : "justify"] : undefined)
            ).slice(0, 80) +
            ")"
          : ""),
      hint
    });
    if (problems.length === 6) break;
  }
  throw new DesignError(problems);
}
function padding(value: unknown) {
  if (!Array.isArray(value)) return value;
  if (value.length < 1 || value.length > 4) throw new Error("Supply one to four pixel values in CSS order.");
  const [top, right = top, bottom = top, left = right] = value;
  return { top, right, bottom, left };
}
function spacingOf(p: Props, name: "padding" | "margin") {
  const base = padding(p[name]);
  const overrides: Props = {};
  for (const side of ["top", "right", "bottom", "left"]) {
    const key = name + side[0].toUpperCase() + side.slice(1);
    if (p[key] !== undefined) {
      overrides[side] = p[key];
      delete p[key];
    }
  }
  if (!Object.keys(overrides).length) return base;
  if (base === undefined) return overrides;
  if (typeof base === "number") return { top: base, right: base, bottom: base, left: base, ...overrides };
  return { ...record(base, name), ...overrides };
}
function layoutOf(p: Props) {
  if (p.layout === "none") {
    if (p.columns !== undefined) throw new Error("columns needs layout:'grid'.");
    return undefined;
  }
  if (!["horizontal", "vertical", "grid", undefined].includes(p.layout as string | undefined))
    throw new Error("Use layout:'horizontal', 'vertical', 'grid' or 'none'.");
  if (p.layout === "grid" && p.columns === undefined) throw new Error("Set columns for a grid layout.");
  if (p.layout !== "grid" && p.columns !== undefined) throw new Error("columns needs layout:'grid'.");
  return {
    direction: p.layout === "vertical" ? "column" : "row",
    align: p.alignItems,
    justify: typeof p.justifyContent === "string" ? p.justifyContent.replaceAll("_", "-") : p.justifyContent,
    gap: p.gap,
    padding: padding(p.padding),
    wrap: p.wrap,
    columns: p.columns
  };
}

// Infer a manual frame only from known child extents. An unknown child
// size cannot be assumed to be zero. Work bottom-up so nested artwork and
// subsequent updates share the same sizing rule.
function manualExtents(nodes: NodeEntry[]) {
  const sizes = new Map<string, Props>();
  const children = childrenOf(nodes);
  function numeric(value: unknown) {
    if (typeof value === "number") return value;
  }
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (node.props.type !== "frame" || node.props.layout !== "none") continue;
    const items = children.get(node.id);
    if (!items?.length) continue;
    const values: Props = {};
    for (const [axis, offset] of [
      ["width", "x"],
      ["height", "y"]
    ]) {
      if (node.props[axis] !== undefined && node.props[axis] !== "fit_content") continue;
      let end = 0;
      for (const child of items) {
        const length = numeric(sizes.get(child.id)?.[axis] ?? child.props[axis]);
        const start = numeric(child.props[offset] ?? 0);
        if (length === undefined || start === undefined || child.props.anchorTo || child.props.rotation) {
          end = 0;
          break;
        }
        end = Math.max(end, start + length);
      }
      if (end > 0) values[axis] = end;
    }
    if (Object.keys(values).length) sizes.set(node.id, values);
  }
  return sizes;
}

function geometry(node: NodeEntry, p: Props, isBoard: boolean, kind: string) {
  const box: Props = {};
  const missing: string[] = [];
  const content =
    (kind === "frame" && p.layout !== "none") ||
    ["text", "button", "input", "radio", "checkbox", "switch"].includes(kind);
  for (const axis of ["width", "height"]) {
    const value = p[axis];
    if (typeof value === "number") box[axis] = value;
    else if (value === "fill_container" && !isBoard) box[axis + "Mode"] = "fill";
    else if (value === undefined && kind === "input") box[axis] = axis === "width" ? 240 : 40;
    else if ((value === undefined || value === "fit_content") && content) {
      if (isBoard) box[axis] = 1;
      else box[axis + "Mode"] = "hug";
    } else if (value === undefined && kind === "icon") box[axis] = 24;
    else if (value === undefined && isBoard) box[axis] = axis === "width" ? 1440 : 960;
    else if (value === undefined) missing.push(axis);
    else
      fieldError(
        axis,
        "Invalid " +
          axis +
          ". Use positive pixels" +
          (isBoard ? " or fit_content." : " or fit_content / fill_container in flow.")
      );
  }
  if (missing.length)
    fieldError(
      missing.join(","),
      "Provide " + missing.join(" and ") + " in pixels for " + node.props.type + ".",
      kind === "frame" && p.layout === "none"
        ? "Manual frames need fixed dimensions when child bounds are unknown. Set " +
            missing.join(" and ") +
            " on this frame."
        : "For example {width:120,height:48}.",
      "missing_size"
    );
  return box;
}

function compact(p: Props) {
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined));
}

function aliases(kind: unknown) {
  return [
    ["clipsContent", "clip"],
    ["clipContent", "clip"],
    ["rotate", "rotation"],
    ["radius", "cornerRadius"],
    ["text", "content"],
    ["layoutPosition", "position"],
    ["justify", "justifyContent"],
    ["align", kind === "frame" || kind === "ref" ? "alignItems" : "textAlign"]
  ] as const;
}

// Apply the same bounded vocabulary to inserts, copies and updates.
export function normalizeProperties(p: Props, notices: Set<string>, patch = false, kind = p.type) {
  for (const [alias, key] of aliases(kind)) {
    if (!Object.hasOwn(p, alias)) continue;
    if (Object.hasOwn(p, key) && p[key] !== p[alias])
      fieldError(alias, "Conflicting " + alias + " and " + key + ". Supply only " + key + ".");
    p[key] = p[alias];
    delete p[alias];
  }
  if (kind === "text" && Object.hasOwn(p, "href")) {
    delete p.href;
    notices.add("Text href is ignored. Use focusBoard for a prototype destination.");
  }
  if (p.type === "image") {
    if (typeof p.url !== "string" || p.fill !== undefined)
      fieldError("url", "Use {type:'image',url,mode:'fill',width,height} or an image fill.");
    p.type = "rect";
    p.fill = { type: "image", url: p.url, mode: p.mode ?? "cover" };
    delete p.url;
    delete p.mode;
  }
  for (const key of ["alignItems", "justifyContent"]) {
    const value = p[key];
    if (typeof value === "string" && /^flex[-_](start|end)$/.test(value)) p[key] = value.slice(5);
  }
  if (Array.isArray(p.strokeWidth)) p.strokeWidth = padding(p.strokeWidth);
  // Shared drawing helpers sometimes spread text styles onto plain shapes.
  // Preserve geometry, fill and links. A style for absent text has no effect.
  if (typeof kind === "string" && ["rectangle", "rect", "ellipse", "polygon", "path"].includes(kind)) {
    for (const field of fontKeys) {
      if (["content", "text", "color", "padding"].includes(field) || !Object.hasOwn(p, field)) continue;
      delete p[field];
      notices.add("Ignored " + field + " on " + kind + ". Apply text styling to a text layer.");
    }
  }
  for (const field of Object.keys(p)) {
    if (
      ["cursor", "className", "userSelect", "selectable", "locked", "ariaLabel", "draggable"].includes(field)
    ) {
      delete p[field];
      notices.add("Ignored unsupported " + field + ".");
    } else if (!patch && p[field] === null && !["type", "ref", "id"].includes(field)) delete p[field];
  }
  if (object(p.descendants))
    for (const value of Object.values(p.descendants))
      if (object(value)) normalizeProperties(value, notices, true);
}
function normalizeAppearance(p: Props, board: boolean, warnings: string[]) {
  if (p.context !== undefined && typeof p.context !== "string")
    fieldError("context", "Use a string for node context.");
  if (p.metadata !== undefined && !object(p.metadata))
    fieldError("metadata", "Use a JSON object for node metadata.");
  // Get, copy and component overrides read these annotations from the source.
  // Keep them out of the renderer and exported documents.
  delete p.context;
  delete p.metadata;
  for (const key of linkKeys) if (p[key] === null) delete p[key];
  if (board && (p.hidden !== undefined || p.visible !== undefined))
    fieldError(
      "hidden",
      "A top-level frame is a screen. Hide only layers inside it.",
      "Use placeholder:true for an unfinished board. Delete experiments or clear the placeholder when complete."
    );
  if (!board && typeof p.visible === "boolean") {
    if (p.hidden !== undefined) throw new Error("Use only one of hidden and visible.");
    p.hidden = !p.visible;
    delete p.visible;
  }
  if (p.position === "relative") p.position = "flow";
  if (p.border !== undefined) {
    if (p.stroke !== undefined || p.strokeWidth !== undefined)
      fieldError("border", "Use border or stroke, not both.");
    const border = typeof p.border === "string" ? { color: p.border } : record(p.border, "border");
    if (border.color === undefined || Object.keys(border).some((k) => !["color", "width"].includes(k)))
      fieldError("border", "Use {color:'#172322',width:1}, or stroke and strokeWidth.");
    p.stroke = border.color;
    p.strokeWidth = padding(border.width ?? 1);
    delete p.border;
  }
  if (p.layout === "none") {
    const ignored = [];
    for (const k of ["gap", "padding", "alignItems", "justifyContent", "wrap"]) {
      const v = p[k];
      if (v === undefined) continue;
      if (v !== 0 && v !== false && !(Array.isArray(v) && v.every((x) => x === 0))) ignored.push(k);
      delete p[k];
    }
    if (ignored.length) {
      const warning =
        "Manual frames position children with x and y. Ignored " +
        ignored.join(", ") +
        ". Use a horizontal or vertical layout for spacing.";
      if (!warnings.includes(warning)) warnings.push(warning);
    }
  }
  if (p.type === "frame" && (p.overflow === "hidden" || p.overflow === "visible")) {
    if (p.clip !== undefined) throw new Error("Use only one of clip and overflow.");
    p.clip = p.overflow === "hidden";
    delete p.overflow;
  }
  if (typeof p.fontFamily === "string") {
    const font = p.fontFamily.trim().toLowerCase();
    const family = /^(noto serif( sc)?|songti sc|georgia|times new roman|source han serif sc)$/.test(font)
      ? "serif"
      : /^(sans-serif|noto sans( sc)?|arial|pingfang sc|system-ui|source han sans sc)$/.test(font)
        ? "sans"
        : /^(monospace|sf mono|jetbrains mono)$/.test(font)
          ? "mono"
          : undefined;
    if (family) {
      if (!systemFaceAvailable(font)) {
        const warning =
          systemFontsReady() && /^(pingfang sc|songti sc)$/.test(font)
            ? p.fontFamily + " is unavailable here. Using the " + family + " fallback."
            : "Using " + family + " font stack for " + p.fontFamily + ".";
        if (!warnings.includes(warning)) warnings.push(warning);
      }
      p.fontFamily = family;
    }
  }
  for (const key of ["fill", "color", "stroke", "activeFill", "activeColor"]) {
    if (p[key] === "white") p[key] = "#FFFFFF";
    if (p[key] === "black") p[key] = "#000000";
    if (p[key] === "transparent") p[key] = "#00000000";
    if (p[key] === "none" && (key === "stroke" || key === "fill")) {
      delete p[key];
      if (key === "stroke") delete p.strokeWidth;
    }
  }
  if (p.shadow === "none") p.shadow = false;
  if (typeof p.shadow === "string" && p.shadow.length <= 140) {
    const parts = p.shadow.trim().split(/\s+/);
    const color = parts.pop();
    if (
      (parts.length === 3 || parts.length === 4) &&
      parts.every((v) => /^-?\d+(?:\.\d+)?(?:px)?$/.test(v))
    ) {
      const [x, y, blur, spread] = parts.map((v) => Number.parseFloat(v));
      p.shadow = { x, y, blur, ...(parts.length === 4 ? { spread } : {}), color };
    }
  }
}

// Suggest a single field spelling only when unambiguous. The caller decides
// whether to apply it and rollback() checks that it occurs exactly once.
function fieldSpelling(key: string, allowed: Set<string>) {
  if (!/^[a-zA-Z]\w{3,39}$/.test(key)) return;
  const lower = key.toLowerCase();
  const near = [...allowed].filter((k) => {
    if (k.length < 4) return false;
    const other = k.toLowerCase();
    if (lower === other) return true;
    if (other.length >= 6 && key.endsWith(k[0].toUpperCase() + k.slice(1))) return true;
    if (Math.abs(lower.length - other.length) > 1) return false;
    let i = 0;
    while (i < lower.length && lower[i] === other[i]) i++;
    return (
      lower.slice(i + Number(lower.length >= other.length)) ===
      other.slice(i + Number(other.length >= lower.length))
    );
  });
  if (near.length === 1) return near[0];
}

function parsedWeight(input: string) {
  const weights: Record<string, number> = {
    thin: 100,
    extralight: 200,
    light: 300,
    normal: 400,
    regular: 400,
    medium: 500,
    semibold: 600,
    bold: 700,
    extrabold: 800,
    black: 900
  };
  const name = input.replace(/[-_ ]/g, "").toLowerCase();
  return Object.hasOwn(weights, name) ? weights[name] : Number(name);
}
function convert(
  node: NodeEntry,
  p: Props,
  parent: Board | Layer | undefined,
  icons: Catalog,
  warnings: string[],
  media: PrototypeDocument["media"]
) {
  const { id } = node;
  const board = !parent;
  const kind = p.type === "rectangle" ? "rect" : p.type === "icon_font" ? "icon" : p.type;
  if (typeof kind !== "string" || !Object.hasOwn(kinds, kind))
    fieldError(
      "type",
      "Specify type: frame, rectangle, ellipse, text, path, icon, button, switch, checkbox, radio or input."
    );
  const face =
    typeof p.fontFamily === "string" && !["text", "mono", "serif", "sans"].includes(p.fontFamily)
      ? p.fontFamily.trim()
      : undefined;
  if (face && !/^[a-zA-Z0-9 ._\-\u3400-\u9FFF]{1,80}$/.test(face))
    fieldError("fontFamily", "Use a font family name or sans, serif, text, mono.");
  if (board && kind !== "frame") throw new Error("Unsupported root shape.");
  normalizeAppearance(p, board, warnings);
  for (const key of ["layout", "alignItems", "justifyContent", "textGrowth", "position", "placement"]) {
    const value = p[key];
    if (value === undefined) continue;
    const legal = designOptions[key];
    const actual = key === "justifyContent" && typeof value === "string" ? value.replaceAll("-", "_") : value;
    if (typeof actual !== "string" || !legal.includes(actual))
      fieldError(
        key,
        "Unsupported " + key + " " + JSON.stringify(value).slice(0, 80) + ".",
        "Choose " + legal.join(", ") + "."
      );
  }
  const bundled = face && designFonts.find((f) => f.toLowerCase() === face.toLowerCase());
  if (bundled) p.fontFamily = bundled === "IBM Plex Mono" ? "mono" : "sans";
  else if (face?.startsWith("FC-") || face === "-webkit-standard") p.fontFamily = "sans";
  else if (face && p.fontFamily === face) {
    p.fontFamily = "sans";
    if (!systemFaceAvailable(face)) {
      const warning = "Using local " + face + " when installed, with bundled sans fallback.";
      if (!warnings.includes(warning)) warnings.push(warning);
    }
  }
  const paddingValue = spacingOf(p, "padding");
  if (paddingValue !== undefined) p.padding = paddingValue;
  const marginValue = spacingOf(p, "margin");
  if (marginValue !== undefined) {
    if (!parent?.layout || p.position === "absolute" || p.layoutPosition === "absolute" || p.anchorTo)
      fieldError("margin", "Margin applies to children in flow. Use x and y in manual layouts.");
    p.margin = marginValue;
  }
  if (kind === "frame" && p.color !== undefined && !Check(inputLayerSchema.properties.color, p.color))
    fieldError("color", "Use a hex color for text inside this frame.");
  const allowed = new Set(board ? [...common, ...frameKeys] : designFields(kind));
  if (kind === "frame") allowed.add("browserUrl").add("browserFrame");
  const extra = Object.keys(p).filter((k) => k !== "type" && !allowed.has(k));
  if (extra.length) {
    const candidate = extra.length === 1 ? fieldSpelling(extra[0], allowed) : undefined;
    const canonical = aliases(kind).find(([alias]) => alias === candidate)?.[1] ?? candidate;
    const advice: Partial<Problem> = {};
    if (canonical && Object.hasOwn(p, canonical)) {
      advice.hint = "Remove " + extra[0] + " and keep the existing " + canonical + ".";
      advice.duplicateOf = canonical;
    } else if (candidate) {
      advice.hint = "Did you mean " + candidate + "?";
      advice.edit = { find: extra[0], replace: candidate };
    } else if (kind === "frame" && !board && p.content !== undefined) {
      advice.hint =
        p.icon !== undefined
          ? "Insert defaults to a frame. For a labelled button, set type:'button' on Insert."
          : "Insert defaults to a frame. Use type:'text' for a label or type:'button' for a button.";
    }
    throw new DesignError([
      {
        phase: "validation",
        code: "invalid_field",
        path: extra.join(",").slice(0, 120),
        message:
          "Unsupported " + kind + " field " + extra.join(", ") + ". See design_help({topic:'" + kind + "'}).",
        ...advice
      }
    ]);
  }
  if (
    (p.placeholder !== undefined && typeof p.placeholder !== "boolean") ||
    (p.reusable !== undefined && typeof p.reusable !== "boolean")
  )
    throw new Error("Use a boolean for placeholder and reusable.");
  for (const [a, b] of [
    ["text", "content"],
    ["align", "textAlign"],
    ["radius", "cornerRadius"],
    ["lineHeight", "lineHeightPx"],
    ["position", "layoutPosition"],
    ["icon", "iconFontName"],
    ["library", "iconFontFamily"]
  ]) {
    if (p[a] !== undefined && p[b] !== undefined) throw new Error("Use only one of " + a + " and " + b + ".");
  }
  if (p.alternate && !p.toggle)
    fieldError(
      "alternate",
      "alternate needs a toggle target.",
      "Put hidden:true on the second panel. Use {toggle:second,alternate:first} on the switch."
    );
  if ((p.offset !== undefined || p.placement) && !p.anchorTo)
    throw new Error("Use anchorTo with placement and offset.");
  if (kind === "text" && p.textGrowth !== undefined) {
    if (p.textGrowth === "auto") {
      delete p.width;
      delete p.height;
    }
    if (p.textGrowth === "fixed-width") delete p.height;
    if (
      (p.textGrowth !== "auto" && p.width === "fit_content") ||
      (p.textGrowth === "fixed-width-height" && p.height === "fit_content")
    )
      fieldError("textGrowth", "Provide fixed dimensions or fill_container for fixed text.");
  }
  const out: Props = {
    ...p,
    ...geometry(node, p, board, kind),
    id,
    type: kind,
    radius: p.cornerRadius ?? p.radius
  };
  if (face) out.face = bundled ?? face;
  if (kind === "path") {
    if (p.geometry !== undefined && p.path !== undefined)
      fieldError("geometry", "Specify one SVG path in geometry.");
    const outline = p.geometry ?? p.path;
    if (outline !== undefined && typeof outline !== "string")
      fieldError("geometry", "Supply SVG path geometry such as 'M0 0 L50 30'.");
    if (outline === undefined || outline === "") {
      // A new path can reserve a layout box before it has a contour.
      // A move alone paints nothing, including with a stroke or a fill.
      out.path = "M0 0";
      if (warnings.length < 32)
        warnings.push(
          id + ": empty path. Add geometry with Update('" + id + "',{geometry:'M0 0 L50 30 L45 0 Z'})."
        );
    } else {
      out.path = outline;
      if (p.geometry !== undefined) out.fitPath = true;
    }
    delete out.geometry;
  }
  if (kind === "polygon") out.polygonCount ??= 3;
  if (Array.isArray(out.radius)) {
    out.corners = out.radius;
    delete out.radius;
  }
  if (typeof out.strokeWidth === "object") {
    out.edges = out.strokeWidth;
    delete out.strokeWidth;
  }
  for (const [key, target] of [
    ["fill", "paints"],
    ["stroke", "strokePaints"]
  ]) {
    const input = out[key];
    if (!input || typeof input !== "object") continue;
    const values: unknown[] = Array.isArray(input) ? input : [input];
    out[target] = values.map((item) => (typeof item === "string" ? { type: "color", color: item } : item));
    delete out[key];
  }
  if (out.effect !== undefined) {
    out.effects = Array.isArray(out.effect) ? out.effect : [out.effect];
    delete out.effect;
  }
  if (out.widthMode && out.widthMode !== "fixed") delete out.width;
  if (out.heightMode && out.heightMode !== "fixed") delete out.height;
  for (const key of ["cornerRadius", "placeholder", "reusable"]) delete out[key];
  if (kind === "frame") {
    for (const key of frameKeys) if (key !== "clip") delete out[key];
    out.layout = layoutOf(p);
    if (out.layout) out.layout = compact(record(out.layout, "layout"));
  } else if (p.padding !== undefined) out.padding = padding(p.padding);
  if (board) {
    if (p.clip === false) throw new Error("Boards always clip. Use a nested frame for overflow.");
    if (p.enabled === false) out.hidden = true;
    delete out.enabled;
    delete out.clip;
    delete out.type;
    out.name = p.name ?? "Frame " + id;
    out.layers = [];
    out.reflow = true;
    out.radius ??= 0;
    const input = compact(out);
    if (!validBoard.Check(input)) schemaErrors(boardSchema, input);
    checkSurface(input, media);
    const problem = paintError(input);
    if (problem) throw new Error(problem);
    return input;
  }
  if ("type" in parent) out.parent = parent.id;
  out.position = p.anchorTo ? "absolute" : (p.layoutPosition ?? p.position);
  // A grid cell constrains an unsized card before its text is measured.
  // Preserve explicit fit_content and fixed geometry.
  if (
    parent.layout?.columns &&
    out.position !== "absolute" &&
    kind === "frame" &&
    p.width === undefined &&
    out.widthMode === "hug"
  )
    out.widthMode = "fill";
  if (!parent.layout || out.position === "absolute") {
    out.x = p.x ?? 0;
    out.y = p.y ?? 0;
  } else if ((p.x !== undefined && p.x !== 0) || (p.y !== undefined && p.y !== 0)) {
    warnings.push(
      id + " uses flow. Set position:'absolute' to apply x/y or clear them with {x:null,y:null}."
    );
  }
  if (p.content !== undefined) out.text = p.content;
  if (p.textAlign !== undefined) out.align = p.textAlign;
  if (p.lineHeightPx !== undefined) out.lineHeight = p.lineHeightPx;
  if (p.lineHeight === 0) delete out.lineHeight;
  if (p.lineHeight !== undefined && p.lineHeight !== 0) {
    if (typeof p.lineHeight !== "number" || p.lineHeight <= 0 || p.lineHeight > 6)
      throw new Error("lineHeight is a multiplier. Use lineHeightPx for pixels.");
    out.lineHeight = p.lineHeight * Number(p.fontSize ?? 14);
  }
  if (kind === "text") {
    if (out.lineHeight === undefined && !fontLineHeight(out))
      out.lineHeight = Math.round(Number(p.fontSize ?? 14) * 1.21);
    out.textAlignVertical ??= "top";
  }
  if (p.textGrowth !== undefined) {
    if (
      (p.textGrowth !== "auto" && p.width === undefined) ||
      (p.textGrowth === "fixed-width-height" && p.height === undefined)
    )
      throw new Error("Supply the fixed text dimensions.");
  }
  for (const key of [
    "content",
    "textAlign",
    "lineHeightPx",
    "textGrowth",
    "layoutPosition",
    "iconFontFamily",
    "iconFontName"
  ])
    delete out[key];
  if (kind === "button") out.padding ??= { top: 10, right: 16, bottom: 10, left: 16 };
  if (kind === "button" && !p.icon && p.iconPosition)
    fieldError("iconPosition", "iconPosition requires a button icon.");
  if (kind === "button" && !p.icon && p.activeIcon)
    fieldError(
      "activeIcon",
      "activeIcon requires a default button icon.",
      "Set icon and activeIcon on the same button."
    );
  if (kind === "icon" || (kind === "button" && p.icon)) {
    out.library = p.library ?? p.iconFontFamily ?? "lucide";
    out.icon = p.icon ?? p.iconFontName;
    if (kind === "button") out.iconPosition = p.iconPosition ?? "left";
  }
  if (kind === "text") {
    out.text ??= "";
    if (typeof out.text !== "string") fieldError("content", "Provide a text string.");
  }
  const input = compact(out);
  if (!validLayer.Check(input)) schemaErrors(inputLayerSchema, input);
  for (const key of ["icon", "activeIcon"] as const) {
    const icon = input[key];
    if (!icon || !input.library) continue;
    const resolved = icons.resolve(icon, input.library);
    if (resolved.icon === icon && resolved.library === input.library) continue;
    warnings.push(
      `${id} ${key} ${icon} → ${resolved.library}/${resolved.icon}. Search design_help({topic:'icons'}).`
    );
    input[key] = resolved.icon;
    if (key === "icon") input.library = resolved.library;
  }
  checkSurface(input, media);
  const layer = boxedLayer(input, parent.layout);
  if (typeof layer === "string") throw new Error(layer);
  return layer;
}

function bounds(node: Layer | Board, x = 0, y = 0) {
  return { x: x + (node.x ?? 0), y: y + (node.y ?? 0), width: node.width, height: node.height };
}
function positions(doc: PrototypeDocument) {
  const { boards } = doc;
  const transformed = boards.some(
    (b) => b.flipX || b.flipY || b.layers.some((l) => l.rotation || l.flipX || l.flipY)
  )
    ? buildScene(doc).graph
    : undefined;
  const result = new Map<string, Geometry>();
  const order = new Map<string, number>();
  for (const [index, b] of boards.entries()) {
    const box = bounds(b);
    result.set(b.id, {
      bounds: box,
      boardBounds: { ...box, x: 0, y: 0 },
      worldBounds: box,
      index,
      board: b.id
    });
    for (const l of b.layers) {
      const parent = l.parent ?? b.id;
      const base = result.get(parent)!;
      const i = order.get(parent) ?? 0;
      order.set(parent, i + 1);
      const world = transformed
        ? visualBounds(transformed, l.id)
        : bounds(l, base.worldBounds.x, base.worldBounds.y);
      result.set(l.id, {
        bounds: bounds(l),
        boardBounds: transformed
          ? { ...world, x: world.x - box.x, y: world.y - box.y }
          : bounds(l, base.boardBounds.x, base.boardBounds.y),
        worldBounds: world,
        index: i,
        board: b.id
      });
    }
  }
  return result;
}

function anchors(doc: PrototypeDocument) {
  const { boards } = doc;
  if (!boards.some((b) => b.layers.some((l) => l.anchorTo))) return;
  const pos = positions(doc);
  for (const b of boards) {
    const anchored = new Set(b.layers.filter((l) => l.anchorTo).map((l) => l.id));
    for (const l of b.layers) {
      if (!l.anchorTo) continue;
      const target = pos.get(l.anchorTo);
      if (!target || target.board !== b.id || anchored.has(l.anchorTo))
        throw new Error(l.id + ": anchorTo needs a non-floating layer on this board.");
      const anchor = target.boardBounds;
      const parent = pos.get(l.parent ?? b.id)!.boardBounds;
      const { x, y } = anchorBox(l, anchor, b);
      l.x = x - parent.x;
      l.y = y - parent.y;
    }
  }
}

// The canvas needs a stable extent while a list switches to a taller grid.
// Measure a second state without ever stacking the two alternatives. Fixed
// axes and absolute overlays do not contribute to the natural size.
// Cache only numeric boxes for an exact set of layout inputs. Re-querying
// a document or editing a different board need not run Taffy over this board.
const measurements = new Map<
  string,
  { signature: string; size: [number, number]; boxes: Array<[number, number, number, number]> }
>();
function measureBoard(
  doc: string,
  board: Board,
  fonts: Source["fonts"],
  fontMetrics: string,
  fit?: { width: boolean; height: boolean }
) {
  const key = doc + "/" + board.id;
  const signature = createHash("sha256")
    .update(systemFontsReady() ? "system" : "portable")
    .update(fontMetrics)
    .update(JSON.stringify([board, fit]))
    .digest("hex");
  const cached = measurements.get(key);
  measurements.delete(key);
  if (cached?.signature === signature) {
    [board.width, board.height] = cached.size;
    board.layers.forEach((layer, i) => {
      [layer.x, layer.y, layer.width, layer.height] = cached.boxes[i];
    });
    measurements.set(key, cached);
    return;
  }
  layoutDesignBoard(board, fonts, fit);
  while (measurements.size >= 24) measurements.delete(measurements.keys().next().value!);
  measurements.set(key, {
    signature,
    size: [board.width, board.height],
    boxes: board.layers.map((l) => [l.x, l.y, l.width, l.height])
  });
}
function layoutDesignBoard(board: Board, fonts: Source["fonts"], fit?: { width: boolean; height: boolean }) {
  layoutBoard(board, engine, fit, fonts);
  if (!board.reflow || !(fit?.height || fit?.width) || !board.layers.some((l) => l.toggle)) return;
  const layers = new Map(board.layers.map((l) => [l.id, { ...l }]));
  let changed = false;
  for (const trigger of board.layers) {
    if (!trigger.toggle) continue;
    const target = layers.get(trigger.toggle);
    if (!target || target.position === "absolute") continue;
    const parent = target.parent ? layers.get(target.parent) : board;
    if (!parent?.layout) continue;
    const other = trigger.alternate ? layers.get(trigger.alternate) : undefined;
    if (other && other.parent === target.parent && other.position !== "absolute") {
      const main = parent.layout.direction === "row" ? "width" : "height";
      const cross = main === "height" ? "width" : "height";
      const axis = fit[main] ? main : cross;
      const showTarget = target[axis] > other[axis] || (target[axis] === other[axis] && !target.hidden);
      if (!!target.hidden === showTarget || !!other.hidden !== showTarget) changed = true;
      target.hidden = !showTarget;
      other.hidden = showTarget;
    } else if (target.hidden) {
      target.hidden = false;
      changed = true;
    }
  }
  if (!changed) return;
  const expanded = { ...board, layers: [...layers.values()] };
  layoutBoard(expanded, engine, fit, fonts);
  if (expanded.width <= board.width && expanded.height <= board.height) return;
  board.width = Math.max(board.width, expanded.width);
  board.height = Math.max(board.height, expanded.height);
  layoutBoard(board, engine, undefined, fonts);
}

// A forced inspection reflows a disposable copy and has no event handlers.
// Only Play dispatches user actions and can satisfy an interaction check.
export function forcedDocument(doc: PrototypeDocument, state: Record<string, string[]>) {
  const clone = structuredClone(doc);
  const byId = new Map(clone.boards.flatMap((b) => b.layers.map((l) => [l.id, l] as const)));
  for (const [key, ids] of Object.entries(state)) {
    for (const id of ids) {
      const layer = byId.get(id);
      if (!layer) throw new Error("Unknown state target " + id);
      if (key === "show" || key === "hide") layer.hidden = key === "hide";
      else {
        if (!["radio", "checkbox", "switch"].includes(layer.type)) throw new Error("Cannot check " + id);
        layer.checked = key === "check";
      }
    }
  }
  for (const board of clone.boards) if (board.reflow) layoutBoard(board, engine, undefined, doc.fonts);
  anchors(clone);
  return clone;
}

const axisLabel = (axes: Props) =>
  Object.entries(axes)
    .map(([key, value]) => key + "=" + String(value))
    .join(" · ")
    .slice(0, 512);

export function compileDesign(
  source: Source,
  id: string,
  icons: Catalog,
  lines: Map<string, number>,
  viewportWidth?: number,
  draft = false
) {
  const shaders = shaderResolver(source, draft);
  treeOrder(source.nodes);
  const { expanded, origins, instances, paths, selectors, pageIds, warnings } = expandInstances(source);
  const variables = new Variables(source.variables);
  const themed = variables.apply(expanded, lines);
  // Font advances may be extended after Bounds() and before the final compile.
  // Hash the metrics once per compile, without hashing the font binaries.
  const fontMetrics = source.fonts?.length
    ? createHash("sha256")
        .update(JSON.stringify(source.fonts.map((f) => [f.face, f.advances])))
        .digest("hex")
    : "";
  const notesById = new Set(source.nodes.filter((n) => n.props.type === "note").map((n) => n.id));
  const inferred = manualExtents(themed);
  const pageNames = new Map(source.pages.map((p) => [p.id, p.name]));
  const boards: Board[] = [];
  const byId = new Map<string, Board | Layer>();
  const resolved = new Map<string, Props>();
  const pending: Pending[] = [];
  const problems = new Map<string, Problem>();
  const fit = new Map<string, { width: boolean; height: boolean }>();
  let board: Board | undefined;
  for (const node of themed) {
    try {
      const parent = byId.get(node.parent);
      // A failed frame already has a diagnostic. Its children cannot be
      // interpreted until the parent is fixed and must not mask other errors.
      if (node.parent !== pageRoot && !parent && problems.size) continue;
      if (node.parent !== pageRoot && (!parent || ("type" in parent && parent.type !== "frame")))
        throw new Error("Parent must be a frame.");
      const props = { ...node.props };
      if (typeof props.fontWeight === "string") props.fontWeight = parsedWeight(props.fontWeight);
      if (source.fonts && props.fontFamily) {
        const weight = Number(props.fontWeight ?? (props.type === "button" ? 550 : 400)) || 400;
        const font = source.fonts
          .filter((f) => f.family === props.fontFamily)
          .sort((a, b) => Math.abs(a.weight - weight) - Math.abs(b.weight - weight))
          .at(0);
        if (font) props.fontFamily = font.face;
      }
      if (
        viewportWidth !== undefined &&
        node.parent === pageRoot &&
        props.type === "frame" &&
        !props.reusable
      )
        props.width = viewportWidth;
      Object.assign(props, inferred.get(node.id));
      if (
        props.color === undefined &&
        (props.type === "frame" || (props.type === "text" && props.fill === undefined))
      ) {
        const inherited = resolved.get(node.parent)?.color;
        if (inherited !== undefined) props.color = inherited;
      }
      // Get(resolveVariables) must return reusable authoring values, never the
      // compiled fragment or an in-flight placeholder used only by the viewer.
      resolved.set(node.id, { ...props });
      for (const key of ["fill", "stroke", "effect"]) {
        const resolve = (value: unknown) => shaders.resolve(value, key === "effect");
        const paint = props[key];
        if (paint && typeof paint === "object")
          props[key] = Array.isArray(paint) ? paint.map(resolve) : resolve(paint);
      }
      delete props.theme;
      delete props.slot;
      if (props.enabled !== undefined) {
        if (typeof props.enabled !== "boolean") throw new Error("Use a boolean for enabled.");
        if (node.parent !== pageRoot) {
          props.visible = props.enabled;
          delete props.enabled;
        }
      }
      for (const field of linkKeys) {
        const ref = props[field];
        if (typeof ref === "string" && ref.startsWith("@")) {
          pending.push({ from: node.id, field, target: ref });
          delete props[field];
          if (field === "anchorTo") {
            delete props.placement;
            delete props.offset;
          }
          if (field === "toggle") delete props.alternate;
        }
      }
      // The viewer mounts independent roots as boards. Give loose artwork a
      // transparent, content-sized surface without adding an authored parent.
      let item: Board | Layer;
      if (!parent && props.type !== "frame") {
        const { x, y, ...shape } = props;
        const wrapper = convert(
          node,
          {
            type: "frame",
            name: props.name ?? String(props.type) + " " + node.id,
            x,
            y,
            fill: "#00000000",
            cornerRadius: 0
          },
          undefined,
          icons,
          warnings,
          shaders.media
        );
        if (!("layers" in wrapper)) throw new Error("Failed to create a drawing surface.");
        const child = convert(
          { ...node, id: derived("art/" + node.id) },
          shape,
          wrapper,
          icons,
          warnings,
          shaders.media
        );
        if ("layers" in child) throw new Error("Invalid loose artwork.");
        item = { ...wrapper, standalone: true, layers: [child] };
      } else item = convert(node, props, parent, icons, warnings, shaders.media);
      const instance = instances.get(node.id);
      const origin = origins.get(node.id);
      const tokens = variables.tokens.get(node.id);
      const theme =
        node.props.theme !== undefined || node.parent === pageRoot
          ? variables.inherited.get(node.id)
          : undefined;
      const credits = surfaceImages(item).flatMap((key) => {
        const asset = source.images?.[key];
        if (!asset || asset.status !== "ready" || asset.kind !== "stock") return [];
        return [{ text: asset.credit || asset.provider || asset.source.slice(0, 160), href: asset.href }];
      });
      const note = notesById.has(node.id);
      const reusable = !instance && !origin && node.props.reusable === true;
      if (
        note ||
        reusable ||
        credits.length ||
        instance ||
        origin ||
        tokens ||
        (theme && Object.keys(theme).length)
      ) {
        const info: NonNullable<Board["designInfo"]> = {};
        if (note) info.note = true;
        if (reusable) info.reusable = true;
        if (credits.length) info.credits = credits.slice(0, 16);
        if (instance) {
          info.component = instance.component;
          if (instance.variant) info.variant = axisLabel(instance.variant);
        }
        if (origin) info.path = origin.instance + "/" + origin.master;
        if (theme && Object.keys(theme).length) info.theme = axisLabel(theme);
        if (tokens) info.variables = [...tokens].join(" · ").slice(0, 512);
        item.designInfo = info;
      }
      byId.set(node.id, item);
      if ("layers" in item) {
        board = item;
        board.pageId = pageIds.get(item.id);
        board.pageName = pageNames.get(board.pageId!);
        boards.push(item);
        fit.set(item.id, {
          width:
            item.standalone || props.width === "fit_content" || (props.width === undefined && !!item.layout),
          height:
            item.standalone || props.height === "fit_content" || (props.height === undefined && !!item.layout)
        });
      } else board!.layers.push(item);
      if (node.props.placeholder === true)
        warnings.push(node.id + " is marked placeholder. Clear it when complete.");
    } catch (error) {
      const errors =
        error instanceof DesignError
          ? error.problems
          : [
              {
                phase: "validation",
                code: "invalid_node",
                message: error instanceof Error ? error.message : String(error)
              }
            ];
      for (const problem of errors) {
        const current = problems.get(problem.message);
        if (current) current.count = (current.count ?? 1) + 1;
        else problems.set(problem.message, { ...problem, line: lines.get(node.id), nodeId: node.id });
      }
    }
  }
  if (problems.size) throw new DesignError([...problems.values()]);
  const title =
    source.title ||
    boards[0]?.name
      .replace(/[/\\:*?"<>|#%\x00-\x1f\x7f]/g, " ")
      .trim()
      .slice(0, 48) ||
    "Design";
  const doc: PrototypeDocument = {
    format: designFormat,
    id,
    title,
    boards,
    ...(source.fonts ? { fonts: source.fonts } : {}),
    ...(shaders.media ? { media: shaders.media } : {})
  };
  if (boards.length) {
    if (!validDocument.Check(doc)) throw new Error(invalid(documentSchema, doc));
    if (!designTitleFileName(title)) throw new Error("Use Title('...') with a short filename-safe title.");
    if (Buffer.byteLength(JSON.stringify(doc)) > maxPrototypeBytes)
      throw new Error("Prototype exceeds 40 MiB.");
    validateStructure(doc, (links) => {
      throw new DesignError(
        links.map(({ id, field, target }) => ({
          phase: "validation",
          code: "broken_link",
          nodeId: id,
          line: lines.get(id) ?? lines.get(target),
          path: field,
          message: field + " refers to missing or out-of-scope target " + target + ".",
          hint:
            field === "focusBoard"
              ? "Use a board ID or '@name' for a later board."
              : field === "enabledBy"
                ? "Use a control or group on this board."
                : "Use a layer on this board or remove the link with null."
        }))
      );
    });
    const offsets = new Map<string, number>();
    for (const b of boards) {
      const nextX = offsets.get(b.pageId!) ?? 0;
      if (
        b.reflow ||
        b.layout ||
        b.layers.some((l) => l.layout || l.widthMode === "hug" || l.heightMode === "hug")
      )
        measureBoard(id, b, source.fonts, fontMetrics, fit.get(b.id));
      b.x ??= nextX;
      b.y ??= 0;
      offsets.set(b.pageId!, Math.max(nextX, b.x + b.width + 104));
    }
    anchors(doc);
    if (!validDocument.Check(doc)) throw new Error(invalid(documentSchema, doc));
  }
  const geometry = positions(doc);
  // The canvas shows pages in separate rows. Coordinates observed by scripts,
  // auto-placement and the authoring file stay in each page's own space.
  if (source.pages.length > 1) {
    let end: number | undefined;
    for (const page of source.pages) {
      const row = boards.filter((b) => b.pageId === page.id);
      if (!row.length) continue;
      const top = Math.min(...row.map((b) => b.y ?? 0));
      const offset = end === undefined ? 0 : end + 180 - top;
      for (const [index, b] of row.entries()) {
        geometry.get(b.id)!.index = index;
        b.designInfo = { ...b.designInfo, pageY: b.y ?? 0 };
        b.y = (b.y ?? 0) + offset;
      }
      end = Math.max(...row.map((b) => (b.y ?? 0) + b.height));
    }
    if (boards.length && !validDocument.Check(doc)) throw new Error(invalid(documentSchema, doc));
  }
  const notes: string[] = [];
  const visible = boards.filter((b) => !b.hidden);
  const issues = layoutIssues(visible, Infinity, notes, source.fonts);
  issues.push(...accessibilityIssues(visible));
  for (const issue of issues) {
    const info = geometry.get(issue.split(" ")[0]);
    if (info) (info.problems ??= []).push(issue);
  }
  return {
    doc,
    provisional: shaders.provisional,
    expanded,
    origins,
    paths,
    selectors,
    pageIds,
    variables,
    resolved,
    geometry,
    issues,
    notes,
    warnings,
    pending
  };
}
export type Compiled = ReturnType<typeof compileDesign>;
