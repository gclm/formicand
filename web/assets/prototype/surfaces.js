import { shaderInputs } from "../../../src/kit/prototype/surface.ts";
import { inCoveredPanel } from "../ui/native-motion.js";

function rgba(hex) {
  const value = hex.length === 4 ? [...hex.slice(1)].map((x) => x + x).join("") : hex.slice(1);
  return (value + "ff")
    .slice(0, 8)
    .match(/../g)
    .map((v) => parseInt(v, 16));
}

export function dimensions(w, h, limit) {
  const scale = Math.min(1, limit / Math.max(w, h));
  return [Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))];
}

const mix = (a, b, t) => a + (b - a) * t;
function curve(a, b, axis, t, outgoing, incoming) {
  const start = a.position[axis],
    end = b.position[axis];
  const handle = (end - start) / 3;
  const p = start + (a[outgoing]?.[axis] ?? handle),
    q = end + (b[incoming]?.[axis] ?? -handle);
  return (1 - t) ** 3 * start + 3 * (1 - t) ** 2 * t * p + 3 * (1 - t) * t * t * q + t ** 3 * end;
}

// Four shared cubic boundaries form a Coons patch. Rasterizing a subdivided
// patch into one buffer keeps curved cells seamless even with translucent ink.
function mesh({ points, colors, rows, columns }, w, h) {
  const canvas = document.createElement("canvas");
  const [width, height] = dimensions(w, h, 1024);
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(width, height);
  const grid = colors.map((hex, i) => {
    const p = points?.[i] ?? [(i % columns) / (columns - 1), Math.floor(i / columns) / (rows - 1)];
    return { ...(Array.isArray(p) ? { position: p } : p), rgba: rgba(hex) };
  });
  let budget = width * height * 24 + 300000;
  function triangle(a, b, c) {
    const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(det) < 1e-9) return;
    const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))),
      x1 = Math.min(width, Math.ceil(Math.max(a[0], b[0], c[0])));
    const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))),
      y1 = Math.min(height, Math.ceil(Math.max(a[1], b[1], c[1])));
    if (x0 >= x1 || y0 >= y1) return;
    budget -= (x1 - x0) * (y1 - y0);
    if (budget < 0) throw new Error("Mesh handles overlap too many cells.");
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const dx = x + 0.5 - c[0],
          dy = y + 0.5 - c[1];
        const s = ((b[1] - c[1]) * dx + (c[0] - b[0]) * dy) / det;
        const t = ((c[1] - a[1]) * dx + (a[0] - c[0]) * dy) / det;
        if (s < -1e-7 || t < -1e-7 || s + t > 1.0000001) continue;
        const k = 4 * (y * width + x);
        for (let j = 0; j < 4; j++) image.data[k + j] = s * a[j + 2] + t * b[j + 2] + (1 - s - t) * c[j + 2];
      }
  }
  const steps = Math.max(6, Math.ceil(36 / Math.max(rows - 1, columns - 1)));
  for (let y = 0; y < rows - 1; y++)
    for (let x = 0; x < columns - 1; x++) {
      const i = y * columns + x;
      const a = grid[i],
        b = grid[i + 1],
        c = grid[i + columns],
        d = grid[i + columns + 1];
      let last;
      for (let r = 0; r <= steps; r++) {
        const row = [],
          v = r / steps;
        for (let j = 0; j <= steps; j++) {
          const u = j / steps;
          function coord(k) {
            const ac = curve(a, c, k, v, "bottomHandle", "topHandle"),
              bd = curve(b, d, k, v, "bottomHandle", "topHandle");
            const ab = curve(a, b, k, u, "rightHandle", "leftHandle"),
              cd = curve(c, d, k, u, "rightHandle", "leftHandle");
            return (
              mix(ac, bd, u) +
              mix(ab, cd, v) -
              mix(mix(a.position[k], b.position[k], u), mix(c.position[k], d.position[k], u), v)
            );
          }
          const smooth = (t) => t * t * (3 - 2 * t);
          const tint = a.rgba.map((n, k) =>
            mix(mix(n, b.rgba[k], smooth(u)), mix(c.rgba[k], d.rgba[k], smooth(u)), smooth(v))
          );
          const p = [coord(0) * width, coord(1) * height, ...tint];
          if (last && j) {
            triangle(last[j - 1], last[j], p);
            triangle(last[j - 1], p, row[j - 1]);
          }
          row.push(p);
        }
        last = row;
      }
    }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

let gl;
const programLimit = 12;
const programs = new Map();

