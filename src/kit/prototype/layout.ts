import type { Board, InputLayer, Layer } from "./schema.js";

export const serifStack = '"Noto Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif';
export const designFonts = ["Chakra Petch", "IBM Plex Mono", "Inter", "Space Grotesk"] as const;

const fontMetrics: Record<
  (typeof designFonts)[number],
  { ascent: number; descent: number; lineGap: number; unitsPerEm: number }
> = {
  Inter: { ascent: 1984, descent: 494, lineGap: 0, unitsPerEm: 2048 },
  "IBM Plex Mono": { ascent: 1025, descent: 275, lineGap: 0, unitsPerEm: 1000 },
  "Space Grotesk": { ascent: 984, descent: 292, lineGap: 0, unitsPerEm: 1000 },
  "Chakra Petch": { ascent: 992, descent: 308, lineGap: 0, unitsPerEm: 1000 }
};

export function fontLineHeight(layer: Pick<Layer, "face" | "fontSize">) {
  const face = designFonts.find((name) => name === layer.face);
  const metrics = face && fontMetrics[face];
  return (
    metrics &&
    Math.round(
      ((metrics.ascent + metrics.descent + metrics.lineGap) * (layer.fontSize ?? 14)) / metrics.unitsPerEm
    )
  );
}

export function fontBaselineOffset(layer: Layer) {
  // Only an unstored bundled default can use the unrounded font ascent.
  // Explicit values, old documents and system faces keep their browser line box.
  if (layer.lineHeight !== undefined) return 0;
  const face = designFonts.find((name) => name === layer.face);
  const metrics = face && fontMetrics[face];
  if (!metrics) return 0;
  const size = layer.fontSize ?? 14;
  const leading = textStyle(layer).leading;
  const ascent = Math.round((size * metrics.ascent) / metrics.unitsPerEm);
  const descent = Math.round((size * metrics.descent) / metrics.unitsPerEm);
  const browserBaseline = Math.floor((leading - ascent - descent) / 2 + ascent);
  return ascent - browserBaseline;
}

// Two sibling buttons with reciprocal targets select a view. A single
// button or switch still toggles. The player and the path planner use the
// same pairing so an active tab never turns its own panel off.
export function viewPairs(layers: Iterable<Layer>) {
  const byTarget = new Map<string, Layer>();
  const pairs = new Map<string, Layer>();
  for (const layer of layers) {
    const { type, parent, toggle, alternate } = layer;
    if (type !== "button" || !toggle || !alternate || layer.focusBoard || layer.enabledBy) continue;
    const other = byTarget.get([parent, alternate, toggle].join("/"));
    if (other) {
      pairs.set(layer.id, other);
      pairs.set(other.id, layer);
    }
    byTarget.set([parent, toggle, alternate].join("/"), layer);
  }
  return pairs;
}

// Use board-local pixels both at rest and after a view changes the flex flow.
export function anchorBox(
  layer: Pick<Layer, "width" | "height" | "placement" | "offset">,
  anchor: Pick<Layer, "x" | "y" | "width" | "height">,
  board: Pick<Board, "width" | "height">
) {
  const gap = layer.offset ?? 8;
  let side = layer.placement ?? "bottom";
  // Keep the trigger reachable near an edge. Prefer the opposite side
  // when clamping would otherwise place the popover over its trigger.
  const space = {
    top: anchor.y - layer.height - gap,
    bottom: board.height - anchor.y - anchor.height - layer.height - gap,
    left: anchor.x - layer.width - gap,
    right: board.width - anchor.x - anchor.width - layer.width - gap
  };
  const opposite = ({ top: "bottom", bottom: "top", left: "right", right: "left" } as const)[side];
  if (space[side] < 0 && space[opposite] >= 0) side = opposite;
  function aligned(start: number, extent: number, size: number, limit: number) {
    const center = start + (extent - size) / 2;
    return center < 0 ? start : center + size > limit ? start + extent - size : center;
  }
  const x =
    side === "left"
      ? anchor.x - layer.width - gap
      : side === "right"
        ? anchor.x + anchor.width + gap
        : aligned(anchor.x, anchor.width, layer.width, board.width);
  const y =
    side === "top"
      ? anchor.y - layer.height - gap
      : side === "bottom"
        ? anchor.y + anchor.height + gap
        : aligned(anchor.y, anchor.height, layer.height, board.height);
  return {
    x: Math.max(0, Math.min(board.width - layer.width, x)),
    y: Math.max(0, Math.min(board.height - layer.height, y))
  };
}

