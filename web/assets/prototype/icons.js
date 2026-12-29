import catalog from "formicand:prototype-icons";
import { prototypeIcons } from "../../../src/kit/prototype/icons.ts";

export const designIcons = prototypeIcons(catalog.names);
const root = "/assets/markdown/generated/shell/prototype-icons/";
const ns = "http://www.w3.org/2000/svg";
const pages = new Map();
const loading = new Map();
const pending = new WeakMap();

export function pendingIcons(root) {
  return Promise.all([...root.querySelectorAll("[data-pending-icon]")].map((svg) => pending.get(svg)));
}

async function readPage(file) {
  const response = await fetch(root + file);
  if (!response.ok || !response.body) throw new Error("Missing symbol data: " + file);
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).json();
}

// Share concurrent reads across boards, but keep only a small working set.
// A failed read can be retried on the next mount.
function materialPage(file) {
  const hit = pages.get(file);
  if (hit) {
    pages.delete(file);
    pages.set(file, hit);
    return hit;
  }
  if (loading.has(file)) return loading.get(file);
  const page = readPage(file)
    .then((data) => {
      if (pages.size >= 12) pages.delete(pages.keys().next().value);
      pages.set(file, page);
      return data;
    })
    .finally(() => loading.delete(file));
  loading.set(file, page);
  return page;
}

function outline([base, thin, bold], curve, weight = 200) {
  if (weight === 400) return base;
  const i = curve.findIndex(([w]) => w >= weight);
  const [end, b] = curve[i];
  const [start, a] = curve[Math.max(0, i - 1)];
  const fraction = start === end ? a : a + ((b - a) * (weight - start)) / (end - start);
  const delta = weight < 400 ? thin : bold;
  let j = 0;
  return base.replace(/-?\d+/g, (n) => String(Math.round(Number(n) + delta[j++] * fraction)));
}

function sprite(svg, library, index) {
  const use = document.createElementNS(ns, "use");
  const file = library + "-" + Math.floor(index / catalog.groupSize) + ".svg";
  use.setAttribute("href", root + file + "#g" + (index % catalog.groupSize));
  svg.replaceChildren(use);
}

export function designIcon({ library, icon, weight }) {
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const index = designIcons.index(library, icon);
  if (index === undefined) {
    sprite(svg, "lucide", designIcons.index("lucide", "square"));
    return svg;
  }
  svg.dataset.library = library;
  svg.dataset.icon = icon;
  if (!library.startsWith("Material Symbols ")) {
    sprite(svg, library, index);
    return svg;
  }
  const style = library.split(" ").at(-1).toLowerCase();
  const { curve, size } = catalog.styles[style];
  const file = style + "-" + Math.floor(index / catalog.groupSize) + ".gz";
  svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
  svg.dataset.pendingIcon = "";
  // Resolve into this exact SVG. A replacement layer has its own element.
  const task = materialPage(file)
    .then((group) => {
      const path = document.createElementNS(ns, "path");
      path.setAttribute("fill", "currentColor");
      path.setAttribute("transform", `translate(0 ${size}) scale(1 -1)`);
      path.setAttribute("d", outline(group[index % catalog.groupSize], curve, weight));
      svg.append(path);
      delete svg.dataset.pendingIcon;
    })
    .catch((error) => {
      console.warn("Prototype icon unavailable", error);
      delete svg.dataset.pendingIcon;
      svg.removeAttribute("viewBox");
      sprite(svg, "lucide", designIcons.index("lucide", "square"));
    });
  pending.set(svg, task);
  return svg;
}
