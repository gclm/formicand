import { backgroundSampler, objectSampler, shaderInputs } from "../../../src/kit/prototype/surface.ts";
import { pendingIcons } from "./icons.js";
import { captureSurface, decodeTexture, scaledTexture } from "./surface-capture.js";
import { dimensions, surfaceImage } from "./surfaces.js";

const registrations = new WeakMap();
export function registerPaint(el, job) {
  el.dataset.sampler = "";
  const list = registrations.get(el) ?? [];
  list.push(job);
  registrations.set(el, list);
}

function replacesSource(paint) {
  return (paint.opacity ?? 1) === 1 && (!paint.blendMode || paint.blendMode === "normal");
}

export function registerEffects(el, spec, live, blend, iconFill) {
  const effects = (spec.effects ?? []).filter((fx) => fx.enabled !== false && fx.type === "shader");
  if (iconFill) effects.unshift(iconFill);
  if (!effects.length) return;
  const output = new Image();
  output.dataset.shaderOutput = "";
  output.alt = "";
  output.draggable = false;
  const paint = effects.at(-1);
  const canvas = document.createElement("canvas");
  let overlay;
  if (
    live &&
    paint !== iconFill &&
    replacesSource(paint) &&
    live.add(el, paint, spec.width, spec.height, canvas)
  ) {
    output.dataset.still = "";
    overlay = document.createElement("div");
    overlay.dataset.live = "";
    overlay.dataset.shaderOutput = "";
    canvas.style.cssText = "display:block;width:100%;height:100%";
    overlay.append(canvas);
  }
  registerPaint(el, { effects, output, overlay, canvas, blend, iconFill });
}

// Resolve only validated media keys. A shader never fetches its own URL.
async function textures(paint, load) {
  const result = Object.create(null);
  for (const [key, input] of shaderInputs(paint.fragment))
    if (input.kind === "sampler2D") result[key] = await load(paint.uniforms[key]);
  return result;
}

async function processLayer(el, jobs, source, after) {
  const reflow = source.reflow && el.isConnected;
  const w = (reflow && el.offsetWidth) || parseFloat(el.style.width);
  const h = (reflow && el.offsetHeight) || parseFloat(el.style.height);
  if (!w || !h) return;
  let backdrop;
  for (const job of jobs) {
    if (!source.current()) return;
    if (Boolean(job.effects) !== after) continue;
    try {
      let object;
      const load = (key) => {
        if (key === backgroundSampler) return (backdrop ??= source.capture(el, w, h, true));
        if (key === objectSampler)
          return (object ??= source.capture(el, w, h, false, after ? undefined : job));
        return source.media(key);
      };
      if (!after) {
        job.prepare?.();
        const inputs = await textures(job.paint, load);
        if (!source.current()) return;
        const data = source.draw(job.paint, w, h, inputs);
        job.apply(data);
        if (job.canvas) source.live?.setTextures(job.canvas, inputs, w, h);
        continue;
      }
      // Later effects consume the preceding result, never a copy of the
      // previous revision. Keep the original DOM active for hit testing.
      let data, inputs;
      for (const paint of job.effects) {
        inputs = await textures(paint, load);
        if (!source.current()) return;
        data = source.draw(paint, w, h, inputs);
        if (paint === job.iconFill || !replacesSource(paint)) {
          const base = await load(objectSampler);
          const layer = await decodeTexture(data);
          const mixed = document.createElement("canvas");
          mixed.width = layer.naturalWidth;
          mixed.height = layer.naturalHeight;
          const ctx = mixed.getContext("2d");
          ctx.drawImage(base, 0, 0, mixed.width, mixed.height);
          ctx.globalAlpha = paint.opacity ?? 1;
          // Icon fills use the rendered glyph as their alpha mask.
          if (paint === job.iconFill) ctx.globalCompositeOperation = "source-in";
          else if (paint.blendMode && paint.blendMode !== "normal")
            ctx.globalCompositeOperation = job.blend(paint.blendMode);
          ctx.drawImage(layer, 0, 0);
          data = mixed.toDataURL();
        }
        if (paint !== job.effects.at(-1)) object = await decodeTexture(data);
      }
      if (!source.current()) return;
      job.output.src = data;
      await job.output.decode();
      if (!source.current()) return;
      for (const child of el.children) {
        if (!child.hasAttribute("data-shader-output")) child.toggleAttribute("data-shader-source", true);
      }
      el.append(job.output);
      if (job.overlay) {
        el.append(job.overlay);
        source.live.setTextures(job.canvas, inputs, w, h);
      }
      el.dataset.sampledEffect = "";
    } catch (error) {
      if (!source.current()) return;
      if (job.canvas) source.live?.setTextures(job.canvas, undefined);
      job.clear?.();
      if (job.effects) {
        job.output.remove();
        job.overlay?.remove();
        delete el.dataset.sampledEffect;
      }
      source.failure ??= error;
    }
  }
}

