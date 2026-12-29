import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { imageSize } from "image-size";
import { isUnsplashImage, type StockId } from "../kit/prototype/stock.js";
import { designRaster } from "../kit/attachments/image.js";
import { listTaskArtifacts, resolveTaskArtifact } from "./artifact-store.js";
import { readTaskInput, taskImageIds } from "./input-store.js";
import { pathParts } from "./contained-path.js";
import { recordImage, object, type Source, type Props } from "./design-document.js";
import { imageAddress, downloadImage, availableLibraries, type ImageServices } from "./design-providers.js";
import type { PhotoOrientation, StockPhoto } from "./design-stock.js";
import type { buildScene } from "../kit/prototype/scene.js";
import type { Task } from "./prototype.js";

const imageName = /\.(png|jpe?g|webp|avif)$/i;
const limit = 12 * 1024 * 1024;
type ImageInfo = NonNullable<Source["images"]>[string];
export type Generation = { kind: "stock" | "ai"; query: string; provider?: StockId };
export type ImageJob = {
  orientation?: PhotoOrientation;
  provider?: StockId;
  key: string;
  nodes: Set<string>;
  request: string;
  kind: ImageInfo["kind"];
};

export async function imageCatalog(task: Task) {
  const inputs = await taskImageIds(join(task.workspaceRoot, task.taskId));
  return [
    ...inputs,
    ...(await listTaskArtifacts(task)).flatMap((f) =>
      imageName.test(f.relativePath) ? ["./" + f.relativePath] : []
    )
  ].slice(0, 100);
}
function scan(value: unknown, visit: (item: Props, url: string) => void) {
  if (Array.isArray(value)) for (const item of value) scan(item, visit);
  else if (object(value)) {
    if (value.type === "image" && typeof value.url === "string") visit(value, value.url);
    else for (const item of Object.values(value)) scan(item, visit);
  }
}
function prune(source: Source, used: Set<string>) {
  for (const field of ["media", "images"] as const) {
    const items = source[field];
    if (!items) continue;
    for (const key of Object.keys(items)) if (!used.has(key)) delete items[key];
    if (!Object.keys(items).length) delete source[field];
  }
}
function externalName(url: string) {
  try {
    const address = new URL(imageAddress(url));
    return address.origin + address.pathname;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return "invalid URL";
  }
}

