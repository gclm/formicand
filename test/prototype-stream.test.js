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
