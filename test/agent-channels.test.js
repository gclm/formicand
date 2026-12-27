import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { readFile, readdir } from "node:fs/promises";
import protobuf from "protobufjs";
import { Brain } from "../dist/agent/brain/brain.js";
import { channelQueen, platform } from "./fixtures/queen-channels.mjs";
import { waitFor } from "./fixtures/queen.mjs";

const wire = protobuf
  .parse(
    `syntax="proto2";
message Pair { required string key=1; required string value=2; }
message Packet { required uint64 seq=1; required uint64 log=2; required int32 service=3; required int32 method=4; repeated Pair headers=5; optional bytes body=8; }`
  )
  .root.lookupType("Packet");

async function fixture(t, handler) {
  const appId = randomUUID(),
    appSecret = randomUUID(),
    token = randomUUID();
  const sent = [],
    acks = [],
    limits = [];
  let offlineToken = false;
  let lose = false,
    client,
    serial = 0,
    online = true;
  const fake = await platform(t, (url, body, req, res) => {
    if (url.pathname === "/callback/ws/endpoint") {
      if (!online) {
        res.statusCode = 503;
        return {};
      }
      const input = JSON.parse(body);
      assert.ok(input.AppID === appId && input.AppSecret === appSecret);
      return {
        code: 0,
        data: { URL: "wss://msg-frontier.feishu.cn/events?service_id=5", ClientConfig: { PingInterval: 90 } }
      };
    }
    if (url.pathname.endsWith("/tenant_access_token/internal")) {
      if (offlineToken) {
        res.statusCode = 503;
        return {};
      }
      assert.ok(JSON.parse(body).app_secret === appSecret);
      return { code: 0, tenant_access_token: token, expire: 7200 };
    }
    assert.equal(url.pathname, "/open-apis/im/v1/messages");
    assert.equal(url.searchParams.get("receive_id_type"), "chat_id");
    assert.ok(req.headers.authorization === "Bearer " + token);
    const data = JSON.parse(body);
    assert.equal(data.receive_id, "owner-chat");
    const limit = limits.shift();
    if (limit) {
      res.statusCode = limit;
      return { code: limit === 403 ? 99991663 : 99991400 };
    }
    const id = "out-" + sent.length;
    sent.push({ id, text: JSON.parse(data.content).text });
    if (lose) {
      lose = false;
      res.destroy();
      return;
    }
    return { code: 0, data: { message_id: id } };
  });
  const q = await channelQueen(t, fake.network, handler);
  const received = () => q.database((db) => db.prepare("SELECT count(*) AS n FROM channel_received").get().n);
  fake.sockets.on("connection", (socket) => {
    client = socket;
    socket.on("message", (bytes) => {
      const packet = wire.decode(bytes);
      if (packet.method === 1)
        acks.push({ seq: packet.seq.toNumber(), code: JSON.parse(packet.body).code, received: received() });
    });
  });
  const push = (text, extra = {}, user = "owner", id = randomUUID()) => {
    const seq = ++serial;
    const body = {
      header: { app_id: appId, event_type: "im.message.receive_v1" },
      event: {
        sender: { sender_type: "user", sender_id: { open_id: user }, name: "主人" },
        message: {
          chat_id: "owner-chat",
          message_id: id,
          message_type: "text",
          chat_type: "p2p",
          content: JSON.stringify({ text }),
          ...extra
        }
      }
    };
    client.send(
      wire
        .encode({
          seq,
          log: 63,
          service: 5,
          method: 1,
          headers: [{ key: "type", value: "event" }],
          body: Buffer.from(JSON.stringify(body))
        })
        .finish()
    );
    return seq;
  };
  const send = async (...args) => {
    const seq = push(...args);
    return waitFor(() => acks.find((a) => a.seq === seq && a.code === 200), "committed ACK");
  };
  const status = () => q.status("feishu");
  const begin = async () => {
    const { code } = await q.connect("feishu", { appId, appSecret });
    await waitFor(async () => (await status()).status === "等待私聊验证", "waiting");
    return code;
  };
  const bind = async (code) => {
    await send(code);
    await waitFor(() => sent.some((m) => m.text.includes("已绑定")), "confirmation");
    return (await status()).conversation;
  };
  const clean = async () => {
    for (const s of [appId, appSecret, token]) {
      assert.ok(!JSON.stringify(await q.request("/channels")).includes(s));
      assert.ok(!(await readFile(join(q.home, "inbox.sqlite"))).includes(s));
    }
  };
  return {
    ...q,
    token: (down) => {
      offlineToken = down;
    },
    limits,
    received,
    begin,
    bind,
    status,
    sent,
    acks,
    send,
    push,
    clean,
    lose: () => {
      lose = true;
    },
    offline: () => {
      online = false;
      client?.close();
    },
    online: () => {
      online = true;
    },
    revoke: () => q.revoke("feishu")
  };
}

