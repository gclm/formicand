import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import { browserTestOptions } from "./browser-fixture.mjs";
import { shaderLibrary } from "../dist/src/workspace/design-shader-library.js";
import { checkSurface, shaderInputs } from "../dist/src/kit/prototype/surface.js";

const sampled = new Set(
  [
    "duotone",
    "halftone",
    "dither",
    "film-leak-image",
    "fluted-glass",
    "liquid-glass",
    "soft-cap-glass",
    "ribbed-glass",
    "frost",
    "glass-lens",
    "film-leak",
    "crt",
    "ripple",
    "streak-leak",
    "grain",
    "scanlines",
    "graphite-sketch",
    "brush-impasto",
    "submerged-type"
  ].map((name) => "shaders/" + name + ".glsl")
);
const materials = Object.entries(shaderLibrary).map(([url, fragment]) => ({
  type: "shader",
  url,
  fragment,
  uniforms: sampled.has(url) ? { u_image: "formicand:object" } : {}
}));

test("built-in materials use only the supported WebGL inputs and pass the saved-paint validator", () => {
  assert.equal(materials.length, 51);
  assert.equal(materials.filter((paint) => sampled.has(paint.url)).length, 19);
  for (const paint of materials) {
    assert.match(paint.url, /^shaders\/[a-z0-9-]+\.glsl$/);
    assert.ok(paint.fragment.length <= 8192, paint.url);
    const inputs = shaderInputs(paint.fragment);
    assert.equal(inputs.get("u_resolution")?.binding, "resolution", paint.url);
    assert.equal(inputs.get("u_image")?.kind, sampled.has(paint.url) ? "sampler2D" : undefined, paint.url);
    checkSurface({ paints: [{ ...paint, uniforms: { ...paint.uniforms, tint: "#eac986", scale: 1.25 } }] });
    if (sampled.has(paint.url))
      checkSurface({ effects: [{ ...paint, uniforms: { u_image: "formicand:background" } }] });
  }
  assert.throws(
    () => checkSurface({ paints: [{ ...materials[0], uniforms: { u_resolution: [1, 1] } }] }),
    /uniform/
  );
});

function decode(data, url) {
  const bitmap = PNG.sync.read(Buffer.from(data.split(",")[1], "base64"));
  // A failed compilation may return a single transparent fallback pixel.
  assert.deepEqual([bitmap.width, bitmap.height], [96, 72], url);
  const colors = new Set();
  for (let offset = 0; offset < bitmap.data.length; offset += 4) {
    if (bitmap.data[offset + 3] > 16) colors.add(bitmap.data.readUInt32BE(offset));
  }
  assert.ok(colors.size > 1, url + " should have visible variation without custom uniforms");
  return bitmap;
}

function brightness({ data, width }, y) {
  let total = 0;
  for (let row = y; row < y + 16; row++) {
    for (let x = 16; x < width - 16; x++) {
      const i = (row * width + x) * 4;
      total += (data[i] + data[i + 1] + data[i + 2]) / 3;
    }
  }
  return total / (16 * (width - 32));
}

