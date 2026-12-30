import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import { browserTestOptions } from "./browser-fixture.mjs";

async function renderer(t) {
  const bundle = await build({
    entryPoints: ["web/assets/prototype/surfaces.js"],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "surfaces"
  });
  const host = await chromium.launch();
  t.after(() => host.close());
  const page = await host.newPage({ offline: true, reducedMotion: "no-preference" });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => {
    const proto = WebGLRenderingContext.prototype;
    const stats = (globalThis.stats = {});
    for (const name of ["drawArrays", "createTexture", "deleteTexture", "texImage2D"]) {
      stats[name] = 0;
      const fn = proto[name];
      proto[name] = function (...args) {
        stats[name]++;
        globalThis.gl = this;
        return fn.apply(this, args);
      };
    }
    globalThis.paint = {
      type: "shader",
      uniforms: { photo: "formicand:object" },
      fragment:
        "uniform vec2 u_resolution; uniform sampler2D photo; void main(){gl_FragColor=texture2D(photo,gl_FragCoord.xy/u_resolution);}"
    };
    const source = (globalThis.source = document.createElement("canvas"));
    source.width = 3;
    source.height = 5;
    const ctx = source.getContext("2d");
    ctx.fillStyle = "#ff000080";
    ctx.fillRect(0, 0, 3, 2);
    ctx.fillStyle = "#0000ff";
    ctx.fillRect(0, 2, 3, 3);
  });
  return page;
}

test(
  "texture sources preserve orientation, straight alpha and fresh pixels on non-power-of-two images",
  browserTestOptions,
  async (t) => {
    const page = await renderer(t);
    const data = await page.evaluate(async () => {
      const { source, paint, surfaces, stats } = globalThis;
      const render = (photo) => surfaces.surfaceImage(paint, 3, 5, { photo });
      const image = new Image();
      image.src = source.toDataURL();
      await image.decode();
      const bitmap = await createImageBitmap(source);
      const urls = [source, image, bitmap].map(render);
      bitmap.close();
      const ctx = source.getContext("2d");
      ctx.fillStyle = "#00ff00";
      ctx.fillRect(0, 0, 3, 5);
      const fresh = render(source);
      const four = {
        type: "shader",
        uniforms: {
          a: "formicand:object",
          b: "formicand:background",
          c: "formicand:object",
          d: "formicand:object"
        },
        fragment:
          "uniform sampler2D a; uniform sampler2D b; uniform sampler2D c; uniform sampler2D d; uniform vec2 u_resolution; void main(){vec2 p=gl_FragCoord.xy/u_resolution;gl_FragColor=vec4(texture2D(a,p).r,texture2D(b,p).g,texture2D(c,1.0-p).b,texture2D(d,p).a);}"
      };
      const combo = surfaces.surfaceImage(four, 3, 5, { a: image, b: source, c: image, d: image });
      let failure;
      try {
        surfaces.surfaceImage(four, 3, 5, { a: image, b: source, c: image });
      } catch (e) {
        failure = e.message;
      }
      return { urls, fresh, combo, failure, stats };
    });
    const pixel = (url, y) => [
      ...PNG.sync.read(Buffer.from(url.split(",")[1], "base64")).data.subarray(y * 12, y * 12 + 4)
    ];
    for (const url of data.urls) {
      assert.deepEqual(pixel(url, 0), [255, 0, 0, 128]);
      assert.deepEqual(pixel(url, 4), [0, 0, 255, 255]);
    }
    assert.deepEqual(pixel(data.fresh, 0), [0, 255, 0, 255]);
    assert.deepEqual(pixel(data.combo, 0), [255, 255, 255, 128]);
    assert.match(data.failure, /Missing shader texture d/);
    assert.ok(data.stats.texImage2D >= 8);
    assert.equal(data.stats.createTexture, data.stats.deleteTexture);
  }
);

test(
  "live textures upload once, refresh on invalidation, and release on pause and disposal",
  browserTestOptions,
  async (t) => {
    const page = await renderer(t);
    await page.setContent(
      '<div id="layer" style="height:20px"><div data-still></div><div data-live><canvas></canvas></div></div>'
    );
    await page.evaluate(() => {
      const { source, paint, surfaces } = globalThis;
      const controller = (globalThis.controller = new AbortController());
      const live = (globalThis.live = surfaces.liveSurfaces(document.body, controller.signal));
      const canvas = (globalThis.output = document.querySelector("canvas"));
      const animated = {
        ...paint,
        fragment:
          "uniform float u_time;" +
          paint.fragment.replace("gl_FragCoord.xy", "gl_FragCoord.xy+vec2(0.0,0.001*sin(u_time))")
      };
      live.add(document.querySelector("#layer"), animated, 3, 5, canvas);
      live.setTextures(canvas, { photo: source });
    });
    const wait = async (fn) => page.waitForFunction(fn, null, { timeout: 5000 });
    await wait(() => globalThis.stats.drawArrays >= 3);
    assert.equal(await page.evaluate(() => globalThis.stats.texImage2D), 1);
    await page.evaluate(() => {
      const { source, live, output } = globalThis;
      const ctx = source.getContext("2d");
      ctx.fillStyle = "#00ff00";
      ctx.fillRect(0, 0, 3, 5);
      live.setTextures(output, { photo: source });
    });
    await wait(() => globalThis.output.getContext("2d").getImageData(0, 0, 1, 1).data[1] === 255);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await wait(() => globalThis.stats.deleteTexture === 2 && globalThis.output.width === 0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await wait(() => globalThis.stats.texImage2D >= 3);
    await page.evaluate(() => globalThis.gl.getExtension("WEBGL_lose_context").loseContext());
    await wait(() => globalThis.stats.texImage2D === 4 && !globalThis.gl.isContextLost());
    assert.equal(
      await page.evaluate(() => globalThis.output.getContext("2d").getImageData(0, 0, 1, 1).data[1]),
      255
    );
    const state = await page.evaluate(() => {
      const { controller, stats, output } = globalThis;
      controller.abort();
      return { stats, width: output.width, display: document.querySelector("[data-still]").style.display };
    });
    assert.equal(state.width, 0);
    assert.equal(state.display, "");
    assert.equal(state.stats.createTexture, state.stats.deleteTexture);
  }
);

test(
  "a missing GPU reports texture failures and preserves procedural preview fallback",
  browserTestOptions,
  async (t) => {
    const page = await renderer(t);
    const state = await page.evaluate(() => {
      const { surfaces, paint, source } = globalThis;
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
        return kind === "webgl" ? null : getContext.call(this, kind, ...rest);
      };
      let failure;
      try {
        surfaces.surfaceImage(paint, 3, 5, { photo: source });
      } catch (e) {
        failure = e.message;
      }
      const procedural = {
        type: "shader",
        fragment: "// uniform sampler2D photo;\nvoid main(){gl_FragColor=vec4(1.0);}"
      };
      let effectFailure;
      try {
        surfaces.surfaceImage(procedural, 3, 5, {});
      } catch (e) {
        effectFailure = e.message;
      }
      return { failure, effectFailure, preview: surfaces.surfaceImage(procedural, 3, 5) };
    });
    assert.match(state.failure, /WebGL unavailable/);
    assert.match(state.effectFailure, /WebGL unavailable/);
    assert.deepEqual(
      [...PNG.sync.read(Buffer.from(state.preview.split(",")[1], "base64")).data],
      [0, 0, 0, 0]
    );
  }
);
