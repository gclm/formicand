import { readPrototype } from "../../../src/kit/prototype/scene.ts";

const bitmap = /^data:image\/(?:png|jpeg|webp);base64,/;
const minBitmapChars = 16 * 1024;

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

function decodedBitmaps(doc) {
  if (typeof Uint8Array.fromBase64 !== "function" || typeof Blob !== "function") return;
  if (!doc.media || usesSurfaces(doc)) return;
  const blobs = new Map();
  for (const [key, value] of Object.entries(doc.media)) {
    if (value.length < minBitmapChars || !bitmap.test(value)) continue;
    try {
      const comma = value.indexOf(",");
      const type = value.slice(5, comma);
      const blob = new Blob([Uint8Array.fromBase64(value.slice(comma + 1))], { type });
      if (blob.size) {
        // Transfer each validated image only once. Samplers still need the
        // original data URLs when they capture a layer as a standalone SVG.
        blobs.set(key, blob);
        delete doc.media[key];
      }
    } catch (error) {
      console.warn("Could not decode the bitmap in the worker", error.name);
    }
  }
  return blobs.size ? blobs : undefined;
}

// The same size, schema, identity and structure checks apply off the UI thread.
self.onmessage = ({ data: { json, path } }) => {
  try {
    const doc = readPrototype(json, path);
    self.postMessage({ doc, blobs: decodedBitmaps(doc) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