test(
  "all 51 shaders draw distinct images and all 19 filters track changes in the input texture",
  browserTestOptions,
  async (t) => {
    const bundle = await build({
      entryPoints: ["web/assets/prototype/surfaces.js"],
      bundle: true,
      write: false,
      format: "iife",
      globalName: "surfaces"
    });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ offline: true });
    const failures = [];
    page.on("console", (message) => {
      if (message.text().includes("Shader preview unavailable")) failures.push(message.text());
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const duotone = {
      ...materials.find((paint) => paint.url === "shaders/duotone.glsl"),
      uniforms: { u_image: "formicand:background", u_dark: "#0000ff", u_light: "#00ff00", u_contrast: 2 }
    };
    checkSurface({ paints: [duotone] });
    const { images, recolored, clean, grainReset, corner } = await page.evaluate(
      ({ paints, custom }) => {
        function source(top, bottom) {
          const canvas = document.createElement("canvas");
          canvas.width = 96;
          canvas.height = 72;
          const context = canvas.getContext("2d");
          context.fillStyle = top;
          context.fillRect(2, 2, 92, 34);
          context.fillStyle = bottom;
          context.fillRect(2, 36, 92, 34);
          return { u_image: canvas };
        }
        const normal = source("#fff1bf", "#14213d");
        const inverted = source("#14213d", "#fff1bf");
        const images = paints.map((paint) => {
          const draw = (textures) => globalThis.surfaces.surfaceImage(paint, 96, 72, textures);
          // Reuse the paint to expose stale caches keyed only by fragment and uniforms.
          return paint.uniforms.u_image ? [draw(normal), draw(inverted)] : [draw()];
        });
        const draw = (name, values) => {
          const paint = paints.find((p) => p.url === "shaders/" + name + ".glsl");
          return globalThis.surfaces.surfaceImage(
            { ...paint, uniforms: { ...paint.uniforms, ...values } },
            96,
            72,
            normal
          );
        };
        return {
          images,
          recolored: globalThis.surfaces.surfaceImage(custom, 96, 72, normal),
          clean: draw("grain", { u_amount: 0 }),
          grainReset: draw("grain", {}),
          corner: draw("streak-leak", { u_position: [0, 0] })
        };
      },
      { paints: materials, custom: duotone }
    );
    assert.deepEqual(failures, []);
    const seen = new Map();
    for (const [i, [data, changed]] of images.entries()) {
      const { url } = materials[i];
      const bitmap = decode(data, url);
      if (sampled.has(url)) {
        const inverted = decode(changed, url);
        assert.equal(bitmap.data[3], 0, url + " should preserve transparent edges");
        assert.ok(brightness(bitmap, 10) - brightness(inverted, 10) > 30, url + " should darken at the top");
        assert.ok(
          brightness(inverted, 46) - brightness(bitmap, 46) > 30,
          url + " should brighten at the bottom"
        );
      }
      assert.ok(!seen.has(data), url + " duplicates " + seen.get(data));
      seen.set(data, url);
    }
    const custom = decode(recolored, duotone.url);
    const center = (row) => custom.data.readUInt32BE((row * custom.width + custom.width / 2) * 4);
    assert.equal(center(18), 0x00ff00ff);
    assert.equal(center(54), 0x0000ffff);
    const plain = decode(clean, "grain at zero");
    assert.equal(plain.data.readUInt32BE((plain.width * 18 + 48) * 4), 0xfff1bfff);
    assert.ok(clean !== grainReset, "zero must disable grain");
    assert.equal(seen.get(grainReset), "shaders/grain.glsl", "omitting the value must restore the preset");
    const flare = decode(corner, "streak-leak at origin");
    assert.ok(flare.data[(68 * flare.width + 3) * 4] > 140, "the flare should reach the lower-left corner");
    const invalidDefaults = await page.evaluate(() => {
      const fragment = `
        /* @default 1 2 */ uniform float wrongCount;
        /* @default 1 */ uniform vec2 missingComponent;
        /* @default 0x1 */ uniform float hexValue;
        /* @default 9999999999999999999999999999999999999999999 */ uniform float overflow;
        // /* @default 1 */
        uniform float commented;
        void main() {
          gl_FragColor = vec4(wrongCount + missingComponent.x, hexValue + commented, overflow, 1.0);
        }`;
      return globalThis.surfaces.surfaceImage({ type: "shader", fragment }, 1, 1);
    });
    const pixel = PNG.sync.read(Buffer.from(invalidDefaults.split(",")[1], "base64"));
    assert.deepEqual([...pixel.data], [0, 0, 0, 255]);
    const tint = await page.evaluate(
      (paint) =>
        globalThis.surfaces.surfaceImage({ ...paint, uniforms: { tint: "#ff0000", scale: 0.75 } }, 96, 72),
      materials.find((paint) => paint.url === "shaders/paper.glsl")
    );
    const { data } = PNG.sync.read(Buffer.from(tint.split(",")[1], "base64"));
    assert.ok(data[0] > 128);
    assert.deepEqual([...data.subarray(1, 4)], [0, 0, 255]);
  }
);
