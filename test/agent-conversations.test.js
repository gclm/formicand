import assert from "node:assert/strict";
import fs, { mkdtemp, rm, readFile, readdir, writeFile, mkdir, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { controlAddress, controlEvents, controlRequest } from "../dist/src/kit/link/local.js";
import { Brain } from "../dist/agent/brain/brain.js";
import { brainModel } from "../dist/agent/brain/launch.js";
import { Inbox } from "../dist/agent/brain/inbox.js";
import { Transcript } from "../dist/agent/brain/transcript.js";
import { Conversations } from "../dist/agent/conversations.js";
import { Proposals } from "../dist/agent/proposals.js";
import { settingsAnswer } from "../dist/agent/settings.js";
import { openSecretStore } from "../dist/agent/secrets.js";
import { Devices } from "../dist/agent/devices.js";
import { keyPair, seedConversations, startQueen, waitFor } from "./fixtures/queen.mjs";
import { modelProtocolFixture } from "./model-protocol-fixture.mjs";

const user = (body) =>
  body.messages
    .filter((m) => m.role === "user")
    .map((m) => m.content[0].text)
    .join("\n");
async function fixture(t, titles = [], respond) {
  const home = await mkdtemp(process.platform === "win32" ? join(tmpdir(), "qc-") : "/tmp/qc-");
  const env = {
    ...process.env,
    FORMICAND_AGENT_SECRET_STORE: "file",
    FORMICAND_AGENT_HOME: home,
    FORMICAND_AGENT_MODEL_CATALOG_URL: "",
    FORMICAND_AGENT_LINK_PORT: "0",
    FORMICAND_AGENT_RELEASES_URL: "http://127.0.0.1:1"
  };
  const address = controlAddress(home);
  const wait = Promise.withResolvers();
  const model = await modelProtocolFixture("openai-completions", async (body) => {
    const text = user(body).split("<message ").at(-1);
    if (text.includes("hold-open")) await wait.promise;
    return respond?.(body, text) ?? { text: "reply to " + text.split(">")[1].trim().split("<")[0].trim() };
  });
  let service;
  const streams = [];
  const request = (path, method = "GET", body) => controlRequest(address, path, method, body);
  const start = async () => {
    service = await startQueen(env);
  };
  const stop = async () => {
    for (const stream of streams.splice(0)) stream.close();
    await service?.stop();
    service = undefined;
  };
  t.after(async () => {
    wait.resolve();
    await stop();
    await model.close();
    await rm(home, { recursive: true, force: true });
  });
  const topics = await seedConversations(
    home,
    titles.map((title) => ({ title }))
  );
  await start();
  const chat = (id) => {
    const prefix = id ? "/conversations/" + id : "";
    const ask = (path, method, body) => request(prefix + path, method, body);
    const history = async () => (await ask("/brain/history")).events;
    return {
      ask,
      history,
      status: () => ask("/brain"),
      send: async (text) => (await ask("/brain/messages", "POST", { text })).id,
      subscribe() {
        const events = [];
        streams.push(controlEvents(address, prefix + "/brain/events", (e) => events.push(e)));
        return events;
      },
      settled: (turn) =>
        waitFor(
          async () => (await history()).find((e) => e.id === turn && e.type === "settled"),
          "settled " + turn,
          800
        )
    };
  };
  return {
    home,
    chat,
    model,
    request,
    topics,
    async configure() {
      await request("/model", "PUT", {
        api: "openai-completions",
        baseUrl: model.baseUrl,
        model: "protocol-fixture",
        apiKey: "sk-test"
      });
      await waitFor(async () => (await chat().status()).state === "ready", "configured", 800);
    },
    async restart(before) {
      await stop();
      await before?.();
      await start();
    },
    async duplicate() {
      const other = await startQueen(env);
      await other.stop();
    },
    resume: () => wait.resolve()
  };
}

test("Queen keeps named conversations across restarts without moving the default, and rejects unknown targets", async (t) => {
  const { request, chat, topics, restart } = await fixture(t, ["甲", "乙"]);
  const [a, b] = topics;
  assert.ok((await request("/status")).features.includes("conversations"));
  const list = async () => (await request("/conversations")).conversations;
  assert.deepEqual(
    (await list()).map((c) => c.id),
    ["main", a, b]
  );
  await assert.rejects(request("/conversations", "POST", {}), /接口/);
  assert.notEqual(a, b);
  await assert.rejects(request("/conversations/main", "PUT", { archived: true }), /主对话/);
  await assert.rejects(request("/conversations/" + a, "PUT", { title: "   " }), /名称/);
  await assert.rejects(chat("not-a-chat").send("mistake"), /对话|接口/);
  await assert.rejects(chat(a).send("no model"), /设置模型/);
  // The desktop badge counts individual requests even when both arrive in a hidden topic.
  await Promise.all(
    ["docs", "calendar"].map((name) =>
      chat(a).ask("/proposals", "POST", {
        kind: "add_mcp_server",
        name,
        config: { url: "https://mcp.invalid/mcp" }
      })
    )
  );
  await request("/conversations/" + a, "PUT", { title: "单独讨论", archived: true });
  for (const item of await list()) assert.equal(item.pending, item.id === a ? 2 : 0);
  await restart();
  const restored = await list();
  assert.equal(restored.length, 3);
  assert.ok(restored.find((c) => c.id === a && c.title === "单独讨论" && c.archived));
  assert.ok(restored.find((c) => c.id === b && c.title === "乙" && !c.archived));
  await request("/conversations/" + a, "PUT", { archived: false });
  assert.equal((await list()).find((c) => c.id === a).archived, false);
  assert.deepEqual(await chat().history(), []);
});

test("profile and search changes keep cold topics unconfigured until the first model is saved", async (t) => {
  const { chat, topics, configure, request } = await fixture(t, ["微信 Bot私聊"]);
  const [id] = topics;
  const topic = chat(id);
  assert.equal((await topic.status()).state, "unconfigured");
  await request("/profile", "PUT", { instructions: "Use short answers." });
  assert.equal((await topic.status()).state, "unconfigured");
  await request("/search", "PUT", { enabled: false });
  await assert.rejects(topic.send("no model"), /还没有设置模型连接/);
  assert.deepEqual(await topic.history(), []);
  await configure();
  assert.equal((await topic.status()).state, "stopped");
  await topic.settled(await topic.send("now configured"));
  assert.ok(!(await topic.history()).some((event) => event.type === "error"));
});

test("a late missing-model read cannot undo the first connection saved while a topic opens", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "q-config-"));
  const store = await openSecretStore(home, { env: { FORMICAND_AGENT_SECRET_STORE: "file" } });
  const brain = new Brain(home, store, randomUUID());
  const read = fs.readFile;
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.mock.method(fs, "readFile", async (path, ...args) => {
    try {
      return await read(path, ...args);
    } finally {
      if (path === join(home, "model.json")) {
        entered.resolve();
        await release.promise;
      }
    }
  });
  syncBuiltinESMExports();
  const opening = brain.open();
  try {
    await entered.promise;
    t.mock.restoreAll();
    syncBuiltinESMExports();
    const result = await settingsAnswer(
      { home, store, brain },
      {
        method: "PUT",
        path: "/model",
        body: async () => ({
          api: "openai-completions",
          baseUrl: "http://127.0.0.1:1/v1",
          model: "test",
          apiKey: "sk-test"
        })
      }
    );
    assert.equal(result.status, 200);
    release.resolve();
    await opening;
    assert.equal(brain.status().state, "stopped");
    assert.equal(brain.status().pid, undefined);
  } finally {
    release.resolve();
    await opening;
    await brain.close();
    await rm(home, { recursive: true, force: true });
  }
});

