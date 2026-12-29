import assert from "node:assert/strict";
import { test } from "node:test";
import { createConversationPages } from "../web/assets/controllers/conversation-pages.js";
import { createRecentConversations } from "../web/assets/controllers/recent-conversations.js";
import { createSessionCatalog } from "../web/assets/controllers/session-catalog.js";

const task = (taskId) => ({ taskId, projectId: "project", version: 1, status: "completed" });
function history(record, bytes = 100) {
  const pages = createConversationPages();
  const detail = pages.adopt(
    record.taskId,
    {
      task: record,
      messages: [{ role: "user", content: record.taskId }],
      runtimeEvents: [],
      historyPage: { mode: "replace", limit: 12, stamp: "v1" }
    },
    bytes
  );
  return { detail, pages };
}

test("recent pages evict by last visit and charge expanded history to the shared size budget", () => {
  const cache = createRecentConversations(undefined, { maxEntries: 2, maxBytes: 250 });
  const [a, b, c] = ["a", "b", "c"].map(task);
  cache.put(a, history(a));
  cache.put(b, history(b));
  cache.put(a, cache.take(a));
  cache.put(c, history(c));
  assert.equal(cache.take(b), undefined);
  const entry = cache.take(a);
  entry.pages.expand();
  entry.detail = entry.pages.adopt(
    a.taskId,
    {
      task: a,
      messages: [{ role: "user", content: "previous page" }],
      runtimeEvents: [],
      historyPage: { mode: "prepend", limit: 24, stamp: "v1" }
    },
    80
  );
  cache.put(a, entry);
  assert.equal(cache.take(c), undefined);
  cache.put(b, history(b, 300));
  assert.equal(cache.take(b), undefined);
  assert.equal(cache.take(a).detail.messages.length, 2);
});

test("only stable, saved history survives navigation and the catalog owning it", () => {
  const cache = createRecentConversations();
  const a = task("a");
  for (const change of [
    { archived: true },
    { pendingQuestion: true },
    { status: "running" },
    { status: "waiting" }
  ]) {
    const updated = { ...a, ...change };
    cache.put(updated, history(updated));
    assert.equal(cache.take(updated), undefined);
  }
  for (const change of [
    (d) => {
      d.runtime = { active: true };
    },
    (d) => {
      d.messages = [];
    },
    (d) => {
      d.runtimeEvents = [{ type: "live" }];
    },
    (d) => {
      d.historyPage.stamp = undefined;
    }
  ]) {
    const entry = history(a);
    change(entry.detail);
    cache.put(a, entry);
    assert.equal(cache.take(a), undefined);
  }
  for (const change of [{ version: 2 }, { activeRunId: "new" }, { projectId: "other" }]) {
    cache.put(a, history(a));
    assert.equal(cache.take({ ...a, ...change }), undefined);
  }
  cache.put(a, history(a));
  cache.reconcile([]);
  assert.equal(cache.take(a), undefined);
});

test("a different window, a changed task or a new backend never joins the old navigation read", async () => {
  const gate = Promise.withResolvers();
  let calls = 0;
  const cache = createRecentConversations(() => {
    calls++;
    return gate.promise;
  });
  const a = task("a");
  const read = (record = a, limit = 12) => cache.read(record, { "x-formicand-history": String(limit) }, true);
  const first = read();
  assert.equal(read(), first);
  const older = read(a, 24);
  const updated = read({ ...a, version: 2 }, 24);
  cache.clear();
  const next = read({ ...a, version: 2 }, 24);
  assert.equal(calls, 4);
  gate.resolve({});
  await Promise.all([first, older, updated, next]);
});

function historyReader(api, options = {}) {
  const state = { selected: "a", tasks: [task("a")], localMessages: [], online: true };
  const noop = () => {};
  const catalog = createSessionCatalog({
    state,
    api,
    composerSession: { activate: noop, setBackend: noop, activeTask: "a" },
    projectController: {
      selectTask: noop,
      accept(data) {
        state.tasks = data.tasks;
      }
    },
    composerModel: { showTaskChoices: noop, acceptCatalog: noop },
    connection: { remember: noop, close: noop, connect: noop },
    composerHasUnsentContent: () => false,
    renderConversationList: noop,
    adoptArtifactTask: noop,
    onBackendChanged: noop,
    onOnline: noop,
    onCatalogChanged: noop,
    updateSendButton: noop,
    captureScrollAnchor: noop,
    renderAll: noop,
    showToast: noop,
    ...options
  });
  return { catalog, state };
}