// Parse once per program. Only a complete comment immediately preceding a
// validated, non-system float or vec2 declaration can set a numeric default.
function shaderDefaults(fragment, inputs) {
  if (!fragment.includes("@default")) return;
  for (const comment of fragment.matchAll(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g)) {
    const hint = /^\/\*\s*@default\s+([^*]+)\*\/$/.exec(comment[0]);
    if (!hint) continue;
    const following = fragment.slice(comment.index + comment[0].length);
    const declaration =
      /^\s*uniform\s+(?:(?:lowp|mediump|highp)\s+)?(float|vec2)\s+([a-zA-Z_]\w{0,63})\s*;/.exec(following);
    if (!declaration) continue;
    const input = inputs.get(declaration[2]);
    if (!input || input.binding || input.kind !== declaration[1]) continue;
    const values = hint[1].trim().split(/\s+/);
    if (
      values.length !== (input.kind === "float" ? 1 : 2) ||
      !values.every((v) => /^-?\d+(?:\.\d+)?$/.test(v))
    )
      continue;
    const numbers = values.map((v) => Math.fround(Number(v)));
    if (numbers.every(Number.isFinite)) input.defaultValue = input.kind === "float" ? numbers[0] : numbers;
  }
}

function program(fragment) {
  const existing = programs.get(fragment);
  if (existing) return existing;
  const inputs = shaderInputs(fragment);
  shaderDefaults(fragment, inputs);
  const handle = gl.createProgram();
  function attach(kind, source) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error("Shader: " + message.slice(0, 300));
    }
    gl.attachShader(handle, shader);
    gl.deleteShader(shader);
  }
  try {
    attach(gl.VERTEX_SHADER, "attribute vec2 vertex;void main(){gl_Position=vec4(vertex,0.0,1.0);}");
    attach(gl.FRAGMENT_SHADER, "precision highp float;\n" + fragment);
    gl.bindAttribLocation(handle, 0, "vertex");
    gl.linkProgram(handle);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS))
      throw new Error("Shader: " + gl.getProgramInfoLog(handle).slice(0, 300));
  } catch (error) {
    gl.deleteProgram(handle);
    throw error;
  }
  for (const [name, input] of inputs) input.location = gl.getUniformLocation(handle, name);
  if (programs.size >= programLimit) {
    const oldest = programs.keys().next().value;
    gl.deleteProgram(programs.get(oldest).handle);
    programs.delete(oldest);
  }
  const result = { inputs, handle };
  programs.set(fragment, result);
  return result;
}

// Textures belong to a render, never to a cached program. A single program
// can draw several nodes with different photos, including in the same frame.
function releaseTextures(item) {
  const uploaded = item.uploaded;
  if (!uploaded) return;
  for (const handle of uploaded.handles) uploaded.context.deleteTexture(handle);
  item.uploaded = undefined;
}

function textureSize(source) {
  const width = source?.naturalWidth ?? source?.width;
  const height = source?.naturalHeight ?? source?.height;
  return width && height ? dimensions(width, height, 1024) : [0, 0];
}

function upload(source, key) {
  const [width, height] = textureSize(source);
  if (!width || !height) throw new Error("Missing shader texture " + key);
  // ImageBitmap ignores WebGL's unpack flags. Copy through a canvas so a
  // top-left image always maps to (0,1), also for cropped or resized inputs.
  if (
    (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap) ||
    width !== (source.naturalWidth ?? source.width) ||
    height !== (source.naturalHeight ?? source.height)
  ) {
    const scaled = document.createElement("canvas");
    scaled.width = width;
    scaled.height = height;
    scaled.getContext("2d").drawImage(source, 0, 0, width, height);
    source = scaled;
  }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  // WebGL 1 requires these parameters for non-power-of-two textures.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  if (gl.getError() !== gl.NO_ERROR) throw new Error("Cannot upload shader texture " + key);
}

function bindTexture(item, key, unit, location) {
  if (unit >= 4) throw new Error("Use up to four shader textures.");
  if (item.uploaded?.context !== gl) {
    releaseTextures(item);
    item.uploaded = { context: gl, handles: [] };
  }
  const { handles } = item.uploaded;
  gl.activeTexture(gl.TEXTURE0 + unit);
  if (handles[unit]) gl.bindTexture(gl.TEXTURE_2D, handles[unit]);
  else {
    const texture = gl.createTexture();
    if (!texture) throw new Error("Cannot create shader texture " + key);
    handles.push(texture);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    upload(item.textures?.[key], key);
  }
  gl.uniform1i(location, unit);
}