async function registry(t, seed) {
  const home = await mkdtemp(join(tmpdir(), "q-local-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = await openSecretStore(home, { env: { FORMICAND_AGENT_SECRET_STORE: "file" } });
  const inbox = await Inbox.open(home);
  await seed?.(home, inbox);
  const conversations = new Conversations(
    home,
    store,
    undefined,
    { finishTask() {} },
    new Proposals(home, store),
    inbox
  );
  await conversations.open();
  return { home, store, inbox, conversations };
}

test("startup removes only empty desktop topics, including an opened one, before restoring channel bindings", async (t) => {
  const [neverOpened, opened, archived, saved, upload, bound, github, queued] = Array.from(
    { length: 8 },
    () => randomUUID()
  );
  const { home, conversations } = await registry(t, async (home, inbox) => {
    await seedConversations(
      home,
      [neverOpened, opened, archived, saved, upload, bound, github, queued].map((id) => ({
        id,
        title: "",
        archived: id === archived
      }))
    );
    const dir = (id) => join(home, "conversations", id);
    await mkdir(join(dir(opened), "brain"), { recursive: true });
    await mkdir(dir(archived));
    await mkdir(join(dir(saved), "brain"), { recursive: true });
    await writeFile(join(dir(saved), "brain", "transcript.jsonl"), "existing transcript");
    await mkdir(join(dir(upload), "references"), { recursive: true });
    await writeFile(join(dir(upload), "references", "file"), "draft");
    inbox.channels.bind({
      provider: "weixin",
      conversation: bound,
      account: "bot",
      peer: "owner",
      chat: "dm"
    });
    inbox.github.connect({
      session: randomUUID(),
      client: "fixture",
      user: 1,
      login: "owner",
      conversation: github
    });
    inbox.accept(queued, {
      id: randomUUID(),
      attemptId: randomUUID(),
      text: "queued",
      at: new Date(),
      source: { from: "owner", via: "client" },
      files: []
    });
  });
  try {
    const expected = ["main", saved, upload, bound, github, queued];
    assert.deepEqual(
      conversations.list().map(({ id }) => id),
      expected
    );
    const stored = JSON.parse(await readFile(join(home, "conversations.json"), "utf8"));
    assert.deepEqual(
      stored.conversations.map(({ id }) => id),
      expected
    );
    for (const id of [neverOpened, opened, archived]) {
      await assert.rejects(conversations.get(id), /找不到/);
      await assert.rejects(readdir(join(home, "conversations", id)), { code: "ENOENT" });
    }
    assert.equal(
      await readFile(join(home, "conversations", saved, "brain", "transcript.jsonl"), "utf8"),
      "existing transcript"
    );
    assert.equal(await readFile(join(home, "conversations", upload, "references", "file"), "utf8"), "draft");
  } finally {
    await conversations.close();
  }
});

test("Queen limits tool images across topics and resolves each call only in its own history", async (t) => {
  const { conversations } = await registry(t);
  try {
    const main = (await conversations.get("main")).brain;
    const other = (await conversations.get((await conversations.createChannel("微信 Bot私聊")).id)).brain;
    const query = { runId: "turn", callId: "capture", index: 0 };
    const data = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
    function capture(brain, toolCallId) {
      brain.current = { id: query.runId };
      brain.event({
        type: "tool_execution_end",
        toolName: "computer_observe",
        toolCallId,
        result: { content: [{ type: "image", mimeType: "image/gif", data }] }
      });
      brain.current = undefined;
    }
    capture(main, query.callId);
    assert.deepEqual(main.toolImage(query).data, Buffer.from(data, "base64"));
    assert.equal(other.toolImage(query), undefined);
    capture(other, query.callId);
    for (let i = 0; i < 127; i++) capture(other, "extra-" + i);
    assert.equal(main.toolImage(query), undefined);
    assert.deepEqual(other.toolImage(query).data, Buffer.from(data, "base64"));
  } finally {
    await conversations.close();
  }
});

test("closing Queen waits for a cold transcript repair and accepts no later catalog writes or opens", async (t) => {
  const { home, inbox, conversations } = await registry(t);
  const { id } = await conversations.createChannel("saved");
  const folder = join(home, "conversations", id, "brain");
  await mkdir(folder, { recursive: true });
  const file = join(folder, "transcript.jsonl");
  const text = JSON.stringify({ type: "message", seq: 1, id: "unfinished", text: "hello" }) + "\n{";
  await writeFile(file, text);
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const open = Transcript.prototype.open;
  t.mock.method(Transcript.prototype, "open", async function () {
    entered.resolve();
    await release.promise;
    await open.call(this);
  });
  const closed = t.mock.method(inbox, "close");
  const opening = conversations.get(id);
  await entered.promise;
  const closing = conversations.close();
  try {
    await new Promise(setImmediate);
    assert.equal(closed.mock.callCount(), 0);
    await assert.rejects(conversations.get("main"), /退出/);
    await assert.rejects(async () => conversations.createChannel("微信 Bot私聊"), /退出/);
    await assert.rejects(async () => conversations.update(id, { title: "late" }), /退出/);
  } finally {
    release.resolve();
    await Promise.all([closing, assert.rejects(opening, /退出/)]);
  }
  assert.equal(closed.mock.callCount(), 1);
  const events = (await readFile(file, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).type);
  assert.deepEqual(events, ["message", "error", "settled"]);
  assert.equal(
    JSON.parse(await readFile(join(home, "conversations.json"), "utf8")).conversations[1].title,
    "saved"
  );
});

test("closing Queen drains an admitted device rename through all topics before closing their jobs", async (t) => {
  const { conversations } = await registry(t);
  const { id } = await conversations.createChannel("微信 Bot私聊");
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const devices = {
    async rename(id, name) {
      entered.resolve();
      await release.promise;
      return { id, name };
    }
  };
  const writes = [];
  for (const topic of ["main", id]) {
    const { jobs } = await conversations.get(topic);
    const close = t.mock.method(jobs, "close");
    t.mock.method(jobs, "renamed", async (device, name) => {
      assert.equal(close.mock.callCount(), 0);
      writes.push([topic, device, name]);
    });
  }
  const renaming = conversations.renameDevice(devices, "computer", "new");
  await entered.promise;
  const closing = conversations.close();
  try {
    await new Promise(setImmediate);
    await assert.rejects(async () => conversations.renameDevice(devices, "computer", "late"), /退出/);
  } finally {
    release.resolve();
    await Promise.all([renaming, closing]);
  }
  assert.deepEqual(writes, [
    ["main", "computer", "new"],
    [id, "computer", "new"]
  ]);
});

test("a retiring topic cannot fail a shared thinking change, but a live Pi rejection is reported", async (t) => {
  const { home, store, conversations } = await registry(t);
  const model = {
    api: "openai-completions",
    baseUrl: "http://127.0.0.1:1/v1",
    model: "protocol-fixture",
    thinking: "medium"
  };
  await writeFile(join(home, "model.json"), JSON.stringify(model));
  const set = (level) =>
    settingsAnswer(
      { home, store, brain: conversations },
      {
        method: "PUT",
        path: "/model/thinking",
        body: async () => ({ level })
      }
    );
  const main = (await conversations.get("main")).brain;
  const other = (await conversations.get((await conversations.createChannel("微信 Bot私聊")).id)).brain;
  const applied = [];
  const ready = (brain, command) =>
    Object.assign(brain, {
      state: "ready",
      launched: brainModel(model),
      rpc: { command }
    });
  ready(main, async (_type, { level }) => applied.push(level));
  ready(other, async () => {
    throw new Error("Pi refused");
  });
  try {
    other.parking = true;
    assert.equal((await set("high")).body.chosen, "high");
    other.parking = false;
    other.reloadAfterTurn = true;
    assert.equal((await set("low")).status, 200);
    assert.deepEqual(applied, ["high", "low"]);
    other.reloadAfterTurn = false;
    await assert.rejects(set("medium"), /Pi refused/);
    // The pipe was writable when the command left, but the process exited before its response.
    ready(other, async () => {
      other.exited("gone", 0);
      throw new Error("gone");
    });
    assert.equal((await set("high")).status, 200);
    assert.equal(other.status().state, "stopped");
    assert.equal(JSON.parse(await readFile(join(home, "model.json"), "utf8")).thinking, "high");
  } finally {
    await conversations.close();
  }
});

test("two Queen sessions run concurrently, stop only their own turn and resume their own Pi history", async (t) => {
  const { chat, topics, configure, model, request, restart, resume } = await fixture(t, ["B"]);
  const [bId] = topics;
  await configure();
  const a = chat("main"),
    legacy = chat();
  const b = chat(bId);
  const eventsA = a.subscribe(),
    eventsB = b.subscribe();
  await waitFor(
    () => eventsA.some((e) => e.type === "state") && eventsB.some((e) => e.type === "state"),
    "both streams"
  );
  await a.settled(await legacy.send("main-first"));
  const long = await a.send("hold-open");
  await waitFor(() => model.requests.some((r) => user(r.body).includes("hold-open")), "busy main");
  const short = await b.send("other-first");
  await b.settled(short);
  assert.equal((await a.status()).busy, true);
  assert.notEqual((await a.status()).pid, (await b.status()).pid);
  assert.equal((await b.ask("/brain/stop", "POST", { id: long })).stopped, false);
  assert.equal((await a.ask("/brain/stop", "POST", { id: short })).stopped, false);
  assert.equal((await a.status()).busy, true);
  assert.equal((await a.ask("/brain/stop", "POST", { id: long })).stopped, true);
  assert.ok((await a.settled(long)).stopped);
  resume();
  // The other topic's reply is audible without sharing the message or the turn id.
  const notices = (events) => events.filter((event) => event.type === "topic-notice");
  assert.deepEqual(notices(eventsA), [{ type: "topic-notice", conversationId: bId, reason: "reply" }]);
  assert.deepEqual(notices(eventsB), [{ type: "topic-notice", conversationId: "main", reason: "reply" }]);
  assert.ok(eventsA.every((e) => e.id !== short));
  assert.ok(eventsB.every((e) => e.id !== long));
  assert.deepEqual(await legacy.history(), await a.history());
  assert.doesNotMatch(JSON.stringify(await b.history()), /main-first|hold-open/);
  assert.doesNotMatch(JSON.stringify(await legacy.history()), /other-first/);
  await assert.rejects(b.ask("/brain/retry", "POST", { id: long }), /重试/);
  const savedB = await b.history();
  await restart();
  assert.deepEqual(await b.history(), savedB);
  assert.equal((await b.status()).pid, undefined, "reading history does not start Pi");
  await Promise.all([a.settled(await legacy.send("main-after")), b.settled(await b.send("other-after"))]);
  const after = (text) => user(model.requests.find((r) => user(r.body).includes(text)).body);
  assert.match(after("main-after"), /main-first/);
  assert.match(after("other-after"), /other-first/);
  assert.doesNotMatch(after("main-after"), /other-first|other-after/);
  assert.doesNotMatch(after("other-after"), /main-first|main-after|hold-open/);
  assert.ok((await request("/conversations")).conversations.every((c) => !c.busy));
});

test("lost Pi state keeps its visible transcript and never silently starts over", async (t) => {
  const { home, chat, configure, model, topics, restart } = await fixture(t, ["微信 Bot私聊"]);
  const [id] = topics;
  await configure();
  const topic = chat(id);
  await topic.settled(await topic.send("known-history"));
  const dir = join(home, "conversations", id, "brain");
  const session = join(dir, "sessions"),
    backup = join(dir, "backup");
  await restart(() => rename(session, backup));
  const count = model.requests.length;
  const turn = await topic.send("continue here");
  await topic.settled(turn);
  assert.match((await topic.status()).problem, /恢复/);
  assert.ok(
    (await topic.history()).some((e) => e.id === turn && e.type === "error" && e.message.includes("恢复"))
  );
  await assert.rejects(topic.send("no empty restart"), /恢复/);
  assert.equal(model.requests.length, count);
  await chat().settled(await chat().send("still works"));
  await restart(async () => {
    await rm(session, { recursive: true, force: true });
    await rename(backup, session);
  });
  await topic.settled(await topic.send("restored"));
  assert.match(user(model.requests.at(-1).body), /known-history/);
});

test("a sleeping Queen conversation wakes once for two messages and resumes its own context", async (t) => {
  const { home, configure, model } = await fixture(t);
  await configure();
  const store = await openSecretStore(home, { env: { FORMICAND_AGENT_SECRET_STORE: "file" } });
  const brain = new Brain(home, store, randomUUID(), 80);
  try {
    await brain.open();
    const owner = { from: "owner", via: "client" };
    brain.send("before-sleep", owner);
    await waitFor(
      () => brain.history().some((e) => e.type === "settled") && brain.status().state === "stopped",
      "park",
      800
    );
    assert.equal(brain.status().pid, undefined);
    brain.send("after-sleep-1", owner);
    brain.send("after-sleep-2", owner);
    await waitFor(() => brain.history().filter((e) => e.type === "settled").length === 3, "wake", 800);
    assert.equal(model.requests.length, 3);
    assert.match(user(model.requests.at(-1).body), /before-sleep[\s\S]*after-sleep-1[\s\S]*after-sleep-2/);
  } finally {
    await brain.close();
  }
});

test("uploads, original work paths, outputs and setup proposals stay with their conversation", async (t) => {
  let upload;
  const { home, chat, topics, configure, request, restart } = await fixture(
    t,
    ["微信 Bot私聊"],
    (body, text) => {
      const results = body.messages.filter((message) => message.role === "tool");
      if (!text.includes("produce a file")) return;
      if (!results.length) return { name: "read_attachment", arguments: { path: upload.path } };
      if (results.length === 1)
        return { name: "write", arguments: { path: "result.md", content: "made in B" } };
      if (results.length === 2) return { name: "install_skill", arguments: { folder: "demo-skill" } };
      return { text: "[result](result.md)" };
    }
  );
  const [id] = topics;
  await configure();
  const a = chat("main"),
    b = chat(id);
  const eventsA = a.subscribe(),
    eventsB = b.subscribe();
  const folder = join(home, "conversations", id);
  const skill = join(folder, "brain", "work", "demo-skill");
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, "SKILL.md"), "---\nname: demo-skill\ndescription: Demo only\n---\n\nDo it.\n");
  upload = await b.ask("/brain/files?name=shared.txt", "POST", { message: "Only for B" });
  const preview = "/brain/preview?path=" + encodeURIComponent(upload.path);
  assert.match((await b.ask(preview)).text, /Only for B/);
  await assert.rejects(a.ask(preview), /文件/);
  await assert.rejects(a.ask("/brain/messages", "POST", { text: "wrong", files: [upload.path] }), /文件/);
  const turn = (await b.ask("/brain/messages", "POST", { text: "produce a file", files: [upload.path] })).id;
  await b.settled(turn);
  const output = await waitFor(
    () => eventsB.find((event) => event.type === "outputs" && event.outputs.length)?.outputs[0],
    "file"
  );
  assert.equal(output.turn, turn);
  assert.equal((await b.ask("/brain/preview?path=" + encodeURIComponent(output.path))).text, "made in B");
  await assert.rejects(a.ask("/brain/preview?path=" + encodeURIComponent(output.path)), /文件/);
  assert.equal((await a.ask("/brain/paths?q=result")).files.length, 0);
  assert.equal((await b.ask("/brain/paths?q=result")).files.length, 1);
  assert.match(JSON.stringify(await b.history()), /Only for B/);
  const [pending] = (await b.ask("/proposals")).proposals;
  assert.equal(pending.kind, "install_skill");
  assert.ok(
    eventsA.some((e) => e.type === "topic-notice" && e.conversationId === id && e.reason === "approval")
  );
  assert.deepEqual((await a.ask("/proposals")).proposals, []);
  assert.ok(
    (await request("/conversations")).conversations.find(
      (c) => c.id === id && c.pending === 1 && c.title === "微信 Bot私聊"
    )
  );
  const answer = "/proposals/" + pending.id + "/answer";
  await assert.rejects(a.ask(answer, "POST", { approve: false }), /申请/);
  const approved = await b.ask(answer, "POST", { approve: true });
  await b.settled(approved.message);
  assert.match(await readFile(join(home, "skills", "demo-skill", "SKILL.md"), "utf8"), /demo-skill/);
  assert.ok(
    eventsA.every((e) => !(e.type === "outputs" && e.outputs.length) && !e.type.startsWith("proposal"))
  );
  assert.ok(eventsB.some((e) => e.type === "proposal-closed" && e.id === pending.id));
  await restart();
  const restored = b.subscribe();
  await waitFor(
    () => restored.some((e) => e.type === "outputs" && e.outputs[0]?.turn === turn),
    "restored outputs"
  );
  assert.deepEqual(await a.history(), []);
});

