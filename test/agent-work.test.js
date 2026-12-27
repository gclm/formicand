import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile, symlink, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { controlAddress, controlEvents, controlRequest } from "../dist/src/kit/link/local.js";
import { startQueen, waitFor } from "./fixtures/queen.mjs";
import { modelProtocolFixture } from "./model-protocol-fixture.mjs";

async function fixture(t, handler, seed) {
  const home = await mkdtemp(process.platform === "win32" ? join(tmpdir(), "qw-") : "/tmp/qw-");
  const env = {
    ...process.env,
    FORMICAND_AGENT_HOME: home,
    FORMICAND_AGENT_SECRET_STORE: "file",
    FORMICAND_AGENT_MODEL_CATALOG_URL: "",
    FORMICAND_AGENT_LINK_PORT: "0",
    FORMICAND_AGENT_RELEASES_URL: "http://127.0.0.1:1"
  };
  const model = await modelProtocolFixture("openai-completions", (body) => handler(body, home));
  let service;
  t.after(async () => {
    await service?.stop();
    await model.close();
    await rm(home, { recursive: true, force: true });
  });
  const request = (path, method = "GET", body) => controlRequest(controlAddress(home), path, method, body);
  const post = (path, body = {}) => request(path, "POST", body);
  if (seed) {
    const { DatabaseSync } = await import("node:sqlite");
    const { WorkRecords } = await import("../dist/agent/work-records.js");
    const db = new DatabaseSync(join(home, "inbox.sqlite"));
    try {
      seed(new WorkRecords(db));
    } finally {
      db.close();
    }
  }
  service = await startQueen(env);
  await request("/model", "PUT", {
    api: "openai-completions",
    baseUrl: model.baseUrl,
    model: "protocol-fixture",
    apiKey: "sk-test"
  });
  await waitFor(async () => (await request("/brain")).state === "ready", "configured", 800);
  const list = async () => (await request("/works")).works;
  const get = (id) => request("/works/" + id);
  const state = async (id, name) =>
    waitFor(
      async () => {
        const item = await get(id);
        return item?.state === name && item;
      },
      name,
      800
    );
  const history = async (topic = "main") =>
    (await request("/conversations/" + topic + "/brain/history")).events;
  return {
    home,
    request,
    post,
    list,
    get,
    state,
    history,
    async restart() {
      await service.stop();
      service = await startQueen(env);
    }
  };
}
const worker = (body) => body.tools.some((tool) => tool.function.name === "deliver_work");
const latest = (body) => JSON.stringify(body.messages.at(-1).content);
const call = (name, args) => ({ name, arguments: args });

