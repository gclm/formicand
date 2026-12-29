import { createHash } from "node:crypto";
import { PNG } from "pngjs";
import { z } from "zod";
import { browserUrl } from "../kit/browser/browser-contracts.js";
import type { DesignBrowserRequest } from "../kit/prototype/design-tools.js";
import type { BrowserUse } from "../kit/browser/browser-use.js";
import { defaultDesignViewport, designViewport, type PageCapture } from "../kit/browser/design-capture.js";
import { pageRoot, type Props, type Source } from "./design-document.js";
import type { buildScene } from "../kit/prototype/scene.js";
import { captureAtSize, crop, type Preview } from "./prototype-snapshot.js";

const options = z.strictObject({
  pageId: z.string().min(1).max(256).optional(),
  url: z.string().min(1).max(2048).optional(),
  selector: z.string().min(1).max(512).optional(),
  fullPage: z.boolean().optional(),
  width: z.number().int().min(1).max(4096).optional(),
  height: z.number().int().min(1).max(4096).optional(),
  tolerance: z.number().int().min(0).max(255).optional(),
  maxDifference: z.number().min(0).max(1).optional()
});
const devices = {
  phone: { width: 390, height: 844 },
  "tablet-landscape": { width: 1024, height: 768 }
};
export const browserFields = ["deviceId", "zoom", "scrollX", "scrollY"] as const;
const browserOptions = options.extend({
  deviceId: z.enum(["responsive", "phone", "tablet-landscape"]).optional(),
  zoom: z.number().positive().optional(),
  scrollX: z.number().min(0).max(1_000_000).optional(),
  scrollY: z.number().min(0).max(1_000_000).optional()
});
export function browserSettings(props: Props) {
  return Object.fromEntries(
    browserFields.filter((key) => props[key] !== undefined).map((key) => [key, props[key]])
  );
}
export type WebJob = {
  target: string;
  line: number;
  kind: "browser" | "import" | "screenshot" | "compare";
  input: z.infer<typeof browserOptions>;
  state?: Record<string, string[]>;
};
export function webJob(
  kind: WebJob["kind"],
  target: string,
  raw: Props,
  line: number,
  state?: WebJob["state"]
): WebJob {
  const input: WebJob["input"] = kind === "browser" ? browserOptions.parse(raw) : options.parse(raw);
  if (input.deviceId && input.deviceId !== "responsive") {
    input.width ??= devices[input.deviceId].width;
    input.height ??= devices[input.deviceId].height;
  }
  if (!!input.pageId === !!input.url) throw new Error("Supply a browser_open pageId or an HTTP(S) url.");
  if (input.url) browserUrl(input.url);
  if (input.selector && input.fullPage) throw new Error("Pick a selector or fullPage.");
  if (kind === "browser" && (input.selector || input.fullPage))
    throw new Error("Browser nodes display a viewport. Use ImportWeb for selections.");
  if (
    (input.width === undefined) !== (input.height === undefined) ||
    (input.width ?? 1) * (input.height ?? 1) > 8_000_000
  )
    throw new Error("Supply both viewport width and height, up to 8 megapixels.");
  return { kind, target, input, line, state };
}

export async function readWeb(
  browser: BrowserUse | undefined,
  { input, kind }: WebJob,
  signal?: AbortSignal
) {
  if (!browser) throw new Error("This session has no isolated browser.");
  const { width, height, selector, fullPage, url } = input;
  const viewport =
    width && height ? { width, height } : kind === "browser" && url ? defaultDesignViewport : undefined;
  const frame =
    kind === "browser"
      ? {
          zoom: input.zoom,
          scrollX: input.scrollX ?? (url ? 0 : undefined),
          scrollY: input.scrollY ?? (url ? 0 : undefined),
          restore: !url
        }
      : input.pageId && viewport
        ? { restore: true }
        : undefined;
  let pageId = input.pageId;
  if (url) {
    const opened = await browser.openDesign(
      url,
      viewport && frame ? designViewport(viewport, frame.zoom) : viewport,
      signal
    );
    if (typeof opened.pageId !== "string") throw new Error("Browser did not open the page.");
    pageId = opened.pageId;
  }
  if (!pageId) throw new Error("Reopen the page with browser_open.");
  try {
    const result = await browser.captureDesign(
      pageId,
      { selector, fullPage, editable: kind === "import", viewport, frame },
      signal
    );
    // The embedded image stretches the CSS viewport into the original outer frame.
    return { ...result, ...(kind === "browser" ? result.frameSize : undefined), pageId: input.pageId };
  } finally {
    if (url) await browser.closeDesign(pageId);
  }
}

