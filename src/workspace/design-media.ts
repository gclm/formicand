import { currentSampler } from "../kit/prototype/legacy.js";
import { backgroundSampler, localSampler, objectSampler } from "../kit/prototype/surface.js";
import { inputLayerSchema, type Board, type Layer } from "../kit/prototype/schema.js";
import { Check } from "typebox/value";
import { shaderProgram } from "./design-samplers.js";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { imageSize } from "image-size";
import { isUnsplashImage, type StockId } from "../kit/prototype/stock.js";
import { visualBounds } from "../kit/prototype/visual-bounds.js";
import { convertToPng, designRaster } from "../kit/attachments/image.js";
import { PNG } from "pngjs";
import { listTaskArtifacts, resolveTaskArtifact } from "./artifact-store.js";
import { readTaskInput, taskImageIds } from "./input-store.js";
import { pathParts } from "./contained-path.js";
import { recordImage, object, type Source, type Props } from "./design-document.js";
import { imageAddress, downloadImage, availableLibraries, type ImageServices } from "./design-providers.js";
import type { PhotoOrientation, StockPhoto } from "./design-stock.js";
import type { buildScene } from "../kit/prototype/scene.js";
import { ImageServiceError, type ImageDiagnostic } from "./design-image-error.js";
import type { Task } from "./prototype.js";
import type { Artwork, drawArtwork } from "./design-artwork.js";

