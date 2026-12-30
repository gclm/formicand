import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createConversationCache } from "../desktop/conversation-cache.cjs";
import { createPreviewStore } from "../desktop/preview-store.cjs";
import { createPreviewRoute } from "../desktop/preview-route.cjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "formicand-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "history");
  const open = () => createConversationCache(folder);
  return { root, folder, open };
}

const get = { action: "get", backendId: "local", taskId: "a" };
const put = { ...get, action: "put", payload: '{"history":"local"}' };

test("history survives a host restart only for the authorized backend and session", async (t) => {
  const { open } = await fixture(t);
  const first = open();
  first.bind("local", "session");
  await first.request(put);
  const next = open();
  assert.equal(await next.request(get), undefined);
  next.bind("other", "session");
  assert.equal(await next.request(get), undefined);
  assert.equal(await next.request({ ...get, backendId: "other" }), undefined);
  next.bind("local", "new-session");
  assert.equal(await next.request(get), undefined);
  next.bind("local", "session");
  assert.equal(await next.request(get), put.payload);
  const inFlight = next.request(get);
  await next.request({ action: "revoke", backendId: "local" });
  assert.equal(await inFlight, undefined);
  await next.request(put);
  next.bind("local", "session");
  assert.equal(await next.request(get), undefined);
  assert.equal((await next.usage()).bytes, 0);
});

test("a damaged or invalid history entry is discarded and the file cache controls bound its storage", async (t) => {
  const { root, folder, open } = await fixture(t);
  const history = open();
  history.bind("local", "session");
  await assert.rejects(history.request({ ...put, taskId: [] }));
  await assert.rejects(history.request({ ...get, action: "unknown" }));
  await assert.rejects(history.request({ ...put, payload: "汉".repeat(800000) }));
  await history.request(put);
  await writeFile(join(folder, (await readdir(folder))[0]), "damaged");
  assert.equal(await history.request(get), undefined);
  for (let i = 0; i < 14; i++) await history.request({ ...put, taskId: String(i) });
  assert.equal((await readdir(folder)).length, 12);
  assert.equal(await history.request({ ...get, taskId: "0" }), undefined);
  assert.equal(await history.request({ ...get, taskId: "13" }), put.payload);
  const route = createPreviewRoute({
    store: createPreviewStore(join(root, "preview")),
    conversationCache: history,
    verify: () => true
  });
  async function manage(method) {
    const url = new URL("http://localhost/desktop/file-cache");
    return (await route(new Request(url, { method }), url)).json();
  }
  assert.equal((await manage("GET")).bytes, (await history.usage()).bytes);
  assert.equal((await manage("DELETE")).bytes, 0);
  assert.equal(await history.request({ ...get, taskId: "13" }), undefined);
});