function embed(source: Source, png: Buffer) {
  const key = "asset_" + createHash("sha256").update(png).digest("hex");
  const media = (source.media ??= {});
  if (png.byteLength > 6 * 1024 * 1024) throw new Error("Choose a smaller viewport or a CSS selector.");
  media[key] ??= "data:image/png;base64," + png.toString("base64");
  return { type: "image", url: key, mode: "stretch" };
}

// Preserve the DOM parent chain while flattening only unsupported leaf graphics.
// All text and style fields are explicitly mapped, never spread page attributes.
export function placeWeb(
  source: Source,
  target: Props,
  capture: PageCapture,
  job: WebJob,
  add: (parent: string, spec: Props) => string
) {
  const { width, height, png, url, elements } = capture;
  Object.assign(target, { width, height });
  if (job.kind === "browser" || job.kind === "screenshot") {
    target.fill = embed(source, png);
    if (job.kind === "browser") target.url = url;
    return { layers: 1 };
  }
  const parents = new Map(source.nodes.map((n) => [n.id, n.parent]));
  let depth = 0;
  let id = job.target;
  while (parents.get(id) !== pageRoot) {
    if (++depth > 24 || !parents.has(id)) throw new Error("Choose a shallower frame for import.");
    const [parent, ...segments] = parents.get(id)!.split("/");
    depth += segments.length;
    id = parent;
  }
  const depths: number[] = [];
  const ids: string[] = [];
  let truncated = capture.truncated;
  const images = new Map<Buffer, PNG>();
  let bitmaps = 0,
    layers = 0;
  const px = (v: number) => Math.round(v * 100) / 100;
  for (const [index, item] of elements.entries()) {
    const level = (depths[item.parent] ?? depth) + 1;
    depths.push(level);
    if (level > 24) {
      truncated = true;
      continue;
    }
    const background = capture.backgrounds?.get(index);
    const parent = item.parent === -1 ? undefined : elements[item.parent];
    const parentId = item.parent === -1 ? job.target : ids[item.parent];
    if (!parentId) throw new Error("Page changed during import.");
    const spec: Props = {
      name: item.name.replace(/^\$/, () => "$$"),
      x: px(item.x - (parent?.x ?? 0)),
      y: px(item.y - (parent?.y ?? 0)),
      width: Math.max(1, px(item.width)),
      height: Math.max(1, px(item.height)),
      opacity: item.opacity
    };
    if (item.content) {
      const family =
        item.font && /^[a-zA-Z0-9 ._\-\u3400-\u9FFF]{1,80}$/.test(item.font) ? item.font : "sans";
      Object.assign(spec, {
        type: "text",
        content: item.content.replace(/^\$/, () => "$$"),
        fontFamily: family,
        textGrowth: "fixed-width-height",
        fontSize: Math.max(4, item.size ?? 14),
        fontWeight: Math.max(100, Math.min(900, Math.round(item.weight ?? 400))),
        color: item.ink ?? "#00000000",
        lineHeightPx: Math.min(1024, item.leading ?? 16),
        textAlign: item.align ?? "left"
      });
    } else if ((item.bitmap || background) && bitmaps < 100) {
      const x = Math.max(0, Math.floor(item.x)),
        y = Math.max(0, Math.floor(item.y));
      const w = Math.min(width, Math.ceil(item.x + item.width)) - x,
        h = Math.min(height, Math.ceil(item.y + item.height)) - y;
      if (w <= 0 || h <= 0) throw new Error("Choose a smaller region for graphic imports.");
      bitmaps++;
      const pixels = background ?? png;
      const image = images.get(pixels) ?? PNG.sync.read(pixels);
      images.set(pixels, image);
      const piece = new PNG({ width: w, height: h });
      PNG.bitblt(image, piece, x, y, w, h, 0, 0);
      Object.assign(spec, {
        ...(background
          ? { type: "frame", layout: "none", clip: !!item.clip, cornerRadius: item.radius ?? 0 }
          : { type: "rectangle" }),
        fill: embed(source, PNG.sync.write(piece)),
        x: x - (parent?.x ?? 0),
        y: y - (parent?.y ?? 0),
        width: w,
        height: h,
        opacity: 1
      });
    } else {
      if (item.bitmap || background) truncated = true;
      Object.assign(spec, {
        type: "frame",
        layout: "none",
        clip: !!item.clip,
        fill: item.background ?? "#00000000",
        cornerRadius: item.radius ?? 0
      });
      if (item.stroke && item.border) Object.assign(spec, { stroke: item.stroke, strokeWidth: item.border });
    }
    ids[index] = add(parentId, spec);
    layers++;
  }
  return { layers, bitmaps, truncated };
}

