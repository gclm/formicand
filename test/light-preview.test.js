import assert from "node:assert/strict";
import test from "node:test";
import {
  createPreviewCache,
  isComplexDesign,
  previewCacheable,
  previewKey,
  selectPreviewLayers
} from "../web/assets/prototype/light-preview.js";

const camera = { x: -10, y: -20, k: 0.75, width: 900, height: 700, fitAll: false, focused: undefined };
const identity = {
  backend: "http://local",
  taskId: "task-a",
  path: "prototypes/abc.formicand",
  id: "abc",
  digest: "v1",
  width: 900,
  height: 700,
  camera,
  layout: "1440x900"
};
const element = { node: "preview" };

function board(id, layers, extra = {}) {
  return { id, type: "frame", name: id, width: 400, height: 300, layers, ...extra };
}

test("preview reuse requires the exact digest, backend, session, artifact, viewport and camera", () => {
  const cache = createPreviewCache(2);
  assert.equal(cache.set({ ...identity, element }), true);
  assert.equal(cache.match(identity)?.element, element);
  for (const change of [
    { digest: "v2" },
    { backend: "http://other" },
    { taskId: "task-b" },
    { path: "prototypes/def.formicand" },
    { id: "def" },
    { width: 899 },
    { height: 701 },
    { layout: "1200x800" },
    { camera: { ...camera, x: -11 } },
    { camera: { ...camera, y: -21 } },
    { camera: { ...camera, k: 0.5 } },
    { camera: { ...camera, width: 901 } },
    { camera: { ...camera, height: 699 } },
    { camera: { ...camera, fitAll: true } },
    { camera: { ...camera, focused: "board-1" } }
  ]) {
    assert.equal(cache.match({ ...identity, ...change }), undefined, JSON.stringify(change));
  }
  assert.equal(previewKey({ ...identity, camera: undefined }), undefined);
});

test("preview cache stays bounded and can drop an artifact or clear everything", () => {
  const cache = createPreviewCache(2);
  const second = { ...identity, path: "prototypes/second.formicand", id: "second", element: "two" };
  const third = { ...identity, path: "prototypes/third.formicand", id: "third", element: "three" };
  cache.set({ ...identity, element: "one" });
  cache.set(second);
  assert.equal(cache.match(identity)?.element, "one");
  cache.set(third);
  assert.equal(cache.size, 2);
  assert.equal(cache.match(second), undefined);
  assert.equal(cache.match(identity)?.element, "one");
  cache.removeArtifact(third);
  assert.equal(cache.size, 1);
  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.match(identity), undefined);
});

test("only saved documents with more than 2000 layers take the preview path", () => {
  const layers = (count) =>
    Array.from({ length: count }, (_, i) => ({ id: "l" + i, type: "rectangle", width: 1, height: 1 }));
  assert.equal(isComplexDesign({ boards: [board("a", layers(1156))] }), false);
  assert.equal(isComplexDesign({ boards: [board("a", layers(2000))] }), false);
  assert.equal(isComplexDesign({ boards: [board("a", layers(2001))] }), true);
  assert.equal(isComplexDesign({ boards: [board("a", layers(2001))] }, { saved: false }), false);
});

test("documents with live pages or inputs are not cached", () => {
  assert.equal(previewCacheable({ boards: [board("a", [{ id: "t", type: "text", text: "Hi" }])] }), true);
  for (const layer of [
    { id: "w", type: "frame", browserUrl: "https://example.org" },
    { id: "f", type: "frame", browserFrame: { scrollX: 0 } },
    { id: "i", type: "input", text: "Search" }
  ]) {
    assert.equal(previewCacheable({ boards: [board("a", [layer])] }), false, layer.id);
  }
});

test("preview selection keeps visible subjects when zoomed and skips hidden, web and live layers", () => {
  const doc = {
    boards: [
      board("one", [
        { id: "hero", type: "rectangle", x: 0, y: 0, width: 300, height: 200, fill: "#222" },
        { id: "small", type: "text", x: 10, y: 10, width: 40, height: 12, text: "A" },
        { id: "far", type: "rectangle", x: 1000, y: 1000, width: 300, height: 200, fill: "#333" },
        { id: "hidden", type: "rectangle", x: 0, y: 0, width: 300, height: 200, hidden: true },
        { id: "web", type: "frame", x: 0, y: 0, width: 300, height: 200, browserUrl: "https://example.org" },
        { id: "field", type: "input", x: 0, y: 0, width: 100, height: 24 },
        {
          id: "shader",
          type: "rectangle",
          x: 0,
          y: 0,
          width: 300,
          height: 200,
          effects: [{ type: "shader" }]
        },
        {
          id: "child",
          type: "text",
          parent: "shader",
          x: 4,
          y: 4,
          width: 50,
          height: 12,
          text: "hidden by parent"
        }
      ]),
      board("two", [{ id: "next", type: "rectangle", x: 0, y: 0, width: 300, height: 200 }], { x: 800 })
    ]
  };
  const zoomed = selectPreviewLayers(doc, { rect: { x: 0, y: 0, width: 320, height: 220 }, budget: 20 });
  assert.deepEqual([...zoomed].sort(), ["hero", "one", "small"]);
  const all = selectPreviewLayers(doc, { budget: 2 });
  assert.ok(all.has("hero"));
  assert.ok(all.has("one"));
});

test("equal-area candidates are sampled evenly and visible boards keep their background", () => {
  const layers = Array.from({ length: 100 }, (_, i) => ({
    id: "card" + i,
    type: "rectangle",
    x: 0,
    y: i * 10,
    width: 100,
    height: 8,
    fill: "#222"
  }));
  const selected = selectPreviewLayers({ boards: [board("one", layers)] }, { budget: 10 });
  assert.ok(selected.has("one"));
  const cards = [...selected].filter((id) => id.startsWith("card"));
  assert.equal(cards.length, 10);
  assert.ok(cards.includes("card0") && cards.includes("card90"));
  assert.ok(cards.includes("card50"), cards.join(","));
  const background = selectPreviewLayers(
    { boards: [board("bg", [{ id: "field", type: "input", width: 100, height: 24 }])] },
    { budget: 10 }
  );
  assert.deepEqual([...background], ["bg"]);
});
