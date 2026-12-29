import { viewPairs } from "../kit/prototype/layout.js";
import type { Board, Layer } from "../kit/prototype/schema.js";

// Keep transparent and composited colors out of the calculation. At this
// stage variables have been resolved and the text boxes have their final size.
function opaque(color: string) {
  if (color.length === 4) return "#" + [...color.slice(1).toLowerCase()].map((c) => c + c).join("");
  if (color.length === 7 || color.slice(7).toLowerCase() === "ff") return color.slice(0, 7).toLowerCase();
}

function luminance(color: string) {
  const linear = (offset: number) => {
    const channel = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
}

function solid(item: Board | Layer, fallback?: string) {
  if (item.gradient || item.effects?.length || item.mask) return;
  if (!item.paints) return item.fill ? opaque(item.fill) : fallback;
  const [paint] = item.paints;
  if (
    item.paints.length === 1 &&
    paint.type === "color" &&
    paint.enabled !== false &&
    (paint.opacity ?? 1) === 1 &&
    (paint.blendMode ?? "normal") === "normal"
  )
    return opaque(paint.color);
}

function buttonStyle(item: Layer, active: boolean) {
  const fill = active && item.activeFill ? opaque(item.activeFill) : solid(item, "#22252a");
  const color = opaque((active && item.activeColor) || item.color || "#ffffff");
  return { fill, color };
}

function contrast(item: Layer, color: string, background: string, field: string) {
  const foreground = luminance(color),
    back = luminance(background);
  const ratio = (Math.max(foreground, back) + 0.05) / (Math.min(foreground, back) + 0.05);
  const size = item.fontSize ?? 14;
  const large = size >= 24 || (size >= (14 * 4) / 3 && (item.fontWeight ?? 400) >= 700);
  const minimum = large ? 3 : 4.5;
  if (ratio >= minimum) return;
  const ink = (back + 0.05) / 0.05 > 1.05 / (back + 0.05) ? "#000000" : "#ffffff";
  return (
    item.id +
    " 文字对比度 " +
    Math.floor(ratio * 100) / 100 +
    ":1，低于 " +
    minimum +
    ":1。背景为 " +
    background +
    "，可将 " +
    field +
    " 改为 " +
    ink +
    "。"
  );
}

type Surface = { fill?: string; simple: boolean; children: Layer[] };

// The fill of a frame is the background only where no sibling paints
// behind the label. Track offsets through empty, unpainted wrappers.
function background(item: Layer, board: Board, surfaces: Map<string, Surface>, visible: Map<string, Layer>) {
  let child = item,
    x = item.x,
    y = item.y;
  for (;;) {
    const parent = surfaces.get(child.parent ?? board.id);
    if (!parent?.simple || parent.children.length > 128) return;
    for (const other of parent.children) {
      if (other === child) continue;
      if (
        other.rotation ||
        (x < other.x + other.width &&
          y < other.y + other.height &&
          other.x < x + item.width &&
          other.y < y + item.height)
      )
        return;
    }
    if (parent.fill || !child.parent) return parent.fill;
    child = visible.get(child.parent)!;
    // A nonempty paint with no simple color is an unknown background.
    if (child.fill || child.paints || child.gradient) return;
    x += child.x;
    y += child.y;
  }
}

function tabIssues(buttons: Layer[], visible: Map<string, Layer>, issues: string[]) {
  for (const [id, other] of viewPairs(buttons)) {
    if (id > other.id) continue;
    const item = visible.get(id)!;
    const left = visible.has(item.toggle!),
      right = visible.has(other.toggle!);
    const a = buttonStyle(item, left),
      b = buttonStyle(other, right);
    if (!a.fill || a.fill !== b.fill) continue;
    if (left && right && item.activeFill && other.activeFill) {
      issues.push(
        id + " 与 " + other.id + " 同时选中，activeFill 均为 " + a.fill + "。为其中一个面板设置 hidden:true。"
      );
    } else if (left !== right && a.color && a.color === b.color) {
      const selected = left ? item : other;
      if (selected.activeFill && (!selected.activeIcon || selected.activeIcon === selected.icon))
        issues.push(
          selected.id + " 选中项与相邻页签的底色和文字颜色相同。调整 activeFill 或 activeColor 区分选中状态。"
        );
    }
  }
}

export function accessibilityIssues(boards: Board[]) {
  const issues: string[] = [];
  for (const board of boards) {
    const visible = new Map<string, Layer>();
    const surfaces = new Map<string, Surface>();
    surfaces.set(board.id, {
      fill: solid(board, "#ffffff"),
      simple: !board.mask && !board.effects?.length,
      children: []
    });
    for (const item of board.layers) {
      const parent = surfaces.get(item.parent ?? board.id);
      if (!parent || item.hidden || item.opacity === 0) continue;
      parent.children.push(item);
      visible.set(item.id, item);
      if (item.type === "frame")
        surfaces.set(item.id, {
          fill: solid(item),
          simple:
            parent.simple &&
            (item.opacity ?? 1) === 1 &&
            !item.rotation &&
            !item.mask &&
            !item.effects?.length,
          children: []
        });
    }
    const buttons: Layer[] = [];
    for (const item of visible.values()) {
      if (item.type !== "text" && item.type !== "button") continue;
      if (
        !surfaces.get(item.parent ?? board.id)?.simple ||
        (item.opacity ?? 1) !== 1 ||
        item.rotation ||
        item.mask ||
        item.effects?.length ||
        item.gradient ||
        item.enabledBy
      )
        continue;
      let issue;
      if (item.type === "button") {
        const active = !!item.toggle && visible.has(item.toggle);
        const { color, fill } = buttonStyle(item, active);
        if (!color || !fill || item.paints) continue;
        buttons.push(item);
        if (item.text?.trim()) issue = contrast(item, color, fill, active ? "activeColor" : "color");
      } else if (item.text?.trim()) {
        const color = !item.paints && item.color ? opaque(item.color) : solid(item, "#1c2028");
        const fill = background(item, board, surfaces, visible);
        if (color && fill)
          issue = contrast(item, color, fill, item.paints || (!item.color && item.fill) ? "fill" : "color");
      }
      if (issue) issues.push(issue);
    }
    tabIssues(buttons, visible, issues);
  }
  return issues;
}
