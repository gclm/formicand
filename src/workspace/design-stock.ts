import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isUnsplashImage } from "../kit/prototype/stock.js";
import { atomicWrite } from "../storage/atomic-file.js";
import { withFileLock } from "../storage/file-lock.js";
import { object } from "./design-document.js";

export type PhotoOrientation = "landscape" | "portrait" | "square";
export interface StockPhoto {
  url: string;
  href?: string;
  credit?: string;
  onUse?: (signal: AbortSignal) => Promise<void>;
}
export type StockLookup = (
  query: string,
  signal: AbortSignal,
  orientation?: PhotoOrientation
) => Promise<StockPhoto[]>;
type Search = (url: URL, signal: AbortSignal, headers?: Record<string, string>) => Promise<unknown>;

export function unsplashSearch(accessKey: string, search: Search): StockLookup {
  const auth = { authorization: "Client-ID " + accessKey, "accept-version": "v1" };
  return async (query, signal, orientation) => {
    const request = new URL("https://api.unsplash.com/search/photos");
    request.searchParams.set("query", query);
    request.searchParams.set("per_page", "10");
    request.searchParams.set("content_filter", "high");
    if (orientation)
      request.searchParams.set("orientation", orientation === "square" ? "squarish" : orientation);
    const result = await search(request, signal, auth);
    if (!object(result) || !Array.isArray(result.results)) return [];
    return result.results.flatMap((photo: unknown) => {
      if (
        !object(photo) ||
        !object(photo.user) ||
        !object(photo.urls) ||
        !object(photo.links) ||
        !isUnsplashImage(photo.urls.regular) ||
        typeof photo.id !== "string" ||
        !/^[\w-]{1,80}$/.test(photo.id) ||
        typeof photo.user.username !== "string" ||
        !/^[\w.-]{1,100}$/.test(photo.user.username) ||
        typeof photo.links.download_location !== "string" ||
        !URL.canParse(photo.links.download_location)
      )
        return [];
      // Only notify the API about an actual, persisted selection. Never send
      // the access key to an arbitrary link from the search response.
      const track = new URL(photo.links.download_location);
      if (
        track.origin !== "https://api.unsplash.com" ||
        track.username ||
        track.password ||
        track.pathname !== "/photos/" + photo.id + "/download" ||
        track.hash
      )
        return [];
      const name =
        typeof photo.user.name === "string" && photo.user.name.trim()
          ? photo.user.name.trim()
          : photo.user.username;
      const href =
        "https://unsplash.com/@" + photo.user.username + "?utm_source=formicand&utm_medium=referral";
      return [
        {
          url: photo.urls.regular,
          credit: name.slice(0, 160) + " · Unsplash",
          href,
          onUse: async (used: AbortSignal) => {
            await search(track, used, auth);
          }
        }
      ];
    });
  };
}

// Only keep display fields, including when reading an untrusted local cache.
function pixabayHits(hits: unknown) {
  if (!Array.isArray(hits)) return [];
  return hits.slice(0, 10).flatMap((hit: unknown) => {
    if (
      !object(hit) ||
      typeof hit.user !== "string" ||
      typeof hit.pageURL !== "string" ||
      !/^https:\/\/pixabay\.com\/[\w%./-]+\/?$/i.test(hit.pageURL) ||
      hit.pageURL.length > 1024
    )
      return [];
    const url = hit.largeImageURL ?? hit.webformatURL;
    if (
      typeof url !== "string" ||
      url.length > 2048 ||
      !/^https:\/\/(?:pixabay\.com\/get|cdn\.pixabay\.com\/photo)\/[\w%./-]+$/i.test(url)
    )
      return [];
    return [{ user: hit.user.slice(0, 160), pageURL: hit.pageURL, largeImageURL: url }];
  });
}

type CacheEntry = { id: string; time: number; hits: ReturnType<typeof pixabayHits> };
const cacheLifetime = 24 * 60 * 60 * 1000;
async function readCache(path: string): Promise<CacheEntry[]> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (
      error instanceof SyntaxError ||
      (error instanceof Error && "code" in error && error.code === "ENOENT")
    )
      return [];
    throw error;
  }
  if (!Array.isArray(raw)) return [];
  const now = Date.now();
  return raw.slice(0, 256).flatMap((row: unknown) => {
    if (
      !object(row) ||
      typeof row.id !== "string" ||
      !/^[0-9a-f]{64}$/.test(row.id) ||
      typeof row.time !== "number" ||
      row.time > now ||
      now - row.time >= cacheLifetime ||
      !Array.isArray(row.hits)
    )
      return [];
    return [{ id: row.id, time: row.time, hits: pixabayHits(row.hits) }];
  });
}

export function pixabaySearch(key: string, search: Search, cache?: string): StockLookup {
  let memory: CacheEntry[] = [];
  return async (query, signal, orientation) => {
    const request = new URL("https://pixabay.com/api/");
    request.searchParams.set("q", Array.from(query).slice(0, 100).join(""));
    request.searchParams.set("per_page", "10");
    request.searchParams.set("safesearch", "true");
    if (orientation && orientation !== "square")
      request.searchParams.set("orientation", orientation === "landscape" ? "horizontal" : "vertical");
    if (/[\u4e00-\u9fff]/u.test(query)) request.searchParams.set("lang", "zh");
    // Pixabay requires a 24-hour search cache. The host cache stores neither
    // user search terms nor credentials. CDN images are embedded on selection.
    const id = createHmac("sha256", key).update(request.search).digest("hex");
    const lookup = async () => {
      signal.throwIfAborted();
      const entries = cache
        ? await readCache(cache)
        : memory.filter((entry) => Date.now() - entry.time < cacheLifetime);
      const found = entries.find((entry) => entry.id === id);
      if (found) return found.hits;
      request.searchParams.set("key", key);
      const result = await search(request, signal);
      if (!object(result) || !Array.isArray(result.hits)) throw new Error("Invalid Pixabay response.");
      const hits = pixabayHits(result.hits);
      const current = { id, time: Date.now(), hits };
      if (cache) {
        // Searches for different queries may run in parallel. The shared
        // cache is locked only for an atomic merge, never during a request.
        await withFileLock(
          cache,
          async () => {
            const latest = await readCache(cache);
            await atomicWrite(cache, JSON.stringify([current, ...latest.slice(0, 255)]), { mode: 0o600 });
          },
          { timeoutMs: 2000 }
        );
      } else memory = [current, ...memory.slice(0, 255)];
      return hits;
    };
    const hits = cache ? await withFileLock(cache + "." + id, lookup, { timeoutMs: 6500 }) : await lookup();
    return hits.map((hit) => ({
      url: hit.largeImageURL,
      href: hit.pageURL,
      credit: hit.user + " · Pixabay"
    }));
  };
}
