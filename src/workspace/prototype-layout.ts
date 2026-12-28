import { readFile } from "node:fs/promises";
import type { MeasureFunction, Style } from "@open-pencil/taffy";
import { clipsFrame, insets, textStyle } from "../kit/prototype/layout.js";
import type { Board, Layer } from "../kit/prototype/schema.js";

type Font = Exclude<NonNullable<Layer["fontFamily"]>, "serif">;
const advances: Record<
  `${Font}${400 | 600}` | "han" | "full",
  Record<string, number | undefined>
> = JSON.parse(await readFile(new URL("./prototype-advances.json", import.meta.url), "utf8"));

// Match the bundled faces with unkerned advances. Keep English words
// together, allow breaks between ideographs and split overlong runs.
function measureText(layer: Layer, checkFit = false): MeasureFunction {
  const { size, weight, leading, tracking } = textStyle(layer);
  // The platform serif face varies. Estimate its advances with the bundled
  // reading face and the same full-width CJK fallback.
  const family = layer.fontFamily === "serif" ? "text" : (layer.fontFamily ?? "sans");
  const table = advances[`${family}${weight}`];
  const reserve = layer.fontFamily === "serif" ? 1.16 : 1;
  const ideographs = family === "sans" ? advances.han : advances.full;
  const tick = layer.type === "switch" ? 2.2 : ["radio", "checkbox"].includes(layer.type) ? 1.05 : 0;
  const tickHeight = tick === 2.2 ? size * 1.25 : tick * size;
  const glyph = layer.type === "button" && layer.icon && layer.iconPosition ? size * 1.15 : 0;
  const extra = glyph
    ? glyph + (layer.text ? size * 0.5 : 0)
    : tick
      ? (tick + (layer.text ? 0.65 : 0)) * size
      : layer.type === "input"
        ? 24
        : 0;
  const lines = (layer.text ?? "").split(/\r\n?|\n/).map((line) =>
    (line.match(/(?:[¥$€£]?[\p{Script=Latin}\p{Number}\p{Mark}_]+|.)[，。；：、！？）》】”’]*/gu) ?? []).map(
      (word) => {
        const chars = Array.from(
          word,
          (c) => (table[c] === undefined ? (ideographs[c] ?? 1) : table[c] * reserve) * size + tracking
        );
        return { chars, space: word === " ", width: chars.reduce((sum, x) => sum + x, 0) };
      }
    )
  );
  const width = Math.max(...lines.map((line) => line.reduce((sum, t) => sum + t.width, 0))) + extra;
  return (known, available) => {
    const constraint = known.width ?? (typeof available.width === "number" ? available.width : Infinity);
    const wrap = layer.type !== "input" && (layer.widthMode !== "hug" || layer.type === "text");
    const max = wrap ? Math.max(0, constraint - extra) : Infinity;
    let rows = lines.length;
    let widest = 0;
    if (max < width - extra) {
      for (const line of lines) {
        let used = 0;
        for (const word of line) {
          if (used && !word.space && used + word.width > max + 0.01) {
            rows++;
            used = 0;
          }
          if (word.width > max && word.chars.length > 1) {
            for (const w of word.chars) {
              if (used && used + w > max + 0.01) {
                rows++;
                used = 0;
              }
              used += w;
              widest = Math.max(widest, used);
            }
          } else {
            used += word.width;
            if (!word.space) widest = Math.max(widest, used);
          }
        }
      }
    }
    return {
      width: checkFit && max < width - extra ? widest + extra : width,
      height: Math.max(layer.text ? rows * leading : 0, tickHeight, glyph)
    };
  };
}

function container(layout: Board["layout"]): Style {
  if (!layout) return {};
  return {
    ...(layout.columns
      ? {
          display: "grid",
          gridTemplateColumns: Array<"1fr">(layout.columns).fill("1fr"),
          justifyItems: "start"
        }
      : {}),
    flexDirection: layout.direction,
    flexWrap: layout.wrap ? "wrap" : "nowrap",
    padding: insets(layout.padding),
    rowGap: layout.gap,
    columnGap: layout.gap,
    justifyContent: layout.justify ?? "start",
    alignItems: layout.align ?? "start",
    alignContent: "start"
  };
}

