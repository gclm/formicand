import test from "node:test";
import assert from "node:assert/strict";
import { designArguments } from "../web/assets/prototype/arguments.js";
import { createDesignStreams } from "../web/assets/prototype/streams.js";
import { readPrototype } from "../dist/src/kit/prototype/scene.js";

test("a partial tool argument delivers a layer on its closing brace, including escaped text", () => {
  const changes = [];
  const write = designArguments((kind, value, index) => changes.push([kind, value, index]));
  const layer = { id: "t", type: "text", text: 'Title \\ "}, ] " 😀', x: 1, y: 2, width: 50, height: 20 };
  const source = JSON.stringify(layer);
  write(
    '{"action":"create","title":"Test","boards":[{"id":"one","width":100,"height":70,"name":"A","layers":['
  );
  for (const c of source.slice(0, -1)) write(c);
  assert.deepEqual(
    changes.map((c) => c[0]),
    ["action", "title", "board"]
  );
  write("}");
  assert.deepEqual(changes.at(-1), ["layers", layer, 0]);
  write(
    ',{"bad":},' +
      source +
      ']},{"layers":[' +
      source +
      '],"name":"B","id":"two","width":85,"height":86}],"changes":[{"id":"t","y":76}],"remove":["id"]}'
  );
  assert.deepEqual(
    changes.filter((c) => c[0] === "layers").map((c) => c[2]),
    [0, 0, 1]
  );
  assert.deepEqual(changes.at(-2), ["changes", { id: "t", y: 76 }, undefined]);
  assert.deepEqual(changes.at(-1), ["remove", "id", undefined]);
});

const path = "prototypes/0123456789abcdef0123/v1-1/Test.prototype.json";
const task = { taskId: "one", activeRunId: "r", status: "running" };
const record = (n, payload) => ({
  type: "runtime_event",
  eventId: "runtime-r-" + n,
  taskId: "one",
  runId: "r",
  agentId: "main",
  payload
});
const update = (n, e) =>
  record(n, { type: "message_update", assistantMessageEvent: { contentIndex: 0, ...e } });
const start = update(1, { type: "toolcall_start", id: "abc", toolName: "design_prototype" });
const delta = update(2, {
  type: "toolcall_delta",
  delta:
    '{"action":"create","title":"Test","boards":[{"name":"One","id":"a","width":100,"height":72,"layers":['
});
const finish = record(4, {
  type: "tool_execution_end",
  toolCallId: "abc",
  toolName: "design_prototype",
  result: { details: { artifactPath: path, artifactId: "file", sha256: "match" } }
});
function fixture() {
  const history = [];
  const streams = createDesignStreams({
    progress: () => {},
    open: () => {},
    begin: () => {},
    finish: (card) => history.push(card.status)
  });
  const detail = { task, runtime: { active: true }, runtimeEvents: [start, delta] };
  streams.sync(detail);
  return { streams, history, detail, card: streams.find(start.eventId) };
}
test("a live design ignores duplicate and foreign events and waits for its matching receipt", () => {
  const { streams, history, detail, card } = fixture();
  streams.receive(delta);
  streams.receive({ ...finish, taskId: "another" });
  assert.equal(card.status, "drawing");
  assert.equal(card.ops.length, 1);
  streams.receive(finish);
  const artifact = {
    relativePath: path,
    producerAgentId: "main",
    taskId: "one",
    artifactId: "file",
    sha256: "wrong"
  };
  streams.sync({ ...detail, artifacts: [artifact] });
  assert.deepEqual(history, []);
  streams.sync({ ...detail, artifacts: [{ ...artifact, sha256: "match" }] });
  assert.deepEqual(history, ["published"]);
  assert.equal(card.path, path);
  assert.equal(card.ops.length, 0);
});
test("returning to a running design resumes its progress without stopping it", () => {
  const { streams, history, detail } = fixture();
  streams.sync({ task: { ...task, taskId: "two", activeRunId: "q" } });
  assert.equal(streams.find(start.eventId), undefined);
  streams.sync(detail);
  assert.equal(streams.find(start.eventId).status, "drawing");
  assert.equal(streams.find(start.eventId).ops.length, 1);
  assert.deepEqual(history, []);
});
test("a new design opens once with its first board, never again on return or for a revision", () => {
  const begun = [];
  const make = () =>
    createDesignStreams({
      progress: () => {},
      open: () => {},
      finish: () => {},
      begin: (card) => begun.push(card.key)
    });
  const detail = (runtimeEvents) => ({ task, runtime: { active: true }, runtimeEvents });
  const part = (n, delta) => update(n, { type: "toolcall_delta", delta });

  const live = make();
  live.sync(detail([]));
  live.receive(start);
  live.receive(part(2, '{"action":"create","title":"Test","boards":['));
  assert.deepEqual(begun, []);
  live.receive(part(3, '{"name":"One","id":"a","width":100,"height":72,"layers":[]}'));
  live.receive(part(4, ',{"name":"Two","id":"b","width":100,"height":72,"layers":[]}'));
  assert.deepEqual(begun, [start.eventId]);

  live.sync({ task: { ...task, taskId: "two", activeRunId: "q" } });
  live.sync(detail([]));
  live.sync(detail([start, delta]));
  assert.equal(live.find(start.eventId).status, "drawing");
  assert.equal(begun.length, 1);

  // A detail read of the open conversation can deliver the event first.
  const read = make();
  read.sync(detail([]));
  read.sync(detail([start, delta]));
  assert.equal(begun.length, 2);

  const revising = make();
  revising.sync(detail([]));
  revising.receive(start);
  revising.receive(part(2, `{"action":"revise","artifactPath":"${path}","changes":[{"id":"t","y":76}`));
  assert.equal(revising.find(start.eventId).status, "drawing");
  assert.equal(begun.length, 2);
});
test("failed or interrupted designs release their fragments and ignore late writes", () => {
  for (const status of ["failed", "stopped"]) {
    const { streams, history, card, detail } = fixture();
    if (status === "failed") streams.receive({ ...finish, payload: { ...finish.payload, isError: true } });
    else
      streams.receive(
        record(3, { type: "message_end", message: { role: "assistant", stopReason: "aborted" } })
      );
    streams.receive(delta);
    streams.receive(finish);
    assert.deepEqual(history, [status === "failed" ? "failed" : "stopped"]);
    assert.equal(card.ops.length, 0);
    streams.reset();
    streams.sync({ ...detail, runtime: { active: false } });
    assert.equal(streams.find(start.eventId), undefined);
  }
});
test("promoting a stream reuses exactly equal layers, revalidates changes and checks every interaction", () => {
  const layer = { id: "child", x: 0, y: 2, width: 12, height: 18, type: "button", text: "Go" };
  const file = (props = {}) =>
    JSON.stringify({
      format: "formicand.open-pencil/1",
      id: "0123456789abcdef0123",
      title: "Test",
      version: 1,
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