export function clipsFrame(layer: Layer) {
  return layer.type === "frame" && (layer.clip ?? !layer.layout);
}

export function insets(padding: Layer["padding"]) {
  if (typeof padding === "number") return { top: padding, right: padding, bottom: padding, left: padding };
  return {
    top: padding?.top ?? 0,
    right: padding?.right ?? 0,
    bottom: padding?.bottom ?? 0,
    left: padding?.left ?? 0
  };
}

export function paintError(item: Pick<Board, "gradient" | "id">) {
  const stops = item.gradient?.stops;
  if (stops?.some((stop, i) => i > 0 && stop.offset < stops[i - 1].offset))
    return `${item.id}: sort gradient stops by offset from 0 to 1.`;
}

// Both the stream and publisher require complete manual geometry. Only the
// axes owned by flex layout may have temporary values in the working graph.
export function boxedLayer(layer: InputLayer, parent: Board["layout"]): Layer | string {
  const { id, type, width, height, x, y, widthMode, heightMode } = layer;
  const flow = parent && layer.position !== "absolute";
  const problem = paintError(layer);
  if (problem) return problem;
  if (
    type !== "icon" &&
    !(type === "button" && layer.icon) &&
    (layer.library !== undefined || layer.weight !== undefined)
  )
    return `${id}: use library and weight on icon layers only. For text use fontWeight.`;
  if (layer.clip !== undefined && type !== "frame")
    return `${id}: set clip on the parent frame, not on a ${type}.`;
  if (layer.layout && type !== "frame")
    return `${id}: use layout on a frame or board. For a label use padding.`;
  if (layer.layout && layer.padding !== undefined) return `${id}: move padding into layout.padding.`;
  if (layer.layout && layer.text) return `${id}: put text in a child text layer of this frame.`;
  if (!flow && (x === undefined || y === undefined))
    return `${id}: supply x and y, or put this layer in a parent with layout.`;
  if (!flow && (widthMode === "fill" || heightMode === "fill"))
    return `${id}: fill needs a parent layout and flow positioning. Otherwise give a fixed size.`;
  if ((widthMode ?? "fixed") === "fixed" && width === undefined)
    return `${id}: give a pixel width or set widthMode to hug or fill.`;
  if ((heightMode ?? "fixed") === "fixed" && height === undefined)
    return `${id}: give a pixel height or set heightMode to hug or fill.`;
  if (
    (widthMode === "hug" || heightMode === "hug") &&
    !layer.layout &&
    !layer.text &&
    type !== "text" &&
    !(type === "button" && layer.iconPosition && layer.icon) &&
    !["checkbox", "radio", "switch"].includes(type)
  )
    return `${id}: hug needs text or a frame with layout and children. Otherwise give a fixed size.`;
  if (layer.gradient && ["icon", "path", "text"].includes(type))
    return `${id}: use a gradient on a background shape, frame, board or button.`;
  return { ...layer, x: x ?? 0, y: y ?? 0, width: width ?? 1, height: height ?? 1 };
}

export function textStyle(layer: Layer) {
  const size = layer.fontSize ?? 14;
  const weight: 400 | 600 = (layer.fontWeight ?? (layer.type === "button" ? 550 : 400)) > 500 ? 600 : 400;
  return {
    size,
    weight,
    leading:
      layer.lineHeight ??
      fontLineHeight(layer) ??
      (layer.widthMode || layer.heightMode || layer.letterSpacing !== undefined
        ? Math.ceil(size * 1.35)
        : size * 1.35),
    tracking: layer.letterSpacing ?? 0
  };
}
