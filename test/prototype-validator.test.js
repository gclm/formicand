import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { layerValidator } from "../scripts/prototype-validator.mjs";
import { checkLayer } from "../dist/src/kit/prototype/check-layer.js";

test("the bundled canvas accepts and rejects the same layers as the document reader", async () => {
  const { contents } = await layerValidator();
  const { outputFiles } = await build({
    stdin: { contents, resolveDir: process.cwd() },
    format: "esm",
    bundle: true,
    minify: true,
    write: false
  });
  const script = Buffer.from(outputFiles[0].contents).toString("base64");
  const viewer = await import("data:text/javascript;base64," + script);
  const text = { id: "label", type: "text", text: "名称", x: 0, y: 0, width: 16, height: 20 };
  const image = { ...text, type: "rect", paints: [{ type: "color", color: "#ff6418" }] };
  for (const layer of [text, image, { ...text, parent: "row-1", hidden: true }]) {
    assert.equal(checkLayer(layer), true);
    assert.equal(viewer.checkLayer(layer), true);
  }
  for (const edit of [
    { width: 0 },
    { y: "4" },
    { id: "bad id" },
    { type: "unknown" },
    { css: "color: red" },
    { paints: [{ type: "color", color: "orange" }] }
  ]) {
    const layer = { ...text, ...edit };
    assert.equal(checkLayer(layer), false);
    assert.equal(viewer.checkLayer(layer), false);
  }
});