test("a delegated Queen worker asks in its own work, yields the chat, resumes and pins both versions", async (t) => {
  const prompts = [];
  const f = await fixture(t, async (body) => {
    const last = body.messages.at(-1);
    if (!worker(body)) {
      if (last.role === "user" && latest(body).includes("start research"))
        return call("start_work", { title: "选型", message: "Compare tools" });
      return { text: "Chat is free" };
    }
    prompts.push(body);
    if (last.role === "tool") {
      if (last.name === "write" || latest(body).includes("Successfully wrote"))
        return call("deliver_work", { summary: "Report ready", files: ["report.md"] });
      return { text: "Paused or delivered" };
    }
    if (latest(body).includes("Compare tools"))
      return call("ask_owner", { question: "Team size?", options: ["6", "10"] });
    return call("write", {
      path: "report.md",
      content: latest(body).includes("add Linux") ? "Second with Linux" : "First for six"
    });
  });
  assert.ok((await f.request("/status")).features.includes("work"));
  const { id: topic } = (await f.post("/conversations", { title: "Original" })).conversation;
  await f.post("/conversations/" + topic + "/brain/messages", { text: "start research" });
  const waiting = await waitFor(
    async () => (await f.list()).find((w) => w.state === "asking"),
    "question",
    800
  );
  const work = await f.get(waiting.id);
  assert.equal(work.origin, topic);
  assert.equal((await f.request("/conversations")).conversations.length, 2);
  await assert.rejects(f.request("/conversations/" + work.id + "/brain/history"), /找不到/);
  const tools = new Set(prompts.flatMap((b) => b.tools.map((tool) => tool.function.name)));
  for (const name of ["work_progress", "ask_owner", "deliver_work"]) assert.ok(tools.has(name), name);
  for (const name of [
    "start_work",
    "read_work",
    "message_work",
    "answer_work",
    "stop_work",
    "dispatch_job",
    "read_jobs",
    "answer_job",
    "memory",
    "install_skill",
    "add_mcp_server"
  ])
    assert.equal(tools.has(name), false, name);
  const [question] = work.questions;
  const { id } = await f.post("/conversations/" + topic + "/brain/messages", { text: "Unrelated weekend" });
  await waitFor(
    async () => (await f.history(topic)).some((e) => e.type === "settled" && e.id === id),
    "free chat",
    800
  );
  await f.restart();
  assert.deepEqual((await f.get(work.id)).questions, work.questions);
  const action = (what, body) => f.post("/works/" + work.id + "/" + what, body);
  const answer = { runId: work.runId, question: question.id, answers: ["6"] };
  const race = await Promise.allSettled([
    action("answer", answer),
    action("answer", { ...answer, answers: ["10"] })
  ]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  const done = await f.state(work.id, "done");
  const first = done.versions[0].files[0];
  const read = async (file) =>
    (await f.request("/works/" + work.id + "/files/" + file.id + "?offset=0")).text;
  assert.equal(await read(first), "First for six");
  const command = { message: "add Linux", runId: done.runId, operationId: "client-second" };
  await action("message", command);
  await action("message", command);
  await assert.rejects(action("stop", { runId: done.runId }), /执行|变化|结束/);
  await waitFor(async () => (await f.get(work.id)).versions.length === 2, "new version", 800);
  const second = await f.get(work.id);
  assert.notEqual(second.runId, done.runId);
  assert.equal(second.versions.length, 2);
  assert.equal(await read(second.versions[1].files[0]), "Second with Linux");
  assert.equal(await read(first), "First for six");
  await waitFor(
    async () => (await f.history(topic)).filter((e) => e.type === "work-notice" && e.version).length === 2,
    "delivered",
    800
  );
  await f.restart();
  assert.equal((await f.history(topic)).filter((e) => e.type === "work-notice" && e.version).length, 2);
  assert.equal(
    (await f.history()).some((e) => e.type === "work-notice"),
    false
  );
  assert.equal(await read(first), "First for six");
  assert.doesNotMatch(JSON.stringify(prompts), /Unrelated weekend/);
  assert.match(JSON.stringify(prompts.at(-1)), /Compare tools/);
  assert.doesNotMatch(JSON.stringify(await f.history(topic)), /First for six/);
});

test("different owner turns can start work when the provider reuses a tool call id", async (t) => {
  const f = await fixture(t, async (body) => {
    if (worker(body)) return { text: "Finished" };
    if (body.messages.at(-1).role !== "user") return { text: "Ready" };
    const title = latest(body).includes("Beta") ? "Beta" : "Alpha";
    return { ...call("start_work", { title, message: "Compare " + title }), callId: "same-call" };
  });
  for (const text of ["Alpha", "Beta", "Beta"]) {
    const { id } = await f.post("/conversations/main/brain/messages", { text });
    await waitFor(
      async () => (await f.history()).some((e) => e.type === "settled" && e.id === id),
      "delegation",
      800
    );
  }
  const works = await f.list();
  assert.deepEqual(works.map((w) => w.title).sort(), ["Alpha", "Beta", "Beta"]);
  assert.equal(new Set(works.map((w) => w.id)).size, 3);
  await Promise.all(works.map((w) => f.state(w.id, "done")));
});

test("short replies reach their topic and fresh work notices reach only the next owner turn", async (t) => {
  const seen = [];
  const f = await fixture(t, async (body) => {
    const last = body.messages.at(-1);
    if (worker(body)) {
      if (last.role === "tool") return { text: "Waiting" };
      if (latest(body).includes("10 人")) return { text: "十人版已完成" };
      return call("ask_owner", { question: "需要计算多少人？" });
    }
    if (last.role === "user") {
      const text = Array.isArray(last.content) ? last.content.map((p) => p.text).join("") : last.content;
      seen.push(text);
      if (latest(body).includes("10 人")) {
        const data = JSON.parse(text.match(/<work_updates[^>]*>\n(.*)\n<\/work_updates>/)[1]);
        const { work, runId, question } = data[0];
        return call("answer_work", { work, runId, question, answers: ["10 人"] });
      }
    }
    return { text: "要我把周三的会改到下午吗？" };
  });
  const { id } = await f.post("/works", { title: "选型报告", message: "estimate" });
  const work = await f.state(id, "asking");
  await waitFor(async () => (await f.history()).some((e) => e.question), "notice");
  const other = (await f.post("/conversations", { title: "另一个问题" })).conversation.id;
  const second = await f.post("/conversations/" + other + "/works", { title: "别处", message: "other" });
  await f.state(second.id, "asking");
  const schedule = (await f.post("/conversations", { title: "日程" })).conversation.id;
  async function say(topic, text) {
    const turn = await f.post("/conversations/" + topic + "/brain/messages", { text });
    await waitFor(
      async () => (await f.history(topic)).some((e) => e.type === "settled" && e.id === turn.id),
      text,
      800
    );
  }
  for (const text of ["周三日程", "好的", "继续"]) await say(schedule, text);
  assert.equal(seen.length, 3);
  assert.doesNotMatch(JSON.stringify(seen), /需要计算|选型报告|别处/);
  await f.restart();
  await say("main", "10 人");
  const prompt = seen.at(-1);
  assert.match(prompt, /选型报告/);
  assert.match(prompt, /需要计算多少人？/);
  assert.ok(prompt.includes(work.questions[0].id));
  assert.doesNotMatch(prompt, /别处/);
  await f.state(id, "done");
  await waitFor(async () => (await f.history()).some((e) => e.version), "result");
  await say("main", "进展");
  assert.match(seen.at(-1), /十人版已完成/);
  assert.doesNotMatch(seen.at(-1), /需要计算多少人/);
  await f.restart();
  await say("main", "下一条");
  assert.doesNotMatch(seen.at(-1), /work_updates/);
  assert.equal((await f.get(second.id)).state, "asking");
});

test("read_work copies exactly one verified version for reading and follow-up work", async (t) => {
  let work, copy, read;
  const f = await fixture(t, async (body) => {
    const last = body.messages.at(-1);
    if (worker(body)) {
      if (last.role === "tool" && latest(body).includes("accepted")) return { text: "ok" };
      if (last.role === "tool") return call("deliver_work", { summary: "交付", files: ["report.md"] });
      if (latest(body).includes("reuse")) return { text: "Copied" };
      return call("write", { path: "report.md", content: "original text" });
    }
    if (last.role === "user")
      return call("read_work", { work: work.id, version: 1, file: work.versions[0].files[0].id });
    if (!copy) {
      copy = JSON.parse(last.content);
      return call("read", { path: copy.path });
    }
    read = latest(body);
    return { text: "Read" };
  });
  const { id } = await f.post("/works", { title: "Report", message: "make" });
  work = await f.state(id, "done");
  const { id: topic } = (await f.post("/conversations", { title: "Review" })).conversation;
  const root = "/conversations/" + topic;
  const turn = await f.post(root + "/brain/messages", { text: "review" });
  await waitFor(
    async () => (await f.history(topic)).some((e) => e.type === "settled" && e.id === turn.id),
    "read",
    800
  );
  assert.match(read, /original text/);
  const file = work.versions[0].files[0];
  const endpoint = root + "/works/" + id + "/copy";
  await assert.rejects(f.post(endpoint, { version: 2, file: file.id }), /文件/);
  await assert.rejects(f.post(endpoint, { version: 1, file: randomUUID() }), /文件/);
  const next = await f.post(root + "/works", { title: "Follow", message: "reuse", files: [copy.input] });
  await f.state(next.id, "done");
  const inputs = join(f.home, "conversations", next.id, "brain", "work", "inputs");
  assert.equal(
    await readFile(join(inputs, (await readdir(inputs))[0], "report.md"), "utf8"),
    "original text"
  );
  await writeFile(join(f.home, "deliveries", id, file.id), "modified");
  await assert.rejects(f.post(endpoint, { version: 1, file: file.id }), /更改/);
});

test("two questions keep their targets and an archived origin stays the recipient", async (t) => {
  const f = await fixture(t, async (body) => {
    if (!worker(body)) return { text: "Ordinary chat" };
    if (body.messages.at(-1).role === "tool") return { text: "Waiting" };
    if (latest(body).includes("主人的答复")) return { text: "Completed from answer" };
    return call("ask_owner", { question: "Proceed?" });
  });
  const topic = (await f.post("/conversations", { title: "Later" })).conversation.id;
  const off = "/conversations/" + topic;
  const item = { title: "one", operationId: "draft-id", message: "job" };
  const [a, copy, b] = await Promise.all([
    f.post("/works", item),
    f.post("/works", item),
    f.post(off + "/works", { ...item, title: "two" })
  ]);
  assert.equal(a.id, copy.id);
  await f.state(a.id, "asking");
  const waiting = await f.state(b.id, "asking");
  await f.request(off, "PUT", { archived: true });
  assert.deepEqual(
    (await f.list()).map((w) => w.state),
    ["asking", "asking"]
  );
  const action = (w, what, body) => f.post("/works/" + w.id + "/" + what, { runId: w.runId, ...body });
  await assert.rejects(action(a, "answer", { question: waiting.questions[0].id, answers: ["yes"] }), /处理/);
  await action(b, "answer", { question: waiting.questions[0].id, answers: ["yes"] });
  await f.state(b.id, "done");
  await waitFor(
    async () => (await f.history(topic)).some((e) => e.type === "work-notice" && e.version === 1),
    "receipt"
  );
  assert.equal((await f.get(a.id)).state, "asking");
  assert.equal(
    (await f.history()).some((e) => e.version),
    false
  );
  await action(a, "stop");
  assert.equal((await f.get(a.id)).state, "stopped");
  await assert.rejects(action(a, "answer", { question: waiting.questions[0].id, answers: ["late"] }), /处理/);
});

test("work delivery rejects links and stale assignments and detects changed snapshots", async (t) => {
  const f = await fixture(t, async (body, home) => {
    if (body.messages.at(-1).role === "tool") return { text: "Ready" };
    return call("write", { path: "result.txt", content: "owner" });
  });
  const work = await f.post("/works", { title: "copy", message: "save a file" });
  const finished = await f.state(work.id, "done");
  await assert.rejects(
    f.post("/works/" + work.id + "/report", { assignment: "stale", kind: "progress", text: "wrong" }),
    /变化/
  );
  const { collectFiles, deliveryFile, saveDelivery } = await import("../dist/agent/work-files.js");
  const root = join(f.home, "conversations", work.id, "brain", "work");
  await mkdir(root, { recursive: true });
  const [file] = await collectFiles(f.home, work.id, ["result.txt"]);
  await assert.rejects(saveDelivery(f.home, work.id, "test.txt", Buffer.from([0, 1])), /二进制/);
  await assert.rejects(saveDelivery(f.home, work.id, "test.txt", Buffer.from([255])), /UTF-8/);
  const placed = join(f.home, "deliveries", work.id, file.id);
  if (process.platform !== "win32") {
    await symlink(placed, join(root, "link.txt"));
    await assert.rejects(collectFiles(f.home, work.id, ["link.txt"]));
  }
  await assert.rejects(collectFiles(f.home, work.id, ["../result.txt"]));
  await assert.rejects(f.request("/works/" + work.id + "/files/" + file.id), /找不到/);
  assert.equal((await deliveryFile(f.home, work.id, file)).bytes.toString(), "owner");
  await writeFile(placed, "other");
  await assert.rejects(deliveryFile(f.home, work.id, file), /更改/);
  assert.equal(finished.versions.length, 1);
});

test("stopping a busy or queued worker leaves a second worker and the chat usable", async (t) => {
  const gate = Promise.withResolvers();
  const started = [];
  const f = await fixture(t, async (body) => {
    if (worker(body)) {
      started.push(latest(body));
      await gate.promise;
    }
    return { text: "Finished" };
  });
  try {
    const send = (title) => f.post("/works", { title, message: title });
    const a = await send("Alpha"),
      b = await send("Beta"),
      c = await send("Gamma");
    await waitFor(() => started.length === 2, "both workers", 800);
    assert.equal((await f.get(c.id)).state, "queued");
    const stop = (w) => f.post("/works/" + w.id + "/stop", { runId: w.runId });
    await stop(c);
    await stop(a);
    await f.state(a.id, "stopped");
    const { id } = await f.post("/brain/messages", { text: "chat while busy" });
    await waitFor(
      async () => (await f.history()).some((e) => e.type === "settled" && e.id === id),
      "chat",
      800
    );
    assert.equal((await f.get(b.id)).state, "working");
    gate.resolve();
    await f.state(b.id, "done");
    assert.equal((await f.get(c.id)).state, "stopped");
    assert.equal(started.length, 2);
  } finally {
    gate.resolve();
  }
});

test("a failed chat receipt stays blocked across restart and can be delivered once without rerunning", async (t) => {
  let calls = 0;
  const f = await fixture(t, async () => {
    calls++;
    return { text: "Pinned report" };
  });
  const transcript = join(f.home, "brain", "transcript.jsonl");
  await mkdir(transcript);
  const work = await f.post("/works", { title: "待补发", message: "prepare" });
  const blocked = await waitFor(async () => (await f.get(work.id)).blocked[0], "blocked receipt", 800);
  assert.equal((await f.get(work.id)).state, "done");
  assert.equal(
    (await f.history()).some((e) => e.id === blocked.id),
    false
  );
  await rm(transcript, { recursive: true });
  await f.restart();
  assert.equal((await f.get(work.id)).blocked[0].id, blocked.id);
  const action = "/works/" + work.id + "/redeliver";
  const payload = { receipt: blocked.id, runId: work.runId };
  await f.post(action, payload);
  await assert.rejects(f.post(action, payload), /待回报/);
  await f.restart();
  assert.equal((await f.history()).filter((e) => e.id === blocked.id).length, 1);
  assert.equal((await f.get(work.id)).delivery, "delivered");
  assert.equal(calls, 1);
});

test("a superseded question is not replayed when the originating chat recovers", async (t) => {
  const f = await fixture(t, async (body) => {
    if (body.messages.at(-1).role === "tool") return { text: "Waiting" };
    if (latest(body).includes("主人的答复")) return { text: "Finished" };
    return call("ask_owner", { question: "Need the short version?" });
  });
  const transcript = join(f.home, "brain", "transcript.jsonl");
  await mkdir(transcript);
  const w = await f.post("/works", { title: "选择版本", message: "question" });
  const pending = await waitFor(async () => (await f.get(w.id)).blocked[0], "blocked question", 800);
  await rm(transcript, { recursive: true });
  await f.post("/works/" + w.id + "/answer", {
    runId: w.runId,
    question: pending.question,
    answers: ["yes"]
  });
  await f.state(w.id, "done");
  await assert.rejects(
    f.post("/works/" + w.id + "/redeliver", { runId: w.runId, receipt: pending.id }),
    /待回报/
  );
  await waitFor(async () => (await f.get(w.id)).delivery === "delivered", "final receipt");
  const notices = (await f.history()).filter((e) => e.type === "work-notice");
  assert.deepEqual(
    notices.map((n) => n.text),
    ["Finished"]
  );
});

test("work copies reject sibling files, roll back partial deliveries and never create folders across a link", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "work-files-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = randomUUID(),
    topic = randomUUID();
  const { copyInputs, collectFiles, saveDelivery } = await import("../dist/agent/work-files.js");
  const main = join(home, "brain", "work");
  const other = join(home, "conversations", topic, "brain", "work");
  for (const dir of [main, other]) await mkdir(dir, { recursive: true });
  await writeFile(join(main, "notes.txt"), "main");
  await writeFile(join(other, "notes.txt"), "other");
  const [input] = await copyInputs(home, topic, id, ["work/notes.txt"]);
  assert.equal(await readFile(join(home, "conversations", id, "brain", input.path), "utf8"), "other");
  await assert.rejects(copyInputs(home, topic, id, ["work/../../../../brain/work/notes.txt"]));
  if (process.platform !== "win32") {
    const external = join(home, "elsewhere");
    await mkdir(external);
    const link = join(home, "deliveries");
    await symlink(external, link);
    await assert.rejects(saveDelivery(home, id, "result.txt", Buffer.from("text")));
    assert.deepEqual(await readdir(external), []);
    await rm(link);
  }
  await assert.rejects(saveDelivery(home, "../out", "result.txt", Buffer.from("text")));
  const dir = join(home, "conversations", id, "brain", "work");
  await writeFile(join(dir, "report.txt"), "hello");
  await assert.rejects(collectFiles(home, id, ["report.txt", "missing.txt"]));
  assert.deepEqual(await readdir(join(home, "deliveries", id)), []);
  assert.equal(await readFile(join(dir, "report.txt"), "utf8"), "hello");
});

