import type { Page } from "playwright-core";
import { z } from "zod";
import { browserUrl } from "./browser-contracts.js";

const coordinate = z.number().finite().min(-1_000_000).max(1_000_000);
const dimension = z.number().finite().positive().max(16384);
const rect = z.object({ x: coordinate, y: coordinate, width: dimension, height: dimension });
const color = z.string().regex(/^#[\da-f]{8}$/i);
const element = rect.extend({
  parent: z.number().int().min(-1).max(999),
  tag: z.string().regex(/^[a-z0-9_-]{1,64}$/i),
  name: z.string().max(100),
  opacity: z.number().min(0).max(1),
  background: color.optional(),
  stroke: color.optional(),
  border: z.number().min(0).max(512).optional(),
  radius: z.number().min(0).max(8192).optional(),
  clip: z.boolean().optional(),
  bitmap: z.boolean().optional(),
  backdrop: z
    .string()
    .regex(/^:root(?: > :nth-child\([1-9]\d{0,7}\)){0,64}$/)
    .optional(),
  content: z.string().min(1).max(8000).optional(),
  font: z.string().max(100).optional(),
  size: dimension.optional(),
  weight: z.number().finite().optional(),
  leading: dimension.optional(),
  ink: color.optional(),
  align: z.enum(["left", "right", "center"]).optional()
});
export type DesignElement = z.infer<typeof element>;
const reading = z.object({ clip: rect, elements: z.array(element).max(1000), truncated: z.boolean() });
export const designPointer = z.object({
  x: z.number().int().min(0).max(4095),
  y: z.number().int().min(0).max(4095)
});
export const designInput = z.discriminatedUnion("action", [
  designPointer.extend({ action: z.literal("click") }).strict(),
  designPointer
    .extend({
      action: z.literal("scroll"),
      deltaX: z.number().min(-4096).max(4096),
      deltaY: z.number().min(-4096).max(4096)
    })
    .strict(),
  z.strictObject({ action: z.literal("text"), text: z.string().min(1).max(1024) }),
  z.strictObject({
    action: z.literal("key"),
    key: z.enum([
      "Backspace",
      "Delete",
      "Enter",
      "Tab",
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "Home",
      "End",
      "Escape"
    ])
  }),
  z.strictObject({ action: z.literal("refresh") })
]);
export const defaultDesignViewport = { width: 1280, height: 800 };

export function designViewport(size: { width: number; height: number }, zoom = 1) {
  const width = Math.round(size.width / zoom);
  const height = Math.round(size.height / zoom);
  if (
    !Number.isFinite(zoom) ||
    zoom <= 0 ||
    Math.min(width, height) < 1 ||
    Math.max(width, height) > 4096 ||
    width * height > 8_000_000
  )
    throw new Error("Choose a positive zoom with a CSS viewport up to 4096 per side and 8 megapixels.");
  return { width, height };
}

export interface DesignCaptureOptions {
  frame?: { zoom?: number; scrollX?: number; scrollY?: number; restore: boolean };
  live?: boolean;
  interaction?: z.infer<typeof designInput>;
  selector?: string;
  fullPage?: boolean;
  editable?: boolean;
  viewport?: { width: number; height: number };
}
export interface PageCapture {
  width: number;
  height: number;
  png: Buffer;
  backgrounds?: Map<number, Buffer>;
  url: string;
  elements: DesignElement[];
  truncated: boolean;
}

// Fixed host code, never model-provided page JS. Read only visible layout,
// without HTML, handlers, source URLs, form values or an executable DOM.
const sensitive =
  '[aria-secret="true"],[data-private],[data-sensitive],input[type=password],:autofill,[autocomplete*=password i],[autocomplete*=cc- i],[autocomplete*=one-time-code i],[name*=otp i],[name*=secret i],[name*=token i]';
const privateElements =
  sensitive +
  ',[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="searchbox"],[role="combobox"]';
function sample(options: DesignCaptureOptions & { restricted: string }) {
  const root = options.selector ? document.querySelector(options.selector) : document.documentElement;
  if (!root) throw new Error("No matching CSS selector.");
  const bounds = options.selector
    ? root.getBoundingClientRect()
    : {
        x: options.fullPage ? -scrollX : 0,
        y: options.fullPage ? -scrollY : 0,
        width: options.fullPage ? Math.max(innerWidth, root.scrollWidth) : innerWidth,
        height: options.fullPage ? Math.max(innerHeight, root.scrollHeight) : innerHeight
      };
  const originX = Math.floor(bounds.x + scrollX),
    originY = Math.floor(bounds.y + scrollY);
  const clip = {
    x: originX,
    y: originY,
    width: Math.ceil(bounds.x + scrollX + bounds.width) - originX,
    height: Math.ceil(bounds.y + scrollY + bounds.height) - originY
  };
  const elements: DesignElement[] = [];
  let truncated = false,
    remaining = 6000,
    characters = 0;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const palette = new Map<string, string | undefined>();
  function hex(css: string) {
    if (!palette.has(css)) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const channels = ctx.getImageData(0, 0, 1, 1).data;
      palette.set(
        css,
        channels[3] ? "#" + Array.from(channels, (x) => x.toString(16).padStart(2, "0")).join("") : undefined
      );
    }
    return palette.get(css);
  }
  function box(r: DOMRect) {
    const x = r.left + scrollX - originX,
      y = r.top + scrollY - originY;
    if (!r.width || !r.height || x >= clip.width || y >= clip.height || x + r.width <= 0 || y + r.height <= 0)
      return;
    return { x, y, width: r.width, height: r.height };
  }
  // Reconstruct a selector from numeric positions only, without copying page CSS or identifiers.
  function path(el: Element) {
    const steps: number[] = [];
    while (el.parentElement) {
      if (steps.length >= 64) {
        truncated = true;
        return;
      }
      steps.push(Array.prototype.indexOf.call(el.parentElement.children, el) + 1);
      el = el.parentElement;
    }
    return (
      ":root" +
      steps
        .reverse()
        .map((i) => " > :nth-child(" + i + ")")
        .join("")
    );
  }
  function visit(el: Element, parent: number, depth: number) {
    if (--remaining < 0 || depth >= 21 || elements.length >= 1000) {
      truncated = true;
      return;
    }
    const tag = el.localName;
    if (["script", "style", "meta", "link", "noscript", "template", "head"].includes(tag)) return;
    const css = getComputedStyle(el);
    const security = css.getPropertyValue("-webkit-text-security");
    if (el.closest(options.restricted) || (security && security !== "none")) return;
    if (css.display === "none" || css.visibility !== "visible" || css.opacity === "0") return;
    const size = box(el.getBoundingClientRect());
    const opaque = ["img", "svg", "canvas", "iframe", "video", "object", "embed"].includes(tag);
    const form = ["select", "input", "textarea"].includes(tag);
    const label = form
      ? tag
      : (el.getAttribute("aria-label") || el.id || tag).trim().slice(0, 96) || "Element";
    const props = {
      tag: /^[a-z0-9_-]{1,64}$/i.test(tag) ? tag : "element",
      name: label,
      parent,
      opacity: Number(css.opacity)
    };
    if (size && size.width <= 16384 && size.height <= 16384) {
      const border = parseFloat(css.borderTopWidth) || 0;
      const round = parseFloat(css.borderTopLeftRadius) || 0;
      const radius = css.borderTopLeftRadius.endsWith("%")
        ? (Math.min(size.width, size.height) * round) / 100
        : round;
      const clipChildren = css.overflow !== "visible";
      const backgroundImage = !opaque && css.backgroundImage !== "none";
      parent = elements.length;
      elements.push({
        ...size,
        ...props,
        background: hex(css.backgroundColor),
        border: Math.min(border, 200),
        stroke: border ? hex(css.borderTopColor) : undefined,
        radius: Math.min(8192, radius),
        clip: clipChildren,
        bitmap: opaque || (backgroundImage && !el.childNodes.length),
        backdrop: backgroundImage && el.childNodes.length ? path(el) : undefined
      });
    } else if (css.overflow === "hidden") return;
    if (opaque || form) return;
    for (const child of el.childNodes) {
      if (remaining <= 0 || elements.length >= 1000 || characters >= 100000) {
        truncated = true;
        break;
      }
      if (child instanceof Element) {
        visit(child, parent, depth + 1);
        continue;
      }
      if (child.nodeType !== Node.TEXT_NODE) continue;
      const original = child.textContent ?? "";
      const content = (css.whiteSpace.startsWith("pre") ? original : original.replace(/\s+/g, " ")).trim();
      if (!content) continue;
      const range = new Range();
      range.selectNodeContents(child);
      const area = box(range.getBoundingClientRect());
      if (!area || area.width > 16384 || area.height > 16384) continue;
      const fontSize = parseFloat(css.fontSize);
      if (!fontSize || fontSize > 500) continue;
      const lines = range.getClientRects();
      const first = lines.item(0);
      const leading = Math.max(
        1,
        Math.min(1024, parseFloat(css.lineHeight) || first?.height || fontSize * 1.2)
      );
      let font = css.fontFamily.split(",")[0].replace(/["']/g, "").trim().slice(0, 96);
      // Chromium sometimes reports a concrete family for its locale-dependent
      // default. Keep the default when it alone reproduces the actual run.
      if (lines.length === 1 && css.letterSpacing === "normal" && content.length <= 8000) {
        const measure = (family: string) => {
          ctx.font = css.fontStyle + " " + css.fontWeight + " " + css.fontSize + " " + family;
          return Math.abs(ctx.measureText(content).width - area.width);
        };
        if (measure(css.fontFamily) > 0.5 && measure("-webkit-standard") < 0.05) font = "-webkit-standard";
      }
      if (content.length > 8000) truncated = true;
      characters += content.length;
      elements.push({
        ...area,
        tag: "text",
        name: content.slice(0, 60),
        parent,
        opacity: 1,
        y: area.y - (leading - (first?.height ?? fontSize)) / 2,
        height: Math.min(16384, Math.max(area.height, leading)),
        content: content.slice(0, 8000),
        size: fontSize,
        weight: parseFloat(css.fontWeight) || 400,
        ink: hex(css.color),
        leading,
        font,
        align: css.textAlign === "center" ? "center" : css.textAlign === "right" ? "right" : "left"
      });
    }
  }
  if (options.editable) visit(root, -1, 0);
  return { clip, elements, truncated };
}

// Snapshot and restore a borrowed tab inside BrowserUse's serial queue. Opening
// a new page instead would lose the Task's navigation and interactive state.
export async function prepareDesignFrame(page: Page, options: DesignCaptureOptions) {
  const original = page.viewportSize();
  const frame = options.frame;
  if (!original || !frame) return;
  const size = options.viewport ?? original;
  const viewport = designViewport(size, frame.zoom);
  const resized = viewport.width !== original.width || viewport.height !== original.height;
  const reposition = frame.scrollX !== undefined || frame.scrollY !== undefined;
  const before =
    frame.restore && (resized || reposition)
      ? await page.evaluate(() => ({ x: scrollX, y: scrollY }))
      : undefined;
  const url = page.url();
  return {
    size,
    viewport,
    async restore() {
      if (!before || page.isClosed()) return;
      if (resized) await page.setViewportSize(original);
      if (page.url() === url)
        await page.evaluate(({ x, y }) => window.scrollTo({ left: x, top: y, behavior: "instant" }), before);
    }
  };
}

export async function interactDesignPage(page: Page, options: DesignCaptureOptions, signal: AbortSignal) {
  signal.throwIfAborted();
  browserUrl(page.url());
  const viewport = page.viewportSize();
  if (
    options.viewport &&
    (options.viewport.width !== viewport?.width || options.viewport.height !== viewport.height)
  ) {
    await page.setViewportSize(options.viewport);
  }
  const input = options.interaction;
  if (input && viewport) {
    if ("x" in input && (input.x >= viewport.width || input.y >= viewport.height))
      throw new Error("Outside the active viewport.");
    if (input.action === "click") await page.mouse.click(input.x, input.y);
    if (input.action === "scroll") {
      await page.mouse.move(input.x, input.y);
      await page.mouse.wheel(input.deltaX, input.deltaY);
    }
    if (input.action === "key") await page.keyboard.press(input.key);
    if (input.action === "text") await page.keyboard.insertText(input.text);
  }
}

export async function captureDesignPage(
  page: Page,
  options: DesignCaptureOptions,
  signal: AbortSignal
): Promise<PageCapture> {
  signal.throwIfAborted();
  await page.waitForLoadState("domcontentloaded", { timeout: 4500 });
  const url = new URL(browserUrl(page.url()));
  await page.evaluate(async (frame) => {
    await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 1200))]);
    if (frame && (frame.scrollX !== undefined || frame.scrollY !== undefined)) {
      window.scrollTo({ left: frame.scrollX ?? scrollX, top: frame.scrollY ?? scrollY, behavior: "instant" });
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, options.frame);
  signal.throwIfAborted();
  const { clip, elements, truncated } = reading.parse(
    await page.evaluate(sample, {
      restricted: privateElements + ', [inert], [hidden], [aria-hidden="true"], textarea,select,option',
      selector: options.selector,
      fullPage: options.fullPage,
      editable: options.editable
    })
  );
  const { width, height } = clip;
  if (clip.x < 0 || clip.y < 0 || width * height > 8_000_000)
    throw new Error("Select a visible page region up to 8 megapixels.");
  signal.throwIfAborted();
  const fields = options.live
    ? sensitive
    : privateElements + ",input:not([type=button]):not([type=submit]),textarea,select";
  const screenshot = (style?: string) =>
    page.screenshot({
      style,
      scale: "css",
      type: "png",
      animations: "disabled",
      caret: "hide",
      timeout: 6000,
      mask: page.frames().map((frame) => frame.locator(fields)),
      maskColor: "#777777",
      ...(options.selector || options.fullPage ? { clip, fullPage: true } : {})
    });
  const png = await screenshot();
  signal.throwIfAborted();
  // Snapshot container backgrounds without baking in editable text or children.
  // Siblings share a pass. Nested backgrounds need separate passes.
  const backgrounds = new Map<number, Buffer>();
  const passes: number[][] = [];
  const depths: number[] = [];
  let incomplete = truncated;
  for (const [i, el] of elements.entries()) {
    const depth = depths[el.parent] ?? 0;
    depths.push(depth + (el.backdrop ? 1 : 0));
    if (!el.backdrop) continue;
    if (depth >= 4 || (depth + 1) * width * height > 16_000_000) {
      incomplete = true;
      continue;
    }
    (passes[depth] ??= []).push(i);
  }
  for (const group of passes) {
    const match = ":is(" + group.map((i) => elements[i].backdrop).join(",") + ")";
    const layer = await screenshot(
      match +
        "{-webkit-text-fill-color:transparent!important;text-shadow:none!important}" +
        match +
        " > *," +
        match +
        "::before," +
        match +
        "::after{opacity:0!important}"
    );
    signal.throwIfAborted();
    if (width !== layer.readUInt32BE(16) || height !== layer.readUInt32BE(20))
      throw new Error("Page bounds changed during background capture.");
    for (const i of group) backgrounds.set(i, layer);
  }
  if (url.href !== page.url() || width !== png.readUInt32BE(16) || height !== png.readUInt32BE(20))
    throw new Error("Page or capture bounds changed. Wait for the page and retry.");
  return { width, height, url: url.origin + url.pathname, png, elements, backgrounds, truncated: incomplete };
}
