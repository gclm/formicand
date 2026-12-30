import { readPrototype } from "../../../src/kit/prototype/scene.ts";
import { isComplexDesign } from "./light-preview.js";

const bitmap = /^data:image\/(?:png|jpeg|webp);base64,/;
const minBitmapBytes = 256 * 1024;

function usesSurface(value) {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(usesSurface);
  return value.type === "shader" || value.type === "mesh_gradient";
}

function usesSurfaces(doc) {
  const layer = (item) =>
    usesSurface(item.fill) ||
    usesSurface(item.paints) ||
    usesSurface(item.strokePaints) ||
    usesSurface(item.effects);
  return doc.boards.some((board) => layer(board) || board.layers.some(layer));
}

function decodedBitmaps(doc, json) {
  if (typeof Uint8Array.fromBase64 !== "function" || typeof Blob !== "function") return;
  if (json.length < 1024 * 1024 || isComplexDesign(doc) || usesSurfaces(doc)) return;
  const blobs = {};
  for (const [key, value] of Object.entries(doc.media ?? {})) {
    if (typeof value !== "string" || value.length < minBitmapBytes || !bitmap.test(value)) continue;
    try {
      const comma = value.indexOf(",");
      const type = value.slice(5, comma);
      const blob = new Blob([Uint8Array.fromBase64(value.slice(comma + 1))], { type });
      if (blob.size) blobs[key] = blob;
    } catch (error) {
      console.warn("Could not decode the bitmap in the worker", error.name);
    }
  }
  return Object.keys(blobs).length ? blobs : undefined;
}

// The same size, schema, identity and structure checks apply off the UI thread.
self.onmessage = ({ data: { json, path } }) => {
  try {
    const doc = readPrototype(json, path);
    self.postMessage({ doc, blobs: decodedBitmaps(doc, json) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
