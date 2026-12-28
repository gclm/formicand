import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile, utimes, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPreviewStore } from "../desktop/preview-store.cjs";
import { createPreviewRoute } from "../desktop/preview-route.cjs";

const origin = "http://localhost:13000";
const path = "/personal-agent/brain/preview?path=work%2Ftest.pdf&page=1";
const version = "a".repeat(64);
const send = (body, tag = version) =>
  new Response(body, {
    status: body === null ? 304 : 200,
    headers: { "content-type": "application/json", "x-formicand-file-version": tag }
  });
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "formicand-preview-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "private");
  function open(forward, options = {}) {
    const store = createPreviewStore(folder, options);
    const route = createPreviewRoute({
      store,
      verify: (req) => req.headers.get("nonce") === "ok",
      backend: () => "fixture",
      forward,
      local: forward
    });
    const request = (target = path, pair = "A", method = "GET", headers = {}) => {
      const url = new URL(target, origin);
      return route(
        new Request(url, { method, headers: { nonce: "ok", "x-formicand-agent": pair, ...headers } }),
        url
      );
    };
    return { store, request };
  }
  return { root, folder, open };
}

test("a restarted host checks permission and version before reusing a response, across ports", async (t) => {
  const { open, folder } = await fixture(t);
  const checks = [];
  let denied = false;
  const serve = async (_, url) => {
    const seen = url.searchParams.get("fileVersion");
    checks.push(seen);
    if (denied) return new Response(null, { status: 403 });
    return seen === version ? send(null) : send("document");
  };
  const first = open(serve);
  assert.equal(await (await first.request()).text(), "document");
  assert.ok((await first.store.usage()).bytes > 0);
  const second = open(serve);
  const hit = await second.request("http://localhost:23000" + path);
  assert.equal(hit.headers.get("x-formicand-cache"), "hit");
  assert.equal(await hit.text(), "document");
  await (await second.request(path, "B")).text();
  await (await second.request(path.replace("page=1", "page=2"))).text();
  denied = true;
  assert.equal((await second.request()).status, 403);
  denied = false;
  await (await second.request()).text();
  assert.deepEqual(checks, [null, version, null, null, version, null]);
  await second.store.usage();
  for (const name of await readdir(folder)) assert.ok(!name.includes("test.pdf"));
});

test("corrupt, expired and interrupted records recover without exposing a stale body", async (t) => {
  const { open, folder } = await fixture(t);
  const serve = async (_, url) => send(url.searchParams.has("fileVersion") ? null : "correct");
  const one = open(serve);
  await (await one.request()).text();
  await one.store.usage();
  const file = join(folder, (await readdir(folder))[0]);
  const bytes = await readFile(file);
  bytes[bytes.length - 1] ^= 1;
  await writeFile(file, bytes);
  const second = open(serve);
  assert.equal(await (await second.request()).text(), "correct");
  await second.store.usage();
  await utimes(file, new Date(0), new Date(0));
  await writeFile(join(folder, "b".repeat(64) + ".tmp"), "unfinished");
  assert.equal((await open(serve).store.usage()).bytes, 0);
  assert.deepEqual(await readdir(folder), []);
});

test("clearing requires the window nonce and an old transfer cannot refill the store", async (t) => {
  const { open } = await fixture(t);
  const slow = Promise.withResolvers(),
    started = Promise.withResolvers();
  const { request, store } = open(async () => {
    started.resolve();
    return slow.promise;
  });
  const reading = request();
  await started.promise;
  const endpoint = "/desktop/file-cache";
  assert.equal((await request(endpoint, "A", "DELETE", { nonce: "bad" })).status, 403);
  assert.equal((await request(endpoint, "A", "DELETE")).status, 200);
  slow.resolve(send("late"));
  assert.equal(await (await reading).text(), "late");
  assert.equal((await store.usage()).bytes, 0);
});

test("only eligible views opt in and legacy or truncated replies never persist", async (t) => {
  const { open } = await fixture(t);
  let body = () => new Response("legacy");
  const { request, store } = open(() => body());
  for (const target of [
    "/api/tasks/a/project-file?path=x",
    "/api/tasks/a/artifact?path=x&raw=1",
    "/api/uploads/upload-" + "a".repeat(36) + "/preview",
    "/personal-agent/brain/preview?path=references%2Fx",
    "/personal-agent/brain/preview?path=uploads%2Fx",
    "/personal-agent/brain/preview?path=uploads%2Fx&sent=1&download=1",
    "/personal-agent/brain/preview?path=work%2Fx&transcribe=1",
    "/personal-agent/brain/tool-call/image",
    "/personal-agent/computers/0000-0000-0000-0000/api/tasks/t/artifact?path=a&download=1"
  ])
    assert.equal(request(target), undefined);
  assert.equal(request(path, "A", "GET", { range: "bytes=1-2" }), undefined);
  assert.equal(request(path, "A", "GET", { nonce: "no" }), undefined);
  assert.equal(request(path, "A", "GET", { "x-formicand-download": "1" }), undefined);
  assert.equal(await (await request()).text(), "legacy");
  body = () =>
    new Response("short", {
      headers: { "x-formicand-file-version": version, "content-length": "81", "content-type": "text/plain" }
    });
  assert.equal(await (await request()).text(), "short");
  assert.equal((await store.usage()).bytes, 0);
});