function itemStyle(layer: Layer, parent: Board["layout"]): Style {
  const row = parent?.direction === "row";
  const main = row ? layer.widthMode : layer.heightMode;
  const cross = row ? layer.heightMode : layer.widthMode;
  const fitText = layer.type === "text" && layer.widthMode === "hug";
  const style: Style = {
    ...container(layer.layout),
    width: (layer.widthMode ?? "fixed") === "fixed" ? layer.width : "auto",
    height: (layer.heightMode ?? "fixed") === "fixed" ? layer.height : "auto",
    minWidth: 0,
    minHeight: 0,
    maxWidth: fitText ? "100%" : undefined,
    flexShrink: fitText && row ? 1 : 0,
    flexGrow: main === "fill" ? 1 : 0,
    flexBasis: main === "fill" ? 0 : "auto",
    alignSelf: cross === "fill" ? "stretch" : undefined
  };
  if (!parent || layer.position === "absolute") {
    style.position = "absolute";
    style.inset = { left: layer.x, top: layer.y };
  }
  if (parent?.columns) {
    style.justifySelf = layer.widthMode === "fill" ? "stretch" : "start";
    style.alignSelf = layer.heightMode === "fill" ? "stretch" : undefined;
  }
  if (layer.margin !== undefined && parent && layer.position !== "absolute")
    style.margin = insets(layer.margin);
  if (layer.padding !== undefined) style.padding = insets(layer.padding);
  else if (["radio", "checkbox", "switch"].includes(layer.type)) {
    const side = (layer.fontSize ?? 14) * 0.85;
    style.padding = { left: side, right: side };
  }
  return style;
}

// Build the local tree once per changed layout. Manual branches keep their
// authored coordinates even when another branch has a layout declaration.
export async function layoutBoards(boards: Board[]) {
  const engine = await import("@open-pencil/taffy");
  for (const board of boards) layoutBoard(board, engine);
}

export function layoutBoard(
  board: Board,
  { LayoutNode, computeLayout }: typeof import("@open-pencil/taffy"),
  fit?: { width: boolean; height: boolean }
) {
  const root = new LayoutNode({
    width: fit?.width ? "auto" : board.width,
    height: fit?.height ? "auto" : board.height,
    ...container(board.layout)
  });
  const nodes = new Map([[board.id, root]]);
  const layouts = new Map([[board.id, board.layout]]);
  for (const layer of board.layers) {
    const parent = layer.parent ?? board.id;
    const style = itemStyle(layer, layouts.get(parent));
    // Hidden views still need their own boxes for inspection and activation.
    // Keep them out of the active flow without collapsing their descendants.
    const containerLayout = layouts.get(parent);
    if (board.reflow && layer.hidden && containerLayout && layer.position !== "absolute") {
      style.position = "absolute";
      const { left, right, top, bottom } = insets(containerLayout.padding);
      style.inset = {
        left,
        top,
        ...(layer.widthMode === "fill" ? { right } : {}),
        ...(layer.heightMode === "fill" ? { bottom } : {})
      };
    }
    const node = new LayoutNode(style);
    if (layer.type === "text" && containerLayout?.align === "baseline") {
      // A text leaf has no DOM here. Estimate the first baseline from the
      // line box and the font ascent, including padding and vertical alignment.
      const { size, leading } = textStyle(layer);
      const { top, bottom } = insets(layer.padding);
      const free = style.height === "auto" ? 0 : layer.height - top - bottom - leading;
      const offset = layer.textAlignVertical === "top" ? 0 : layer.textAlignVertical === "bottom" ? 1 : 0.5;
      node.baseline = top + Math.max(0, free) * offset + leading / 2 + size * 0.35;
    }
    if (!layer.layout && (layer.widthMode === "hug" || layer.heightMode === "hug"))
      node.measure = measureText(layer);
    nodes.get(parent)?.append(node);
    nodes.set(layer.id, node);
    layouts.set(layer.id, layer.layout);
  }
  // The engine keeps its last traversal buffer. Release text measurements
  // as soon as we have the boxes, including on an invalid layout.
  try {
    computeLayout(root);
  } finally {
    for (const node of nodes.values()) node.measure = null;
  }
  if (fit?.width) board.width = Math.max(1, root.layout.width);
  if (fit?.height) board.height = Math.max(1, root.layout.height);
  for (const layer of board.layers) {
    const box = nodes.get(layer.id)?.layout;
    if (!box) throw new Error(`${layer.id}: provide a valid earlier parent frame.`);
    const flow = layouts.get(layer.parent ?? board.id) && layer.position !== "absolute";
    if (flow) {
      layer.x = box.left;
      layer.y = box.top;
    }
    if (layer.widthMode && layer.widthMode !== "fixed")
      layer.width =
        board.reflow && layer.type === "frame" && layer.widthMode === "hug"
          ? Math.max(1, box.width)
          : box.width;
    if (layer.heightMode && layer.heightMode !== "fixed")
      layer.height =
        board.reflow && layer.type === "frame" && layer.heightMode === "hug"
          ? Math.max(1, box.height)
          : box.height;
    for (const axis of ["width", "height"] as const) {
      if (!(layer[axis] > 0 && layer[axis] <= 16384))
        throw new Error(
          `${layer.id}: layout produced invalid ${axis}. Give it a fixed size or make room in the parent for its content, padding and gaps.`
        );
    }
  }
}