test("pending node reports after restart wake their own conversations, including an archived topic", async (t) => {
  const { home, chat, topics, configure, request, restart } = await fixture(t, ["B"]);
  const [id] = topics;
  await configure();
  await request("/conversations/" + id, "PUT", { archived: true });
  const seed = async (root, name, computer) => {
    const job = {
      id: randomUUID(),
      computer,
      computerName: "computer",
      project: "project",
      projectName: "project",
      title: name,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      state: "gone",
      open: true,
      toldQuestions: []
    };
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "jobs.json"), JSON.stringify({ jobs: [job] }));
  };
  await restart(async () => {
    const devices = new Devices(home);
    await devices.open();
    const device = await devices.add(keyPair().raw, "computer");
    await seed(home, "job-alpha", device.id);
    await seed(join(home, "conversations", id), "job-beta", device.id);
  });
  for (const [scope, own, other] of [
    ["main", "job-alpha", "job-beta"],
    [id, "job-beta", "job-alpha"]
  ]) {
    const topic = chat(scope);
    const report = await waitFor(
      async () => (await topic.history()).find((e) => e.type === "message" && e.source.from === "node"),
      "own report",
      800
    );
    await topic.settled(report.id);
    assert.ok(report.text.includes(own));
    assert.ok(!JSON.stringify(await topic.history()).includes(other));
    assert.deepEqual(
      (await topic.ask("/jobs")).jobs.map((job) => job.title),
      [own]
    );
  }
});

