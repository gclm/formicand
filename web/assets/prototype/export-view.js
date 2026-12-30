import { getNodeLocalMatrix, getWorldMatrix } from "@open-pencil/scene-graph/coordinate";
import { outlinePath, svgNode } from "./geometry.js";
import { svgBrush, textTextures } from "./paints.js";

const root = (id) => document.querySelector('.prototype-world [data-layer="' + id + '"]');
const lookup = (scene, id) => scene.specs.get(id) ?? scene.layers.get(id);
const byTag = (el, tag) => [...el.children].filter((child) => child.matches(tag));
let serial = 0;

// A detached subtree keeps the orientation of its ancestors. Cropping
// supplies the translation, so only the two transformed axes are needed.
function orientation(scene, id, world) {
  const node = scene.graph.getNode(id);
  const [a, c, , b, d] = world ? getWorldMatrix(node, scene.graph) : getNodeLocalMatrix(node);
  return `matrix(${a},${b},${c},${d},0,0)`;
}

function positioned(scene, view) {
  const live = root(view.id);
  const node = live.cloneNode(true);
  // A hidden live SVG must not shadow the clone's patterns and clip paths.
  // A document can also export a board and one of its children together.
  const prefix = "view-" + ++serial + "-";
  for (const def of node.querySelectorAll("defs [id]")) def.id = prefix + def.id;
  const relink = (value) => value.replace(/url\(["']?#(paint-\d+)["']?\)/g, "url(#" + prefix + "$1)");
  for (const item of [node, ...node.querySelectorAll("[fill],[stroke],[mask],[clip-path],[style]")]) {
    for (const key of ["fill", "stroke", "mask", "clip-path"]) {
      const value = item.getAttribute(key);
      if (value?.includes("url(")) item.setAttribute(key, relink(value));
    }
    // Assign through CSSOM. The renderer's CSP rejects inline style
    // attributes, which would discard the cloned layer's entire geometry.
    if (item.style?.clipPath.startsWith("url(")) item.style.clipPath = relink(item.style.clipPath);
  }
  const spec = lookup(scene, view.id);
  const { width, height } = view.box;
  if (scene.layers.has(view.id)) {
    node.style.rotate = "none";
    node.style.scale = "none";
    node.style.transformOrigin = "center";
    node.style.transform = orientation(scene, view.id, true);
  }
  Object.assign(node.style, {
    left: (width - spec.width) / 2 + "px",
    top: (height - spec.height) / 2 + "px"
  });
  if (node.dataset.shape === "board" && !spec.shadow && !spec.effects) node.style.boxShadow = "none";
  node.classList.remove("is-selected");
  return node;
}

function section(scene, view) {
  const item = document.createElement("section");
  const clip = document.createElement("div");
  clip.style.cssText = `position:relative;overflow:hidden;width:${view.box.width}px;height:${view.box.height}px;transform-origin:0 0`;
  clip.append(positioned(scene, view));
  item.append(clip);
  return item;
}

export function pdfSheets(scene, views) {
  const drawer = document.querySelector("#artifact-drawer");
  const sheets = views.map((view, i) => {
    const item = section(scene, view);
    item.style.page = "sheet" + i;
    if (i + 1 < views.length) item.style.breakAfter = "page";
    return item;
  });
  drawer.replaceChildren(...sheets);
  // The offline page's CSP allows changes through the existing stylesheet.
  const css = document.styleSheets[document.styleSheets.length - 1];
  for (const [i, { width, height }] of views.entries())
    css.insertRule(`@page sheet${i} {size:${width}px ${height}px;margin:0}`, css.cssRules.length);
  Object.assign(document.body.style, {
    background: "transparent",
    overflow: "visible",
    printColorAdjust: "exact",
    webkitPrintColorAdjust: "exact"
  });
}

// Emit the exact utility rules used by this document. Class values are
// constructed only from numeric dimensions and browser-normalized colors,
// never arbitrary authored strings. The HTML needs no CDN or build step.
function utilities(node, rules) {
  const { style } = node;
  function add(name, property, value) {
    node.classList.add(name);
    rules.set(name, `#artifact-drawer .${CSS.escape(name)}{${property}:${value}}`);
    style.removeProperty(property);
  }
  add("absolute", "position", "absolute");
  add("box-border", "box-sizing", "border-box");
  if (style.overflow === "visible") add("overflow-visible", "overflow", "visible");
  const lengths = {
    width: "w",
    height: "h",
    left: "left",
    top: "top",
    "font-size": "text",
    "line-height": "leading",
    "letter-spacing": "tracking",
    "border-radius": "rounded",
    gap: "gap",
    padding: "p"
  };
  for (const [property, utility] of Object.entries(lengths)) {
    const value = style.getPropertyValue(property);
    if (/^-?[\d.]+px$/.test(value)) add(utility + "-[" + value + "]", property, value);
  }
  if (/^\d+$/.test(style.fontWeight)) add("font-[" + style.fontWeight + "]", "font-weight", style.fontWeight);
  if (["left", "right", "center"].includes(style.textAlign))
    add("text-" + style.textAlign, "text-align", style.textAlign);
  for (const [property, utility] of [
    ["background-color", "bg"],
    ["color", "text"]
  ]) {
    const value = style.getPropertyValue(property);
    if (/^rgba?\([\d., ]+\)$/.test(value))
      add(utility + "-[" + value.replaceAll(" ", "") + "]", property, value);
  }
}
export function htmlViews(scene, { views, options, format }) {
  const rules = new Map();
  const main = document.createElement("main");
  main.id = "artifact-drawer";
  main.dataset.prototypePlayer = "";
  const nav = document.createElement("nav");
  const credits = new Map();
  const recordCredits = (model) => {
    for (const credit of model?.designInfo?.credits ?? []) {
      if (
        credit.href &&
        /^https:\/\/unsplash\.com\/@[\w.-]+\?utm_source=formicand&utm_medium=referral$/.test(credit.href)
      )
        credits.set(credit.href, credit.text);
    }
  };
  const ids = new Map();
  const code = (id) => {
    if (!id) return;
    if (!ids.has(id)) ids.set(id, "v" + ids.size);
    return ids.get(id);
  };
  for (const [index, view] of views.entries()) {
    const item = section(scene, view);
    const { width, height } = view.box;
    const model = lookup(scene, view.id);
    recordCredits(model);
    item.dataset.view = code(view.id);
    item.dataset.width = width;
    item.dataset.height = height;
    item.style.cssText = `position:relative;overflow:hidden;margin:0 auto;width:${width}px;height:${height}px;max-width:100%`;
    for (const node of item.querySelectorAll("[data-layer]")) {
      const id = node.dataset.layer;
      const spec = lookup(scene, id);
      recordCredits(spec);
      if (options.includeLayerNames !== false && spec.name) node.dataset.name = spec.name;
      if (options.includeLayerIds) node.dataset.layerId = id;
      node.dataset.layer = code(id);
      const info = { id: code(id), type: spec.type, layout: !!spec.layout, reflow: spec.reflow };
      for (const key of ["checked", "hidden", "position", "placement", "offset", "x", "y", "width", "height"])
        if (spec[key] !== undefined) info[key] = spec[key];
      for (const key of ["parent", "toggle", "alternate", "focusBoard", "anchorTo", "enabledBy", "group"])
        if (spec[key]) info[key] = code(spec[key]);
      node.dataset.model = JSON.stringify(info);
      if (format === "html-tailwind") utilities(node, rules);
    }
    const link = document.createElement("button");
    link.type = "button";
    link.textContent = model.name || model.text?.slice(0, 50) || String(index + 1);
    link.dataset.screen = code(view.id);
    nav.append(link);
    main.append(item);
  }
  const css = rules.size ? "<style data-export-utilities>" + [...rules.values()].join("\n") + "</style>" : "";
  const footer = document.createElement("footer");
  for (const [href, text] of credits) {
    const author = document.createElement("a");
    author.href = href;
    author.rel = "noreferrer";
    author.textContent = text;
    if (footer.childElementCount) footer.append(" · ");
    footer.append(author);
  }
  return (
    css + (views.length > 1 ? nav.outerHTML : "") + main.outerHTML + (credits.size ? footer.outerHTML : "")
  );
}
function labelLines(element) {
  const lines = [];
  const rect = element.getBoundingClientRect();
  const range = document.createRange();
  for (const node of element.childNodes) {
    if (node.nodeType !== Node.TEXT_NODE) continue;
    let i = 0;
    for (const ch of node.textContent) {
      range.setStart(node, i);
      i += ch.length;
      range.setEnd(node, i);
      if (ch === "\n" || ch === "\r") continue;
      const r = range.getBoundingClientRect();
      if (!r.height) continue;
      const last = lines.at(-1);
      if (last && Math.abs(last.y - (r.top - rect.top + r.height / 2)) < 2) last.text += ch;
      else lines.push({ x: r.left - rect.left, y: r.top - rect.top + r.height / 2, text: ch });
    }
  }
  return { rect, lines };
}

function vectorText(parent, label, origin, brush) {
  const style = getComputedStyle(label);
  const { rect, lines } = labelLines(label);
  if (!lines.length) return;
  const fill = brush?.(rect.width, rect.height) ?? style.color;
  const group = svgNode("g", { transform: `translate(${rect.left - origin.left} ${rect.top - origin.top})` });
  parent.append(group);
  for (const { text, x, y } of lines) {
    const line = svgNode("text", {
      x,
      y,
      fill,
      "font-size": style.fontSize,
      "font-weight": style.fontWeight,
      "font-family": style.fontFamily,
      "font-style": style.fontStyle,
      "letter-spacing": style.letterSpacing,
      "text-decoration": style.textDecorationLine,
      "dominant-baseline": "central",
      "xml:space": "preserve"
    });
    Object.assign(line.style, {
      fontKerning: style.fontKerning,
      fontVariantLigatures: style.fontVariantLigatures,
      textRendering: style.textRendering
    });
    line.textContent = text;
    group.append(line);
  }
}

function vectorClip(defs, group, path) {
  const id = "crop-" + ++serial;
  defs.append(svgNode("clipPath", { id }, [path]));
  group.setAttribute("clip-path", "url(#" + id + ")");
}

export function svgView(scene, view) {
  const { width, height } = view.box;
  const defs = svgNode("defs");
  const out = svgNode("svg", { width, height, viewBox: `0 0 ${width} ${height}` }, [defs]);
  const transformed = [];
  // Label and icon measurements need untransformed boxes. SVG groups
  // below apply the scene orientation exactly once to their whole subtree.
  function neutralize(el) {
    const { rotate, scale } = el.style;
    if (!rotate && !scale) return;
    transformed.push({ el, rotate, scale });
    el.style.rotate = "none";
    el.style.scale = "none";
  }
  function draw(el, parent, top = false) {
    const id = el.dataset.layer;
    const spec = lookup(scene, id);
    if (el.hidden) return;
    const { width: w, height: h } = spec;
    const x = top ? (width - w) / 2 : spec.x,
      y = top ? (height - h) / 2 : spec.y;
    const group = svgNode("g", {
      "data-layer": id,
      opacity: spec.opacity,
      transform:
        top || spec.rotation || spec.flipX || spec.flipY
          ? `translate(${x + w / 2} ${y + h / 2}) ${orientation(scene, id, top)} translate(${-w / 2} ${-h / 2})`
          : `translate(${x} ${y})`
    });
    parent.append(group);
    const type = el.dataset.shape;
    neutralize(el);
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const path = outlinePath({ ...spec, radius: spec.radius ?? parseFloat(style.borderTopLeftRadius) });
    const art = el.querySelector(":scope > svg[data-paint]");
    if (style.clipPath.startsWith("url(")) {
      const ref = style.clipPath.match(/#([^"')]+)/)?.[1];
      if (ref) group.setAttribute("clip-path", "url(#" + ref + ")");
    } else if (spec.mask === "ellipse")
      vectorClip(defs, group, svgNode("ellipse", { cx: w / 2, cy: h / 2, rx: w / 2, ry: h / 2 }));
    const shadows =
      spec.effects?.filter((f) => f.type === "shadow" && f.enabled !== false && f.shadowType !== "inner") ??
      [];
    if (spec.shadow)
      shadows.push(
        spec.shadow === true
          ? { blur: 18, offset: { x: 0, y: 4 }, color: "#1218281F" }
          : { ...spec.shadow, offset: spec.shadow }
      );
    const filters = shadows.map((s) =>
      svgNode("feDropShadow", {
        dx: s.offset?.x ?? 0,
        dy: s.offset?.y ?? 0,
        stdDeviation: (s.blur ?? 0) / 2,
        "flood-color": s.color ?? "#000"
      })
    );
    for (const fx of spec.effects ?? [])
      if (fx.enabled !== false && fx.type === "blur")
        filters.push(svgNode("feGaussianBlur", { stdDeviation: (fx.radius ?? 0) / 2 }));
    if (filters.length) {
      const filter = "filter-" + ++serial;
      defs.append(
        svgNode("filter", { id: filter, x: "-100%", y: "-100%", width: "300%", height: "300%" }, filters)
      );
      group.setAttribute("filter", "url(#" + filter + ")");
    }
    const output = el.querySelector(":scope > img[data-shader-output]");
    if (output) {
      if (art && style.clipPath.startsWith("url("))
        defs.append(...[...art.firstElementChild.children].map((child) => child.cloneNode(true)));
      const image = svgNode("image", { href: output.src, width: w, height: h, preserveAspectRatio: "none" });
      if (style.overflow === "hidden" && type !== "path")
        vectorClip(defs, image, svgNode("path", { d: path }));
      group.append(image);
      return;
    }
    const activeFill = type === "button" && spec.activeFill && el.getAttribute("aria-expanded") === "true";
    if (!["path", "polygon", "text", "icon"].includes(type) && (!spec.paints || activeFill)) {
      let fill = style.backgroundColor;
      if (spec.gradient && !activeFill) {
        const id = "gradient-" + ++serial;
        defs.append(
          svgNode(
            "linearGradient",
            { id, x1: 0, y1: 1, x2: 0, y2: 0, gradientTransform: `rotate(${spec.gradient.angle},.5,.5)` },
            spec.gradient.stops.map((s) => svgNode("stop", { offset: s.offset, "stop-color": s.color }))
          )
        );
        fill = "url(#" + id + ")";
      }
      group.append(svgNode("path", { d: path, fill }));
    }
    if (art) {
      for (const child of art.children) {
        if (activeFill && child.matches('path:not([fill="none"])')) continue;
        group.append(child.cloneNode(true));
      }
    }
    if (spec.stroke && !art)
      group.append(
        svgNode("path", { d: path, fill: "none", stroke: spec.stroke, "stroke-width": spec.strokeWidth ?? 1 })
      );
    const content = svgNode("g");
    group.append(content);
    if (style.overflow === "hidden" && type !== "path")
      vectorClip(defs, content, svgNode("path", { d: path }));
    for (const child of byTag(el, ".prototype-layer")) draw(child, content);
    const paint = type === "text" ? spec.paints?.filter((p) => p.enabled !== false).at(-1) : undefined;
    const brush =
      paint && paint.type !== "color"
        ? (width, height) =>
            svgBrush(paint, defs, width, height, scene.doc.media, undefined, textTextures.get(el))
        : undefined;
    for (const label of byTag(el, "span:not(.prototype-tick)")) vectorText(content, label, rect, brush);
    if (["checkbox", "radio", "switch"].includes(type)) vectorText(content, el, rect);
    for (const element of byTag(el, "svg:not([data-paint]),.prototype-tick,input")) {
      if (element.hasAttribute("hidden")) continue;
      const box = element.getBoundingClientRect();
      const s = getComputedStyle(element);
      const attr = { x: box.left - rect.left, y: box.top - rect.top, width: box.width, height: box.height };
      if (element.tagName.toLowerCase() === "svg") {
        const icon = element.cloneNode(true);
        for (const [key, v] of Object.entries(attr)) icon.setAttribute(key, v);
        icon.setAttribute("color", s.color);
        content.append(icon);
      } else if (element instanceof HTMLInputElement) {
        const label = svgNode("text", {
          x: attr.x + 12,
          y: attr.y + attr.height / 2,
          fill: s.color,
          "font-size": s.fontSize,
          "font-family": s.fontFamily,
          "dominant-baseline": "central"
        });
        label.textContent = element.value || element.placeholder;
        content.append(label);
      } else {
        content.append(
          svgNode("rect", {
            ...attr,
            rx: type === "checkbox" ? 3 : attr.height / 2,
            fill: s.backgroundColor,
            stroke: s.borderColor,
            "stroke-width": parseFloat(s.borderWidth)
          })
        );
        if (type === "switch" || el.getAttribute("aria-checked") === "true")
          content.append(
            svgNode("circle", {
              cx:
                attr.x +
                (type === "switch" && el.getAttribute("aria-checked") === "true"
                  ? attr.width - attr.height / 2
                  : attr.height / 2),
              cy: attr.y + attr.height / 2,
              r: attr.height * 0.32,
              fill: "#fff"
            })
          );
      }
    }
  }
  const selected = root(view.id);
  try {
    for (let el = selected.parentElement; el?.dataset.layer; el = el.parentElement) neutralize(el);
    draw(selected, out, true);
  } finally {
    for (const { el, rotate, scale } of transformed) Object.assign(el.style, { rotate, scale });
  }
  return new XMLSerializer().serializeToString(out);
}

export function showRaster(scene, view) {
  const drawer = document.querySelector("#artifact-drawer");
  drawer.querySelector("[data-raster]")?.remove();
  const item = section(scene, view);
  item.dataset.raster = "";
  item.style.cssText = "position:absolute;top:0;left:0;overflow:visible;transform-origin:0 0";
  item.style.transform = "scale(" + view.scale + ")";
  drawer.querySelector(".prototype-world").style.visibility = "hidden";
  drawer.append(item);
  document.body.style.background = "transparent";
}