test("an interrupted claim never repeats and a queued supplement keeps its command across recovery", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "work-recover-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { DatabaseSync } = await import("node:sqlite");
  const { WorkSessions } = await import("../dist/agent/work-sessions.js");
  const { WorkRecords } = await import("../dist/agent/work-records.js");
  const db = new DatabaseSync(join(home, "inbox.sqlite"));
  try {
    const records = new WorkRecords(db);
    const work = new WorkSessions({ home, records, changed() {} });
    const { id, runId } = await work.create("main", { title: "处理材料", message: "已经开始过" });
    const first = structuredClone(records.get(id));
    first.state = "working";
    first.active = first.queue.shift();
    records.put(first);
    const update = { operationId: "same", runId, message: "补充的要求" };
    await work.act(id, "message", update);
    const waiting = records.get(id).queue[0];
    const restored = new WorkRecords(db);
    const again = new WorkSessions({ home, records: restored, changed() {} });
    await again.recover();
    await again.act(id, "message", update);
    assert.deepEqual(restored.get(id).queue, [waiting]);
    assert.equal(restored.get(id).state, "queued");
    assert.notEqual(restored.get(id).runId, runId);
    assert.ok(restored.get(id).steps.some((s) => s.what === "failed" && s.runId === runId));
    assert.equal(restored.get(id).active, undefined);
    await again.recover();
    assert.deepEqual(restored.get(id).queue, [waiting]);
  } finally {
    db.close();
  }
});

