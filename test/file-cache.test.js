import { test } from "node:test";
import assert from "node:assert/strict";
import { createFileBudget, createFileCache } from "../web/assets/controllers/file-cache.js";
import { createPersonalAgentClient } from "../web/assets/controllers/personal-agent-client.js";

test("a shared preview survives one reader leaving, cancels the last and ignores late results", async () => {
  const cache = createFileCache();
  const jobs = [];
  const load = (signal) => {
    const job = Promise.withResolvers();
    jobs.push({ signal, ...job });
    return job.promise;
  };
  const a = new AbortController(),
    b = new AbortController();
  const first = cache.read("page", load, { signal: a.signal });
  const next = cache.read("page", load, { signal: b.signal });
  assert.equal(jobs.length, 1);
  a.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(jobs[0].signal.aborted, false);
  b.abort();
  await assert.rejects(next, { name: "AbortError" });
  assert.equal(jobs[0].signal.aborted, true);
  const current = cache.read("page", load);
  jobs[1].resolve({ value: "current" });
  assert.equal(await current, "current");
  jobs[0].resolve({ value: "late" });
  assert.equal(await cache.read("page", load), "current");
  cache.clear();
  const stale = cache.read("page", load);
  cache.clear();
  jobs[2].resolve({ value: "stale" });
  await assert.rejects(stale, { name: "AbortError" });
});

test("private caches share a byte budget, refresh recency and skip oversized entries", async () => {
  const budget = createFileBudget(6, 3);
  const a = createFileCache(budget),
    b = createFileCache(budget);
  let reads = 0;
  const load = (cache, key, size = 3) => cache.read(key, async () => ({ value: ++reads, bytes: size }));
  assert.equal(await load(a, "p"), 1);
  assert.equal(await load(b, "p"), 2);
  assert.equal(await load(a, "p"), 1);
  assert.equal(await load(a, "q"), 3);
  assert.equal(await load(a, "z", 8), 4);
  assert.equal(await load(a, "p"), 1);
  assert.equal(await load(b, "p"), 5);
  a.clear();
  assert.equal(await load(b, "p"), 5);
});

test("Queen validates mutable files per topic, isolates pairings and never keeps a denied or legacy response", async () => {
  const tag = "a".repeat(64);
  const paths = [];
  let status = 200;
  const client = createPersonalAgentClient({
    bridge: {},
    nonce: "fixture",
    async fetchImpl(url) {
      paths.push(url);
      if (status === 403) return Response.json({ error: "denied" }, { status });
      if (url.includes("ifVersion=")) return new Response(null, { status: 304 });
      return Response.json(
        { text: "v" + paths.length },
        { headers: status === 200 ? { etag: '"' + tag + '"' } : {} }
      );
    }
  });
  const get = () => client.preview("/brain/preview?path=work%2Freport.md");
  client.bindAgent("A");
  assert.equal((await get()).text, "v1");
  assert.equal((await get()).text, "v1");
  assert.ok(paths[1].endsWith("&ifVersion=" + tag));
  client.bindConversation("two");
  assert.equal((await get()).text, "v3");
  client.bindConversation(undefined);
  status = 403;
  await assert.rejects(get(), /denied/);
  status = 200;
  assert.equal((await get()).text, "v5");
  client.bindAgent("B");
  status = 0;
  assert.equal((await get()).text, "v6");
  assert.equal((await get()).text, "v7");
  const work = () => client.preview("/works/w/files/f?page=2");
  assert.equal((await work()).text, "v8");
  assert.equal((await work()).text, "v8");
  client.bindAgent("C");
  assert.equal((await work()).text, "v9");
  client.bindAgent(undefined);
});

test("clear frees idle memory without breaking an open viewer or retaining a late response", async () => {
  const { createManagedMedia } = await import("../web/assets/controllers/managed-media.js");
  const budget = createFileBudget();
  const cache = createFileCache(budget);
  const revoked = [];
  const media = createManagedMedia({
    budget,
    read: async () => ({ blob: new Blob(["image"]) }),
    createObjectURL: () => "blob:image",
    revokeObjectURL: (url) => revoked.push(url)
  });
  const viewing = new AbortController();
  await media.get("image", viewing.signal);
  await cache.read("old", async () => ({ value: "before" }));
  const job = Promise.withResolvers();
  const loading = cache.read("pending", () => job.promise);
  budget.clear();
  assert.deepEqual(revoked, []);
  job.resolve({ value: "late" });
  assert.equal(await loading, "late");
  for (const key of ["old", "pending"])
    assert.equal(await cache.read(key, async () => ({ value: "fresh" })), "fresh");
  viewing.abort();
  assert.deepEqual(revoked, ["blob:image"]);
});
