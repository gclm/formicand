import test from "node:test";
import assert from "node:assert/strict";
import { createDesignStreams } from "../web/assets/prototype/streams.js";
import { readPrototype } from "../dist/src/kit/prototype/scene.js";

const doc = "0123456789abcdef0123";
const path = `prototypes/${doc}.formicand`;
const file = {
  taskId: "task",
  artifactId: "id",
  boardCount: 1,
  displayName: "Test",
  producerAgentId: "main",
  relativePath: path,
  sha256: "latest"
};
const receipt = { saved: true, doc, artifactPath: path, artifactId: "id", sha256: "original" };
function save(fields = {}, type = "tool_execution_update") {
  return {
    taskId: "task",
    runId: "r1",
    agentId: "main",
    type: "runtime_event",
    payload: {
      type,
      toolName: "design_execute",
      [type === "tool_execution_end" ? "result" : "partialResult"]: { details: { ...receipt, ...fields } }
    }
  };
}
function fixture() {
  const opened = [];
  const streams = createDesignStreams({ begin: (card) => opened.push(card.path) });
  function sync(artifacts = [], runtimeEvents = [], activeRunId = "r1") {
    streams.sync({ task: { taskId: "task", activeRunId }, artifacts, runtimeEvents });
  }
  return { opened, sync, streams };
}
function enable(groups = ["design"], enabled = true) {
  const record = (index, payload) => ({
    ...save(),
    eventId: "runtime-r1-" + index,
    payload: { toolName: "enable_tools", toolCallId: "choose", ...payload }
  });
  return [
    record(1, { type: "tool_execution_start", args: { groups } }),
    record(2, {
      type: "tool_execution_end",
      toolSummary: { enabledGroups: { design: { enabled } } }
    })
  ];
}
test("a successful design activation opens before the file exists, once for the live request", () => {
  for (const source of ["stream", "detail"]) {
    const { streams, opened } = fixture();
    const task = { taskId: "task", activeRunId: "r1" };
    const sync = (runtimeEvents, artifacts = []) =>
      streams.sync({ task, runtime: { active: true }, runtimeEvents, artifacts });
    const [start, end] = enable(["images", "design"]);
    sync([]);
    if (source === "stream") {
      streams.receive(start);
      assert.deepEqual(opened, []);
      streams.receive(end);
    } else {
      end.payload = {
        ...end.payload,
        toolSummary: undefined,
        result: { details: { groups: { design: { enabled: true } } } }
      };
      sync([start, end]);
    }
    assert.deepEqual(opened, [undefined]);
    assert.equal(streams.drawing(), true);
    assert.equal(streams.active(path, { task }), false);
    const saved = { ...save({ sha256: file.sha256 }), eventId: "runtime-r1-3" };
    sync([start, end, saved], [file]);
    assert.equal(streams.firstPath(), path);
    assert.equal(streams.active(path, { task }), true);
    assert.deepEqual(opened, [undefined]);
    streams.sync({ task, runtime: { active: false }, runtimeEvents: [start, end, saved], artifacts: [file] });
    assert.equal(streams.drawing(), false);
  }
});
test("listing or retaining design tools, failed calls and historical activations do not open the canvas", () => {
  const [start, end] = enable();
  for (const events of [
    enable([]),
    enable(["images"]),
    enable(["design"], false),
    [start, { ...end, payload: { ...end.payload, isError: true } }],
    [start, { ...end, payload: { ...end.payload, toolCallId: "unrelated" } }],
    [start, { ...end, agentId: "worker" }]
  ]) {
    const { streams, opened } = fixture();
    streams.sync({
      task: { taskId: "task", activeRunId: "r1" },
      runtime: { active: true },
      runtimeEvents: events
    });
    assert.equal(streams.drawing(), false);
    assert.deepEqual(opened, []);
  }
  const { sync, opened } = fixture();
  sync([], enable());
  assert.deepEqual(opened, []);
});
test("an already enabled tool can prepare the next request, without reopening a dismissed one", () => {
  const { streams, opened } = fixture();
  const task = { taskId: "task", activeRunId: "r1" };
  const sync = (runtimeEvents) =>
    streams.sync({ task, runtime: { active: true }, runtimeEvents, artifacts: [file] });
  sync([]);
  streams.dismiss();
  sync(enable());
  assert.deepEqual(opened, []);
  const next = {
    ...save(),
    eventId: "runtime-r1-3",
    payload: { type: "message_end", message: { role: "user", id: "new" } }
  };
  const start = { ...save({}, "tool_execution_start"), eventId: "runtime-r1-4" };
  sync([next, start]);
  assert.deepEqual(opened, [undefined]);
  assert.equal(streams.firstPath(), undefined);
  sync([{ ...save({ sha256: file.sha256 }), eventId: "runtime-r1-5" }]);
  assert.equal(streams.firstPath(), path);
  assert.deepEqual(opened, [undefined]);
});
test("a preparing canvas waits for the saved revision even when the old index has the same document", () => {
  for (const order of ["receipt first", "index first", "coalesced saves", "legacy receipt", "legacy index"]) {
    const { streams, opened } = fixture();
    const task = { taskId: "task", activeRunId: "r1" };
    const sync = (artifact, runtimeEvents = []) =>
      streams.sync({ task, runtime: { active: true }, artifacts: [artifact], runtimeEvents });
    const old = { ...file, sha256: "old" };
    const revision = (sha256, index) => ({ ...save({ sha256 }), eventId: "runtime-r1-" + index });
    sync(old);
    sync(old, enable());
    if (order === "index first") sync(file);
    if (order === "coalesced saves") streams.receive(revision("intermediate", 3));
    streams.receive(revision(order === "legacy receipt" ? undefined : file.sha256, 4));
    if (order === "receipt first" || order === "coalesced saves") {
      sync(order === "receipt first" ? old : { ...file, sha256: "intermediate" });
      assert.equal(streams.firstPath(), undefined, order);
      assert.equal(streams.drawing(), true);
    }
    sync(order === "legacy index" ? { ...file, sha256: undefined } : file);
    assert.equal(streams.firstPath(), path, order);
    assert.deepEqual(opened, [undefined]);
  }
});
test("only the first matching save opens the new file, in either event order", () => {
  for (const indexFirst of [false, true]) {
    const { opened, sync, streams } = fixture();
    sync();
    if (indexFirst) sync([file]);
    streams.receive(save());
    sync();
    assert.deepEqual(opened, []);
    sync([file]);
    streams.receive(save({}, "tool_execution_end"));
    sync([{ ...file, sha256: "new" }], [save()]);
    assert.deepEqual(opened, [path]);
  }
});
test("returning to a known file does not move focus, and a fast save works from a single detail refresh", () => {
  const { opened, sync, streams } = fixture();
  sync([file], [save()]);
  sync([file], [save()]);
  streams.receive(save());
  sync([file]);
  assert.deepEqual(opened, []);
  streams.reset();
  sync();
  sync([file], [save({}, "tool_execution_end")]);
  assert.deepEqual(opened, [path]);
});
test("foreign or incomplete receipts, failed batches and unrelated artifacts never open a tab", () => {
  const { opened, sync, streams } = fixture();
  sync();
  for (const event of [
    { ...save(), taskId: "other" },
    { ...save(), agentId: "worker" },
    { ...save(), runId: "r0" },
    save({ saved: false }),
    save({ doc: "invalid" }),
    save({}, "tool_execution_start")
  ]) {
    streams.receive(event);
    sync([file], [event]);
  }
  streams.receive(save());
  for (const invalid of [
    { producerAgentId: "other" },
    { taskId: "other" },
    { relativePath: "not-a-design" },
    { boardCount: undefined },
    { artifactId: "different" }
  ])
    sync([{ ...file, ...invalid }]);
  assert.deepEqual(opened, []);
  sync([file]);
  assert.deepEqual(opened, [path]);
});
test("a coalesced refresh offers the last new document once", () => {
  const { opened, sync } = fixture();
  const second = "a".repeat(20),
    other = { ...file, artifactId: "other", relativePath: `prototypes/${second}.formicand` };
  const events = [
    save(),
    save({ artifactId: other.artifactId, artifactPath: other.relativePath, doc: second })
  ];
  sync();
  sync([file, other], events);
  sync([file, other], events);
  assert.deepEqual(opened, [other.relativePath]);
});