test("Feishu commits before ACK, rejects other identities and rolls back failed receipts", async (t) => {
  const f = await fixture(t);
  const code = await f.begin();
  await f.send("普通私聊");
  await f.send(code, { chat_type: "group" });
  await f.send(code, { message_type: "merge_forward" });
  await f.send(code, { forwarded: true });
  await f.send(code, { parent_id: "quote" });
  assert.equal((await f.status()).conversation, undefined);
  assert.equal(f.sent.length, 0);
  const topic = await f.bind(code);
  await f.send("主人", {}, "different");
  await f.send("主人", { chat_id: "other" });
  await f.send("主人", { chat_type: "group" });
  await f.send("转发", { is_forwarded: true });
  await f.send(code);
  assert.equal(f.received(), 0);
  const ack = await f.send("queen channels revoke feishu", {}, "owner", "one");
  assert.equal(ack.received, 1);
  await f.send("重复", {}, "owner", "one");
  assert.equal(f.received(), 1);
  assert.equal((await f.status()).conversation, topic);
  const row = f.database((db) => db.prepare("SELECT * FROM inbox").get());
  assert.equal(row.conversation, topic);
  assert.deepEqual(JSON.parse(row.message).source, { from: "owner", via: "channel" });
  f.database((db) =>
    db.exec(
      "CREATE TRIGGER fail_receipt BEFORE INSERT ON channel_received BEGIN SELECT RAISE(ABORT,'disk'); END;"
    )
  );
  const failed = f.push("第二次", {}, "owner", "two");
  await waitFor(async () => (await f.status()).status.includes("重连"), "unacknowledged disconnect");
  assert.ok(!f.acks.some((a) => a.seq === failed));
  assert.equal(
    f.database((db) => db.prepare("SELECT count(*) AS n FROM inbox").get().n),
    1
  );
  f.database((db) => db.exec("DROP TRIGGER fail_receipt"));
  await waitFor(async () => (await f.status()).status === "已连接", "reconnect");
  assert.equal((await f.send("第二次", {}, "owner", "two")).received, 2);
  await f.clean();
});

test("an external notice reaches only its bound chat once after recovery without creating an owner turn", async (t) => {
  const f = await fixture(t);
  const topic = await f.bind(await f.begin());
  await f.stop();
  const brain = new Brain(f.home, undefined, topic);
  const notice = {
    type: "external-notice",
    id: randomUUID(),
    at: new Date().toISOString(),
    source: { from: "external", platform: "test", author: "sam", location: "demo#1" },
    text: "demo#1 未派活，请升级。"
  };
  await brain.open();
  await brain.deliver(notice);
  await brain.close();
  await f.start();
  const copies = () => f.sent.filter((entry) => entry.text === notice.text);
  await waitFor(() => copies().length, "external notification");
  await f.stop();
  await f.start();
  await waitFor(async () => (await f.status()).status === "已连接", "reconnected");
  assert.equal(copies().length, 1);
  assert.deepEqual((await f.request("/brain/history")).events, []);
  assert.equal(
    f.database((db) => db.prepare("SELECT count(*) AS n FROM inbox").get().n),
    0
  );
});

