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

test("only a saved window survives navigation and the catalog owning it", () => {
  const cache = createRecentConversations();
  const a = task("a");
  for (const change of [{ archived: true }, { version: undefined }]) {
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

test("a series of proven catalog-only changes keeps history, a gap or new run discards it", () => {
  const cache = createRecentConversations();
  const a = task("a");
  cache.put(a, history(a));
  const renamed = { ...a, version: 2, catalogOnlyVersion: 2, title: "renamed" };
  cache.reconcile([renamed], "a");
  const pinned = { ...renamed, version: 3, catalogOnlyVersion: 3, pinned: true };
  const entry = cache.take(pinned);
  assert.equal(entry.detail.task.title, "renamed");
  assert.equal(entry.detail.task.pinned, true);
  assert.equal(entry.detail.messages[0].content, "a");
  for (const changed of [
    { ...pinned, version: 5, catalogOnlyVersion: 5 },
    { ...pinned, version: 4, catalogOnlyVersion: 4, activeRunId: "other" },
    { ...pinned, version: 4, catalogOnlyVersion: 4, archived: true }
  ]) {
    cache.put(pinned, entry);
    assert.equal(cache.take(changed), undefined);
  }
});

test("a live task can restore its saved page without presenting stale questions or sealing streamed events", () => {
  for (const status of ["running", "waiting"]) {
    const cache = createRecentConversations();
    const a = { ...task("a"), status, pendingQuestion: true, activeRunId: "run" };
    const entry = history(a);
    Object.assign(entry.detail.historyPage, {
      stamp: undefined,
      digest: "a".repeat(64),
      messageCount: 1,
      eventCount: 0
    });
    entry.detail.runtime = { active: true };
    entry.detail.humanRequests = [{ status: "pending" }];
    entry.detail.runtimeEvents = [{ eventId: "live" }];
    cache.put(a, entry);
    const restored = cache.take(a);
    assert.equal(restored.detail.messages[0].content, "a");
    assert.ok(!restored.detail.humanRequests?.length);
    assert.equal(restored.pages.savedCount, 0);
    assert.match(restored.pages.headers("a", true)["x-formicand-history"], /^12;12;-;1;0;/);
  }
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

test("one speculative read at a time, handed to the click and protected from later hovers", async () => {
  const calls = [];
  const cache = createRecentConversations((path, { signal }) => {
    const gate = Promise.withResolvers();
    calls.push({ path, signal, gate });
    signal?.addEventListener("abort", () => gate.reject(signal.reason));
    return gate.promise;
  });
  const [a, b, c] = ["a", "b", "c"].map(task);
  const headers = { "x-formicand-history": "12" };
  cache.prefetch(a, headers);
  cache.prefetch(a, headers);
  cache.prefetch(b, headers);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].signal.aborted);
  const selected = cache.read(b, headers, true);
  cache.prefetch(c, headers);
  assert.equal(calls.length, 3);
  assert.ok(!calls[1].signal.aborted);
  calls[1].gate.resolve("b");
  calls[2].gate.resolve("c");
  assert.equal((await selected).response, "b");
  assert.equal((await cache.read(c, headers, true)).response, "c");
  assert.equal(calls.length, 3);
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

test("an automatic fallback updates the last visit of a previously cached conversation", async () => {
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

test("the first paint on return has history and a catalog change during validation keeps only new live events", async () => {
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
  const validation = Promise.withResolvers();
  const paints = [];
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
        paints.push(state.detail.loading ? "loading" : state.detail.messages[0].content);
      }
    }
  );
  await catalog.loadDetail("a");
  catalog.prepareSelection();
  state.detail = null;
  catalog.prepareSelection("a");
  paints.length = 0;
  const check = catalog.loadDetail("a", { navigation: true });
  assert.deepEqual(paints, ["a"]);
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

test("a restart restores only the saved tail after binding and revalidates without blocking first paint", async () => {
  const a = { ...task("a"), createdAt: "2026-02-03" };
  const data = history(a).detail;
  Object.assign(data.historyPage, { digest: "f".repeat(64), messageCount: 1, eventCount: 0 });
  data.humanRequests = [{ status: "pending" }];
  let stored;
  const historyCache = async ({ action, payload }) => {
    if (action === "put") stored = payload;
    if (action === "get") return stored;
    if (action === "drop") stored = undefined;
  };
  const first = historyReader(
    async (_, options) => {
      options.onResponseSize(500);
      return data;
    },
    { historyCache }
  );
  first.state.tasks = [a];
  first.catalog.adoptBackendIdentity("local");
  await first.catalog.loadDetail("a", { navigation: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(stored);
  assert.doesNotMatch(stored, /humanRequests/);

  for (const task of [
    { ...a, projectId: "changed" },
    { ...a, version: 2 },
    { ...a, createdAt: "other" },
    a
  ]) {
    const gate = Promise.withResolvers();
    const { state, catalog } = historyReader(() => gate.promise, { historyCache });
    state.tasks = [task];
    catalog.adoptBackendIdentity("local");
    const read = catalog.loadDetail("a");
    await new Promise((resolve) => setImmediate(resolve));
    if (task === a) {
      assert.equal(state.detail.messages[0]?.content, "a");
      assert.equal(state.detail.humanRequests, undefined);
    } else assert.ok(state.detail.loading);
    gate.resolve({ ...data, task, messages: [{ role: "user", content: "checked" }] });
    await read;
    assert.equal(state.detail.messages[0].content, "checked");
  }
});

test("the catalog snapshot and the initial list share the disk and backend read", async () => {
  const a = task("a");
  const disk = Promise.withResolvers();
  const network = Promise.withResolvers();
  const actions = [];
  let requests = 0;
  const { catalog, state } = historyReader(
    async (path) => {
      if (path === "/api/tasks") return { tasks: [a] };
      requests++;
      return network.promise;
    },
    {
      historyCache({ action }) {
        actions.push(action);
        if (action === "get") return disk.promise;
      }
    }
  );
  catalog.adoptBackendIdentity("one");
  const initial = catalog.loadDetail("a");
  const refresh = catalog.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  const tail = history(a).detail;
  Object.assign(tail.historyPage, { digest: "d".repeat(64), messageCount: 1, eventCount: 0 });
  disk.resolve(JSON.stringify(tail));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(actions, ["get"]);
  assert.equal(state.detail.messages[0]?.content, "a");
  network.resolve(tail);
  await Promise.all([initial, refresh]);
  assert.equal(requests, 1);
  // The second catalog can also arrive just after the detail read settles.
  await catalog.refresh();
  assert.deepEqual(actions, ["get"]);
});

test("the resumed stream starts at the saved tail and a late disk read cannot replace a newer reply", async () => {
  const a = { ...task("a"), status: "running", activeRunId: "run" };
  const tail = history(a).detail;
  tail.runtimeEvents = [{ eventId: "event", runId: "run" }];
  Object.assign(tail.historyPage, {
    stamp: undefined,
    digest: "d".repeat(64),
    messageCount: 1,
    eventCount: 1
  });
  for (const diskFirst of [true, false]) {
    const disk = Promise.withResolvers();
    const network = Promise.withResolvers();
    const starts = [];
    const { catalog, state } = historyReader(() => network.promise, {
      historyCache: () => disk.promise,
      connection: {
        close() {},
        remember() {},
        connect() {
          starts.push(state.detail.runtimeEvents.map((item) => item.eventId));
        }
      }
    });
    state.tasks = [a];
    catalog.adoptBackendIdentity("one");
    const loading = catalog.loadDetail("a", { navigation: true });
    assert.deepEqual(starts, []);
    if (diskFirst) {
      disk.resolve(JSON.stringify(tail));
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(starts, [["event"]]);
    }
    network.resolve({
      ...tail,
      messages: [{ role: "user", content: "checked" }],
      runtimeEvents: [{ eventId: "new" }]
    });
    await loading;
    if (!diskFirst) disk.resolve(JSON.stringify(tail));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(starts, [[diskFirst ? "event" : "new"]]);
    assert.equal(state.detail.messages[0].content, "checked");
    assert.deepEqual(
      state.detail.runtimeEvents.map((item) => item.eventId),
      ["new"]
    );
  }
});

test("leaving a backend while reading disk withdraws its snapshot and cannot reopen its stream", async () => {
  const disk = Promise.withResolvers();
  const network = Promise.withResolvers();
  const calls = [];
  const { catalog, state } = historyReader(() => network.promise, {
    historyCache: ({ action, backendId }) => {
      calls.push([action, backendId]);
      if (action === "get") return disk.promise;
    },
    connection: { close() {}, remember: assert.fail, connect: assert.fail },
    composerSession: { activate() {}, setBackend() {}, detach() {}, activeTask: "a" },
    composerModel: { showTaskChoices() {}, resetBackend() {} },
    projectController: { selectTask() {}, reset() {} },
    renderAll() {
      assert.ok(state.detail.loading);
    },
    renderEmpty() {},
    resetBackendFiles() {}
  });
  catalog.adoptBackendIdentity("one");
  const loading = catalog.loadDetail("a", { navigation: true });
  catalog.resetBackendView({ revoked: true });
  catalog.adoptBackendIdentity("two");
  const tail = history(task("a")).detail;
  Object.assign(tail.historyPage, { digest: "d".repeat(64), messageCount: 1, eventCount: 0 });
  disk.resolve(JSON.stringify(tail));
  network.resolve(tail);
  await loading;
  assert.equal(state.detail, null);
  assert.deepEqual(calls, [
    ["get", "one"],
    ["revoke", "one"]
  ]);
});
