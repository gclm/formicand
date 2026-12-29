import { isUnsplashImage } from "../../../src/kit/prototype/stock.ts";
import { svgNode } from "./geometry.js";
import { inlineFonts, inlineGlyphs } from "./inline-glyphs.js";
import { dimensions } from "./surfaces.js";

// Reuse the prototype's own shape, text and control styling in an isolated SVG
// image. Keep the camera, selection UI, live web pages and host DOM outside it.
function layerStyles(fonts, bundled) {
  const sheet = [...document.styleSheets].find(
    (item) => item.href?.endsWith("/prototype-canvas.css") && new URL(item.href).origin === location.origin
  );
  const rules = [...(sheet?.cssRules ?? [])]
    .filter((rule) => rule.selectorText?.includes(".prototype-layer"))
    .map((rule) => rule.cssText);
  const style = document.createElement("style");
  style.textContent = [
    "* {box-sizing:border-box} [hidden]{display:none!important}",
    ...rules,
    ...bundled,
    ...(fonts ?? []).map(
      ({ face, weight, data }) =>
        '@font-face{font-family:"' + face + '";font-weight:' + weight + ';src:url("' + data + '")}'
    )
  ].join("\n");
  return style;
}

export async function decodeTexture(url) {
  const image = new Image();
  if (isUnsplashImage(url)) {
    image.crossOrigin = "anonymous";
    image.referrerPolicy = "no-referrer";
  } else if (!url?.startsWith("data:image/")) throw new Error("Missing design image for shader.");
  image.src = url;
  await image.decode();
  return image;
}

function canvasFor(w, h) {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = dimensions(w, h, 1024);
  return canvas;
}