// All live layers and static captures share a single bounded rendering surface.
function shader({ fragment, uniforms }, w, h, item, time = 0, mouse = [0, 0]) {
  if (!gl || gl.isContextLost()) {
    gl = document.createElement("canvas").getContext("webgl", {
      alpha: true,
      antialias: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true
    });
    if (!gl) throw new Error("WebGL unavailable for shader paint.");
    programs.clear();
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }
  const { inputs, handle } = program(fragment);
  const [width, height] = dimensions(w, h, 1024);
  if (gl.canvas.width !== width) gl.canvas.width = width;
  if (gl.canvas.height !== height) gl.canvas.height = height;
  gl.viewport(0, 0, width, height);
  gl.useProgram(handle);
  const system = { resolution: [width, height], time, mouse: [mouse[0] * width, mouse[1] * height] };
  let unit = 0;
  for (const [key, { kind, binding, location, defaultValue }] of inputs) {
    if (kind === "sampler2D") {
      if (!item?.textures?.[key]) throw new Error("Missing shader texture " + key);
      if (location) bindTexture(item, key, unit++, location);
      continue;
    }
    if (!location) continue;
    const value = binding ? system[binding] : (uniforms?.[key] ?? defaultValue);
    if (kind === "float") gl.uniform1f(location, value ?? 0);
    else if (kind === "int" || kind === "bool") gl.uniform1i(location, Number(value ?? 0));
    else {
      const size = Number(kind.at(-1));
      const vector =
        typeof value === "string"
          ? rgba(value)
              .slice(0, size)
              .map((x) => x / 255)
          : value;
      gl["uniform" + size + "fv"](location, vector ?? Array(size).fill(0));
    }
  }
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (gl.isContextLost()) throw new Error("Shader context lost.");
  return gl.canvas;
}

function shaderValues(fragment) {
  return [...(programs.get(fragment)?.inputs ?? shaderInputs(fragment)).values()];
}

export function sampled(paint) {
  return (
    paint.type === "shader" &&
    paint.fragment.includes("sampler2D") &&
    shaderValues(paint.fragment).some((v) => v.kind === "sampler2D")
  );
}

const stills = new Map();
let cachedBytes = 0;
export function surfaceImage(paint, w, h, textures) {
  // Object and background pixels change independently of the paint. Never
  // reuse a URL keyed only by paint, or obscure the original on a failed draw.
  // An explicit empty input map requests the same failure handling for effects.
  if ((paint.type === "shader" && textures !== undefined) || sampled(paint)) {
    const item = { textures };
    try {
      return shader(paint, w, h, item).toDataURL();
    } finally {
      releaseTextures(item);
    }
  }
  const key = JSON.stringify([paint, w, h]);
  const prior = stills.get(key);
  if (prior) return prior;
  let url;
  if (paint.type === "mesh_gradient") url = mesh(paint, w, h).toDataURL();
  else {
    try {
      url = shader(paint, w, h).toDataURL();
    } catch (error) {
      // No cached frame yet. A missing GPU must not blank the rest of a board.
      console.warn("Shader preview unavailable", error.message);
      const fallback = document.createElement("canvas");
      fallback.width = fallback.height = 1;
      return fallback.toDataURL();
    }
  }
  stills.set(key, url);
  cachedBytes += url.length;
  while (stills.size > 32 || cachedBytes > 10 * 1024 * 1024) {
    const oldest = stills.keys().next().value;
    cachedBytes -= stills.get(oldest).length;
    stills.delete(oldest);
  }
  return url;
}

// Only the interactive viewer supplies this registry. A detached thumbnail,
// print view or exported image always uses the static, deterministic first frame.
export function liveSurfaces(world, signal) {
  let player;
  return {
    add(...args) {
      if (signal.aborted) return false;
      player ??= createPlayer(world, signal);
      return player.add(...args);
    },
    setTextures(...args) {
      return player?.setTextures(...args) ?? false;
    },
    remove(el) {
      player?.remove(el);
    }
  };
}