test("a settings reload during the Pi handshake cannot leave accepted work without a process", async () => {
  const brain = new Brain(tmpdir(), undefined, randomUUID());
  const handshake = Promise.withResolvers();
  let starts = 0;
  Object.assign(brain, {
    async launch() {
      starts++;
      if (starts === 1) {
        brain.child = { pid: 42 };
        await handshake.promise;
      }
    },
    stopChild() {}
  });
  brain.send("wake", { from: "owner", via: "client" });
  const first = brain.starting;
  brain.reload();
  brain.exited("changed during get_state", 0);
  handshake.resolve();
  await first;
  await new Promise(setImmediate);
  assert.equal(starts, 2);
  assert.equal(brain.status().queued, 1);
  await brain.close();
});

test("an old stop cannot interrupt a retry of the very same message", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "q-retry-"));
  const brain = new Brain(home, undefined);
  t.after(async () => {
    await brain.close();
    await rm(home, { recursive: true, force: true });
  });
  await brain.open();
  const commands = [];
  Object.assign(brain, {
    state: "ready",
    rpc: {
      async command(type) {
        commands.push(type);
      }
    }
  });
  const owner = { from: "owner", via: "client" };
  const { id } = brain.send("first", owner);
  const first = brain.status().activeId;
  brain.event({
    type: "message_end",
    message: { role: "assistant", stopReason: "error", errorMessage: "fails", content: [] }
  });
  brain.event({ type: "agent_settled" });
  assert.equal(brain.retry(id, owner).id, id);
  const second = brain.status().activeId;
  assert.equal((await brain.stop(first)).stopped, false);
  assert.notEqual(first, second);
  assert.equal((await brain.stop(second)).stopped, true);
  assert.deepEqual(commands, ["prompt", "prompt", "abort"]);
  brain.event({ type: "agent_settled" });
  assert.ok(brain.history().every((e) => e.id === id));
  assert.equal(brain.history().at(-1).stopped, true);
});