type Bounds = { left: number; top: number; right: number; bottom: number };

function overhang(box: Bounds, limit: Bounds) {
  const sides = [
    ["左", limit.left - box.left],
    ["右", box.right - limit.right],
    ["上", limit.top - box.top],
    ["下", box.bottom - limit.bottom]
  ] as const;
  // Ignore subpixel noise introduced by Taffy's float32 positions.
  return sides
    .filter(([, px]) => px > 0.05)
    .map(([edge, px]) => edge + Math.round(px * 10) / 10 + "px")
    .join("、");
}

function clippedText(layer: Layer, box: Bounds, clip: Bounds) {
  if (!layer.text || layer.type === "path" || layer.type === "icon") return false;
  const padding = insets(itemStyle(layer, undefined).padding);
  const width = layer.width - padding.left - padding.right;
  const height = layer.height - padding.top - padding.bottom;
  const text = measureText(layer, true)({ width }, { width, height });
  if (text.height > height + 0.05 || text.width > width + 0.05) return true;
  const line = Math.min(width, text.width);
  const align = layer.align ?? (layer.type === "button" ? "center" : "left");
  const left =
    box.left + padding.left + (width - line) * (align === "center" ? 0.5 : align === "right" ? 1 : 0);
  const top =
    box.top +
    padding.top +
    (height - text.height) *
      (layer.textAlignVertical === "top" ? 0 : layer.textAlignVertical === "bottom" ? 1 : 0.5);
  return Boolean(overhang({ left, top, right: left + line, bottom: top + text.height }, clip));
}

// Layout diagnostics are returned to the designer, never stored as document
// state. Report bounds, not paint extents: a shadow crossing a frame is fine.
export function layoutIssues(boards: Board[], limit = 10) {
  const issues: string[] = [];
  for (const board of boards) {
    const root = { left: 0, top: 0, right: board.width, bottom: board.height };
    const parents = new Map([[board.id, { box: root, clip: root }]]);
    // Only flag substantial overlap with earlier visible text in the same
    // parent. Cropped decorative artwork is intentional in many designs.
    const labels = new Map<string, Array<{ id: string; box: Bounds }>>();
    for (const layer of board.layers) {
      const id = layer.parent ?? board.id;
      const parent = parents.get(id);
      if (!parent || layer.hidden) continue;
      const left = parent.box.left + layer.x,
        top = parent.box.top + layer.y;
      const box = { left, top, right: left + layer.width, bottom: top + layer.height };
      const clip = parent.clip;
      if (layer.type === "frame") {
        parents.set(layer.id, {
          box,
          clip: clipsFrame(layer)
            ? {
                left: Math.max(left, clip.left),
                top: Math.max(top, clip.top),
                right: Math.min(box.right, clip.right),
                bottom: Math.min(box.bottom, clip.bottom)
              }
            : clip
        });
      }
      const local = id !== board.id && overhang(box, parent.box);
      const outer = overhang(box, root);
      const messages = [];
      const decorative =
        box.left < clip.right &&
        box.right > clip.left &&
        box.top < clip.bottom &&
        box.bottom > clip.top &&
        !layer.text &&
        !layer.toggle &&
        !layer.focusBoard &&
        ["ellipse", "path", "rect", "polygon"].includes(layer.type);
      if (local && !decorative) messages.push(`超出父级 ${id} ${local}`);
      if (outer && !decorative) messages.push(`超出画板 ${board.id} ${outer}`);
      if (!layer.rotation && (layer.opacity ?? 1) > 0.9) {
        const visibleText = layer.type === "text" && layer.text;
        const solid =
          ["rect", "frame"].includes(layer.type) && layer.fill && /^#[0-9a-f]{6}(?:ff)?$/i.test(layer.fill);
        if (visibleText || solid) {
          const earlier = labels.get(id) ?? [];
          for (const prior of earlier) {
            const overlapX = Math.min(prior.box.right, box.right) - Math.max(prior.box.left, box.left);
            const overlapY = Math.min(prior.box.bottom, box.bottom) - Math.max(prior.box.top, box.top);
            if (overlapX <= 0 || overlapY <= 0) continue;
            const area = (prior.box.right - prior.box.left) * (prior.box.bottom - prior.box.top);
            if (overlapX * overlapY > area * 0.7) {
              messages.push("可能遮挡文字 " + prior.id);
              break;
            }
          }
          if (visibleText) {
            earlier.push({ id: layer.id, box });
            if (earlier.length > 64) earlier.shift();
            labels.set(id, earlier);
          }
        }
      }
      if (clippedText(layer, box, clip)) messages.push("文字被截断");
      if (messages.length) issues.push(layer.id + " " + messages.join("，"));
      if (issues.length >= limit) return issues;
    }
  }
  return issues;
}