const imageName = /\.(png|jpe?g|webp|avif)$/i;
const limit = 12 * 1024 * 1024;
type ImageInfo = NonNullable<Source["images"]>[string];
export type Generation = {
  kind: "stock" | "ai" | "remove-background" | "replace-background";
  query: string;
  provider?: StockId;
  source?: string;
  prior?: unknown;
};
export type ImageJob = {
  orientation?: PhotoOrientation;
  provider?: StockId;
  key: string;
  nodes: Set<string>;
  request: string;
  kind: ImageInfo["kind"];
  input?: { path: string; embedded?: string };
  artwork?: Artwork;
  priorFills?: Map<string, unknown>;
  failure?: { info: ImageInfo; nodes: Set<string>; diagnostic?: ImageDiagnostic };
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
function scan(
  source: Source,
  value: unknown,
  visit: (item: Props, url: string, priorSampler?: string) => void,
  prior?: unknown,
  scope: "node" | "paint" | "overrides" | "other" = "node"
) {
  if (Array.isArray(value))
    for (const [i, item] of value.entries())
      scan(source, item, visit, Array.isArray(prior) ? prior[i] : undefined, scope);
  else if (object(value)) {
    if (value.type === "image" && typeof value.url === "string") visit(value, value.url);
    else if (value.type === "shader") {
      if (scope !== "paint") return;
      const { uniforms, samplers } = shaderProgram(source, value);
      const previous =
        object(prior) && prior.type === "shader" && prior.url === value.url && object(prior.uniforms)
          ? prior.uniforms
          : undefined;
      for (const name of samplers) {
        const url = currentSampler(uniforms[name]);
        if (url !== uniforms[name]) uniforms[name] = url;
        if (typeof url !== "string" || localSampler(url) || url.startsWith("$")) continue;
        const image = { url };
        const asset = previous?.[name];
        visit(image, url, typeof asset === "string" ? asset : undefined);
        if (image.url !== url) uniforms[name] = image.url;
      }
    } else
      for (const [key, item] of Object.entries(value)) {
        if (key === "metadata" || key === "context") continue;
        // A script input, annotation or arbitrary data object cannot request textures.
        const next =
          scope === "overrides" || (scope === "node" && key === "children")
            ? "node"
            : scope === "node" && key === "descendants"
              ? "overrides"
              : scope === "node" && ["fill", "stroke", "effect"].includes(key)
                ? "paint"
                : "other";
        scan(source, item, visit, object(prior) ? prior[key] : undefined, next);
      }
  }
}
function prune(source: Source, used: Set<string>) {
  // Keep embedded choices for inactive themes and the inputs of a script
  // even when its current output has no layer using that image.
  function keep(value: unknown) {
    if (typeof value === "string" && source.media && Object.hasOwn(source.media, value)) used.add(value);
    else if (Array.isArray(value)) value.forEach(keep);
    else if (object(value)) Object.values(value).forEach(keep);
  }
  keep(source.variables);
  for (const node of source.nodes) if (node.props.type === "script") keep(node.props.inputs);
  // A transformed image can replace its only source layer. Keep its original
  // reachable for another crop or edit, but never pin unrelated assets.
  for (const key of used) {
    const original = source.images?.[key]?.original;
    if (original) used.add(original);
  }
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
    scan(source, node.props, (paint, url) => {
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
      if (!generation && url.startsWith("generation:"))
        throw new Error("Use the resolved image fill from Get(id). Temporary URLs expire after the batch.");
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
      const token = JSON.stringify([kind, provider, orientation, request, generation?.source]);
      let job = jobs.get(token);
      if (!job) {
        const key = "pending_" + randomBytes(12).toString("hex");
        job = { kind, key, request, provider, orientation, nodes: new Set() };
        const path = generation?.source;
        if (path) {
          const embedded = Object.hasOwn(source.media ?? {}, path) ? source.media?.[path] : undefined;
          if (embedded && !embedded.startsWith("data:image/"))
            throw new Error("Choose an embedded image or task image for background edits.");
          if (!embedded && !/^attachment:upload-[a-f0-9-]{36}$/.test(path)) artifactName(path);
          job.input = { path, embedded };
        }
        source.images ??= {};
        source.images[key] = {
          kind,
          provider,
          ...(job.input?.embedded ? { original: job.input.path } : {}),
          status: "pending",
          source: kind === "https" ? externalName(url) : request
        };
        jobs.set(token, job);
      }
      if (generation?.prior !== undefined && "fill" in node.props && node.props.fill === paint)
        (job.priorFills ??= new Map()).set(node.id, generation.prior);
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

function rasterType(bytes: Buffer) {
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
  return "image/" + (type === "jpg" ? "jpeg" : type);
}
export async function sanitizedPng(bytes: Buffer) {
  return convertToPng(bytes, rasterType(bytes));
}
async function raster(bytes: Buffer) {
  const decoded = await designRaster(bytes, rasterType(bytes));
  const data = "data:" + decoded.mimeType + ";base64," + decoded.data.toString("base64");
  if (data.length > 8388608) throw new Error("Encoded image exceeds 6 MiB.");
  const asset = "asset_" + createHash("sha256").update(decoded.data).digest("hex");
  return { data, asset, width: decoded.width, height: decoded.height };
}
export type Selected = { onUse?: StockPhoto["onUse"]; preview?: string };
type Outcome = Selected & {
  job: ImageJob;
  vector?: Awaited<ReturnType<typeof drawArtwork>>;
  image?: Awaited<ReturnType<typeof raster>>;
  error?: string;
  diagnostic?: ImageDiagnostic;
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
  const timeout = AbortSignal.timeout(kind === "ai" || job.input ? 90000 : 16000);
  const signal = outer ? AbortSignal.any([outer, timeout]) : timeout;
  signal.throwIfAborted();
  try {
    if (kind === "artifact" || kind === "attachment")
      return { job, image: await raster(await localImage(task, request)) };
    if (kind === "remove-background" || kind === "replace-background") {
      if (!services.edit || !job.input)
        return {
          job,
          error:
            services.problem ?? "Image editing is not configured. Select a model supporting Images edits."
        };
      const { embedded, path } = job.input;
      const bytes = embedded
        ? Buffer.from(embedded.slice(embedded.indexOf(",") + 1), "base64")
        : await localImage(task, path);
      const png = await sanitizedPng(bytes);
      if (png.length > limit) return { job, error: "Image exceeds 12 MiB. Choose a smaller subject." };
      signal.throwIfAborted();
      const output = await services.edit(png, kind === "replace-background" ? request : undefined, signal);
      signal.throwIfAborted();
      if (kind === "remove-background") {
        const { data } = PNG.sync.read(await sanitizedPng(output));
        let transparent = false,
          visible = false;
        for (let i = 3; i < data.length && !(transparent && visible); i += 4) {
          if (data[i] < 32) transparent = true;
          if (data[i] >= 128) visible = true;
        }
        if (!(transparent && visible))
          return { job, error: "Image edit did not return a visible subject on transparency." };
      }
      return {
        job,
        image: await raster(output),
        provider: services.model?.slice(0, 120) ?? "configured Images edits"
      };
    }
    if (kind === "ai") {
      if (!services.generate)
        return {
          job,
          error:
            services.problem ??
            "AI image generation is not configured. Choose an Image generation model in Settings > Models, or use stock or Assets()."
        };
      const bytes = await services.generate(request, signal);
      signal.throwIfAborted();
      const provider = services.model?.slice(0, 120) ?? "configured AI";
      if (job.artwork) {
        const { drawArtwork } = await import("./design-artwork.js");
        try {
          return { job, provider, vector: await drawArtwork(job.artwork, bytes) };
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          return {
            job,
            error: "Cannot extract editable paths. Use simpler solid shapes and a clear background."
          };
        }
      }
      return { job, provider, image: await raster(bytes) };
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
    if (error instanceof ImageServiceError)
      return {
        job,
        error: error.message,
        diagnostic: error.diagnostic,
        provider: services.model?.slice(0, 120)
      };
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

// The offline viewer mounts complete boards before clipping a layer export.
// A shader can read its underpaint, its whole subtree, or the visible layers
// painted before it. HTML/SVG preserve ordinary image links, but these inputs
// must already have pixels when the browser bakes the shader.
export function linkedPhotos(
  scene: ReturnType<typeof buildScene>,
  ids: string[],
  screenshot = false,
  options?: { external?: Set<string>; includeHidden: boolean }
) {
  const photos = new Set<string>();
  const { doc, graph } = scene;
  if (!doc.media) return photos;
  const media = doc.media;
  const selected = new Set(ids);
  const regions = new Map<string, ReturnType<typeof visualBounds>[]>();
  if (screenshot)
    for (const id of ids) {
      if (!scene.layers.has(id)) continue;
      let node = graph.getNode(id);
      while (node?.parentId && !scene.specs.has(node.id)) node = graph.getNode(node.parentId);
      if (node) {
        const rects = regions.get(node.id) ?? [];
        rects.push(visualBounds(graph, id));
        regions.set(node.id, rects);
      }
    }
  for (const board of doc.boards) {
    if (board.hidden) continue;
    const whole = !ids.length || selected.has(board.id);
    if (!whole && !board.layers.some((layer) => selected.has(layer.id))) continue;
    const rects = regions.get(board.id);
    const prior = new Set<string>();
    function overlaps(id: string) {
      if (!rects) return false;
      const box = visualBounds(graph, id);
      return rects.some(
        (r) =>
          box.x < r.x + r.width &&
          box.x + box.width > r.x &&
          box.y < r.y + r.height &&
          box.y + box.height > r.y
      );
    }
    function visit(node: Board | Layer, included: boolean, capture: boolean) {
      if (node.hidden && options && !options.includeHidden) return;
      included ||= selected.has(node.id);
      const underpaint = new Set<string>();
      for (const group of [node.paints, node.strokePaints, node.effects]) {
        for (const paint of group ?? []) {
          if (paint.enabled === false) continue;
          if (paint.type === "image") {
            const url = media[paint.url];
            if (isUnsplashImage(url)) underpaint.add(url);
          }
          if (paint.type !== "shader") continue;
          const effect = group === node.effects;
          if (effect && ((paint.opacity ?? 1) < 1 || (paint.blendMode ?? "normal") !== "normal"))
            capture = true;
          for (const input of Object.values(paint.uniforms ?? {})) {
            if (typeof input !== "string") continue;
            if (input === backgroundSampler) {
              for (const url of prior) photos.add(url);
              prior.clear();
            } else if (input === objectSampler) {
              if (effect) capture = true;
              else for (const url of underpaint) photos.add(url);
            } else if (isUnsplashImage(media[input])) photos.add(media[input]);
          }
        }
      }
      if (underpaint.size) {
        const visible = included || overlaps(node.id);
        for (const url of underpaint) {
          if (visible) (options?.external ?? photos).add(url);
          if (capture) photos.add(url);
          prior.add(url);
        }
      }
      for (const child of graph.getChildren(node.id)) {
        const layer = scene.layers.get(child.id);
        if (layer) visit(layer, included, capture);
      }
    }
    visit(board, whole, false);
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

// The fallback may have been authored and replaced within a single batch.
// Only reinstate self-contained paints or a current color token. Image fills
// need their original bytes and credits, handled separately below.
function restorablePaint(source: Source, fill: unknown) {
  if (typeof fill === "string") {
    if (["black", "white", "transparent", "none"].includes(fill)) return true;
    const token = fill.startsWith("$") && source.variables[fill.slice(1)];
    return (object(token) && token.type === "color") || Check(inputLayerSchema.properties.fill, fill);
  }
  const paints = (Array.isArray(fill) ? fill : [fill]).map((p) =>
    typeof p === "string" ? { type: "color", color: p } : p
  );
  return (
    paints.every((p) => object(p) && (p.type === "color" || p.type === "gradient")) &&
    Check(inputLayerSchema.properties.paints, paints)
  );
}

// A late result must still match both the target identity and the exact paint.
export type KeptImage = { node: string; error: string; asset: string; diagnostic?: ImageDiagnostic };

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
  const previous = new Map(before?.nodes.map((node) => [node.id, node.props]));
  // A single lookup can feed several paints. Its first failed target must
  // not mask the rest of the group when deciding which old photos to keep.
  const pending = new Set(
    outcomes.filter((o) => source.images?.[o.job.key]?.status === "pending").map((o) => o.job.key)
  );
  let bytes = Object.values(source.media ?? {}).reduce((n, data) => n + data.length, 0);
  const resources = Object.entries(source.resources ?? {}).map(([id, props]) => ({ id, props }));
  for (const node of [...resources, ...source.nodes]) {
    const apply = (paint: Props, key: string, priorSampler?: string) => {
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
        if ((info.kind === "ai" || info.kind === "stock") && "placeholder" in node.props)
          node.props.placeholder = false;
        used.add(asset);
      } else {
        const error = result.error ?? "Images exceed 32 MiB. Use fewer images.";
        // A shared request can replace different fills. Keep its failure in
        // the receipt even when every reference to the pending key is removed.
        const job = result.job;
        job.failure ??= {
          info: { ...info, provider: provider ?? info.provider, status: "failed", error },
          nodes: new Set(),
          diagnostic: result.diagnostic
        };
        job.failure.nodes.add(node.id);
        const prior = job.priorFills?.get(node.id) ?? previous.get(node.id)?.fill;
        if ("fill" in node.props && node.props.fill === paint && restorablePaint(source, prior)) {
          node.props.fill = structuredClone(prior);
          return;
        }
        // Keep the crop of a previous image, or only the corresponding
        // sampler binding when the shader's other parameters changed.
        const asset =
          priorSampler ??
          ("fill" in node.props &&
          node.props.fill === paint &&
          object(prior) &&
          prior.type === "image" &&
          typeof prior.url === "string"
            ? prior.url
            : undefined);
        if (asset) {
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
            if (priorSampler) paint.url = asset;
            else if ("fill" in node.props) node.props.fill = structuredClone(prior);
            used.add(asset);
            kept?.push({ node: node.id, error, asset, diagnostic: result.diagnostic });
            return;
          }
        }
        // New targets can fall back to the edit input. Existing targets
        // above keep their own fill, including its crop and placement.
        if (info.original && source.media?.[info.original]) {
          paint.url = info.original;
          kept?.push({ node: node.id, error, asset: info.original, diagnostic: result.diagnostic });
          used.add(info.original);
          return;
        }
        source.images[key] = job.failure.info;
        used.add(key);
      }
    };
    scan(source, node.props, apply, previous.get(node.id));
  }
  prune(source, used);
  return touched;
}

export function mediaSummary(source: Source, prior?: Source, jobs: ImageJob[] = []) {
  const images = Object.entries(source.images ?? {});
  // Restored fills have no dangling pending key in the saved source.
  const failures = new Map<string, NonNullable<ImageJob["failure"]>>();
  for (const { key, failure } of jobs) {
    if (!failure) continue;
    if (!Object.hasOwn(source.images ?? {}, key)) images.push([key, failure.info]);
    failures.set(key, failure);
  }
  if (!images.length) return { mediaPending: 0 };
  const mediaPending = images.filter(([, img]) => img.status === "pending").length;
  const missing = images.filter(([, img]) => img.status !== "ready");
  const recent = [...missing, ...images.filter(([, img]) => img.status === "ready")]
    .filter(([key, info]) => !prior || prior.images?.[key]?.status !== info.status)
    .slice(0, 10);
  if (!recent.length) return { mediaPending };
  const targets = new Map(recent.map(([key]) => [key, new Set(failures.get(key)?.nodes)]));
  for (const node of source.nodes) scan(source, node.props, (_, key) => targets.get(key)?.add(node.id));
  for (const [id, res] of Object.entries(source.resources ?? {})) targets.get(res.url)?.add(id);
  return {
    mediaPending,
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
      diagnostic: failures.get(key)?.diagnostic,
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
