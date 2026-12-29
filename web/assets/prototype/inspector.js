import { layerEditor } from "./layer-editor.js";
import { insets, textStyle } from "../../../src/kit/prototype/layout.ts";
import { visualBounds } from "../../../src/kit/prototype/visual-bounds.js";
import { escapeHtml as esc } from "../ui/html.js";
import { icon } from "../ui/icons.js";
import { ui } from "../ui/language.js";

const number = (value) => Math.round(value * 100) / 100;
const pixels = (value) => number(value) + " px";
const spacing = (value) => (Array.isArray(value) ? value.map(number).join(" ") + " px" : pixels(value));
function swatch(value) {
  const hex = /^#(?:[a-f0-9]{3}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value);
  return hex ? `<i style="background-color:${value}"></i>${value.toUpperCase()}` : esc(value);
}
function paints(list, fallback) {
  if (!list) return fallback ? swatch(fallback) : "";
  return list
    .filter((p) => p.enabled !== false)
    .map((paint) => {
      if (paint.type === "image") return esc(paint.url) + " · " + esc(paint.mode ?? "cover");
      if (paint.type === "gradient")
        return esc(paint.gradientType) + " · " + paint.colors.map((s) => swatch(s.color)).join(" ");
      return swatch(paint.color);
    })
    .join("<br>");
}

function details(node, spec, info) {
  const rows = [];
  const row = (label, value) => {
    if (value) rows.push(`<dt>${label}</dt><dd>${value}</dd>`);
  };
  row(ui("图层路径"), `<code data-node-path>${esc(info.path ?? node.id)}</code>`);
  row(ui("位置"), `X ${number(node.x)} · Y ${number(info.pageY ?? node.y)}`);
  row(ui("尺寸"), `${number(node.width)} × ${pixels(node.height)}`);
  if (node.rotation) row(ui("旋转"), number(node.rotation) + "°");
  row(ui("组件"), esc(info.component));
  row(ui("变体"), esc(info.variant));
  row(ui("主题"), esc(info.theme));
  row(ui("变量"), esc(info.variables));
  for (const credit of info.credits ?? []) {
    const link =
      credit.href &&
      /^https:\/\/(?:www\.pexels\.com|pexels\.com|pixabay\.com|unsplash\.com|commons\.wikimedia\.org)\//i.test(
        credit.href
      );
    row(
      ui("图片来源"),
      link
        ? `<a href="${esc(credit.href)}" target="_blank" rel="noreferrer">${esc(credit.text)}</a>`
        : esc(credit.text)
    );
  }
  if (spec.layout) {
    const { direction, columns, gap, padding } = spec.layout;
    row(ui("布局"), columns ? "grid × " + columns : direction === "row" ? "horizontal" : "vertical");
    if (gap) row(ui("间距"), pixels(gap));
    if (padding)
      row(ui("内边距"), spacing(typeof padding === "number" ? padding : Object.values(insets(padding))));
  }
  if (node.text || spec.type === "text") {
    row(
      ui("文字样式"),
      `${esc(spec.face ?? spec.fontFamily ?? "sans")} · ${pixels(node.fontSize)} · ${number(node.fontWeight)}`
    );
    row(ui("行高"), pixels(textStyle(spec).leading));
  }
  if (spec.icon) row(ui("图标"), esc(spec.library) + " / " + esc(spec.icon));
  const text = spec.type === "text" || spec.type === "icon";
  row(
    text ? ui("文字颜色") : ui("填充"),
    paints(
      spec.paints,
      text
        ? (spec.color ?? spec.fill ?? "#1C2028")
        : (spec.fill ?? (spec.type === "button" ? "#22252A" : undefined))
    )
  );
  if (!text && node.text)
    row(ui("文字颜色"), swatch(spec.color ?? (spec.type === "button" ? "#FFFFFF" : "#1C2028")));
  row(ui("描边"), paints(spec.strokePaints, spec.stroke));
  if (spec.corners || node.cornerRadius) row(ui("圆角"), spacing(spec.corners ?? node.cornerRadius));
  if (spec.mask) row(ui("遮罩"), spec.mask === "ellipse" ? "ellipse" : "path");
  if (spec.effects)
    row(
      ui("图层效果"),
      esc(
        spec.effects
          .filter((f) => f.enabled !== false)
          .map((f) => f.type)
          .join(" · ")
      )
    );
  return rows.join("");
}

// The inspector reads the same visible graph as the pointer and the same
// resolved paints as the renderer. It never loads the compressed source.
export function createInspector(root, scene, view, signal, exit, options) {
  const drawer = root.querySelector(".prototype-inspector");
  const border = root.querySelector(".prototype-inspected");
  const canvas = root.querySelector(".prototype-canvas");
  const lookup = (id) => scene.layers.get(id) ?? scene.specs.get(id);
  let current;
  const editor =
    options &&
    scene.doc.authoring &&
    layerEditor({ root, scene, drawer, canvas, signal, lookup, select, border, position, ...options });
  function clear() {
    editor?.clear();
    current = undefined;
    drawer.hidden = border.hidden = true;
    drawer.replaceChildren();
  }
  function position() {
    if (!current) return;
    const box = view.project(visualBounds(scene.graph, current));
    border.style.width = box.width + "px";
    border.style.height = box.height + "px";
    border.style.transform = `translate(${box.x}px,${box.y}px)`;
  }
  function select(id, gesture) {
    if (editor && lookup(scene.graph.getNode(id)?.parentId)?.designInfo?.note)
      id = scene.graph.getNode(id).parentId;
    const node = scene.graph.getNode(id);
    const spec = lookup(id);
    if (!node || !spec) return clear();
    const parent = lookup(node.parentId);
    const info = { ...spec.designInfo };
    if (parent?.standalone) info.path = parent.id;
    for (
      let p = scene.graph.getNode(node.parentId);
      p && p.id !== scene.page.id;
      p = scene.graph.getNode(p.parentId)
    ) {
      const origin = lookup(p.id)?.designInfo;
      if (!origin) continue;
      if (!info.component && origin.component) {
        info.component = origin.component;
        info.variant = origin.variant;
      }
      info.theme ??= origin.theme;
    }
    const box = view.project(visualBounds(scene.graph, id));
    const width = canvas.clientWidth;
    drawer.classList.toggle("is-left", box.x + box.width / 2 > width / 2);
    const up =
      parent && !parent.standalone
        ? `<button type="button" data-inspect-parent title="${ui("查看上层")}" aria-label="${ui("查看上层")}">${icon("arrow-up")}</button>`
        : "";
    drawer.innerHTML = `<header>${up}<strong title="${esc(node.name)}">${esc(node.name)}</strong><button type="button" aria-label="${ui("关闭检查器")}" data-inspect-close>${icon("close")}</button></header><dl>${details(node, spec, info)}</dl>`;
    current = id;
    drawer.hidden = border.hidden = false;
    editor?.show(node, spec, info, gesture);
    drawer.scrollTop = 0;
    position();
  }
  drawer.addEventListener(
    "click",
    (e) => {
      if (e.target.closest("[data-inspect-close]")) exit();
      if (e.target.closest("[data-inspect-parent]")) select(scene.graph.getNode(current).parentId);
    },
    { signal }
  );
  return {
    select,
    clear,
    position,
    get dirty() {
      return editor?.dirty;
    },
    ready() {
      editor?.ready();
    },
    refresh() {
      editor?.ready();
      if (current) select(editor?.refreshed(current) ?? current, { refresh: true });
    }
  };
}