test("resumption ignores a newer unrelated Pi session and blocks a session with another working directory", async (t) => {
  const { chat, home, model, topics, configure, restart } = await fixture(t, ["A"]);
  const [id] = topics;
  await configure();
  const other = chat(id);
  await other.settled(await other.send("topic-memory"));
  const root = join(home, "conversations", id, "brain");
  const dir = join(root, "sessions");
  let original;
  await restart(async () => {
    const [file] = await readdir(dir);
    original = join(dir, file);
    const alternateId = randomUUID();
    const lines = (await readFile(original, "utf8")).split("\n");
    const header = JSON.parse(lines[0]);
    const timestamp = new Date(Date.now() + 60000).toISOString();
    lines[0] = JSON.stringify({ ...header, id: alternateId, timestamp });
    const decoy = join(dir, timestamp.replace(/[:.]/g, "-") + "_" + alternateId + ".jsonl");
    await writeFile(decoy, lines.join("\n").replaceAll("topic-memory", "decoy-word"));
  });
  await other.settled(await other.send("resume-A"));
  const resumed = user(model.requests.at(-1).body);
  assert.match(resumed, /topic-memory/);
  assert.doesNotMatch(resumed, /decoy-word/);
  await restart(async () => {
    const lines = (await readFile(original, "utf8")).split("\n");
    lines[0] = JSON.stringify({ ...JSON.parse(lines[0]), cwd: join(home, "brain", "work") });
    await writeFile(original, lines.join("\n"));
  });
  const before = model.requests.length;
  await other.settled(await other.send("check-origin"));
  assert.match((await other.status()).problem ?? "", /恢复/);
  assert.equal(model.requests.length, before);
});