test("other computers are isolated and unpairing discards remote entries only", async (t) => {
  const { open } = await fixture(t);
  const { request, store } = open((_, url) => send(url.searchParams.has("fileVersion") ? null : "123"));
  const local = "/api/tasks/t/artifact?path=x";
  const remote = "/personal-agent/computers/0000-0000-0000-0000" + local;
  async function hit(target) {
    const response = await request(target);
    assert.equal(await response.text(), "123");
    return response.headers.get("x-formicand-cache");
  }
  assert.equal(await hit(local), null);
  assert.equal(await hit(remote), null);
  assert.equal(await hit(remote), "hit");
  assert.equal(await hit(remote.replace("0000-", "0001-")), null);
  await store.clear(true);
  assert.equal(await hit(local), "hit");
  assert.equal(await hit(remote), null);
  await store.usage();
});

test("disk pressure removes least recently viewed entries and large responses bypass the cache", async (t) => {
  const { open } = await fixture(t);
  const { store } = open(null, { limit: 500 });
  const a = store.begin("a"),
    b = store.begin("b"),
    c = store.begin("c");
  const save = (item, n = 40) => item.write(version, "text/plain", Buffer.alloc(n, 1));
  await save(a);
  await save(b);
  await new Promise((resolve) => setTimeout(resolve, 8));
  await a.touch();
  await save(c);
  assert.ok((await store.usage()).bytes <= 400);
  assert.ok(await a.read());
  assert.equal(await b.read(), undefined);
  assert.ok(await c.read());
  await save(store.begin("huge"), 501);
  assert.equal(await store.begin("huge").read(), undefined);
  assert.ok(await a.read());
});

test("a cache folder replaced with a link cannot redirect writes or prevent viewing", async (t) => {
  const { open, folder, root } = await fixture(t);
  await symlink(root, folder, "junction");
  const { request } = open(() => send("safe"));
  assert.equal(await (await request()).text(), "safe");
  assert.equal((await request("/desktop/file-cache", "A", "DELETE")).status, 503);
  assert.deepEqual(await readdir(root), ["private"]);
});

const playback = "x-formicand-playback";
const clip = "/personal-agent/brain/preview?path=work%2Fclip.mp4&raw=1";

test("seeks load only missing blocks, check authorization after restart and never splice a new version", async (t) => {
  const { open } = await fixture(t);
  const calls = [];
  const data = Buffer.alloc(1024 ** 2 + 19, 7);
  data[data.length - 1] = 9;
  let tag = version;
  const serve = async (request) => {
    const range = request.headers.get("range");
    calls.push(range);
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range);
    return new Response(data.subarray(+start, +end + 1), {
      status: 206,
      headers: {
        "content-type": "video/mp4",
        "content-range": `bytes ${start}-${end}/${data.length}`,
        etag: '"' + tag + '"',
        "x-formicand-file-version": tag
      }
    });
  };
  async function start(host) {
    const response = await host.request(clip, "A", "GET", { [playback]: "1" });
    const url = response.headers.get(playback);
    assert.match(url, /^\/desktop\/playback\/[0-9a-f]{64}$/);
    return (range) => host.request(url, "A", "GET", { nonce: "", range });
  }
  const first = open(serve);
  const read = await start(first);
  assert.equal((await read("bytes=4-3")).status, 416);
  const tail = await read("bytes=-5");
  assert.equal(tail.status, 206);
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), data.subarray(-5));
  assert.equal((await (await read("bytes=1048576-1048577")).arrayBuffer()).byteLength, 2);
  assert.deepEqual(calls, ["bytes=0-0", "bytes=1048576-1048594"]);
  assert.ok((await first.store.usage()).bytes > 0);
  const second = open(serve);
  const again = await start(second);
  await (await again("bytes=-2")).arrayBuffer();
  assert.deepEqual(calls, ["bytes=0-0", "bytes=1048576-1048594", "bytes=0-0"]);
  tag = "b".repeat(64);
  await assert.rejects((await again("bytes=0-3")).arrayBuffer(), /version/);
  assert.equal((await again("bytes=-2")).status, 404);
  await first.store.clear(true);
  assert.equal((await read("bytes=-2")).status, 404);
  await second.store.usage();
});

test("playback falls back to an old source once and cancelling a read stops its transfer", async (t) => {
  const { open } = await fixture(t);
  let count = 0;
  const legacy = open(async () => {
    count++;
    return new Response("original");
  });
  assert.equal(await (await legacy.request(clip, "A", "GET", { [playback]: "1" })).text(), "original");
  assert.equal(count, 1);
  const started = Promise.withResolvers();
  const host = open(async (request) => {
    if (request.headers.get("range") === "bytes=0-0")
      return new Response("a", {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-range": "bytes 0-0/900000",
          etag: '"' + version + '"'
        }
      });
    if (request.headers.get("range") === "bytes=786432-899999")
      return new Response(Buffer.alloc(900000 - 786432, 8), {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-range": "bytes 786432-899999/900000",
          etag: '"' + version + '"'
        }
      });
    started.resolve(request.signal);
    return new Promise((resolve) =>
      request.signal.addEventListener("abort", () => resolve(new Response(null, { status: 502 })), {
        once: true
      })
    );
  });
  const addr = (await host.request(clip, "A", "GET", { [playback]: "1" })).headers.get(playback);
  const reader = (await host.request(addr)).body.getReader();
  const pending = reader.read();
  const signal = await started.promise;
  await reader.cancel();
  await pending;
  assert.ok(signal.aborted);
  await new Promise((resolve) => setImmediate(resolve));
  const resumed = await host.request(addr, "A", "GET", { range: "bytes=-1" });
  assert.equal(resumed.status, 206);
  assert.deepEqual(Buffer.from(await resumed.arrayBuffer()), Buffer.from([8]));
  assert.equal((await host.request(addr, "A", "DELETE")).status, 204);
  assert.equal((await host.request(addr)).status, 404);
  assert.equal((await host.store.usage()).bytes, 0);
});