test("a write during navigation still forces a new read and a late previous backend cannot paint", async () => {
  const a = task("a");
  const requests = [];
  const painted = [];
  const { catalog, state } = historyReader(
    () => {
      const request = Promise.withResolvers();
      requests.push(request);
      return request.promise;
    },
    {
      showToast: assert.fail,
      renderAll() {
        if (!state.detail.loading) painted.push(state.detail.messages[0].content);
      }
    }
  );
  const answer = (text) => ({ ...history(a).detail, messages: [{ role: "user", content: text }] });
  catalog.adoptBackendIdentity("one");
  const opening = catalog.loadDetail("a", { navigation: true });
  const afterWrite = catalog.loadDetail("a");
  requests[0].resolve(answer("before write"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 2);
  requests[1].resolve(answer("after write"));
  await Promise.all([opening, afterWrite]);
  assert.deepEqual(painted, ["after write"]);
  const outdated = catalog.loadDetail("a");
  catalog.adoptBackendIdentity("two");
  const fresh = catalog.loadDetail("a", { navigation: true });
  requests[3].resolve(answer("new backend"));
  await fresh;
  requests[2].resolve(answer("late"));
  await outdated;
  assert.deepEqual(painted, ["after write", "new backend"]);
});

test("a recovered connection can page during the next poll without discarding the reader's window", async () => {
  const requests = [];
  const gate = Promise.withResolvers();
  const { catalog, state } = historyReader(async (path, options) => {
    if (path === "/api/tasks") throw new Error("Connection interrupted");
    const header = options.headers["x-formicand-history"];
    requests.push(header);
    if (requests.length === 3) await gate.promise;
    const limit = Number(header.split(";")[0]);
    return {
      ...history(task("a")).detail,
      messages: Array.from({ length: limit }, (_, i) => ({ role: "user", content: "Question " + i })),
      historyPage: {
        mode: "replace",
        limit,
        stamp: "v1",
        messageCount: limit,
        eventCount: 0,
        digest: "d",
        hasMore: true
      }
    };
  });
  await catalog.loadDetail("a", { navigation: true });
  await catalog.loadEarlier();
  assert.equal(state.detail.messages.length, 24);
  await catalog.refresh({ poll: true });
  assert.equal(state.online, false);
  catalog.streamConnected();
  const poll = catalog.loadDetail("a", { poll: true });
  const earlier = catalog.loadEarlier();
  gate.resolve();
  await Promise.all([poll, earlier]);
  assert.match(requests[2], /^24;24;/);
  assert.match(requests[3], /^36;24;/);
  assert.equal(state.detail.messages.length, 36);
});

test("a catalog outage while opening a conversation still settles the pending detail", async () => {
  const gate = Promise.withResolvers();
  const { catalog, state } = historyReader(async (path) => {
    if (path === "/api/tasks") throw new Error("Connection interrupted");
    return gate.promise;
  });
  const loading = catalog.loadDetail("a", { navigation: true });
  await catalog.refresh({ poll: true });
  gate.resolve(history(task("a")).detail);
  await loading;
  assert.equal(state.detail.messages[0]?.content, "a");
  assert.ok(!state.detail.loading);
});

function installFrame(t) {
  const previousFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => callback();
  t.after(() => {
    if (previousFrame) globalThis.requestAnimationFrame = previousFrame;
    else delete globalThis.requestAnimationFrame;
  });
}

test("an automatic fallback updates the last visit of a previously cached conversation", async (t) => {
  installFrame(t);
  const tasks = Array.from("abcdefghi", task);
  const headers = [];
  const { catalog, state } = historyReader(async (path, options) => {
    if (path === "/api/tasks") return { tasks: tasks.filter((item) => item.taskId !== "g") };
    const id = path.split("/").at(-1);
    if (id === "a") headers.push(options.headers["x-formicand-history"]);
    options.onResponseSize(100);
    return history(task(id)).detail;
  });
  state.tasks = tasks;
  const visit = async (id) => {
    catalog.prepareSelection(id);
    state.selected = id;
    await catalog.loadDetail(id, { navigation: true });
  };
  await catalog.loadDetail("a");
  for (const id of "bcdefg") await visit(id);
  // G disappears from the catalog. The default A is now the most recent page.
  await catalog.refresh({ poll: true });
  assert.equal(state.selected, "a");
  for (const id of "hia") await visit(id);
  assert.match(headers.at(-1), /^12;12;/);
});

test("a catalog change during revalidation replaces cached events and preserves newer live events", async (t) => {
  installFrame(t);
  const record = (index) => ({
    type: "runtime_event",
    eventId: "runtime-run-" + index,
    runId: "run",
    payload: { type: "tool_execution_end", toolName: "read" }
  });
  const page = (version, eventId) => ({
    ...history({ ...task("a"), version }).detail,
    runtimeEvents: [record(eventId)]
  });
  // A rewrite shortened the saved log. The old record at index 4 must not
  // return with the live record at index 6 after the validation is retried.
  let reads = 0;
  const validation = Promise.withResolvers(),
    shown = Promise.withResolvers();
  const { catalog, state } = historyReader(
    async (path, options) => {
      options.onResponseSize(120);
      reads++;
      if (reads === 1) return page(1, 4);
      if (reads === 2) return validation.promise;
      return page(2, 2);
    },
    {
      renderAll() {
        if (reads === 2 && !state.detail.loading) shown.resolve();
      }
    }
  );
  await catalog.loadDetail("a");
  catalog.prepareSelection();
  state.detail = null;
  catalog.prepareSelection("a");
  const check = catalog.loadDetail("a", { navigation: true });
  await shown.promise;
  state.detail.runtimeEvents.push(record(6));
  state.tasks = [{ ...task("a"), version: 2 }];
  validation.resolve({ task: task("a"), historyPage: { mode: "unchanged" } });
  await check;
  assert.equal(reads, 3);
  assert.deepEqual(
    state.detail.runtimeEvents.map((item) => item.eventId),
    ["runtime-run-2", "runtime-run-6"]
  );
});