test("a pre-catalog Queen home stays in place and continues in the main conversation", async (t) => {
  const { home, chat, request, model, configure, restart } = await fixture(t);
  await configure();
  const legacy = chat();
  await legacy.settled(await legacy.send("legacy-owner"));
  const oldHistory = await legacy.history();
  const oldWork = join(home, "brain", "work");
  await writeFile(join(oldWork, "old-note.md"), "existing work");
  // The old release had the Pi files and transcript, without a catalog or binding.
  await assert.rejects(readFile(join(home, "conversations.json")), { code: "ENOENT" });
  const pin = join(home, "brain", "session.json");
  const original = JSON.parse(await readFile(pin, "utf8"));
  await restart(() => rm(pin));
  await waitFor(async () => (await legacy.status()).state === "ready", "adopt existing main", 800);
  assert.deepEqual(
    (await request("/conversations")).conversations.map((item) => item.id),
    ["main"]
  );
  const main = chat("main");
  assert.deepEqual(await main.history(), oldHistory);
  assert.deepEqual(JSON.parse(await readFile(pin, "utf8")), original);
  assert.equal((await main.ask("/brain/preview?path=work%2Fold-note.md")).text, "existing work");
  await main.settled(await main.send("continue legacy"));
  assert.match(user(model.requests.at(-1).body), /legacy-owner/);
});

