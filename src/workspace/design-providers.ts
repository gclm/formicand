import { setTimeout as delay } from "node:timers/promises";
import { imageEndpoint } from "../kit/model/image-endpoint.js";
import { fetch, FormData, type Response as HttpResponse } from "undici";
import { publicPageTransport } from "../kit/web/page-reader.js";
import { validatePublicUrl } from "../kit/web/public-url.js";
import type { DesignImageSettings } from "../runtime/image-settings.js";
import { type WebToolOptions } from "../kit/web/web-tools.js";
import { object } from "./design-document.js";
import { ImageServiceError } from "./design-image-error.js";

import { stockLibraries, stockAvailable, type StockId } from "../kit/prototype/stock.js";
import {
  pixabaySearch,
  unsplashSearch,
  type PhotoOrientation,
  type StockPhoto,
  type StockLookup
} from "./design-stock.js";

export interface ImageServices {
  online?: boolean;
  stockOnline?: boolean;
  libraries?: Partial<Record<StockId, StockLookup>>;
  model?: string;
  problem?: string;
  generate?: (prompt: string, signal: AbortSignal) => Promise<Buffer>;
  edit?: (png: Buffer, background: string | undefined, signal: AbortSignal) => Promise<Buffer>;
  font?: (family: string, weight: number, signal: AbortSignal) => Promise<Buffer>;
  // The injection point is host-only. A drawing script can only supply an HTTPS URL.
  download?: (url: string, signal: AbortSignal) => Promise<Buffer>;
}

const maxBytes = 12 * 1024 * 1024;
const headers = {
  "user-agent": "Formicand/1.0 (design asset reader; https://github.com/suntianc/formicand)"
};
export function imageAddress(value: string) {
  if (value.length > 8192 || !/^https:\/\//i.test(value)) throw new Error("Use a public HTTPS image.");
  const url = new URL(validatePublicUrl(value));
  url.hash = "";
  return url.toString();
}

async function body(response: Response | HttpResponse, limit: number) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Image service HTTP " + response.status);
  }
  return readBytes(response, limit);
}