test("a worker's automatic delivery resolves a Markdown URL once and a code path literally", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "work-uri-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { filesInReply } = await import("../dist/agent/work-files.js");
  const id = randomUUID();
  const root = join(home, "conversations", id, "brain", "work");
  await mkdir(root, { recursive: true });
  for (const name of ["a b.md", "a%20b.md"]) await writeFile(join(root, name), name);
  const delivered = async (reply) =>
    (await filesInReply(home, id, reply, new Date(0).toISOString())).map((f) => f.name);
  assert.deepEqual(await delivered("[数据](a%20b.md)"), ["a b.md"]);
  assert.deepEqual(await delivered("`a%20b.md`"), ["a%20b.md"]);
});

test("an empty error closes a claimed worker and a damaged work record identifies its database and id", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "work-damage-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { DatabaseSync } = await import("node:sqlite");
  const { WorkSessions } = await import("../dist/agent/work-sessions.js");
  const { WorkRecords } = await import("../dist/agent/work-records.js");
  const file = join(home, "inbox.sqlite");
  const db = new DatabaseSync(file);
  try {
    const records = new WorkRecords(db);
    const work = new WorkSessions({ home, records, changed() {} });
    const { id } = await work.create("main", { title: "报告", message: "核对" });
    const claimed = structuredClone(records.get(id));
    claimed.state = "working";
    claimed.active = claimed.queue.shift();
    records.put(claimed);
    const root = join(home, "conversations", id, "brain");
    await writeFile(
      join(root, "transcript.jsonl"),
      JSON.stringify({ type: "error", seq: 1, id: claimed.active.id, message: "" }) + "\n"
    );
    await work.recover();
    const saved = new WorkRecords(db).get(id);
    assert.equal(saved.state, "failed");
    assert.ok(saved.error.trim());
    assert.equal(saved.deliveries[0].text, saved.error);
    for (const broken of ["{", "{}"]) {
      db.prepare("UPDATE queen_work SET data=? WHERE id=?").run(broken, id);
      assert.throws(
        () => new WorkRecords(db),
        (e) => e.message.includes(id) && e.message.includes("inbox.sqlite")
      );
      assert.equal(db.prepare("SELECT data FROM queen_work WHERE id=?").get(id).data, broken);
    }
  } finally {
    db.close();
  }
});