test("reopening the current file reuses exactly equal layers, revalidates changes and checks every interaction", () => {
  const layer = { id: "child", x: 0, y: 2, width: 12, height: 18, type: "button", text: "Go" };
  const file = (props = {}) =>
    JSON.stringify({
      format: "formicand.design/2",
      id: "0123456789abcdef0123",
      title: "Test",
      boards: [{ id: "b", name: "Page", width: 100, height: 60, layers: [{ ...layer, ...props }] }]
    });
  const cache = new Map([[layer.id, layer]]);
  assert.equal(readPrototype(file(), path, cache).boards[0].layers[0], layer);
  assert.equal(readPrototype(file({ text: "Stop" }), path, cache).boards[0].layers[0].text, "Stop");
  const moved = new Set();
  const resolved = readPrototype(file({ x: 18, width: 77 }), path, cache, moved);
  assert.deepEqual([...moved], ["child"]);
  assert.equal(resolved.boards[0].layers[0].width, 77);
  assert.throws(() => readPrototype(file({ x: "oops" }), path, cache, new Set()), /Invalid prototype/);
  assert.throws(() => readPrototype(file({ width: -4 }), path, cache, new Set()), /Invalid prototype/);
  assert.throws(
    () => readPrototype(file({ y: 8, css: "color:red" }), path, cache, new Set()),
    /Invalid prototype/
  );
  assert.throws(() => readPrototype(file({ bad: 42 }), path, cache), /Invalid prototype/);
  assert.throws(() => readPrototype(file({ toggle: "missing" }), path, cache), /Unknown interaction/);
});