async function readBytes(response: Response | HttpResponse, limit: number) {
  if (!response.body) throw new Error("Image service returned no data.");
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body.cancel();
    throw new Error("Image response too large.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error("Image response too large.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// Resolve at connect time like the page reader. Revalidate every redirect and
// never forward credentials, user cookies or application API headers.
async function publicData(input: string, signal: AbortSignal, json = false) {
  const transport = await publicPageTransport();
  try {
    let url = imageAddress(input);
    for (let i = 0; i < 5; i++) {
      const response = await transport.fetch(url, {
        signal,
        redirect: "manual",
        headers: {
          ...headers,
          accept: json ? "application/json" : "image/jpeg,image/png,image/webp,image/avif"
        }
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location) throw new Error("Empty image redirect.");
        url = imageAddress(new URL(location, url).href);
        continue;
      }
      if (
        response.ok &&
        !json &&
        !/^(image\/(?:png|jpeg|webp|avif)|application\/octet-stream)(?:;|$)/i.test(
          response.headers.get("content-type") ?? ""
        )
      ) {
        await response.body?.cancel();
        throw new Error("Expected a raster image, not a web page.");
      }
      return await body(response, json ? 1024 * 1024 : maxBytes);
    }
    throw new Error("Too many image redirects.");
  } finally {
    await transport.close();
  }
}
export function downloadImage(url: string, signal: AbortSignal) {
  return publicData(url, signal);
}

// Fetch a face only for an explicit LoadFont request. No document text is
// sent, and the CSS response is never interpreted by the renderer.
export async function googleFont(
  family: string,
  weight: number,
  signal: AbortSignal,
  connect = publicPageTransport
) {
  const transport = await connect();
  try {
    const css = new URL("https://fonts.googleapis.com/css2");
    css.searchParams.set("family", family + ":wght@" + weight);
    const init = { signal, redirect: "error", headers } as const;
    const response = await transport.fetch(css.href, init);
    const sheet = (await body(response, 256 * 1024)).toString("utf8");
    const faces = sheet.match(/@font-face\s*\{[^}]+\}/g) ?? [];
    // A provider can return one whole TTF or a WOFF2 per script. Avoid
    // silently picking a different script when multiple subsets exist.
    const block =
      faces.length === 1 ? faces[0] : /\/\*\s*latin\s*\*\/\s*(@font-face\s*\{[^}]+\})/.exec(sheet)?.[1];
    const src =
      block && /url\(\s*['"]?(https:\/\/fonts\.gstatic\.com\/s\/[a-zA-Z0-9/_.-]+)['"]?\s*\)/.exec(block)?.[1];
    if (!src || new URL(src).origin !== "https://fonts.gstatic.com")
      throw new Error("No embeddable Latin face returned.");
    return await body(await transport.fetch(src, init), 4 * 1024 * 1024);
  } finally {
    await transport.close();
  }
}
function metadata(data: unknown, name: string) {
  const item = object(data) ? data[name] : undefined;
  return object(item) && typeof item.value === "string"
    ? item.value
        .replace(/<[^>]*>/g, "")
        .trim()
        .slice(0, 160)
    : "";
}
// Commons search requires every term. If a styled description returns no
// files, try just its subject once. Don't turn quoted or advanced searches
// into different queries, or widen a provider error into more requests.
function subjectQuery(query: string) {
  if (!/^[\p{L}\p{M}\d\s,-]+$/u.test(query)) return;
  const words = query.trim().split(/[\s,]+/);
  if (words.length < 3) return;
  const subject = words.filter(
    (word) =>
      !/^(?:a|an|of|the|in|on|with|and|aesthetic|background|beautiful|bright|clean|close-up|commercial|detailed|dramatic|high-quality|landscape|lighting|minimal(?:ist)?|modern|photograph(?:y)?|photo|portrait|professional|realistic|simple|style|studio|soft|view|wide)$/i.test(
        word
      )
  );
  if (subject.length) return subject.slice(0, 2).join(" ");
}
export async function commonsPhotos(
  query: string,
  signal: AbortSignal,
  orientation?: PhotoOrientation
): Promise<StockPhoto[]> {
  let waited = false;
  for (const term of [query, subjectQuery(query)]) {
    if (!term) break;
    let photos = await searchCommons(term, signal, orientation);
    if (!photos && !waited) {
      waited = true;
      await delay(1000, undefined, { signal });
      photos = await searchCommons(term, signal, orientation);
    }
    if (!photos)
      throw new Error("Wikimedia Commons search is busy. Continue drawing, then retry this image.");
    if (photos.length) return photos;
  }
  return [];
}
async function searchCommons(
  query: string,
  signal: AbortSignal,
  orientation?: PhotoOrientation
): Promise<StockPhoto[] | undefined> {
  const request = new URL("https://commons.wikimedia.org/w/api.php");
  request.search = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    generator: "search",
    gsrnamespace: "6",
    gsrsearch: query + " filetype:bitmap",
    gsrlimit: "6",
    prop: "imageinfo",
    iiprop: "url|mime|size|extmetadata",
    iiurlwidth: "1280",
    iiextmetadatafilter: "Artist|LicenseShortName|ObjectName"
  }).toString();
  const result: unknown = JSON.parse((await publicData(request.href, signal, true)).toString("utf8"));
  if (object(result) && object(result.error)) {
    if (result.error.code === "cirrussearch-too-busy-error") return;
    throw new Error("Wikimedia Commons search unavailable. Continue drawing, then retry this image.");
  }
  const pages = object(result) && object(result.query) ? result.query.pages : undefined;
  if (!Array.isArray(pages)) return [];
  // Use the API's relevance index, then prefer an adequately sized photograph
  // with a matching aspect ratio. Page order alone is not relevance order.
  const ranked = pages.flatMap((page: unknown) => {
    const info: unknown = object(page) && Array.isArray(page.imageinfo) ? page.imageinfo[0] : undefined;
    if (!object(info) || !["image/png", "image/jpeg", "image/webp"].includes(String(info.mime))) return [];
    const url = info.thumburl ?? info.url;
    const rank = object(page) && typeof page.index === "number" ? page.index : 6;
    const width = Number(info.width);
    const height = Number(info.height);
    const ratio = width / height;
    const shape = ratio > 1.15 ? "landscape" : ratio < 1 / 1.15 ? "portrait" : "square";
    const score =
      rank +
      (orientation && shape !== orientation ? 4 : 0) +
      (Math.max(width, height) < 800 ? 6 : 0) +
      (info.mime === "image/png" ? 2 : 0);
    const credit = ["ObjectName", "Artist", "LicenseShortName"]
      .map((key) => metadata(info.extmetadata, key))
      .filter(Boolean)
      .join(" · ");
    return typeof url === "string"
      ? [
          {
            score,
            photo: {
              url,
              href: typeof info.descriptionurl === "string" ? info.descriptionurl : undefined,
              credit
            }
          }
        ]
      : [];
  });
  return ranked.sort((a, b) => a.score - b.score).map((item) => item.photo);
}

