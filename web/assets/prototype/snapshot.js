import { isUnsplashImage } from "../../../src/kit/prototype/stock.ts";
import { buildScene } from "../../../src/kit/prototype/scene.ts";
import { mountScene } from "./scene-view.js";
import "./snapshot.css";
import { inlineGlyphs } from "./inline-glyphs.js";
import { htmlViews, pdfSheets, showRaster, svgView } from "./export-view.js";
let rendered, drawing;
export async function serialize(kind, plan) {
  if (kind === "inline") return inlineGlyphs(document.querySelector(".prototype-world"));
  if (kind === "svg") return svgView(rendered, plan);
  if (kind === "pdf") return pdfSheets(rendered, plan);
  if (kind === "html") {
    await drawing.prepareHidden();
    return htmlViews(rendered, plan);
  }
  if (kind === "raster") return showRaster(rendered, plan);
}

// A separate, offline page. Only a validated design document crosses
// into it. Use the viewer's real layer, control and icon implementations.
export function render(doc, bounds) {
  const world = document.querySelector(".prototype-world");
  const scene = buildScene(doc);
  rendered = scene;
  // The viewer normally owns this signal. Each offline page owns one scene.
  const lifetime = new AbortController();
  window.addEventListener("pagehide", () => lifetime.abort(), { once: true });
  drawing = mountScene(
    world,
    scene,
    (id) => {
      world.dataset.activeBoard = id;
    },
    lifetime.signal
  );
  drawing.paint(bounds, 1);
  window.addEventListener("prototype-reset", drawing.reset, { signal: lifetime.signal });
  // Force layout before checking document.fonts.ready (including CJK subsets).
  world.getBoundingClientRect();
  const images = Object.values(doc.media ?? {}).map((url) => {
    const image = new Image();
    const remote = isUnsplashImage(url);
    if (remote) image.crossOrigin = "anonymous";
    image.src = url;
    return image.decode().catch((error) => {
      // A missing online original is reported by the host. It must not
      // prevent interaction checks on the rest of the document.
      if (!remote || error.name !== "EncodingError") throw error;
    });
  });
  return Promise.all([document.fonts.ready, drawing.ready(), ...images]).then(() => {
    if ([...document.fonts].some((face) => face.status === "error"))
      throw new Error("Prototype font unavailable.");
  });
}