function thumbnail(image: PNG) {
  const scale = Math.min(1, 960 / Math.max(image.width, image.height));
  if (scale === 1) return PNG.sync.write(image);
  const result = new PNG({ width: Math.ceil(image.width * scale), height: Math.ceil(image.height * scale) });
  for (let y = 0; y < result.height; y++)
    for (let x = 0; x < result.width; x++) {
      const i = (Math.floor(y / scale) * image.width + Math.floor(x / scale)) * 4;
      image.data.copy(result.data, (y * result.width + x) * 4, i, i + 4);
    }
  return PNG.sync.write(result);
}

export async function compareWeb(
  root: string,
  scene: ReturnType<typeof buildScene>,
  job: WebJob,
  live: PageCapture,
  output: Preview
) {
  const { box } = crop(scene, job.target);
  const { width, height } = live;
  const { tolerance = 16, maxDifference = 0.01 } = job.input;
  const info = {
    nodeId: job.target,
    width,
    height,
    tolerance,
    maxDifference,
    mode: job.state ? "forced" : "initial"
  };
  if (Math.ceil(box.width) !== width || Math.ceil(box.height) !== height)
    return { ...info, status: "size_mismatch", designWidth: box.width, designHeight: box.height };
  const reference = PNG.sync.read(await captureAtSize(root, scene, job.target, output));
  const actual = PNG.sync.read(live.png);
  const diff = new PNG({ width, height });
  let mismatches = 0,
    left = width,
    top = height,
    right = 0,
    bottom = 0;
  for (let i = 0; i < actual.data.length; i += 4) {
    const delta = Math.max(...[0, 1, 2, 3].map((k) => Math.abs(reference.data[i + k] - actual.data[i + k])));
    diff.data[i + 3] = 255;
    if (delta > tolerance) {
      const x = (i / 4) % width,
        y = Math.floor(i / 4 / width);
      mismatches++;
      left = Math.min(x, left);
      right = Math.max(x, right);
      top = Math.min(y, top);
      bottom = Math.max(y, bottom);
      diff.data[i] = 245;
      diff.data[i + 1] = 38;
      diff.data[i + 2] = 108;
    } else {
      const gray = 170 + (actual.data[i] + actual.data[i + 1] + actual.data[i + 2]) / 9;
      diff.data.fill(gray, i, i + 3);
    }
  }
  if (output.onImage) for (const img of [reference, actual, diff]) output.onImage(thumbnail(img));
  const difference = mismatches / (width * height);
  return {
    ...info,
    status: difference <= maxDifference ? "passed" : "failed",
    mismatches,
    difference,
    ...(mismatches ? { bounds: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 } } : {})
  };
}

// A design reads only the browser's validated display list. Form values,
// scripts, raw page HTML and browser handles stay on the browser side.
export async function inspectDesignPage(
  browser: BrowserUse | undefined,
  request: DesignBrowserRequest,
  signal?: AbortSignal
) {
  const { action, pageId, selector, fullPage, offset = 0 } = request;
  if (!browser) throw new Error("Open a task page with browser_open.");
  if (selector && fullPage) throw new Error("Pick a selector or fullPage.");
  if (action === "return-screenshot" && offset) throw new Error("Use offset only for elements.");
  const { url, width, height, png, elements, truncated } = await browser.captureDesign(
    pageId,
    { selector, fullPage, editable: action === "return-element" },
    signal
  );
  const info = { pageId, url, width, height };
  if (action === "return-screenshot") return { ...info, png };
  const rows = [];
  let bytes = 0;
  for (let i = offset; i < elements.length; i++) {
    const { backdrop: _path, ...display } = elements[i];
    const item = { index: i, ...display };
    bytes += Buffer.byteLength(JSON.stringify(item));
    if (rows.length && bytes > 24000) break;
    rows.push(item);
  }
  const next = offset + rows.length;
  return { ...info, elements: rows, truncated, ...(next < elements.length ? { nextOffset: next } : {}) };
}