test("a restart preserves accepted messages behind interrupted turns in their own queues, exactly once", async (t) => {
  const { chat, topics, configure, model, restart, resume } = await fixture(t, ["待办"]);
  const [id] = topics;
  await configure();
  const a = chat("main"),
    b = chat(id);
  await Promise.all([a.send("started-a").then(a.settled), b.send("started-b").then(b.settled)]);
  const activeA = await a.send("hold-open-a");
  const activeB = await b.send("hold-open-b");
  await waitFor(
    () => model.requests.filter((r) => user(r.body).includes("hold-open-")).length === 2,
    "two active turns"
  );
  const nextA = await a.send("waiting-a");
  const firstB = await b.send("waiting-b-1");
  const secondB = await b.send("waiting-b-2");
  await restart(resume);
  for (const [topic, turn] of [
    [a, nextA],
    [b, firstB]
  ]) {
    const state = await topic.status();
    assert.ok(
      state.queued || state.busy || (await topic.history()).some((e) => e.id === turn),
      "accepted message lost across restart"
    );
  }
  await Promise.all([a.settled(nextA), b.settled(secondB)]);
  await restart();
  const sent = async (topic) => (await topic.history()).filter((e) => e.type === "message").map((e) => e.id);
  assert.deepEqual((await sent(a)).slice(1), [activeA, nextA]);
  assert.deepEqual((await sent(b)).slice(1), [activeB, firstB, secondB]);
  assert.equal(model.requests.length, 7, "the two already-running turns were not sent again");
});

