import { readFile } from "node:fs/promises";
import type { MeasureFunction, Style } from "@open-pencil/taffy";
import { designFonts, clipsFrame, insets, textStyle } from "../kit/prototype/layout.js";
import { systemAdvances, usesSystemHan } from "./design-system-fonts.js";
import type { Board, Layer, PrototypeDocument } from "../kit/prototype/schema.js";

type Font = (typeof designFonts)[number] | Exclude<NonNullable<Layer["fontFamily"]>, "serif">;
const advances: Record<`${Font}${400 | 600}` | "han" | "full", Record<string, number | undefined>> &
  Partial<Record<`${Font}${400 | 600}Kerning`, Record<string, number | undefined>>> = JSON.parse(
  await readFile(new URL("./prototype-advances.json", import.meta.url), "utf8")
);

// Match the bundled faces with the same kerning and no ligatures. Code keeps identifiers
// and their punctuation together, even when a flex row is short of space.
function textMetrics(layer: Layer, checkFit = false, fonts?: PrototypeDocument["fonts"]) {
  const { size, weight, leading, tracking } = textStyle(layer);
  // Keep the measured face ahead of its fallback, just as the renderer does.
  const family = layer.fontFamily === "serif" ? "text" : (layer.fontFamily ?? "sans");
  const face = designFonts.find((name) => name === layer.face);
  const custom = layer.face ? fonts?.find((font) => font.face === layer.face)?.advances : undefined;
  const table = advances[`${face ?? family}${weight}`];
  const reserve = layer.fontFamily === "serif" ? 1.16 : 1;
  const system = systemAdvances(layer);
  const kerning = custom || system ? undefined : advances[`${face ?? family}${weight}Kerning`];
  const ideographs = family === "sans" && !usesSystemHan(layer.face) ? advances.han : advances.full;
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
  const code = layer.type === "text" && family === "mono";
  const pattern = code
    ? /(?:[\x21-\x2c\x2e-\x7e\p{Script=Latin}\p{Mark}]+-*|-+|.)[，。；：、！？）》】”’]*/gu
    : /(?:[¥$€£]?[\p{Script=Latin}\p{Number}\p{Mark}_]+|.)[，。；：、！？）》】”’]*/gu;
  let minWidth = 0;
  const lines = (layer.text ?? "").split(/\r\n?|\n/).map((line) => {
    let previous = "";
    return (line.match(pattern) ?? []).map((word) => {
      const pairs: number[] = [];
      const chars = Array.from(word, (c) => {
        pairs.push(previous ? (kerning?.[previous + c] ?? 0) * size : 0);
        previous = c;
        return (
          (custom?.[String(c.codePointAt(0))] ??
            system?.[c] ??
            (table[c] === undefined ? (ideographs[c] ?? 1) : table[c] * reserve)) *
            size +
          tracking
        );
      });
      const width = chars.reduce((sum, x) => sum + x, 0) + pairs.reduce((sum, x) => sum + x, 0);
      if (code && word !== " ") minWidth = Math.max(minWidth, width - pairs[0]);
      return { chars, pairs, space: word === " ", width };
    });
  });
  // A fractional fit width can round down when a float32 layout is painted
  // on Chromium's subpixel grid. Round only the intrinsic size, never an
  // imposed column width or the threshold used to diagnose clipped text.
  const width = Math.max(...lines.map((line) => line.reduce((sum, t) => sum + t.width, 0))) + extra;
  // Remove only binary accumulation noise at an integer boundary, not a
  // general rounding offset. Real fractional advances still round upward.
  const intrinsic =
    layer.type === "text" && layer.widthMode === "hug" && !checkFit && !custom
      ? Math.ceil(width - 1e-9)
      : width;
  const measure: MeasureFunction = (known, available) => {
    const constraint = known.width ?? (typeof available.width === "number" ? available.width : Infinity);
    const wrap = layer.type !== "input" && (layer.widthMode !== "hug" || layer.type === "text");
    const max = wrap ? Math.max(0, constraint - extra) : Infinity;
    let rows = lines.length;
    let widest = 0;
    if (max < width - extra) {
      for (const line of lines) {
        let used = 0;
        for (const word of line) {
          let wordWidth = word.width - (used ? 0 : word.pairs[0]);
          if (used && !word.space && used + wordWidth > max + 0.01) {
            rows++;
            used = 0;
            wordWidth = word.width - word.pairs[0];
          }
          if (!code && wordWidth > max && word.chars.length > 1) {
            for (const [index, advance] of word.chars.entries()) {
              let w = advance + (used ? word.pairs[index] : 0);
              if (used && used + w > max + 0.01) {
                rows++;
                used = 0;
                w = advance;
              }
              used += w;
              widest = Math.max(widest, used);
            }
          } else {
            used += wordWidth;
            if (!word.space) widest = Math.max(widest, used);
          }
        }
      }
    }
    return {
      width: checkFit && max < width - extra ? widest + extra : Math.max(1, intrinsic),
      height: Math.max(layer.text || layer.type === "text" ? rows * leading : 0, tickHeight, glyph)
    };
  };
  return { measure, minWidth };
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
  fit?: { width: boolean; height: boolean },
  fonts?: PrototypeDocument["fonts"]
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
    const metrics =
      !layer.layout && (layer.widthMode === "hug" || layer.heightMode === "hug")
        ? textMetrics(layer, false, fonts)
        : undefined;
    if (metrics?.minWidth && layer.widthMode === "hug") {
      const { left, right } = insets(layer.padding);
      style.minWidth = metrics.minWidth + left + right;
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
    if (metrics) node.measure = metrics.measure;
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

function clippedText(layer: Layer, box: Bounds, clip: Bounds, fonts?: PrototypeDocument["fonts"]) {
  if (!layer.text || layer.type === "path" || layer.type === "icon") return false;
  const padding = insets(itemStyle(layer, undefined).padding);
  const width = layer.width - padding.left - padding.right;
  const height = layer.height - padding.top - padding.bottom;
  const text = textMetrics(layer, true, fonts).measure({ width }, { width, height });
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

// A glow can be an empty gradient/blur frame. Never treat a container or
// an interactive target as decoration, even when it has the same paint.
function artwork(layer: Layer, containers: Set<string | undefined>) {
  if (layer.text || layer.toggle || layer.focusBoard || layer.enabledBy || layer.anchorTo) return false;
  if (layer.type !== "frame") return ["ellipse", "path", "rect", "polygon"].includes(layer.type);
  return (
    !containers.has(layer.id) &&
    (layer.gradient ||
      layer.paints?.some((p) => p.type === "gradient" && p.enabled !== false) ||
      layer.effects?.some((fx) => fx.type === "blur" && fx.enabled !== false && (fx.radius ?? 0) > 0))
  );
}

// Layout diagnostics are returned to the designer, never stored as document
// state. Report bounds, not paint extents: a shadow crossing a frame is fine.
export function layoutIssues(
  boards: Board[],
  limit = 10,
  notes?: string[],
  fonts?: PrototypeDocument["fonts"]
) {
  const issues: string[] = [];
  for (const board of boards) {
    const root = { left: 0, top: 0, right: board.width, bottom: board.height };
    const parents = new Map([[board.id, { box: root, clip: root, clips: true }]]);
    const containers = new Set(board.layers.map((layer) => layer.parent));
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
        const clips = clipsFrame(layer);
        parents.set(layer.id, {
          box,
          clips,
          clip: clips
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
      if (
        (local || outer) &&
        (!local || parent.clips) &&
        Math.max(box.left, clip.left) < Math.min(box.right, clip.right) &&
        Math.max(box.top, clip.top) < Math.min(box.bottom, clip.bottom) &&
        artwork(layer, containers)
      ) {
        notes?.push(`${layer.id} 装饰由 ${id} 裁剪，${local || outer}`);
      } else {
        if (local) messages.push(`超出父级 ${id} ${local}`);
        if (outer) messages.push(`超出画板 ${board.id} ${outer}`);
      }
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
      if (clippedText(layer, box, clip, fonts)) messages.push("文字被截断");
      if (messages.length) issues.push(layer.id + " " + messages.join("，"));
      if (issues.length >= limit) return issues;
    }
  }
  return issues;
}
