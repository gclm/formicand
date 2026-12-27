import type { Board, InputLayer, Layer } from "./schema.js";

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
  if (type !== "icon" && (layer.library !== undefined || layer.weight !== undefined))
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
      (layer.widthMode || layer.heightMode || layer.letterSpacing !== undefined
        ? Math.ceil(size * 1.35)
        : size * 1.35),
    tracking: layer.letterSpacing ?? 0
  };
}