test("a crash on either side of the first transcript write leaves one interrupted turn without redispatch", async (t) => {
  const { home, chat, topics, configure, model, restart } = await fixture(t, ["会前资料"]);
  const [id] = topics;
  await configure();
  const topic = chat(id);
  await topic.settled(await topic.send("上一件事已经做完"));
  const file = await topic.ask("/brain/files?name=report.txt", "POST", { note: "budget" });
  const message = randomUUID();
  const at = new Date();
  const claimed = async () => {
    // Simulate the durable state just after claim, then after append but before receipt cleanup.
    const inbox = await Inbox.open(home);
    try {
      inbox.accept(id, {
        id: message,
        attemptId: message,
        text: "整理明年的预算汇报",
        source: { from: "owner", via: "client" },
        files: [file],
        at
      });
      inbox.start(id, message);
    } finally {
      inbox.close();
    }
  };
  for (let i = 0; i < 2; i++) {
    await restart(claimed);
    const events = (await chat(id).history()).filter((e) => e.id === message);
    assert.deepEqual(
      events.map((e) => e.type),
      ["message", "error", "settled"]
    );
    assert.match(events[1].message, /退出/);
    assert.equal((await chat(id).status()).pid, undefined);
  }
  assert.deepEqual(await chat("main").history(), []);
  assert.equal(model.requests.length, 1, "the ambiguous turn did not run on restart");
  await topic.ask("/brain/retry", "POST", { id: message });
  await waitFor(() => model.requests.length === 2, "manual retry", 800);
  const prompt = user(model.requests.at(-1).body).split("<message ").at(-1);
  assert.match(prompt, /整理明年的预算汇报/);
  assert.ok(prompt.includes(file.path));
  assert.doesNotMatch(prompt, /上一件事已经做完/);
});

test("a second service cannot mark a running topic as interrupted or touch its queue", async (t) => {
  const { home, chat, topics, configure, model, duplicate, resume, restart } = await fixture(t, ["进行中"]);
  const [id] = topics;
  await configure();
  const topic = chat(id);
  const active = await topic.send("hold-open-active");
  await waitFor(() => model.requests.length === 1, "active model request");
  const waiting = await topic.send("run-next");
  await assert.rejects(duplicate(), /已有 personal Agent 在运行/);
  const log = join(home, "conversations", id, "brain", "transcript.jsonl");
  assert.doesNotMatch(await readFile(log, "utf8"), /上次运行在这一轮结束前退出了/);
  resume();
  await topic.settled(waiting);
  const actual = await topic.history();
  await restart();
  assert.deepEqual(await topic.history(), actual);
  assert.deepEqual(
    actual.filter((e) => e.type === "settled").map((e) => e.id),
    [active, waiting]
  );
  assert.equal(model.requests.length, 2);
});

test("a large skill bundle leaves a readable queued decision when Queen restarts", async (t) => {
  const { chat, topics, configure, model, restart, resume } = await fixture(t, ["微信 Bot私聊"]);
  const [id] = topics;
  const folder = await mkdtemp(join(tmpdir(), "q-skills-"));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }));
  for (let index = 0; index < 315; index++) {
    const name = "skill-" + String(index).padStart(94, "0");
    const dir = join(folder, String(index));
    await mkdir(dir);
    await writeFile(join(dir, "SKILL.md"), "---\nname: " + name + "\ndescription: Example\n---\nExample.");
  }
  await configure();
  const topic = chat(id);
  const proposal = await topic.ask("/proposals", "POST", { kind: "install_skill", folder });
  assert.equal(proposal.skills.length, 315);
  await topic.settled(await topic.send("ready"));
  await topic.send("hold-open");
  await waitFor(() => model.requests.length === 2, "busy topic");
  const answer = await topic.ask("/proposals/" + proposal.id + "/answer", "POST", { approve: false });
  assert.ok(answer.message);
  await restart(resume);
  await topic.settled(answer.message);
  assert.match(user(model.requests.at(-1).body), /I declined proposal/);
});