test("closing before the first save suppresses the whole request but permits the next on the same run", () => {
  const { opened, streams } = fixture();
  const task = { taskId: "task", activeRunId: "r1" };
  const sync = (artifacts = [], runtimeEvents = []) =>
    streams.sync({ task, runtime: { active: true }, artifacts, runtimeEvents });
  const user = (id) => ({
    ...save(),
    eventId: "runtime-r1-" + id,
    payload: { type: "message_end", message: { role: "user", content: "再做一份" } }
  });
  const other = {
    ...file,
    artifactId: "other",
    relativePath: "prototypes/" + "c".repeat(20) + ".formicand"
  };
  sync([], [user(1)]);
  streams.dismiss();
  const initial = { ...save(), eventId: "runtime-r1-2" };
  sync([file], [initial]);
  assert.equal(streams.active(path, { task }), true);
  assert.deepEqual(opened, []);
  streams.reset();
  sync([file], [user(1), initial]);
  assert.deepEqual(opened, []);
  const third = {
    ...save({ artifactId: "other", artifactPath: other.relativePath, doc: "c".repeat(20) }),
    eventId: "runtime-r1-5"
  };
  sync([file, other], [initial, user(4), third]);
  assert.deepEqual(opened, [other.relativePath]);
  assert.equal(streams.active(path, { task }), false);
});

test("closing an empty canvas before the user event arrives keeps that same request closed", () => {
  for (const delivery of ["detail", "stream"]) {
    const { streams, opened } = fixture();
    const task = { taskId: "task", activeRunId: "r1" };
    const user = { role: "user", id: "first", content: "设计首页" };
    const sync = (messages, runtimeEvents, artifacts) =>
      streams.sync({ task, runtime: { active: true }, messages, runtimeEvents, artifacts });
    const start = (index, id) => ({
      ...save(),
      eventId: "runtime-r1-" + index,
      payload: { type: "message_end", message: { ...user, id, timestamp: index + 100 } }
    });
    sync([user], [], []);
    streams.dismiss();
    const events = [start(4, user.id), { ...save(), eventId: "runtime-r1-5" }];
    if (delivery === "stream") events.forEach(streams.receive);
    sync([user], events, [file]);
    assert.deepEqual(opened, [], delivery);
    // A repeat of the same text is a new request on this resident run.
    const doc = "b".repeat(20);
    const next = { ...file, artifactId: "new", relativePath: `prototypes/${doc}.formicand` };
    const saved = save({ doc, artifactId: next.artifactId, artifactPath: next.relativePath });
    sync(
      [user, { ...user, id: "next" }],
      [start(6, "next"), { ...saved, eventId: "runtime-r1-7" }],
      [file, next]
    );
    assert.deepEqual(opened, [next.relativePath]);
  }
});
