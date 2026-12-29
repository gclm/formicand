import { PNG } from "pngjs";
import { imageSize } from "image-size";
import { convertToPng } from "../kit/attachments/image.js";
import { localImage } from "./design-media.js";
import { object, type Props, type Source } from "./design-document.js";
import type { Task } from "./prototype.js";

type Swatch = { rgba: number[]; count: number };

// Weighted median cut keeps a small accent even when a logo has a large flat field.
function palette(bins: Swatch[], limit: number) {
  const groups = [bins];
  while (groups.length < limit) {
    let best = 0,
      index = -1,
      axis = 0;
    for (const [i, items] of groups.entries()) {
      if (items.length < 2) continue;
      for (let c = 0; c < 4; c++) {
        let lo = 255,
          hi = 0,
          total = 0;
        for (const { rgba, count } of items) {
          lo = Math.min(lo, rgba[c]);
          hi = Math.max(hi, rgba[c]);
          total += count;
        }
        const score = (hi - lo) * Math.sqrt(total);
        if (score > best) {
          best = score;
          axis = c;
          index = i;
        }
      }
    }
    if (index < 0) break;
    const group = groups[index].sort((a, b) => a.rgba[axis] - b.rgba[axis]);
    let half = group.reduce((sum, s) => sum + s.count, 0) / 2,
      i = 0;
    while (i < group.length - 1 && half > 0) half -= group[i++].count;
    groups.push(group.splice(i));
  }
  return groups.map((items) => {
    const count = items.reduce((sum, s) => sum + s.count, 0);
    return [0, 1, 2, 3].map((c) => Math.round(items.reduce((s, b) => s + b.count * b.rgba[c], 0) / count));
  });
}

// Cancel shared edges. Closed boundary walks retain holes and disconnected islands.
function outline(pixels: Int16Array, w: number, h: number, color: number) {
  const stride = w + 1;
  const edges = new Map<number, number[]>();
  function edge(a: number, b: number) {
    const out = edges.get(a) ?? [];
    out.push(b);
    edges.set(a, out);
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        p = y * stride + x;
      if (pixels[i] !== color) continue;
      if (!y || pixels[i - w] !== color) edge(p, p + 1);
      if (x === w - 1 || pixels[i + 1] !== color) edge(p + 1, p + 1 + stride);
      if (y === h - 1 || pixels[i + w] !== color) edge(p + stride + 1, p + stride);
      if (!x || pixels[i - 1] !== color) edge(p + stride, p);
    }
  let path = "";
  const point = (p: number) => String(p % stride) + " " + Math.floor(p / stride);
  for (const [start, targets] of edges) {
    while (targets.length) {
      let at = start,
        step = 0,
        ring = "M" + point(start);
      do {
        const next = edges.get(at)?.pop();
        if (next === undefined) throw new Error("Incomplete trace.");
        if (step && next - at !== step) ring += "L" + point(at);
        step = next - at;
        at = next;
      } while (at !== start);
      if (ring.length > 47000) throw new Error("Contour too complex. Reduce detail.");
      // Keep all loops in the same compound path for the even-odd fill rule.
      path += ring + "Z";
      if (path.length > 48000) throw new Error("Trace exceeds path budget. Reduce detail or palette size.");
    }
  }
  return path ? [path] : [];
}

export async function traceImage(task: Task, source: Source, target: Props, url: string, options: Props) {
  const { colors = 6, detail = 160 } = options;
  if (
    typeof colors !== "number" ||
    !Number.isInteger(colors) ||
    colors < 1 ||
    colors > 16 ||
    typeof detail !== "number" ||
    !Number.isInteger(detail) ||
    detail < 8 ||
    detail > 512 ||
    Object.keys(options).some((k) => k !== "colors" && k !== "detail")
  )
    throw new Error("Use 1–16 colors and 8–512 pixels of detail.");
  const media = Object.hasOwn(source.media ?? {}, url) ? source.media?.[url] : undefined;
  if (media && !media.startsWith("data:image/")) throw new Error("Choose an embedded or local image.");
  const bytes = media
    ? Buffer.from(media.slice(media.indexOf(",") + 1), "base64")
    : await localImage(task, url);
  const info = imageSize(bytes);
  if (!info.type || !["png", "jpg", "webp", "avif"].includes(info.type))
    throw new Error("Trace PNG, JPEG, WebP or AVIF artwork.");
  const png = PNG.sync.read(await convertToPng(bytes, "image/" + (info.type === "jpg" ? "jpeg" : info.type)));
  const scale = Math.min(1, detail / Math.max(png.width, png.height));
  const w = Math.max(1, Math.round(png.width * scale)),
    h = Math.max(1, Math.round(png.height * scale));
  const bins = new Map<number, Swatch>();
  const points: Swatch[] = [];
  const pixels = new Int16Array(w * h).fill(-1);
  for (let i = 0; i < w * h; i++) {
    const x = Math.floor((((i % w) + 0.5) * png.width) / w),
      y = Math.floor(((Math.floor(i / w) + 0.5) * png.height) / h);
    const at = 4 * (y * png.width + x);
    const [r, g, b, a] = png.data.subarray(at, at + 4);
    if (a < 16) continue;
    const key = (r >> 3) * 32768 + (g >> 3) * 1024 + (b >> 3) * 32 + (a >> 3);
    const swatch = bins.get(key) ?? { rgba: [r, g, b, a], count: 0 };
    swatch.count++;
    bins.set(key, swatch);
    points[i] = swatch;
  }
  if (!bins.size) throw new Error("No visible pixels to trace.");
  const inks = palette([...bins.values()], colors);
  const nearest = new Map<Swatch, number>();
  for (const bin of bins.values()) {
    let best = Infinity;
    for (const [i, ink] of inks.entries()) {
      const d = ink.reduce((n, c, j) => n + (c - bin.rgba[j]) ** 2, 0);
      if (d < best) {
        best = d;
        nearest.set(bin, i);
      }
    }
  }
  points.forEach((p, i) => {
    pixels[i] = nearest.get(p)!;
  });
  if (typeof target.width !== "number" || typeof target.height !== "number" || target.layout !== "none")
    throw new Error("Use a fixed-size layout:'none' frame for vector tracing.");
  return inks.flatMap((ink, i) => {
    const fill = "#" + Buffer.from(ink).toString("hex");
    return outline(pixels, w, h, i).map((geometry) => ({
      type: "path",
      name: "Trace " + fill,
      x: 0,
      y: 0,
      width: target.width,
      height: target.height,
      viewBox: [0, 0, w, h],
      geometry,
      fillRule: "evenodd",
      fill
    }));
  });
}

export function traceSource(source: Source, input: unknown) {
  if (typeof input !== "string")
    throw new Error("Pass an image node ID, embedded image ID or path from Assets().");
  const fill = source.nodes.find((n) => n.id === input)?.props.fill;
  const image = (Array.isArray(fill) ? fill : [fill]).find((p) => object(p) && p.type === "image");
  return object(image) && typeof image.url === "string" ? image.url : input;
}