// Resolve fills before descendants and post-process after them. A new save
// supersedes any outstanding decode on the same board, including a removed
// or remounted one. A pan or zoom does not invalidate local pixels.
export function surfaceInputs(scene, live, signal) {
  const pending = new Map();
  const passes = new WeakMap();
  function cancel(root) {
    passes.delete(root);
    pending.delete(root);
    delete root.dataset.sampling;
  }
  function schedule(root, includeHidden = false) {
    if (!root || signal.aborted) return;
    if (!root.hasAttribute("data-sampler") && !root.querySelector("[data-sampler]")) {
      if (pending.has(root)) cancel(root);
      return;
    }
    const pass = {};
    passes.set(root, pass);
    root.dataset.sampling = "";
    const current = () => passes.get(root) === pass && !signal.aborted;
    const originals = new Map();
    function original(url) {
      if (!originals.has(url)) {
        if (originals.size >= 8) originals.delete(originals.keys().next().value);
        // Upload a decoded original directly. Retain a smaller copy only
        // when the document image exceeds the texture edge limit.
        originals.set(
          url,
          decodeTexture(url).then((image) =>
            Math.max(image.naturalWidth, image.naturalHeight) > 1024 ? scaledTexture(image) : image
          )
        );
      }
      return originals.get(url);
    }
    // Per-board work is separate from the continuous animation allowance.
    // Count output pixels and expanded capture data before allocating them.
    let pixels = 32 * 1024 * 1024;
    let remaining = 128 * 1024 * 1024;
    function reserve(size) {
      remaining -= size;
      if (remaining < 0) throw new Error("Shader inputs exceed the board capture budget.");
    }
    const source = {
      current,
      live,
      reflow: root.hasAttribute("data-reflow"),
      draw(paint, w, h, inputs) {
        const [width, height] = dimensions(w, h, 1024);
        pixels -= width * height;
        if (pixels < 0) throw new Error("Shader output exceeds the board pixel budget.");
        const data = surfaceImage(paint, w, h, inputs);
        reserve(data.length);
        return data;
      },
      media: (key) => original(scene.doc.media?.[key]),
      capture: (el, w, h, background, underpaint) =>
        captureSurface(root, el, w, h, background, underpaint, scene.doc.fonts, original, reserve)
    };
    async function render(el) {
      if (!current() || (el.hidden && !includeHidden)) return;
      const jobs = registrations.get(el);
      if (jobs) await processLayer(el, jobs, source, false);
      for (const child of el.children) {
        if (!current()) return;
        if (child.classList.contains("prototype-layer") && !child.hasAttribute("data-design-effect"))
          await render(child);
      }
      if (current() && jobs) await processLayer(el, jobs, source, true);
    }
    const task = Promise.resolve()
      .then(async () => {
        if (!current()) return;
        await Promise.all([document.fonts.ready, pendingIcons(root)]);
        await render(root);
        if (source.failure) throw source.failure;
      })
      .catch((error) => {
        if (current()) {
          console.warn("Shader input unavailable", error.message);
          return error;
        }
      })
      .finally(() => {
        if (passes.get(root) === pass) {
          pending.delete(root);
          delete root.dataset.sampling;
        }
      });
    pending.set(root, task);
  }
  return {
    schedule,
    cancel,
    async ready() {
      while (pending.size) {
        const errors = await Promise.all(pending.values());
        for (const error of errors) if (error) throw error;
      }
    }
  };
}