test("Feishu persists unsent and unknown outcomes, deduplicates across restart and revokes the old destination", async (t) => {
  const f = await fixture(t);
  const topic = await f.bind(await f.begin());
  await f.send("first", {}, "owner", "first");
  await f.stop();
  const queue = (id, state = "pending") =>
    f.database((db) =>
      db
        .prepare("INSERT INTO channel_delivery(conversation,notice,body,state) VALUES (?,?,?,?)")
        .run(topic, id, id, state)
    );
  queue("known");
  queue("held");
  queue("interrupted", "sending");
  f.lose();
  await f.start();
  await waitFor(
    async () => (await f.status()).unknown === 2 && f.sent.some((m) => m.text === "held"),
    "ambiguous and pending resumed"
  );
  assert.equal(f.sent.filter((m) => m.text === "known").length, 1);
  assert.ok(!f.sent.some((m) => m.text === "interrupted"));
  await f.send("again", {}, "owner", "first");
  assert.equal(f.received(), 1);
  await f.stop();
  queue("revoked");
  f.offline();
  await f.start();
  assert.equal((await f.status()).pending, 1);
  await f.revoke();
  assert.equal(
    f.database((db) => db.prepare("SELECT state FROM channel_delivery WHERE notice='revoked'").get().state),
    "revoked"
  );
  assert.ok(!(await readdir(join(f.home, "secrets"))).includes("channel-" + topic));
  assert.equal((await f.status()).status, "未绑定");
  f.online();
  const newCode = await f.begin();
  await f.send("old owner");
  assert.equal(f.received(), 1);
  const next = await f.bind(newCode);
  assert.notEqual(next, topic);
  await f.send("old platform retry", {}, "owner", "first");
  assert.equal(f.received(), 1);
  assert.equal(f.sent.filter((m) => m.text === "known").length, 1);
  assert.ok(!f.sent.some((m) => m.text === "revoked"));
  await f.clean();
});

test("a private Feishu turn dispatches once, keeps both sources and returns only to its origin with exact quotes", async (t) => {
  const requests = [],
    workers = [];
  let work;
  const f = await fixture(t, (body) => {
    const last = body.messages.at(-1);
    const text = JSON.stringify(last.content);
    if (body.tools.some((tool) => tool.function.name === "deliver_work")) {
      if (last.role === "tool") return { text: "结束" };
      workers.push(text);
      return { name: "deliver_work", arguments: { summary: "交付版本" + workers.length } };
    }
    if (last.role === "tool") return { text: "已处理" };
    requests.push(text);
    if (text.includes("开始报告"))
      return { name: "start_work", arguments: { title: "比较", message: "研究方案" } };
    if (text.includes("查看报告")) return { name: "read_work", arguments: { work: work.id } };
    if (text.includes("桌面补充") || text.includes("私聊补充"))
      return {
        name: "message_work",
        arguments: {
          work: work.id,
          runId: work.runId,
          message: text.includes("桌面补充") ? "顺带检查桌面" : "还要检查手机"
        }
      };
    return { text: "普通回复" };
  });
  const topic = await f.bind(await f.begin());
  const delivery = (n) =>
    waitFor(() => f.sent.find((m) => m.text.includes("交付版本" + n)), "work delivery " + n, 800);
  const main = async (text) => {
    const { id } = await f.post("/brain/messages", { text });
    await waitFor(
      async () => (await f.request("/brain/history")).events.some((e) => e.type === "settled" && e.id === id),
      "desktop turn",
      800
    );
  };
  for (let i = 0; i < 3; i++) await f.send("开始报告", {}, "owner", "unique");
  const notice = await delivery(1);
  const all = (await f.request("/works")).works;
  assert.equal(all.length, 1);
  work = all[0];
  const current = () => f.request("/works/" + work.id);
  assert.equal(work.origin, topic);
  assert.equal(workers.length, 1);
  assert.equal(requests.filter((x) => x.includes("开始报告")).length, 1);
  await main("查看报告");
  assert.equal((await current()).origin, topic);
  await main("桌面补充");
  await delivery(2);
  work = await current();
  await f.send("私聊补充", { parent_id: notice.id });
  await delivery(3);
  work = await current();
  assert.deepEqual(
    work.steps.filter((step) => step.what === "message").map((step) => [step.source, step.text]),
    [
      ["main", "顺带检查桌面"],
      [topic, "还要检查手机"]
    ]
  );
  assert.equal(work.origin, topic);
  assert.ok(workers[1].includes("顺带检查桌面") && workers[2].includes("还要检查手机"));
  assert.ok(requests.find((x) => x.includes("私聊补充")).includes(work.id));
  await f.stop();
  await f.start();
  await waitFor(async () => (await f.status()).status === "已连接", "restored");
  await f.send("旧编号", { parent_id: notice.id });
  await f.send("没有编号", { parent_id: "other" });
  await waitFor(() => requests.some((x) => x.includes("没有编号")), "unmatched quote", 800);
  assert.ok(requests.find((x) => x.includes("旧编号")).includes(work.id));
  assert.ok(!requests.find((x) => x.includes("没有编号")).includes("replyToWork"));
  assert.equal(f.sent.filter((m) => m.text.includes("交付版本")).length, 3);
  assert.ok(!(await f.request("/brain/history")).events.some((item) => item.type === "work-notice"));
  await f.clean();
});