async function stockJson(
  request: URL,
  signal: AbortSignal,
  auth: Record<string, string> = {}
): Promise<unknown> {
  const response = await fetch(request, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]),
    redirect: "error",
    headers: { ...headers, accept: "application/json", ...auth }
  });
  return JSON.parse((await body(response, 1024 * 1024)).toString("utf8"));
}

// The API key only ever goes to this origin. Image CDN requests use the
// unauthenticated public downloader, including every redirect.
export async function pexelsPhotos(
  apiKey: string,
  query: string,
  signal: AbortSignal,
  orientation?: PhotoOrientation
): Promise<StockPhoto[]> {
  const request = new URL("https://api.pexels.com/v1/search");
  request.searchParams.set("query", query);
  request.searchParams.set("per_page", "10");
  if (orientation) request.searchParams.set("orientation", orientation);
  if (/[\u4e00-\u9fff]/u.test(query)) request.searchParams.set("locale", "zh-CN");
  const result = await stockJson(request, signal, { authorization: apiKey });
  if (!object(result) || !Array.isArray(result.photos)) return [];
  return result.photos.flatMap((photo: unknown) => {
    if (
      !object(photo) ||
      !object(photo.src) ||
      typeof photo.photographer !== "string" ||
      typeof photo.url !== "string" ||
      !/^https:\/\/(?:www\.)?pexels\.com\//i.test(photo.url)
    )
      return [];
    const url = photo.src.large2x ?? photo.src.large ?? photo.src.original;
    if (typeof url !== "string" || !/^https:\/\/images\.pexels\.com\//i.test(url)) return [];
    return [{ url, href: photo.url, credit: photo.photographer.slice(0, 160) + " · Pexels" }];
  });
}

// Send one Images request only to the provider selected in Settings.
async function generateImage(
  endpoint: string,
  model: string,
  token: string | undefined,
  prompt: string,
  signal: AbortSignal
) {
  return requestImage(imageEndpoint(endpoint), token, JSON.stringify({ model, prompt, n: 1 }), signal);
}

// Never send a local path, attachment ID or source URL to the editing service.
// Only the sanitized pixels reach the configured Images endpoint.
async function editImage(
  image: NonNullable<DesignImageSettings["image"]>,
  png: Buffer,
  background: string | undefined,
  signal: AbortSignal
) {
  const url = new URL("edits", imageEndpoint(image.baseUrl));
  const form = new FormData();
  form.set("model", image.model);
  form.set("image", new Blob([new Uint8Array(png)], { type: "image/png" }), "subject.png");
  form.set("n", "1");
  form.set(
    "prompt",
    background === undefined
      ? "Remove only the background. Retain the original subject and silhouette, including interior holes and fine edges. Output genuine alpha transparency."
      : "Keep the original subject, scale, pose, detail and framing. Replace only the background with: " +
          background
  );
  if (background === undefined) {
    form.set("background", "transparent");
    form.set("output_format", "png");
  }
  return requestImage(url, image.apiKey, form, signal);
}

async function requestImage(
  url: URL,
  token: string | undefined,
  data: string | FormData,
  signal: AbortSignal
) {
  const reading = new AbortController();
  const reply = await fetch(url, {
    method: "POST",
    signal: AbortSignal.any([signal, reading.signal]),
    redirect: "error",
    headers: {
      ...(typeof data === "string" ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: "Bearer " + token } : {})
    },
    body: data
  });
  // Only inspect errors from the configured Images endpoint. Public downloads,
  // redirects and stock providers must not inject data into these diagnostics.
  if (!reply.ok) {
    // Once the status has arrived, a stalled error stream must not consume
    // the image generation timeout or hide a useful request ID.
    const deadline = setTimeout(() => reading.abort(), 1500);
    let detail: unknown;
    try {
      detail = JSON.parse((await readBytes(reply, 16 * 1024)).toString("utf8"));
    } catch (error) {
      signal.throwIfAborted();
      // Missing, broken, non-JSON and oversized replies still have a status.
      if (!(error instanceof Error)) throw error;
    } finally {
      clearTimeout(deadline);
    }
    throw new ImageServiceError(reply.status, reply.headers, detail, token);
  }
  const value: unknown = JSON.parse((await readBytes(reply, 17 * 1024 * 1024)).toString("utf8"));
  const item: unknown = object(value) && Array.isArray(value.data) ? value.data[0] : undefined;
  if (object(item)) {
    if (typeof item.b64_json === "string") return Buffer.from(item.b64_json, "base64");
    if (typeof item.url === "string") return downloadImage(item.url, signal);
  }
  throw new Error("Image service returned no image.");
}

