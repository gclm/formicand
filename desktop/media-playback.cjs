const { randomBytes } = require("node:crypto");

const prefix = "/desktop/playback/";
const marker = "x-formicand-playback";
const blockSize = 256 * 1024;
const noStore = { "cache-control": "private, no-store" };

function interval(range, size) {
  if (!range) return [0, size - 1];
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (Number.isSafeInteger(start) && start <= end) return [start, end];
}

function unavailable(error) {
  console.warn("Media cache unavailable", error.code || error.name);
}

// A media element cannot present the window nonce. Give it a temporary,
// unguessable address for one authorized file and one exact version.
function createMediaPlayback({ store, verify, backend, forward, local }) {
  const sessions = new Map();
  function close(path) {
    const session = sessions.get(path);
    if (!session) return;
    sessions.delete(path);
    clearTimeout(session.timer);
    session.owner.abort();
  }

  async function open(request, url, { remote, owner, disk, project }) {
    const load = remote ? forward : local;
    const identity = JSON.stringify([owner, url.pathname, url.search]);
    const guard = store.begin(identity, remote);
    const valid = () => verify(request) && (remote ? guard.paired() : owner === backend());
    function fetchBytes(signal, range) {
      const headers = new Headers(request.headers);
      headers.delete(marker);
      if (range) headers.set("range", range);
      return load(new Request(url, { headers, signal, redirect: "manual", cache: "no-store" }), url);
    }
    const probe = await fetchBytes(request.signal, "bytes=0-0");
    if (probe.status !== 206 && ![405, 416, 501].includes(probe.status)) return probe;
    await probe.body?.cancel();
    request.signal.throwIfAborted();
    if (!valid()) return new Response(null, { status: 403 });
    const size = Number(/^bytes 0-0\/(\d+)$/.exec(probe.headers.get("content-range"))?.[1]);
    const type = probe.headers.get("content-type");
    const expected = project ? /^"(stat-[0-9a-f]{64})"$/ : /^"([0-9a-f]{64})"$/;
    const version = expected.exec(probe.headers.get("etag"))?.[1];
    if (
      probe.status !== 206 ||
      !Number.isSafeInteger(size) ||
      !size ||
      !version ||
      !/^(audio|video)\/[\w.+-]+$/i.test(type)
    )
      return fetchBytes(request.signal);
    const persist = remote && disk && probe.headers.get("x-formicand-file-version") === version;
    const path = prefix + randomBytes(32).toString("hex");
    const session = { owner: new AbortController(), valid, size, type, version, block, renew };
    function renew() {
      clearTimeout(session.timer);
      session.timer = setTimeout(close, 30 * 60 * 1000, path);
      session.timer.unref();
    }
    const blocks = new Map();
    async function block(start, signal) {
      if (blocks.has(start)) return blocks.get(start);
      const end = Math.min(size, start + blockSize) - 1;
      const length = end - start + 1;
      const entry =
        persist && guard.current()
          ? store.begin(JSON.stringify(["media", identity, version, start]), true, true)
          : undefined;
      const cached = await entry?.read().catch(unavailable);
      signal.throwIfAborted();
      let bytes;
      if (
        cached?.version === version &&
        cached.type === type &&
        cached.body.length === length &&
        entry.current()
      ) {
        bytes = cached.body;
        void entry.touch().catch(unavailable);
      } else {
        const result = await fetchBytes(signal, `bytes=${start}-${end}`);
        // A cancelled paired read may be mapped to a 502 by the transport.
        // It must never revoke the session used by the next seek.
        if (signal.aborted) {
          await result.body?.cancel();
          signal.throwIfAborted();
        }
        if (
          result.status !== 206 ||
          result.headers.get("etag") !== `"${version}"` ||
          result.headers.get("content-range") !== `bytes ${start}-${end}/${size}` ||
          result.headers.get("content-type") !== type
        ) {
          await result.body?.cancel();
          signal.throwIfAborted();
          close(path);
          throw new Error("Media version or range changed");
        }
        const reader = result.body.getReader();
        bytes = Buffer.alloc(length);
        let offset = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (offset + value.length > length) {
            await reader.cancel();
            throw new Error("Invalid media range");
          }
          bytes.set(value, offset);
          offset += value.length;
        }
        if (offset !== length) throw new Error("Incomplete media range");
        signal.throwIfAborted();
        if (entry && valid() && result.headers.get("x-formicand-file-version") === version)
          void entry.write(version, type, bytes).catch(unavailable);
      }
      blocks.set(start, bytes);
      if (blocks.size > 8) blocks.delete(blocks.keys().next().value);
      return bytes;
    }
    if (sessions.size >= 8) close(sessions.keys().next().value);
    sessions.set(path, session);
    renew();
    return new Response(null, { headers: { ...noStore, [marker]: path } });
  }

  function serve(request, path) {
    const session = sessions.get(path);
    if (!session?.valid()) {
      close(path);
      return new Response(null, { status: 404 });
    }
    if (request.method === "DELETE" && verify(request)) {
      close(path);
      return new Response(null, { status: 204 });
    }
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405 });
    const range = request.headers.get("range");
    const { size, type, version } = session;
    const span = interval(range, size);
    if (!span) return new Response(null, { status: 416, headers: { "content-range": "bytes */" + size } });
    let [position, end] = span;
    const headers = {
      ...noStore,
      "content-type": type,
      "accept-ranges": "bytes",
      "content-length": String(end - position + 1),
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      etag: `"${version}"`,
      ...(range ? { "content-range": `bytes ${position}-${end}/${size}` } : {})
    };
    const cancel = new AbortController();
    const signal = AbortSignal.any([session.owner.signal, request.signal, cancel.signal]);
    const body =
      request.method === "HEAD"
        ? null
        : new ReadableStream(
            {
              async pull(controller) {
                signal.throwIfAborted();
                if (!session.valid()) throw new Error("Playback expired");
                session.renew();
                const start = Math.floor(position / blockSize) * blockSize;
                const bytes = await session.block(start, signal);
                signal.throwIfAborted();
                if (!session.valid()) throw new Error("Playback expired");
                const next = Math.min(end + 1, start + bytes.length);
                controller.enqueue(bytes.subarray(position - start, next - start));
                position = next;
                if (position > end) controller.close();
              },
              cancel() {
                cancel.abort();
              }
            },
            { highWaterMark: 0 }
          );
    return new Response(body, { status: range ? 206 : 200, headers });
  }
  return { open, serve, prefix, marker };
}
module.exports = { createMediaPlayback };