export function scaledTexture(image) {
  const canvas = canvasFor(image.naturalWidth, image.naturalHeight);
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// Freeze a reflowed layout before pruning later siblings. Otherwise removing
// a flex item can move the content underneath the sampling layer.
function box(el, reflow) {
  const { left, top, width, height } = el.style;
  return reflow && el.isConnected && el.offsetWidth && el.offsetHeight
    ? [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight]
    : [left, top, width, height].map((value) => parseFloat(value) || 0);
}

// Map the board into the target's local coordinates. No viewport translations,
// zoom, board transforms or temporary cursor animations participate.
function localMatrix(el, reflow) {
  const [x, y, w, h] = box(el, reflow);
  const [sx, sy] = el.style.scale.split(" ").map(Number);
  return new DOMMatrix()
    .translate(x + w / 2, y + h / 2)
    .rotate(parseFloat(el.style.rotate) || 0)
    .scale(sx || 1, sy || 1)
    .translate(-w / 2, -h / 2);
}

function backdropMatrix(root, target, reflow) {
  let matrix = new DOMMatrix();
  for (let el = target; el !== root; el = el.parentElement) matrix = localMatrix(el, reflow).multiply(matrix);
  return matrix.inverse();
}

function outside(el, matrix, area) {
  if (el.style.overflow === "visible" || el.style.boxShadow || el.style.filter || el.style.outline)
    return false;
  const [, , w, h] = box(el, area.reflow);
  const cx = (matrix.a * w) / 2 + (matrix.c * h) / 2 + matrix.e;
  const cy = (matrix.b * w) / 2 + (matrix.d * h) / 2 + matrix.f;
  const dx = (Math.abs(matrix.a * w) + Math.abs(matrix.c * h)) / 2;
  const dy = (Math.abs(matrix.b * w) + Math.abs(matrix.d * h)) / 2;
  return cx + dx < -1 || cy + dy < -1 || cx - dx > area.w + 1 || cy - dy > area.h + 1;
}

function textFaces(el, text, faces) {
  const style = el.isConnected ? getComputedStyle(el) : el.style;
  const weight = Number(style.fontWeight) > 500 ? 600 : 400;
  const han = /[\u3000-\u9FFF\uFF01-\uFF65]/.test(text);
  for (const family of style.fontFamily.split(",")) {
    const name = family.replaceAll('"', "").trim();
    if (!han && /^Formicand (UI|Han) /.test(name)) continue;
    faces.add(name + " " + weight);
  }
}

function layerCopy(el, area, matrix, underpaint) {
  const { reflow, target, charge } = area;
  charge(512);
  const clone = el.cloneNode(false);
  clone.hidden = false;
  delete clone.dataset.arrival;
  delete clone.dataset.reflow;
  clone.style.translate = "";
  clone.style.transformOrigin = "center";
  if (reflow) {
    const [x, y, w, h] = box(el, true);
    Object.assign(clone.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
  }
  const flatten = el.hasAttribute("data-sampled-effect") && !el.contains(target);
  if (!flatten) delete clone.dataset.sampledEffect;
  for (const child of el.childNodes) {
    if (child === target) break;
    if (child.nodeType === Node.TEXT_NODE) {
      if (!flatten) {
        clone.append(child.cloneNode());
        textFaces(el, child.textContent, area.faces);
      }
      continue;
    }
    if (
      child.matches("[data-design-effect],[data-live]") ||
      (child.hasAttribute("hidden") && !child.contains(target))
    )
      continue;
    if (child.hasAttribute("data-shader-output") !== flatten) continue;
    if (child.classList.contains("prototype-layer")) {
      if (underpaint) continue;
      const local = matrix.multiply(localMatrix(child, reflow));
      if (!child.contains(target) && outside(child, local, area)) continue;
      clone.append(layerCopy(child, area, local));
      if (child.contains(target)) break;
    } else if (child.matches("svg,span,input,[data-shader-output]")) {
      const copy = child.cloneNode(true);
      if (copy.matches("svg[data-paint]") && underpaint?.paintCount) {
        while (copy.children.length > underpaint.paintCount) copy.lastElementChild.remove();
        const defs = copy.firstElementChild;
        while (defs.children.length > underpaint.defCount) defs.lastElementChild.remove();
      }
      if (copy.matches("span,input")) {
        charge(copy.style.backgroundImage.length);
        textFaces(el, child.placeholder ?? child.textContent, area.faces);
      }
      if (copy.matches("img")) charge(copy.src.length);
      clone.append(copy);
    }
  }
  return clone;
}

// A fill sees preceding paints, a post-process sees the completed subtree,
// and a backdrop ends just before the target in paint order. Every capture is
// a fresh image, never a read from the current WebGL draw destination.
export async function captureSurface(root, el, w, h, background, underpaint, fonts, original, reserve) {
  if (background && el === root) return canvasFor(w, h);
  const reflow = root.hasAttribute("data-reflow");
  const source = background ? root : el;
  let remaining = 40 * 1024 * 1024;
  function charge(size) {
    remaining -= size;
    if (remaining < 0) throw new Error("Shader input exceeds 40 MiB.");
    reserve(size);
  }
  const matrix = background ? backdropMatrix(root, el, reflow) : new DOMMatrix();
  const faces = new Set();
  const clone = layerCopy(
    source,
    { reflow, target: el, w, h, charge, faces },
    matrix,
    background ? undefined : underpaint
  );
  Object.assign(clone.style, {
    left: "0",
    top: "0",
    scale: "none",
    rotate: "none",
    opacity: "1",
    transformOrigin: "0 0",
    transform: matrix.toString(),
    filter: "none",
    backdropFilter: "none"
  });
  if (source === root && !source.style.boxShadow) clone.style.boxShadow = "none";
  for (const node of clone.querySelectorAll("[data-live]")) node.remove();
  for (const node of clone.querySelectorAll("[data-still]")) node.style.display = "";
  await inlineGlyphs(clone);
  // Repeated paint patterns can reference one large original. Keep a
  // single payload per image and fit instead of expanding it in every copy.
  const encoded = new Map();
  async function embed(url) {
    if (!encoded.has(url)) {
      const texture = await original(url);
      const pixels = texture instanceof HTMLCanvasElement ? texture : scaledTexture(texture);
      encoded.set(url, pixels.toDataURL());
    }
    return encoded.get(url);
  }
  for (const label of clone.querySelectorAll("span[style]")) {
    const url = /^url\("([^"]+)"\)$/.exec(label.style.backgroundImage)?.[1];
    if (isUnsplashImage(url)) {
      const data = await embed(url);
      charge(data.length);
      label.style.backgroundImage = 'url("' + data + '")';
    }
  }
  const seen = new Map();
  let id = 0;
  for (const image of clone.querySelectorAll("image[href]")) {
    const url = image.getAttribute("href");
    const fit = ["width", "height", "preserveAspectRatio", "transform"]
      .map((key) => image.getAttribute(key))
      .join("|");
    if (!seen.has(url)) seen.set(url, new Map());
    const variants = seen.get(url);
    if (variants.has(fit)) {
      image.replaceWith(svgNode("use", { href: "#" + variants.get(fit) }));
      continue;
    }
    image.id = "texture-" + ++id;
    variants.set(fit, image.id);
    if (isUnsplashImage(url)) image.setAttribute("href", await embed(url));
    charge(image.getAttribute("href").length);
  }
  const holder = document.createElement("div");
  holder.id = "artifact-drawer";
  holder.style.cssText = "position:relative;overflow:hidden;width:100%;height:100%";
  const ui = getComputedStyle(document.documentElement);
  for (const variable of ["--ui-font", "--ui-text-font", "--ui-mono"])
    holder.style.setProperty(variable, ui.getPropertyValue(variable));
  const used = fonts?.filter((font) => faces.has(font.face + " 400") || faces.has(font.face + " 600"));
  for (const font of used ?? []) charge(font.data.length);
  holder.append(layerStyles(used, await inlineFonts(faces, charge)), clone);
  const canvas = canvasFor(w, h);
  const svg = svgNode(
    "svg",
    {
      width: canvas.width,
      height: canvas.height,
      viewBox: "0 0 " + w + " " + h,
      preserveAspectRatio: "none"
    },
    [svgNode("foreignObject", { width: w, height: h }, [holder])]
  );
  const xml = new XMLSerializer().serializeToString(svg);
  const image = await decodeTexture("data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml));
  canvas.getContext("2d").drawImage(image, 0, 0);
  return canvas;
}