// Convert new input into inert keys before the first save. Resource requests
// belong to this call only. Reopening a file never repeats a search or generation.
export function prepareMedia(source: Source, touched: Set<string>, generations: Map<string, Generation>) {
  const used = new Set<string>();
  const jobs = new Map<string, ImageJob>();
  const resources = Object.entries(source.resources ?? {}).map(([id, props]) => ({ id, props }));
  for (const node of [...resources, ...source.nodes])
    scan(node.props, (paint, url) => {
      if (paint.mode === "fill") paint.mode = "cover";
      if (paint.mode === "fit") paint.mode = "contain";
      const pinned =
        source.resources && Object.hasOwn(source.resources, url) ? source.resources[url] : undefined;
      if (pinned) {
        paint.url = pinned.url;
        for (const job of jobs.values()) if (job.key === pinned.url) job.nodes.add(node.id);
        used.add(pinned.url);
        return;
      }
      const embedded = source.media && Object.hasOwn(source.media, url);
      if (embedded || (source.images && Object.hasOwn(source.images, url)) || !touched.has(node.id)) {
        used.add(url);
        return;
      }
      if (!url.trim() || url.length > 8192 || url.startsWith("$"))
        throw new Error(
          "Use an image from Assets() such as ./hero.png or attachment:<uploadId>, an asset ID or a public HTTPS URL."
        );
      const generation = generations.get(url);
      const kind =
        generation?.kind ??
        (url.startsWith("attachment:") ? "attachment" : /^[a-z]+:/i.test(url) ? "https" : "artifact");
      if (kind === "artifact") artifactName(url);
      if (kind === "https" && !/^https:\/\//i.test(url))
        throw new Error("Only public HTTPS URLs or current task images are supported.");
      if (kind === "attachment" && !/^attachment:upload-[a-f0-9-]{36}$/.test(url))
        throw new Error("Choose an image listed by Assets().");
      const request = generation?.query ?? url;
      const { width, height }: Props = node.props;
      const orientation =
        kind === "stock" && typeof width === "number" && typeof height === "number" && width > 0 && height > 0
          ? width > height * 1.15
            ? "landscape"
            : height > width * 1.15
              ? "portrait"
              : "square"
          : undefined;
      const provider = generation?.provider;
      const token = JSON.stringify([kind, provider, orientation, request]);
      let job = jobs.get(token);
      if (!job) {
        const key = "pending_" + randomBytes(12).toString("hex");
        job = { kind, key, request, provider, orientation, nodes: new Set() };
        source.images ??= {};
        source.images[key] = {
          kind,
          provider,
          status: "pending",
          source: kind === "https" ? externalName(url) : request
        };
        jobs.set(token, job);
      }
      paint.url = job.key;
      job.nodes.add(node.id);
      used.add(job.key);
    });
  prune(source, used);
  return [...jobs.values()];
}
export async function localImage(task: Task, url: string) {
  return localFile(task, url, "image");
}
export async function localFile(task: Task, url: string, kind: "image" | "font") {
  const max = kind === "image" ? limit : 4 * 1024 * 1024;
  if (url.startsWith("attachment:")) {
    const { file, bytes } = await readTaskInput(
      join(task.workspaceRoot, task.taskId),
      url.slice("attachment:".length)
    );
    if (bytes.length > max) throw new Error("Attachment exceeds the " + kind + " size limit.");
    if (kind === "image" && file.kind !== "image") throw new Error("Choose an image attachment.");
    return bytes;
  }
  const path = kind === "image" ? artifactName(url) : url.replace(/^\.\//, "");
  if (
    kind === "font" &&
    (!/\.(woff2|ttf|otf)$/i.test(path) ||
      path.includes(":") ||
      pathParts(path).some((p) => p.startsWith(".")))
  )
    throw new Error("Choose a WOFF2, TTF or OTF task artifact.");
  const { absolutePath, stat } = await resolveTaskArtifact({ ...task, relativePath: path });
  if (stat.size > max) throw new Error(kind === "image" ? "Image exceeds 12 MiB." : "Font exceeds 4 MiB.");
  const handle = await open(absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const bytes = Buffer.alloc(stat.size);
    if (
      (await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== stat.size ||
      (await handle.stat()).size !== stat.size
    )
      throw new Error("Image changed while reading.");
    return bytes;
  } finally {
    await handle.close();
  }
}

async function raster(bytes: Buffer) {
  if (!bytes.length || bytes.length > limit) throw new Error("Image exceeds 12 MiB.");
  const { width, height, type } = imageSize(bytes);
  if (
    !type ||
    !["png", "jpg", "webp", "avif"].includes(type) ||
    !width ||
    !height ||
    width * height > 32_000_000
  )
    throw new Error("Use PNG, JPEG, WebP or AVIF up to 32 megapixels.");
  const decoded = await designRaster(bytes, "image/" + (type === "jpg" ? "jpeg" : type));
  const data = "data:" + decoded.mimeType + ";base64," + decoded.data.toString("base64");
  if (data.length > 8388608) throw new Error("Encoded image exceeds 6 MiB.");
  const asset = "asset_" + createHash("sha256").update(decoded.data).digest("hex");
  return { data, asset, width: decoded.width, height: decoded.height };
}
export type Selected = { onUse?: StockPhoto["onUse"]; preview?: string };
type Outcome = Selected & {
  job: ImageJob;
  image?: Awaited<ReturnType<typeof raster>>;
  error?: string;
  credit?: string;
  href?: string;
  provider?: string;
  fallback?: string;
};

function describe(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  // No provider response bodies, auth headers, signed URLs or filesystem paths.
  if (
    /^(?:Use PNG|Wikimedia Commons search|Image (?:service HTTP|exceeds|response too large)|Encoded image|Use a public HTTPS|visit refuses|Expected a raster|Too many image redirects|Choose an image)/.test(
      message
    )
  )
    return message.slice(0, 240);
  return "Image unavailable or invalid. Use another query, a public HTTPS image or Assets().";
}
async function fetchOne(
  task: Task,
  job: ImageJob,
  services: ImageServices,
  outer?: AbortSignal
): Promise<Outcome> {
  const { kind, request } = job;
  const timeout = AbortSignal.timeout(kind === "ai" ? 90000 : 16000);
  const signal = outer ? AbortSignal.any([outer, timeout]) : timeout;
  signal.throwIfAborted();
  try {
    if (kind === "artifact" || kind === "attachment")
      return { job, image: await raster(await localImage(task, request)) };
    if (kind === "ai") {
      if (!services.generate)
        return {
          job,
          error:
            services.problem ??
            "AI image generation is not configured. Choose an Image generation model in Settings > Models, or use stock or Assets()."
        };
      return {
        job,
        provider: services.model?.slice(0, 120) ?? "configured AI",
        image: await raster(await services.generate(request, signal))
      };
    }
    if ((kind === "stock" ? (services.stockOnline ?? services.online) : services.online) === false)
      return { job, error: "Web access for images is off. Use Assets()." };
    const download = services.download ?? downloadImage;
    if (kind === "https") return { job, image: await raster(await download(imageAddress(request), signal)) };
    const available = availableLibraries(services);
    const candidates = available.filter((item) => !job.provider || job.provider === item.id);
    if (!candidates.length)
      return {
        job,
        error:
          (job.provider ?? "Stock search") +
          " unavailable. Check Settings > Tools > Stock images." +
          (available.length ? " Available: " + available.map((item) => item.id).join(", ") : "")
      };
    const failures: string[] = [];
    for (const [index, { id, label, lookup }] of candidates.entries()) {
      const left = candidates.length - index;
      const searchSignal =
        left === 1
          ? signal
          : AbortSignal.any([signal, AbortSignal.timeout(Math.floor(15000 / candidates.length))]);
      let failure = "No match. Try a shorter subject or Assets().";
      try {
        const found = await lookup(request, searchSignal, job.orientation);
        searchSignal.throwIfAborted();
        for (const { url, credit, href, onUse } of found.slice(0, 3)) {
          try {
            const remote = id === "unsplash";
            if (remote && !isUnsplashImage(url)) continue;
            const image = await raster(await download(imageAddress(url), searchSignal));
            searchSignal.throwIfAborted();
            // Persist the exact Unsplash CDN URL, including its API tracking
            // parameters. The temporary decode only feeds this call's checks.
            const linked = remote
              ? { ...image, data: url, asset: "asset_" + createHash("sha256").update(url).digest("hex") }
              : image;
            return {
              job,
              image: linked,
              provider: label,
              credit: credit?.slice(0, 500),
              href: href && !remote ? externalName(href) : href,
              onUse,
              preview: remote ? image.data : undefined,
              fallback: failures.length ? failures.join(" · ").slice(0, 280) : undefined
            };
          } catch (error) {
            searchSignal.throwIfAborted();
            failure = describe(error);
          }
        }
      } catch (error) {
        signal.throwIfAborted();
        failure = searchSignal.aborted ? "Timed out." : describe(error);
      }
      failures.push(label + ": " + failure);
    }
    return { job, error: failures.join(" · ").slice(0, 260) };
  } catch (error) {
    outer?.throwIfAborted();
    return { job, error: timeout.aborted ? "Image request timed out." : describe(error) };
  }
}
export async function loadImages(
  task: Task,
  jobs: ImageJob[],
  services: ImageServices,
  signal?: AbortSignal
) {
  const outcomes: Outcome[] = [];
  // Avoid a burst of requests or unbounded image decodes from one script.
  let bytes = 0;
  for (let start = 0; start < jobs.length; start += 3) {
    const group = jobs.slice(start, start + 3);
    const results = await Promise.all(
      group.map((job) =>
        start < 12 && bytes < 32 * 1024 * 1024
          ? fetchOne(task, job, services, signal)
          : Promise.resolve<Outcome>({ job, error: "Image budget reached. Request this asset separately." })
      )
    );
    for (const item of results) {
      bytes += item.preview?.length ?? item.image?.data.length ?? 0;
      outcomes.push(item);
    }
  }
  return outcomes;
}

// Resolve just the requested artwork. A single-layer export clones that
// subtree. A screenshot also sees its background and any overlapping layers.
export function linkedPhotos(scene: ReturnType<typeof buildScene>, ids: string[], screenshot = false) {
  const photos = new Set<string>();
  const { doc, graph } = scene;
  if (!doc.media) return photos;
  const selected = new Set(ids);
  const regions = new Map<string, ReturnType<typeof graph.getAbsoluteBounds>[]>();
  if (screenshot)
    for (const id of ids) {
      if (!scene.layers.has(id)) continue;
      let node = graph.getNode(id);
      while (node?.parentId && !scene.specs.has(node.id)) node = graph.getNode(node.parentId);
      if (node) {
        const rects = regions.get(node.id) ?? [];
        rects.push(graph.getAbsoluteBounds(id));
        regions.set(node.id, rects);
      }
    }
  for (const board of doc.boards) {
    const whole = !ids.length || selected.has(board.id);
    const rects = regions.get(board.id);
    for (const node of [board, ...board.layers]) {
      if ("parent" in node && node.parent && selected.has(node.parent)) selected.add(node.id);
      for (const paints of [node.paints, node.strokePaints])
        for (const paint of paints ?? []) {
          if (paint.type !== "image" || paint.enabled === false) continue;
          const url = doc.media[paint.url];
          if (!isUnsplashImage(url)) continue;
          if (!whole && !selected.has(node.id)) {
            if (!rects) continue;
            const box = graph.getAbsoluteBounds(node.id);
            if (
              !rects.some(
                (r) =>
                  box.x < r.x + r.width &&
                  box.x + box.width > r.x &&
                  box.y < r.y + r.height &&
                  box.y + box.height > r.y
              )
            )
              continue;
          }
          photos.add(url);
        }
    }
  }
  return photos;
}

// Only the host fetches remote images during a render. Re-use pixels
// from this call, never re-run a search or report another selection.
export async function stockPreviews(
  urls: Set<string>,
  selected: Map<string, Selected> | undefined,
  services: ImageServices | undefined,
  signal?: AbortSignal
) {
  const images = new Map<string, string>();
  let size = 0;
  const timeout = AbortSignal.timeout(12000);
  const request = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const pending: string[] = [];
  const online = services?.stockOnline ?? services?.online;
  const budget = 32 * 1024 * 1024;
  let limited = false;
  for (const url of urls) {
    const data = selected?.get(url)?.preview;
    if (data) {
      images.set(url, data);
      size += data.length;
    } else if (online) pending.push(url);
  }
  const download = services?.download ?? downloadImage;
  for (let i = 0; i < pending.length && !request.aborted; i += 3) {
    if (size >= budget || i >= 48) {
      limited = true;
      break;
    }
    await Promise.all(
      pending.slice(i, i + 3).map(async (url) => {
        try {
          const { data } = await raster(await download(url, request));
          if (size + data.length <= budget) {
            images.set(url, data);
            size += data.length;
          } else limited = true;
        } catch (error) {
          signal?.throwIfAborted();
          if (!(error instanceof Error)) throw error;
          // Report missing originals without exposing URLs.
        }
      })
    );
  }
  signal?.throwIfAborted();
  const missing = urls.size - images.size;
  const reason = limited
    ? "Render fewer boards per call (48 downloads or 32 MiB)."
    : online
      ? "Check the connection and retry."
      : "The host is offline.";
  return {
    images,
    warning: missing ? String(missing) + " online Unsplash image(s) unavailable. " + reason : undefined
  };
}

// A late result must still match both the target identity and the exact paint.
export type KeptImage = { node: string; error: string; asset: string };

export function applyImages(
  source: Source,
  outcomes: Outcome[],
  before?: Source,
  kept?: KeptImage[],
  selected?: Map<string, Selected>
) {
  const touched = new Set<string>();
  const used = new Set<string>();
  const byKey = new Map(outcomes.map((o) => [o.job.key, o]));
  const previous = new Map(before?.nodes.map((node) => [node.id, node.props.fill]));
  // A single lookup can feed several paints. Its first failed target must
  // not mask the rest of the group when deciding which old photos to keep.
  const pending = new Set(
    outcomes.filter((o) => source.images?.[o.job.key]?.status === "pending").map((o) => o.job.key)
  );
  let bytes = Object.values(source.media ?? {}).reduce((n, data) => n + data.length, 0);
  const resources = Object.entries(source.resources ?? {}).map(([id, props]) => ({ id, props }));
  for (const node of [...resources, ...source.nodes])
    scan(node.props, (paint, key) => {
      const result = byKey.get(key);
      const info = source.images?.[key];
      if (!result || !result.job.nodes.has(node.id) || !pending.has(key) || !info || !source.images) {
        used.add(key);
        return;
      }
      touched.add(node.id);
      const { image, credit, href, provider, fallback } = result;
      if (image && (source.media?.[image.asset] || bytes + image.data.length <= 32 * 1024 * 1024)) {
        const { data, asset, width, height } = image;
        source.media ??= {};
        if (!source.media[asset]) bytes += data.length;
        source.media[asset] = data;
        if (result.onUse || result.preview)
          selected?.set(data, { onUse: result.onUse, preview: result.preview });
        recordImage(source, asset, {
          ...info,
          status: "ready",
          asset,
          width,
          height,
          credit,
          href,
          provider,
          fallback
        });
        paint.url = asset;
        used.add(asset);
      } else {
        const error = result.error ?? "Images exceed 32 MiB. Use fewer images.";
        // A failed replacement must not erase an already usable photo. Only
        // restore an exact, single-image fill on this still-pending target.
        const prior = previous.get(node.id);
        if (
          "fill" in node.props &&
          node.props.fill === paint &&
          object(prior) &&
          prior.type === "image" &&
          typeof prior.url === "string"
        ) {
          const asset = prior.url;
          const original = before?.images?.[asset];
          const data = before?.media?.[asset];
          if (
            data &&
            original?.status === "ready" &&
            (source.media?.[asset] || bytes + data.length <= 32 * 1024 * 1024)
          ) {
            source.media ??= {};
            if (!source.media[asset]) bytes += data.length;
            source.media[asset] = data;
            recordImage(source, asset, original);
            node.props.fill = structuredClone(prior);
            used.add(asset);
            kept?.push({ node: node.id, error, asset });
            return;
          }
        }
        source.images[key] = { ...info, status: "failed", error };
        used.add(key);
      }
    });
  prune(source, used);
  return touched;
}

export function mediaSummary(source: Source, prior?: Source) {
  const images = Object.entries(source.images ?? {});
  if (!images.length) return {};
  const missing = images.filter(([, img]) => img.status !== "ready");
  const recent = [...missing, ...images.filter(([, img]) => img.status === "ready")]
    .filter(([key, info]) => !prior || prior.images?.[key]?.status !== info.status)
    .slice(0, 10);
  if (!recent.length) return { mediaPending: missing.length };
  const targets = new Map(recent.map(([key]) => [key, new Set<string>()]));
  for (const node of source.nodes) scan(node.props, (_, key) => targets.get(key)?.add(node.id));
  for (const [id, res] of Object.entries(source.resources ?? {})) targets.get(res.url)?.add(id);
  return {
    mediaPending: missing.length,
    images: recent.map(([key, info]) => ({
      nodes: [...targets.get(key)!].slice(0, 8),
      key,
      status: info.status,
      source: info.source.slice(0, 120),
      provider: info.provider,
      ...(isUnsplashImage(source.media?.[key]) ? { requiresConnection: true } : {}),
      fallback: info.fallback,
      credit: info.credit,
      href: info.href,
      error: info.error,
      width: info.width,
      height: info.height
    }))
  };
}

function artifactName(url: string) {
  const path = url.replace(/^\.\//, "");
  if (!imageName.test(path) || path.includes(":") || pathParts(path).some((part) => part.startsWith(".")))
    throw new Error("Choose an image listed by Assets().");
  return path;
}