test("300 works use a compact snapshot, one small delta per change and a fresh snapshot on reconnect", async (t) => {
  const f = await fixture(
    t,
    async (body) =>
      body.messages.at(-1).role === "tool"
        ? { text: "完成" }
        : call("work_progress", { text: "有进展", completed: 1, total: 2 }),
    (records) => {
      for (let i = 0; i < 300; i++) {
        const id = randomUUID(),
          runId = randomUUID(),
          at = new Date(Date.now() - i * 60000).toISOString();
        const versions = [randomUUID(), runId].map((runId) => ({
          runId,
          at,
          summary: "历史详情".repeat(100),
          files: []
        }));
        records.put({
          id,
          origin: "main",
          title: "旧工作" + i,
          goal: "整理材料",
          createdAt: at,
          updatedAt: at,
          inputs: [],
          operations: [],
          runId,
          state: "done",
          steps: Array.from({ length: 20 }, (_, n) => ({
            at,
            runId,
            what: "progress",
            text: "核对材料" + n
          })),
          queue: [],
          questions: [],
          versions,
          deliveries: versions.map(({ runId }, i) => ({
            id: randomUUID(),
            runId,
            at,
            text: "已完成",
            state: "delivered",
            version: i + 1
          }))
        });
      }
    }
  );
  const subscribe = (events) =>
    controlEvents(controlAddress(f.home), "/conversations/main/brain/events", (e) => {
      if (e.type === "works") events.push(e);
    });
  const events = [];
  let stream = subscribe(events);
  try {
    await waitFor(() => events.length, "snapshot");
    const initial = events[0].works;
    assert.equal(initial.length, 300);
    assert.equal(initial[0].steps.length, 1);
    assert.doesNotMatch(JSON.stringify(initial), /历史详情/);
    assert.equal((await f.list())[0].steps.length, 1);
    const full = await f.get(initial[0].id);
    assert.equal(full.steps.length, 20);
    assert.equal(full.versions.length, 2);
    const w = await f.post("/works", { title: "新工作", message: "开始" });
    await f.state(w.id, "done");
    await waitFor(
      () => events.some((e) => e.works.some((item) => item.id === w.id && item.state === "done")),
      "finished"
    );
    const deltas = events.slice(1);
    assert.ok(deltas.some((e) => e.works[0].steps[0]?.text === "有进展"));
    for (const delta of deltas) {
      assert.equal(delta.delta, true);
      assert.deepEqual(
        delta.works.map((v) => v.id),
        [w.id]
      );
      assert.ok(Buffer.byteLength(JSON.stringify(delta)) < 10240);
    }
    stream.close();
    await stream.done;
    const again = [];
    stream = subscribe(again);
    await waitFor(() => again.length, "reconnect");
    assert.equal(again[0].works.length, 301);
    assert.equal(again[0].works.find((item) => item.id === w.id).state, "done");
    assert.deepEqual(new Set(again[0].works.map((w) => w.id)), new Set((await f.list()).map((w) => w.id)));
  } finally {
    stream.close();
    await stream.done;
  }
});