export function designServices(
  web: WebToolOptions | undefined,
  settings: DesignImageSettings = {}
): ImageServices {
  const { image, pexelsApiKey, unsplashAccessKey, pixabayApiKey, problem } = settings;
  const libraries: NonNullable<ImageServices["libraries"]> = {};
  const services: ImageServices = {
    online: !!web && web.localRead !== false,
    stockOnline: (settings.stockOnline ?? !!web) && web?.localRead !== false,
    problem,
    libraries
  };
  for (const library of stockLibraries) {
    if (!stockAvailable(settings, library)) continue;
    switch (library.id) {
      case "pexels":
        if (pexelsApiKey) libraries.pexels = (q, s, o) => pexelsPhotos(pexelsApiKey, q, s, o);
        break;
      case "unsplash":
        if (unsplashAccessKey) libraries.unsplash = unsplashSearch(unsplashAccessKey, stockJson);
        break;
      case "pixabay":
        if (pixabayApiKey) libraries.pixabay = pixabaySearch(pixabayApiKey, stockJson, settings.pixabayCache);
        break;
      case "wikimedia":
        libraries.wikimedia = commonsPhotos;
        break;
    }
  }
  if (image) {
    services.model = image.model;
    services.generate = (prompt, signal) =>
      generateImage(image.baseUrl, image.model, image.apiKey, prompt, signal);
    services.edit = (png, background, signal) => editImage(image, png, background, signal);
  }
  return services;
}
export function availableLibraries(services: ImageServices) {
  if ((services.stockOnline ?? services.online) === false) return [];
  const sources = services.libraries ?? { wikimedia: commonsPhotos };
  return stockLibraries.flatMap(({ id, label }) => {
    const lookup = sources[id];
    return lookup ? [{ id, label, lookup }] : [];
  });
}
export function imageCapabilities(services: ImageServices = {}) {
  const stock = availableLibraries(services).map((source) => source.id);
  return {
    https: services.online !== false,
    fonts: services.online ? ["task", "google"] : ["task"],
    vectors: services.generate ? "svg and icons via generated image tracing" : "vectorize-image only",
    background: services.edit ? "Images edits endpoint required (may incur charges)" : "not configured",
    stock,
    ...(stock.includes("unsplash") ? { onlineOnly: ["unsplash"] } : {}),
    ai: services.generate
      ? (services.model ?? "configured") + " (may incur charges)"
      : (services.problem ?? "not configured · Settings > Models > Image generation model")
  };
}
