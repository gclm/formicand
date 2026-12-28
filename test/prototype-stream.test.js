import test from "node:test";
import assert from "node:assert/strict";
import { designArguments } from "../web/assets/prototype/arguments.js";
import { createDesignStreams } from "../web/assets/prototype/streams.js";
import { viewRuntimeEvent } from "../dist/src/runtime/conversation-history.js";
import { publishedPrototypes, reviewPrompt } from "../web/assets/prototype/messages.js";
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
test("a verified early receipt releases the card before visual checks and never duplicates it", () => {
  const { streams, detail, card, history } = fixture();
  const artifact = {
    relativePath: path,
    producerAgentId: "main",
    taskId: "one",
    artifactId: "file",
    sha256: "match"
  };
  const progress = record(3, {
    type: "tool_execution_update",
    toolCallId: "abc",
    toolName: "design_prototype",
    args: { action: "create", boards: [{ layers: [{ text: "x".repeat(5000) }] }] },
    partialResult: { content: [], details: { published: true, ...finish.payload.result.details } }
  });
  const projected = viewRuntimeEvent(progress);
  assert.deepEqual(projected.payload.args, { action: "create" });
  assert.equal(projected.payload.partialResult.details.artifactPath, path);
  streams.receive(projected);
  streams.sync({ ...detail, artifacts: [{ ...artifact, sha256: "wrong" }] });
  assert.equal(card.status, "drawing");
  streams.sync({ ...detail, artifacts: [artifact] });
  assert.deepEqual(history, ["published"]);
  assert.equal(card.path, path);
  streams.receive(finish);
  const links = publishedPrototypes([projected, finish], "one", [artifact]);
  assert.deepEqual([...links.keys()], [path]);
  assert.deepEqual(history, ["published"]);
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
test("a resumed repair keeps the latest delivered comment batch until a new chat request", () => {
  const streams = createDesignStreams({ progress() {}, finish() {} });
  const note = {
    boardId: "home",
    board: "首页",
    target: "标题",
    text: "换成蓝色",
    bounds: { x: 1, y: 2, width: 15, height: 7 }
  };
  const message = reviewPrompt({ path, version: 1 }, [note]);
  const request = record(0, {
    type: "message_end",
    message: { role: "custom", customType: "formicand-user-message", details: { message } }
  });
  const previous = record(1, { type: "turn_end" });
  const revision = (index, id) => [
    update(index, { type: "toolcall_start", id, toolName: "design_prototype" }),
    update(index + 1, {
      type: "toolcall_delta",
      delta: JSON.stringify({
        action: "revise",
        artifactPath: path,
        boards: [{ id: "other", name: "其他", width: 100, height: 70, layers: [] }]
      })
    })
  ];
  const [first, body] = revision(2, "fix");
  streams.sync({ task, runtime: { active: true }, runtimeEvents: [request, previous, first, body] });
  const pin = streams.pinVersion();
  const card = streams.find(first.eventId);
  assert.deepEqual([...card.review.boards], ["home"]);
  assert.equal(card.current, undefined);
  streams.receive(record(4, { type: "message_end", message: { role: "assistant", stopReason: "toolUse" } }));
  assert.equal(pin(), true);
  streams.receive(
    record(5, {
      type: "message_end",
      message: { role: "user", content: [{ type: "text", text: "把其他页面也改成蓝色" }] }
    })
  );
  assert.equal(pin(), false);
  const [chat, next] = revision(6, "chat");
  streams.receive(chat);
  streams.receive(next);
  assert.equal(streams.find(chat.eventId).current.name, "其他");
  assert.deepEqual([...card.review.boards], ["home"]);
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
  read.sync(detail([start, { ...finish, agentId: "worker", runId: "child-run" }, delta]));
  assert.equal(begun.length, 2);

  const revising = make();
  revising.sync(detail([]));
  revising.receive(start);
  revising.receive(part(2, `{"action":"revise","artifactPath":"${path}","changes":[{"id":"t","y":76}`));
  assert.equal(revising.find(start.eventId).status, "drawing");
  assert.equal(begun.length, 2);
});
test("a later design cannot reopen the drawer until the next user request, even on a resident run", () => {
  const opened = [];
  const streams = createDesignStreams({ progress() {}, finish() {}, begin: (card) => opened.push(card.key) });
  streams.sync({ task, runtime: { active: true }, runtimeEvents: [start, delta] });
  streams.receive(update(3, { type: "toolcall_start", id: "two", toolName: "design_prototype" }));
  streams.receive(record(4, delta.payload));
  assert.deepEqual(opened, [start.eventId]);
  streams.receive(record(5, { type: "message_end", message: { role: "user", content: "再做一份" } }));
  const third = update(6, { type: "toolcall_start", id: "three", toolName: "design_prototype" });
  streams.receive(third);
  streams.receive(record(7, delta.payload));
  assert.deepEqual(opened, [start.eventId, third.eventId]);
});

test("a fast V1 with settled deltas opens once, but history and previously offered drafts do not reopen", () => {
  const opened = [];
  const make = () =>
    createDesignStreams({ progress() {}, finish() {}, begin: (card) => opened.push(card.path ?? "draft") });
  const empty = { task, runtime: { active: true }, runtimeEvents: [], artifacts: [] };
  const artifact = {
    relativePath: path,
    producerAgentId: "main",
    taskId: "one",
    artifactId: "file",
    sha256: "match"
  };
  const settled = {
    ...empty,
    artifacts: [artifact],
    runtimeEvents: [start, record(3, { type: "message_end", message: { role: "assistant" } }), finish]
  };
  const streams = make();
  streams.sync(empty);
  streams.sync(settled);
  streams.sync({ ...settled, artifacts: [artifact] });
  make().sync(settled);
  const returning = make();
  returning.sync({ task: { taskId: task.taskId }, loading: true, messages: [] });
  returning.sync({ ...settled, runtime: { active: false } });
  assert.deepEqual(opened, [path]);
  const live = make();
  live.sync(empty);
  live.receive(start);
  live.receive(delta);
  live.sync(settled);
  assert.deepEqual(opened, [path, "draft"]);
  const wrong = make();
  wrong.sync(empty);
  wrong.sync({ ...settled, artifacts: [{ ...artifact, sha256: "wrong" }] });
  assert.deepEqual(opened, [path, "draft"]);
});
test("a compact V1 matches its receipt in either order, even on the first snapshot of a new run", () => {
  const artifact = {
    relativePath: path,
    producerAgentId: "main",
    taskId: "one",
    artifactId: "file",
    sha256: "match"
  };
  const empty = { task, runtime: { active: true }, runtimeEvents: [], artifacts: [] };
  const ready = [start, record(3, { type: "message_end", message: { role: "assistant" } })];
  const worker = { ...finish, agentId: "worker", runId: "child-run" };
  const delivered = { ...empty, artifacts: [artifact], runtimeEvents: [...ready, worker, finish] };
  const cases = [
    { label: "file first", first: { ...empty, artifacts: [artifact], runtimeEvents: ready } },
    { label: "receipt first", first: { ...empty, runtimeEvents: delivered.runtimeEvents } },
    { label: "first detail of new run", first: { ...empty, task: { ...task, activeRunId: "previous" } } },
    { label: "between runs", first: { ...empty, task: { ...task, activeRunId: undefined } } },
    { label: "late index validation", first: { ...delivered, artifacts: [{ ...artifact, sha256: "wrong" }] } }
  ];
  for (const { label, first } of cases) {
    const opened = [];
    const streams = createDesignStreams({
      progress() {},
      finish() {},
      begin: (card) => opened.push(card.path)
    });
    streams.sync(empty);
    streams.sync(first);
    assert.deepEqual(opened, [], label);
    streams.sync(delivered);
    streams.sync({ ...delivered, artifacts: [{ ...artifact }] });
    assert.deepEqual(opened, [path], label);
  }
  const opened = [];
  const streams = createDesignStreams({
    progress() {},
    finish() {},
    begin: (card) => opened.push(card.path)
  });
  streams.sync({ ...empty, task: { ...task, taskId: "other" } });
  streams.sync(delivered);
  streams.sync({ ...delivered, artifacts: [artifact] });
  assert.deepEqual(opened, [], "switching to an already published design is not a live delivery");
  streams.sync({ ...empty, task: { ...task, activeRunId: "later" } });
  streams.sync({ ...delivered, task: { ...task, activeRunId: "later" } });
  assert.deepEqual(opened, [], "old receipt in a different run");
});
test("a single refresh offers only the newest V1, even if an older index entry arrives late", () => {
  const newer = "prototypes/22222222222222222222/v1-1/Next.prototype.json";
  const file = (relativePath, artifactId) => ({
    relativePath,
    artifactId,
    taskId: "one",
    producerAgentId: "main",
    sha256: "match"
  });
  const a = file(path, "file"),
    b = file(newer, "second");
  const nextStart = update(5, { type: "toolcall_start", id: "def", toolName: "design_prototype" });
  const nextEnd = record(8, {
    ...finish.payload,
    toolCallId: "def",
    result: { details: { artifactPath: newer, artifactId: b.artifactId, sha256: b.sha256 } }
  });
  const ended = (n) =>
    record(n, { type: "message_end", message: { role: "assistant", stopReason: "toolUse" } });
  const first = [start, ended(3), finish],
    both = [...first, nextStart, ended(7), nextEnd];
  function deliveries(...snapshots) {
    const opened = [];
    const streams = createDesignStreams({
      progress() {},
      finish() {},
      begin: (card) => opened.push(card.path ?? card.key)
    });
    const sync = (runtimeEvents, artifacts) =>
      streams.sync({ task, runtime: { active: true }, runtimeEvents, artifacts });
    sync([], []);
    for (const [events, files] of snapshots) sync(events, files);
    sync(both, [b, a]);
    sync(both, [a, b]);
    return opened;
  }
  assert.deepEqual(deliveries([both, [a, b]]), [newer]);
  assert.deepEqual(deliveries([both, [b]]), [newer]);
  assert.deepEqual(deliveries([first, [a]]), [path]);
  const user = record(5, { type: "message_end", message: { role: "user", content: "另开一张" } });
  const later = [...first, user, record(6, nextStart.payload), ended(7), nextEnd];
  assert.deepEqual(deliveries([first, [a]], [later, [a, b]]), [path, newer]);
  assert.deepEqual(deliveries([[...first, nextStart, record(6, delta.payload)], [a]]), [nextStart.eventId]);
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
