import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { Channels } from "../dist/agent/channels/hub.js";
import { ChannelRecords } from "../dist/agent/channels/records.js";
import { mkdir, mkdtemp, rm, symlink, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { prepareSelection } from "../dist/agent/channels/reply-files.js";
import { privateParts } from "../dist/agent/channels/private-reply.js";
import { join } from "node:path";
import { channelQueen, platform } from "./fixtures/queen-channels.mjs";
import { fixture } from "./fixtures/queen-feishu.mjs";
import { pairedSettings, waitFor } from "./fixtures/queen.mjs";
import { brainPaths } from "../dist/agent/brain/launch.js";

const tools = (body) => body.tools.map((t) => t.function.name);
const system = (body) => body.messages[0].content;

test("one topic switches reply capabilities and keeps desktop work off its bound IM", async (t) => {
  const requests = [];
  let worker;
  const q = await fixture(t, (body) => {
    const input = body.messages.filter((m) => m.role === "user").at(-1).content[0].text;
    if (body.messages.at(-1).role === "tool") return { text: "accepted" };
    if (tools(body).includes("deliver_work")) {
      worker = body;
      return { name: "deliver_work", arguments: { summary: "desktop-only report" } };
    }
    requests.push(body);
    if (input.includes("desktop-work"))
      return { name: "start_work", arguments: { title: "Demo", message: "demo work" } };
    return { text: "answer-" + requests.length };
  });
  const id = await q.bind(await q.begin());
  const client = await pairedSettings(t, q);
  const root = "/conversations/" + id + "/brain/";
  const post = async (call, text) => {
    const { id } = await call(root + "messages", "POST", { text });
    await waitFor(
      async () => (await q.request(root + "history")).events.find((e) => e.id === id && e.type === "settled"),
      "finished",
      800
    );
  };
  await q.send('feishu-1 <message from="owner" via="client">');
  await waitFor(() => q.sent.length === 2, "first turn", 800);
  await post(client, "desktop-work");
  await waitFor(
    async () => (await q.request(root + "history")).events.find((e) => e.type === "work-notice"),
    "work notice",
    800
  );
  await post(q.request, "local");
  await q.send("feishu-2");
  await waitFor(() => q.sent.some((m) => m.text === "answer-4"), "second private reply", 800);
  assert.deepEqual(
    q.sent.slice(1).map((m) => m.text),
    ["answer-1", "answer-4"]
  );
  for (const i of [0, 3]) {
    assert.match(system(requests[i]), /Feishu/);
    assert.doesNotMatch(system(requests[i]), /queen-jsx|ui_reference/);
    assert.ok(!tools(requests[i]).includes("ui_reference"));
  }
  assert.match(system(requests[1]), /queen-jsx/);
  assert.ok(tools(requests[1]).includes("ui_reference"));
  assert.match(system(requests[2]), /plain text terminal/i);
  assert.doesNotMatch(system(requests[2]), /Feishu|queen-jsx/);
  // Switching destinations must preserve the personal assistant's tools and their guidance.
  const personal = [
    "memory",
    "list_nodes",
    "dispatch_job",
    "read_jobs",
    "message_job",
    "answer_job",
    "stop_job"
  ];
  for (const request of requests) {
    const prompt = system(request);
    const coordination = prompt.split("## Multi-node coordination\n")[1]?.split("\n## ")[0];
    assert.ok(coordination, "missing coordination guidance");
    assert.match(prompt, /## Personal memory\n/);
    for (const name of personal) {
      assert.ok(tools(request).includes(name), name);
      if (name !== "memory") assert.ok(coordination.includes(name), name);
    }
  }
  assert.deepEqual(
    tools(worker).filter((name) => personal.includes(name)),
    []
  );
  assert.doesNotMatch(
    system(worker),
    /## Personal memory|## Multi-node coordination|dispatch_job|queen-jsx|start_work/
  );
  assert.ok(!tools(worker).includes("ui_reference"));
});

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
test("Telegram receives a photo, its quoted original and background files, without local markup", async (t) => {
  let poll, work, first, failure;
  let uploads = 0;
  const sent = [];
  const fake = await platform(t, async (url, raw, req, res) => {
    const method = url.pathname.split("/").at(-1);
    if (method === "getMe") return { ok: true, result: { is_bot: true, id: 123, username: "QueenTest" } };
    if (method === "getUpdates")
      return new Promise((resolve) => {
        poll = (result) => resolve({ ok: true, result });
        res.on("close", () => resolve(undefined));
      });
    if (method === "sendMessage") sent.push({ method, text: JSON.parse(raw).text });
    else {
      uploads++;
      if (failure === "reject") {
        res.statusCode = 403;
        return { ok: false, error_code: 403 };
      }
      if (failure === "disconnect") {
        res.destroy();
        return;
      }
      const form = await new Response(raw, {
        headers: { "content-type": req.headers["content-type"] }
      }).formData();
      assert.equal(form.get("chat_id"), "42");
      const file = form.get(method === "sendPhoto" ? "photo" : "document");
      sent.push({
        method,
        text: form.get("caption"),
        name: file.name,
        bytes: Buffer.from(await file.arrayBuffer())
      });
    }
    return { ok: true, result: { message_id: 100 + sent.length } };
  });
  const q = await channelQueen(t, fake.network, (body) => {
    const last = body.messages.at(-1);
    const input = body.messages.filter((m) => m.role === "user").at(-1).content[0].text;
    if (tools(body).includes("deliver_work")) {
      if (last.role === "user")
        return { name: "write", arguments: { path: "report.txt", content: "report" } };
      if (body.messages.some((m) => m.tool_calls?.[0].function.name === "deliver_work"))
        return { text: "done" };
      return { name: "deliver_work", arguments: { summary: "报告", files: ["report.txt"] } };
    }
    if (input.includes("后台报告"))
      return last.role === "tool"
        ? { text: "开始" }
        : { name: "start_work", arguments: { title: "报告", message: "后台报告" } };
    if (input.includes("要原图"))
      return last.role === "tool"
        ? { text: "原图" }
        : { name: "attach_result", arguments: { files: [{ quoted: true, mode: "original" }] } };
    if (last.role === "tool") return { text: "画好了。\n![晚霞](sunset.png)" };
    if (!first) {
      first = body;
      writeFileSync(join(work, "sunset.png"), png);
      return { text: "画好了。\n![晚霞](sunset.png)" };
    }
    return { name: "attach_result", arguments: { files: [{ path: "sunset.png" }] } };
  });
  const { code } = await q.connect("telegram", { token: "123:test_fixture" });
  const send = async (i, text, reply) => {
    const finish = await waitFor(() => poll, "poll");
    poll = undefined;
    finish([
      {
        update_id: i,
        message: {
          message_id: i,
          text,
          chat: { type: "private", id: 42 },
          from: { id: 42, is_bot: false },
          ...(reply ? { reply_to_message: { message_id: reply } } : {})
        }
      }
    ]);
  };
  await send(1, code);
  await waitFor(() => sent.length, "bind");
  const { conversation } = await q.status("telegram");
  work = brainPaths(q.home, conversation).work;
  await send(2, "画一张晚霞");
  await waitFor(() => sent.length > 1, "reply", 800);
  assert.ok(tools(first).includes("attach_result"));
  assert.match(system(first), /Telegram/);
  assert.deepEqual(sent[1], { method: "sendPhoto", text: "画好了。", name: "sunset.png", bytes: png });
  writeFileSync(join(work, "sunset.png"), "replaced");
  await send(3, "要原图", 102);
  await waitFor(() => sent.length > 2, "original", 800);
  assert.equal(sent[2].method, "sendDocument");
  assert.deepEqual(sent[2].bytes, png);
  await send(4, "后台报告");
  await waitFor(() => sent.length >= 5, "report", 800);
  const report = sent.find((s) => s.name === "report.txt");
  assert.equal(report.method, "sendDocument");
  assert.equal(report.bytes.toString(), "report");
  await q.stop();
  poll = undefined;
  await q.start();
  await send(5, "要原图", 102);
  await waitFor(() => sent.length >= 6, "after restart", 800);
  assert.deepEqual(
    sent.slice(5).map((s) => s.method),
    ["sendDocument"]
  );
  assert.deepEqual(sent[5].bytes, png);
  failure = "reject";
  await send(6, "要原图", 102);
  await waitFor(() => sent.length >= 7, "rejection", 800);
  assert.match(sent[6].text, /sunset.png 未能发送/);
  failure = "disconnect";
  await send(7, "要原图", 102);
  await waitFor(() => sent.length >= 8, "uncertain receipt", 800);
  assert.match(sent[7].text, /sunset.png 发送结果待核对/);
  assert.equal(uploads, 6);
});

test("private replies preserve web links, examples and complete Unicode text without desktop views", () => {
  const body = [
    "[文章](https://example.org/a.pdf)",
    "```ui",
    '{"body":"secret view"}',
    "```",
    "```md",
    "![示例](demo.png)",
    "```",
    "![结果](local.png)"
  ].join("\n");
  const parts = privateParts({ limit: 500 }, body, []);
  assert.match(parts[0].text, /https:\/\/example.org\/a.pdf/);
  assert.match(parts[0].text, /demo.png/);
  assert.doesNotMatch(parts[0].text, /secret view|local.png/);
  assert.match(parts[0].text, /请在桌面/);
  const long = "🌅".repeat(1000);
  const split = privateParts({ limit: 101 }, long, []);
  assert.ok(split.every((p) => p.text.length <= 101 && p.text.isWellFormed()));
  assert.equal(split.map((p) => p.text).join(""), long);
  const attachments = [{ file: { name: "plan.pdf" } }];
  const unavailable = privateParts({ limit: 500, sendFile: true }, "报告", attachments, false);
  const caption = privateParts(
    { limit: 500, captionLimit: 500, sendFile: true },
    "报告\n`/workspace/plan.pdf`",
    attachments
  );
  assert.deepEqual(caption, [{ text: "报告", attachment: attachments[0] }]);
  assert.deepEqual(unavailable, [{ text: "报告\n文件请在桌面 Queen 查看。" }]);
});

test("private files must be selected inside this conversation and local-only files stay local", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "queen-attachments-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = randomUUID();
  const work = brainPaths(home, id).work;
  await mkdir(work, { recursive: true });
  writeFileSync(join(home, "outside.txt"), "private");
  writeFileSync(join(work, "draft.txt"), "draft");
  if (process.platform !== "win32") {
    await symlink(join(home, "outside.txt"), join(work, "link.txt"));
    await assert.rejects(prepareSelection(home, id, [{ path: "link.txt" }]));
  }
  await assert.rejects(prepareSelection(home, id, [{ quoted: true }]));
  await assert.rejects(prepareSelection(home, id, [{ path: "draft.txt" }, { path: "../outside.txt" }]));
  assert.deepEqual(await prepareSelection(home, id, [{ path: "draft.txt", mode: "local" }]), {
    paths: ["draft.txt"],
    attachments: []
  });
  assert.deepEqual(await readdir(join(home, "deliveries", id)), []);
});

test("a late node version queues only its own files once, including after a partial delivery and restart", async (t) => {
  const db = new DatabaseSync(":memory:");
  const records = new ChannelRecords(db);
  const conversation = randomUUID();
  records.bind({ conversation, provider: "telegram", peer: "42", chat: "42", account: "fixture" });
  const workId = randomUUID(),
    runId = randomUUID(),
    id = randomUUID();
  const version = { runId, pending: true, files: [] };
  const source = { from: "node", replyVia: "channel", workId, deliveries: [{ workId, runId, version: 1 }] };
  const brain = Object.assign(new EventEmitter(), {
    history: () => [
      { type: "message", seq: 1, id, source },
      {
        type: "activity",
        seq: 2,
        id,
        record: { type: "message_end", message: { content: [{ type: "text", text: "已完成" }] } }
      },
      { type: "settled", seq: 3, id }
    ]
  });
  const conversations = Object.assign(new EventEmitter(), {
    setChannel() {},
    work: { channelWork: () => undefined },
    get: async () => ({ brain }),
    workCard: (key) => (key === workId ? { origin: conversation, versions: [version] } : undefined)
  });
  // Keep the binding offline so the test controls each platform receipt.
  const channels = new Channels(records, { get: async () => undefined }, conversations, {}, {});
  t.after(async () => {
    await channels.close();
    db.close();
  });
  await channels.open();
  brain.emit("event", {
    type: "work-notice",
    id: randomUUID(),
    workId,
    replyVia: "channel",
    localOnly: true,
    text: "已保存在本机",
    files: [{ name: "draft.png" }]
  });
  const status = records.claim(conversation);
  assert.equal(status.body, "已完成");
  records.finish(status.sequence, status.attempt, { state: "sent", message: "1" });
  const local = records.claim(conversation);
  assert.match(local.body, /已保存在本机/);
  assert.equal(local.attachment, undefined);
  records.finish(local.sequence, local.attempt, { state: "sent", message: "local" });
  assert.equal(records.claim(conversation), undefined);
  version.files = ["map.png", "plan.pdf"].map((name) => ({
    id: randomUUID(),
    name,
    sha256: "a".repeat(64),
    size: 200
  }));
  version.pending = false;
  conversations.emit("work", workId);
  conversations.emit("work", workId);
  const first = records.claim(conversation);
  assert.equal(first.attachment.file.name, "map.png");
  records.finish(first.sequence, first.attempt, { state: "sent", message: "2" });
  await channels.close();
  await channels.open();
  const second = records.claim(conversation);
  assert.equal(second.attachment.file.name, "plan.pdf");
  records.finish(second.sequence, second.attempt, { state: "sent", message: "3" });
  assert.equal(records.claim(conversation), undefined);
  const receipt = records.reference(conversation, "3");
  assert.equal(receipt.work, workId);
  assert.deepEqual(records.attachment(conversation, receipt.notice).file, version.files[1]);
  assert.equal(records.attachment(randomUUID(), receipt.notice), undefined);
});
