const { createMediaPlayback } = require("./media-playback.cjs");
const { maxEntry } = require("./preview-store.cjs");

const versionHeader = "x-formicand-file-version";
const computer = /^\/personal-agent\/computers\/[0-9a-f]{4}(?:-[0-9a-f]{4}){3}(?=\/api\/)/;
const queen = /^\/personal-agent\/(?:(?:conversations\/[^/]+\/)?brain\/preview|works\/[^/]+\/files\/[^/]+)$/;
const artifact = /^\/api\/tasks\/[^/]+\/artifact$/;
const upload = /^\/api\/uploads\/upload-[a-f0-9-]{36}(?:\/preview)?$/;

function source(request, url, backend, playback) {
  const { pathname, searchParams: q } = url;
  if (
    request.method !== "GET" ||
    request.headers.has("range") ||
    request.headers.has("x-formicand-download") ||
    ["ifVersion", "fileVersion", "transcribe", "download"].some((name) => q.has(name))
  )
    return;
  if (queen.test(pathname)) {
    const path = q.get("path");
    const disk = !path || path.startsWith("work/") || (path.startsWith("uploads/") && q.get("sent") === "1");
    if (playback ? q.get("raw") !== "1" : !disk) return;
    const fingerprint = request.headers.get("x-formicand-agent");
    if (fingerprint) return { remote: true, owner: fingerprint, disk };
    return;
  }
  const api = pathname.replace(computer, "");
  const remote = api !== pathname;
  const copy = upload.test(api) && q.get("sent") === "1";
  if (playback) {
    const original = upload.test(api) && !api.endsWith("/preview");
    const project = /^\/api\/tasks\/[^/]+\/project-file$/.test(api);
    if (!original && !((project || artifact.test(api)) && q.get("raw") === "1")) return;
    const owner = remote ? "computer" : backend();
    if (owner) return { remote, owner, project, disk: copy || artifact.test(api) };
    return;
  }
  if (!copy && !artifact.test(api)) return;
  // An original already on this computer has no reason to be copied.
  if (!remote && q.get("display") !== "1" && (q.get("raw") === "1" || (copy && !api.endsWith("/preview"))))
    return;
  const owner = remote ? "computer" : backend();
  if (owner) return { remote, owner };
}

function failed(error) {
  console.warn("Preview cache unavailable", error.code || error.name);
}

// This route can only be reached on the selected origin. No reader may
// supply a local path or ask for cached bytes without contacting the source.
function createPreviewRoute({ store, conversationCache, verify, backend, forward, local }) {
  const media = createMediaPlayback({ store, verify, backend, forward, local });
  let buffered = 0;
  async function manage(method) {
    try {
      if (method !== "DELETE" && method !== "GET") return new Response(null, { status: 405 });
      const sizes = await Promise.all(
        [store, conversationCache]
          .filter(Boolean)
          .map((cache) => (method === "DELETE" ? cache.clear() : cache.usage()))
      );
      const bytes = sizes.reduce((total, size) => total + size.bytes, 0);
      return Response.json({ bytes }, { headers: { "cache-control": "no-store" } });
    } catch (error) {
      failed(error);
      return new Response(null, { status: 503 });
    }
  }
  async function read(request, url, { owner, remote }) {
    const entry = store.begin(JSON.stringify([owner, url.pathname, url.search]), remote);
    const load = remote ? forward : local;
    const previous = await entry.version().catch(failed);
    request.signal.throwIfAborted();
    if (!verify(request)) return new Response(null, { status: 403 });
    const check = new URL(url);
    if (previous) check.searchParams.set("fileVersion", previous);
    const send = (target) =>
      load(
        new Request(target, {
          headers: request.headers,
          signal: request.signal,
          redirect: "manual",
          cache: "no-store"
        }),
        target
      );
    let response = await send(check);
    if (response.status === 304 && previous) {
      const kept =
        response.headers.get(versionHeader) === previous && verify(request)
          ? await entry.read().catch(failed)
          : undefined;
      request.signal.throwIfAborted();
      if (kept?.version === previous && entry.current() && verify(request)) {
        void entry.touch().catch(failed);
        const headers = new Headers({
          "content-type": kept.type,
          "content-length": String(kept.body.length),
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox; default-src 'none'",
          "x-formicand-cache": "hit"
        });
        const tag = response.headers.get("etag");
        if (tag) headers.set("etag", tag);
        return new Response(kept.body, { headers });
      }
      if (!verify(request)) return new Response(null, { status: 403 });
      response = await send(url);
    }
    const version = response.headers.get(versionHeader);
    const type = response.headers.get("content-type");
    if (
      previous &&
      ([400, 401, 403, 404, 410].includes(response.status) || (response.status === 200 && !version))
    )
      void entry.drop().catch(failed);
    if (
      response.status !== 200 ||
      !type ||
      !version ||
      !/^[a-f0-9]{64}$/.test(version) ||
      !response.body ||
      !entry.current() ||
      !verify(request) ||
      Number(response.headers.get("content-length")) > maxEntry
    )
      return response;

    // Keep streaming to the viewer. Aborted, partial and oversized responses
    // never commit. Cap staging across simultaneous transfers as well.
    const reader = response.body.getReader();
    let chunks = [],
      size = 0;
    function release() {
      buffered -= size;
      chunks = null;
      size = 0;
    }
    const stream = new ReadableStream({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            const length = response.headers.get("content-length");
            if (
              chunks &&
              size &&
              (length === null || Number(length) === size) &&
              !request.signal.aborted &&
              verify(request) &&
              entry.current()
            ) {
              const pending = entry.write(version, type, Buffer.concat(chunks));
              chunks = null;
              void pending.then(release, (error) => {
                release();
                failed(error);
              });
            } else release();
            controller.close();
            return;
          }
          if (chunks && buffered + value.length <= maxEntry && entry.current()) {
            chunks.push(value);
            size += value.length;
            buffered += value.length;
          } else release();
          controller.enqueue(value);
        } catch (error) {
          release();
          controller.error(error);
        }
      },
      cancel(reason) {
        release();
        return reader.cancel(reason);
      }
    });
    return new Response(stream, { headers: response.headers });
  }
  return (request, url) => {
    if (url.pathname.startsWith(media.prefix)) return media.serve(request, url.pathname);
    if (url.pathname === "/desktop/file-cache")
      return verify(request) ? manage(request.method) : new Response(null, { status: 403 });
    if (!verify(request)) return;
    const playback = request.headers.get(media.marker) === "1";
    const target = source(request, url, backend, playback);
    if (playback && target) return media.open(request, url, target);
    if (target) return read(request, url, target);
  };
}

module.exports = { createPreviewRoute };