function createPlayer(world, signal) {
  const watched = new Map();
  const targets = new WeakMap();
  const visible = new Set();
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const epoch = performance.now();
  let previous = 0,
    frame;
  let pointer;
  // Stacked boards keep their intersection while covered. Keep drawing
  // through the outgoing fade and resume on the original time line.
  const panel = world.closest("#design-pane");
  let covered = inCoveredPanel(world);
  const visibility = new MutationObserver(() => {
    covered = inCoveredPanel(world);
    visibilityChanged();
  });
  if (panel) visibility.observe(panel, { attributeFilter: ["data-covered-panel", "data-leaving-panel"] });
  function visibilityChanged() {
    if (covered || document.hidden)
      for (const el of visible) for (const item of watched.get(el) ?? []) releaseTextures(item);
    schedule();
  }
  function showStill(item) {
    releaseTextures(item);
    const { canvas } = item;
    if (!canvas.width) return;
    const path = canvas.parentElement?.previousElementSibling;
    if (path?.hasAttribute("data-still")) path.style.display = "";
    canvas.style.visibility = "hidden";
    canvas.width = canvas.height = 0;
  }
  function schedule() {
    if (!visible.size || covered || reduce.matches || document.hidden || signal.aborted) {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    } else if (frame === undefined) frame = requestAnimationFrame(tick);
  }
  function tick(now) {
    frame = undefined;
    if (now - previous < 32) {
      schedule();
      return;
    }
    previous = now;
    let looping = false;
    // Keep the working set inside the program cache, including scenes with
    // many layers using different uniforms on the same shader.
    const active = new Set();
    let pixels = 4 * 1024 * 1024,
      texturePixels = 8 * 1024 * 1024,
      slots = 32;
    for (const el of visible) {
      const items = watched.get(el);
      if (!el.isConnected || !items) {
        remove(el);
        continue;
      }
      let mouse;
      for (const item of items) {
        const { paint, w, h, canvas, animated, interactive } = item;
        const [width, height] = dimensions(w, h, 1024);
        if (
          item.failed ||
          (item.sampled && !item.textures) ||
          item.texturePixels > texturePixels ||
          !slots ||
          width * height > pixels ||
          (active.size >= programLimit && !active.has(paint.fragment))
        ) {
          showStill(item);
          continue;
        }
        active.add(paint.fragment);
        texturePixels -= item.texturePixels;
        pixels -= width * height;
        slots--;
        if (interactive && pointer && !mouse) {
          const rect = el.getBoundingClientRect();
          mouse =
            rect.width && rect.height
              ? [(pointer.x - rect.left) / rect.width, (rect.bottom - pointer.y) / rect.height]
              : [0, 0];
        }
        try {
          const bitmap = shader(paint, w, h, item, (now - epoch) / 1000, mouse);
          if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
          if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
          const ctx = canvas.getContext("2d");
          ctx.globalCompositeOperation = "copy";
          ctx.drawImage(bitmap, 0, 0);
          const still = canvas.parentElement?.previousElementSibling;
          if (still?.hasAttribute("data-still") && still.style.display !== "none")
            still.style.display = "none";
          canvas.style.visibility = "";
          looping ||= animated;
        } catch (error) {
          console.warn("Live shader paused", error.message);
          item.failed = true;
          showStill(item);
        }
      }
    }
    if (looping) schedule();
  }
  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && watched.has(target)) visible.add(target);
      else {
        visible.delete(target);
        for (const item of watched.get(target) ?? []) showStill(item);
      }
    }
    schedule();
  });
  function remove(el) {
    for (const item of watched.get(el) ?? []) {
      showStill(item);
      targets.delete(item.canvas);
    }
    if (!watched.delete(el)) return;
    observer.unobserve(el);
    visible.delete(el);
  }
  // The owner resolves image capture asynchronously. Rebinding the same
  // canvas is a real update too: its bytes may have changed in place.
  function setTextures(canvas, textures, w, h) {
    const item = targets.get(canvas);
    if (!item || !item.sampled || signal.aborted) return false;
    releaseTextures(item);
    item.failed = false;
    if (w && h) Object.assign(item, { w, h });
    item.textures = textures;
    item.texturePixels = 0;
    if (!textures) showStill(item);
    else
      for (const source of Object.values(textures)) {
        const [width, height] = textureSize(source);
        item.texturePixels += width * height;
      }
    schedule();
    return true;
  }
  function add(el, paint, w, h, canvas, textures) {
    const values = shaderValues(paint.fragment);
    const animated = values.some((v) => v.binding === "time");
    const interactive = values.some((v) => v.binding === "mouse");
    if (!animated && !interactive) return false;
    canvas.width = canvas.height = 0;
    const items = watched.get(el) ?? [];
    const sampled = values.some((v) => v.kind === "sampler2D");
    const item = { paint, w, h, canvas, animated, interactive, sampled, texturePixels: 0 };
    items.push(item);
    if (sampled) {
      targets.set(canvas, item);
      if (textures) setTextures(canvas, textures);
    }
    watched.set(el, items);
    observer.observe(el);
    return true;
  }
  window.addEventListener(
    "pointermove",
    (event) => {
      if (visible.size) {
        pointer = event;
        schedule();
      }
    },
    { signal, passive: true }
  );
  reduce.addEventListener(
    "change",
    () => {
      if (reduce.matches) for (const el of visible) for (const item of watched.get(el) ?? []) showStill(item);
      schedule();
    },
    { signal }
  );
  document.addEventListener("visibilitychange", visibilityChanged, { signal });
  signal.addEventListener(
    "abort",
    () => {
      observer.disconnect();
      visibility.disconnect();
      for (const el of watched.keys()) remove(el);
      visible.clear();
      cancelAnimationFrame(frame);
    },
    { once: true }
  );
  return { add, remove, setTextures };
}