test("known unsent Feishu messages retry in order, while platform refusals and unknown sends stay put", async (t) => {
  const f = await fixture(t);
  f.token(true);
  const code = await f.begin();
  await f.send(code);
  const pending = () => f.database((db) => db.prepare("SELECT count(*) AS n FROM channel_retry").get().n);
  await waitFor(pending, "token retry scheduled");
  assert.equal((await f.status()).pending, 1);
  assert.equal((await f.status()).unknown, 0);
  await f.send("", { message_type: "image" }, "other");
  await f.send("", { message_type: "file", chat_type: "group" });
  await f.send("", { message_type: "audio" }, "owner", "file1");
  await f.send("", { message_type: "audio" }, "owner", "file1");
  assert.equal((await f.status()).pending, 2);
  f.token(false);
  await waitFor(() => f.sent.length === 2, "owner confirmation precedes reply");
  assert.ok(f.sent[0].text.includes("已绑定"));
  assert.equal(f.sent[1].text, "目前只能处理文字");
  for (const [i, limit] of [429, 400, 200].entries()) {
    f.limits.push(limit);
    await f.send("", { message_type: i ? "file" : "image" });
    await waitFor(() => f.sent.length === i + 3, "rate-limited delivery");
    assert.equal(f.sent.at(-1).text, "目前只能处理文字");
  }
  f.limits.push(403);
  await f.send("", { message_type: "image" });
  await waitFor(async () => (await f.status()).failed === 1, "permanent refusal");
  assert.equal(pending(), 0);
  assert.equal(f.sent.length, 5);
  assert.equal(
    f.database((db) => db.prepare("SELECT count(*) AS n FROM inbox").get().n),
    0
  );
});

test("short connections back off until one stays up for a minute", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await fixture(t);
  await f.bind(await f.begin());
  for (let i = 0; i < 3; i++) {
    if (i === 2) t.mock.timers.tick(61000);
    const before = performance.now();
    f.offline();
    f.online();
    await waitFor(async () => (await f.status()).status !== "已连接", "disconnected");
    await waitFor(async () => (await f.status()).status === "已连接", "authenticated again", 155);
    const duration = performance.now() - before;
    assert.ok(i === 1 ? duration >= 1900 : duration < 1900);
  }
});

test("private binding codes have eight unambiguous characters, expire and never enter the model", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await fixture(t);
  const code = await f.begin();
  assert.match(code, /^绑定 [A-HJKMNP-Z2-9]{8}$/);
  t.mock.timers.tick(600000);
  await f.send(code);
  assert.equal((await f.status()).conversation, undefined);
  await f.revoke();
  const fresh = await f.begin();
  const topic = await f.bind(fresh.toLowerCase());
  assert.ok(topic);
  await f.send(fresh);
  await f.send(fresh.toLowerCase());
  await f.send("绑定 1234567890abcdefabcd");
  assert.equal(f.received(), 0);
});

test("private binding invalidates the challenge on five distinct wrong submissions across reconnects", async (t) => {
  const f = await fixture(t);
  const code = await f.begin();
  const bad = "绑定 00000000";
  await f.send("普通聊天");
  await f.send(bad, { chat_type: "group" });
  await f.send(bad, { is_forwarded: true });
  await f.send(bad, { parent_id: "quote" });
  await f.send(bad, {}, "visitor", "one");
  await f.send(bad, {}, "visitor", "one");
  await f.send(code, {}, "visitor", "one");
  assert.equal((await f.status()).conversation, undefined);
  await f.send(bad, {}, "owner", "two");
  f.offline();
  f.online();
  await waitFor(async () => (await f.status()).status !== "等待私聊验证", "disconnected");
  await waitFor(async () => (await f.status()).status === "等待私聊验证", "reconnected");
  await f.send(bad);
  await f.send(bad);
  assert.equal((await f.status()).code, code);
  await f.send(bad);
  const locked = await f.status();
  assert.match(locked.status, /重新绑定/);
  assert.equal(locked.code, undefined);
  assert.equal(locked.session, undefined);
  assert.equal(locked.conversation, undefined);
  assert.equal(f.sent.length, 0);
  const next = await f.begin();
  await f.send(code);
  assert.equal((await f.status()).conversation, undefined);
  for (let i = 0; i < 3; i++) await f.send(bad);
  assert.ok(await f.bind(next));
  assert.equal(f.received(), 0);
});
