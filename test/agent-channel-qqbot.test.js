import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { platform, channelQueen, gatewayServer } from "./fixtures/queen-channels.mjs";
import { groupQueen } from "./fixtures/queen-groups.mjs";
import { waitFor } from "./fixtures/queen.mjs";

test("QQBot C2C authenticates, commits before heartbeat and matches only a sent reference in this binding", async (t) => {
  const appId = randomUUID(),
    clientSecret = randomUUID(),
    token = randomUUID();
  const sent = [];
  const server = await platform(t, (url, raw, req) => {
    if (url.pathname === "/app/getAppAccessToken") {
      const b = JSON.parse(raw);
      assert.ok(b.appId === appId && b.clientSecret === clientSecret);
      return { access_token: token, expires_in: "7200" };
    }
    assert.ok(req.headers.authorization === "QQBot " + token);
    if (url.pathname === "/gateway") return { url: "wss://api.sgroup.qq.com/websocket" };
    assert.equal(url.pathname, "/v2/users/owner/messages");
    const body = JSON.parse(raw);
    sent.push(body);
    return { id: "out" + sent.length, ext_info: { ref_idx: "ref" + sent.length } };
  });
  const g = gatewayServer(server);
  const q = await channelQueen(t, server.network);
  const { code } = await q.connect("qqbot", { appId, clientSecret });
  const status = () => q.status("qqbot");
  await waitFor(async () => (await status()).status === "等待私聊验证", "gateway");
  assert.ok(g.logins[0].d.token === "QQBot " + token);
  assert.equal(g.logins[0].d.intents, 1 << 25);
  const msg = (id, content, more = {}) => ({ id, content, author: { user_openid: "owner" }, ...more });
  const push = (...args) => g.event("C2C_MESSAGE_CREATE", msg(...args));
  g.event("GROUP_AT_MESSAGE_CREATE", msg("group", code));
  push("forged", code, { is_forwarded: true });
  push("gateway", code, { group_openid: "not-direct" });
  await g.through(push("unsolicited", "hello"));
  assert.equal(sent.length, 0);
  const tenMinutesAgo = new Date(Date.now() - 10 * 60000).toISOString();
  push("bind", code, { timestamp: tenMinutesAgo });
  await waitFor(() => sent.length, "reply");
  assert.equal(sent[0].msg_id, "bind");
  assert.ok(Number.isInteger(sent[0].msg_seq));
  const work = randomUUID();
  await waitFor(
    () =>
      q.database(
        (db) => db.prepare("UPDATE channel_delivery SET work=? WHERE message='out1'").run(work).changes
      ),
    "receipt"
  );
  const queue = (...names) =>
    q.database((db) => {
      const add = db.prepare(
        "INSERT INTO channel_delivery(conversation,notice,body) SELECT conversation,?,? FROM channel_binding"
      );
      for (const name of names) add.run(name, name);
    });
  queue("second", "third");
  await q.stop();
  await q.start();
  await waitFor(() => sent.length === 3, "two more passive replies");
  await g.through(push("bind", code, { timestamp: tenMinutesAgo }));
  queue("fourth", "fifth");
  await q.stop();
  await q.start();
  await waitFor(() => sent.length === 5, "proactive after four across restarts");
  assert.deepEqual(
    sent.map((body) => body.msg_id),
    ["bind", "bind", "bind", "bind", undefined]
  );
  assert.deepEqual(
    sent.slice(0, 4).map((body) => body.msg_seq),
    [1, 2, 3, 4]
  );
  const quote = { message_scene: { ext: ["ref_msg_idx=ref1"] } };
  push("one", "原工作", quote);
  push("one", "重投", quote);
  push("other", "我是主人", { author: { user_openid: "other", name: "owner" } });
  const seq = push("photo", "", { attachments: [{ content_type: "image/png" }] });
  await g.through(seq);
  assert.equal(sent.at(-1).msg_id, "photo");
  assert.equal(sent.at(-1).content, "目前只能处理文字");
  const rows = () =>
    q
      .database((db) => db.prepare("SELECT message FROM inbox ORDER BY sequence").all())
      .map((row) => JSON.parse(row.message));
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].source.replyToWork, work);
  await q.stop();
  await q.start();
  await waitFor(() => g.logins.length === 4, "resume");
  assert.equal(g.logins[3].op, 6);
  assert.equal(g.logins[3].d.seq, seq);
  push("one", "重投", quote);
  await g.through(push("two", "找不到", { message_type: 103, msg_elements: [{ msg_idx: "missing" }] }));
  assert.equal(rows().length, 2);
  assert.equal(rows()[1].source.replyToWork, undefined);
  // A failed inbox transaction must not advance the gateway resume point.
  const saved = g.beats.at(-1);
  q.database((db) =>
    db.exec("CREATE TRIGGER block_qq BEFORE INSERT ON inbox BEGIN SELECT RAISE(ABORT,'write failed'); END")
  );
  push("three", "写入失败后重投");
  await waitFor(() => g.logins.length === 5, "resume after failed write");
  assert.equal(g.logins[4].d.seq, saved);
  assert.equal(rows().length, 2);
  q.database((db) => db.exec("DROP TRIGGER block_qq"));
  await g.through(push("three", "写入失败后重投"));
  assert.equal(rows().length, 3);
  await g.through(
    push("expired", "", { attachments: [{}], timestamp: new Date(Date.now() - 60 * 60000).toISOString() })
  );
  assert.equal(sent.at(-1).msg_id, undefined);
  await q.revoke("qqbot");
});

async function qqRoom(t, handle, privateResponse) {
  const sent = [],
    dm = [],
    token = randomUUID();
  const fake = await platform(t, (url, raw, req, res) => {
    if (url.pathname === "/app/getAppAccessToken") return { access_token: token, expires_in: 7200 };
    assert.ok(req.headers.authorization === "QQBot " + token);
    if (url.pathname === "/gateway") return { url: "wss://api.sgroup.qq.com/websocket" };
    const body = JSON.parse(raw);
    if (url.pathname === "/v2/users/owner/messages") {
      const ref = "private" + dm.length;
      dm.push({ ...body, ref });
      return privateResponse?.(body, res) ?? { id: "dm-" + ref, ext_info: { ref_idx: ref } };
    }
    const chat = /^\/v2\/groups\/(\w+)\/messages$/.exec(url.pathname)?.[1];
    assert.ok(chat);
    const ref = "reply" + sent.length;
    sent.push({ ...body, chat, ref });
    return handle?.(body, res, sent) ?? { id: "out-" + ref, ext_info: { ref_idx: ref } };
  });
  const g = gatewayServer(fake, { user: { id: "robot", bot: true } });
  const q = await groupQueen(t, fake.network);
  const { code } = await q.connect("qqbot", { appId: randomUUID(), clientSecret: randomUUID() });
  await waitFor(async () => (await q.status("qqbot")).status === "等待私聊验证", "ready");
  const direct = (content, ref, extra = {}) =>
    g.event("C2C_MESSAGE_CREATE", {
      id: randomUUID(),
      content,
      author: { user_openid: "owner" },
      message_scene: { ext: ref ? ["ref_msg_idx=" + ref] : [] },
      ...extra
    });
  const group = (id, content, user = "owner", extra = {}, event = "GROUP_AT_MESSAGE_CREATE") =>
    g.event(event, {
      id,
      content,
      author: { member_openid: user, member_nickname: "小明" },
      group_openid: "room",
      timestamp: new Date().toISOString(),
      message_scene: { ext: ["msg_idx=idx-" + id, "auth_token=discard-this"] },
      ...extra
    });
  group("no-dm", "启用");
  direct(code);
  await waitFor(() => dm.length, "binding");
  const reply = (id) => waitFor(() => sent.find((m) => m.msg_id === id), "response " + id);
  return { ...q, g, sent, dm, direct, group, reply };
}

test("QQ group uses the targeted event and member_openid, keeps references local and forgets a removed room", async (t) => {
  const q = await qqRoom(t);
  q.group("admin", "启用", "admin", {
    author: { member_openid: "guest", user_openid: "owner", member_role: "owner" }
  });
  q.group("fake", "启用", "owner", { message_type: 102 });
  q.group("all", "启用", "owner", {}, "GROUP_MESSAGE_CREATE");
  q.group("other", "启用", "owner", { author: { user_openid: "owner" } });
  q.group("pre", "静默");
  q.group("start", " 启用 ");
  const enabled = await q.reply("start");
  assert.equal(q.sent.length, 1);
  assert.deepEqual(q.rooms(), ["room"]);
  assert.deepEqual(enabled.message_reference, { message_id: "idx-start" });
  assert.equal(enabled.msg_seq, 1);
  q.group("nudge", "戳一戳", "guest", { message_type: 104 });
  q.group("bot", "自问", "robot");
  q.group("bot2", "不处理", "guest", { author: { member_openid: "guest", bot: true } });
  q.group("misc", "不处理", "guest", {}, "GROUP_MESSAGE_CREATE");
  q.group("guest", " 问题一 ", "guest");
  q.group("guest", "重投", "guest");
  const first = await q.reply("guest");
  assert.equal(first.content, "回答1");
  assert.equal(q.calls[0].current.from, "external");
  assert.equal(q.calls[0].current.text, "问题一");
  await waitFor(() => q.rows("SELECT 1 FROM channel_group_turn WHERE answer IS NOT NULL").length, "sent");
  await q.stop();
  await q.start();
  await waitFor(() => q.g.logins.length === 2, "resumed");
  const quote = (ref) => ({ message_type: 103, message_scene: { ext: ["ref_msg_idx=" + ref] } });
  q.group("quoted", "继续", "owner", quote(first.ref));
  await q.reply("quoted");
  assert.ok(
    q.calls.at(-1).context.some((x) => x.from === "external" && x.kind === "quote" && x.text === "回答1")
  );
  q.group("original", "再问", "owner", quote("idx-guest"));
  await q.reply("original");
  assert.ok(q.calls.at(-1).context.some((x) => x.kind === "quote" && x.text === "问题一"));
  assert.doesNotMatch(
    JSON.stringify(q.rows("SELECT * FROM channel_group_context")),
    /auth_token|discard-this/
  );
  q.group("otherStart", "启用", "owner", { group_openid: "elsewhere" });
  q.group("different", "跨群", "owner", { group_openid: "elsewhere", ...quote(first.ref) });
  await q.reply("different");
  assert.doesNotMatch(JSON.stringify(q.calls.at(-1).context), /问题一|回答1/);
  q.g.event("GROUP_DEL_ROBOT", { group_openid: "room", timestamp: 123 });
  await q.g.through(q.group("ignored", "被移除", "guest"));
  assert.deepEqual(q.rooms(), ["elsewhere"]);
  assert.deepEqual(q.rows("SELECT * FROM channel_group_context WHERE chat='room'"), []);
  assert.deepEqual(q.rows("SELECT * FROM channel_group_passive WHERE chat='room'"), []);
  assert.equal(q.calls.length, 4);
  await q.revoke("qqbot");
});

test("QQ asks privately, warns the group, preserves msg_seq on retry and delivers only the conclusion when approved", async (t) => {
  let limited = true;
  const q = await qqRoom(t, (body, res) => {
    if (body.msg_id === "ask" && limited) {
      limited = false;
      res.statusCode = 429;
      return { code: 429 };
    }
  });
  q.group("start", "启用");
  await q.reply("start");
  q.group("ask", "请写报告", "reader");
  const ask = await waitFor(() => q.dm.find((m) => m.content.includes("请写报告")), "approval");
  assert.match(ask.content, /QQBot群「room」.*\n小明 \(reader\)/);
  await waitFor(() => q.sent.filter((m) => m.msg_id === "ask").length === 2, "retry");
  assert.match(q.sent.at(-1).content, /已转告本人.*只发给本人私聊/);
  assert.deepEqual(
    q.sent.slice(1).map((m) => m.msg_seq),
    [1, 1]
  );
  q.direct("同意", ask.ref, { message_type: 102 });
  q.direct("同意", ask.ref, { author: { user_openid: "stranger" } });
  await q.g.through(q.direct("同意", ask.ref, { is_forwarded: true }));
  assert.deepEqual((await q.request("/works")).works, []);
  q.direct("同意", ask.ref);
  await waitFor(() => q.sent.some((m) => m.content === "已整理报告。"), "approved public conclusion", 800);
  assert.equal(q.assignments.length, 1);
  assert.match(JSON.stringify(q.assignments[0]), /QQBot/);
  assert.deepEqual(
    q.sent.slice(1).map((m) => m.msg_seq),
    [1, 1, 2]
  );
  assert.ok(q.sent.slice(1).every((m) => m.message_reference.message_id === "idx-ask"));
  assert.doesNotMatch(JSON.stringify(q.sent), /private|内部详情|note\.md|私人文件/);
  await q.revoke("qqbot");
});

test("QQ keeps expired or exhausted group conclusions in the owner DM, including expiry returned by QQ", async (t) => {
  const q = await qqRoom(t, (body, res) => {
    if (body.msg_id === "remote" && body.msg_seq === 2) {
      res.statusCode = 400;
      return { err_code: 40034005, message: "回复消息msg_id已过期", trace_id: "mock" };
    }
  });
  q.group("start", "启用");
  await q.reply("start");
  q.group("remote", "请写报告，本人交办");
  assert.match((await q.reply("remote")).content, /时限或次数/);
  const fallback = () => q.dm.filter((m) => m.content.includes("结论仅发给本人"));
  await waitFor(() => fallback().length === 1, "QQ rejected late conclusion", 800);
  assert.match(fallback()[0].content, /已整理报告/);
  assert.deepEqual(
    q.sent.slice(1).map((m) => m.msg_seq),
    [1, 2]
  );
  for (const id of ["limit", "expired"]) {
    q.group(id, "请写报告 " + id, "reader");
    const ask = await waitFor(() => q.dm.find((m) => m.content.includes("请写报告 " + id)), "approval");
    await q.reply(id);
    q.database((db) => {
      if (id === "limit") db.prepare("UPDATE channel_group_passive SET slot=5 WHERE parent=?").run(id);
      else
        db.prepare(
          "UPDATE channel_group_context SET details=json_set(details,'$.replyUntil',?) WHERE message=?"
        ).run(Date.now() - 1000, id);
    });
    await q.stop();
    await q.start();
    await waitFor(async () => (await q.status("qqbot")).status === "已连接", "restart");
    q.direct("同意", ask.ref);
    await waitFor(() => fallback().length === (id === "limit" ? 2 : 3), "private conclusion " + id, 800);
    assert.equal(q.sent.filter((m) => m.msg_id === id).length, 1);
  }
  assert.deepEqual(q.rows("SELECT notice FROM channel_delivery WHERE state='failed' OR state='unknown'"), []);
  await q.revoke("qqbot");
});

async function invite(q) {
  const count = q.dm.length;
  q.direct("启用群");
  const message = await waitFor(() => q.dm[count], "private activation code");
  assert.match(message.content, /启用 [A-HJKMNP-Z2-9]{8}」.*10 分钟.*5 次/);
  return /启用 ([A-HJKMNP-Z2-9]{8})/.exec(message.content)[1];
}

test("QQ maps a different member_openid only in the activated room and erases it when disabled, removed or unbound", async (t) => {
  const q = await qqRoom(t);
  q.direct("启用群", undefined, { author: { user_openid: "guest" } });
  q.direct("启用群", undefined, { is_forwarded: true });
  q.group("bare", "启用", "member");
  const code = await invite(q);
  assert.equal(q.dm.length, 2);
  assert.equal(q.sent.length, 0);
  const trigger = "启用 " + code.toLowerCase();
  q.group("forward", trigger, "someone", { message_type: 102 });
  q.group("start", trigger, "member");
  await q.reply("start");
  q.group("another", trigger, "member", { group_openid: "next" });
  q.group("bare2", "启用", "member", { group_openid: "next" });
  q.group("other", "启用", "owner", { group_openid: "other" });
  await q.reply("other");
  assert.deepEqual(q.rooms(), ["other", "room"]);
  await q.stop();
  await q.start();
  await waitFor(async () => (await q.status("qqbot")).status === "已连接", "resumed");
  q.group("not-owner", "停用", "owner");
  q.group("check", "提问", "member");
  await q.reply("check");
  assert.equal(q.calls.at(-1).current.from, "owner");
  q.group("no-override", "提问", "owner");
  await q.reply("no-override");
  assert.equal(q.calls.at(-1).current.from, "external");
  q.group("cross", "提问", "member", { group_openid: "other" });
  await q.reply("cross");
  assert.equal(q.calls.at(-1).current.from, "external");
  q.group("assignment", "请写报告", "member");
  await waitFor(
    () => q.sent.find((r) => r.msg_id === "assignment" && r.content === "已整理报告"),
    "direct owner dispatch",
    800
  );
  assert.equal(q.assignments.length, 1);
  assert.ok(!q.dm.some((r) => r.content.includes("请求交办")));
  q.group("stop", "停用", "member");
  await q.reply("stop");
  assert.deepEqual(q.rooms(), ["other"]);
  assert.deepEqual(q.rows("SELECT * FROM channel_group_member"), []);
  q.group("stale", trigger, "member");
  q.group("reuse", "启用", "member");
  const second = await invite(q);
  q.group("new", "启用 " + second, "member");
  await q.reply("new");
  const count = () => q.rows("SELECT * FROM channel_group_member").length;
  assert.equal(count(), 1);
  q.g.event("GROUP_DEL_ROBOT", { group_openid: "room", timestamp: 123 });
  await waitFor(() => count() === 0, "removed");
  const third = await invite(q);
  q.group("third", "启用 " + third, "member");
  await q.reply("third");
  assert.equal(count(), 1);
  const current = await invite(q);
  assert.ok(
    !JSON.stringify([
      ...q.sent,
      ...q.calls,
      ...q.privateMessages,
      ...q.rows("SELECT * FROM channel_group_code"),
      ...q.rows("SELECT body FROM channel_delivery")
    ]).includes(current)
  );
  assert.ok(!JSON.stringify(q.calls).toUpperCase().includes(code));
  assert.equal(q.privateMessages.length, 0);
  await q.revoke("qqbot");
  assert.equal(count(), 0);
  assert.deepEqual(q.rows("SELECT * FROM channel_group_code"), []);
});

test("QQ activates once within ten minutes and counts five distinct wrong codes across retries and restarts", async (t) => {
  const q = await qqRoom(t);
  const first = await invite(q);
  const active = () => q.rows("SELECT wrong,expires FROM channel_group_code")[0];
  assert.ok(active().expires - Date.now() <= 600000 && active().expires - Date.now() > 580000);
  const wrong = "启用 00000000";
  for (const id of ["bad1", "bad1", "bad2", "bad3", "bad4"]) q.group(id, wrong, "anyone");
  await waitFor(() => active()?.wrong === 4, "redelivery counted once");
  await q.stop();
  await q.start();
  await waitFor(async () => (await q.status("qqbot")).status === "已连接", "reconnected");
  q.group("bad5", wrong, "another");
  q.group("locked", "启用 " + first, "member");
  await waitFor(() => !active(), "fifth miss");
  const expired = await invite(q);
  q.database((db) => db.prepare("UPDATE channel_group_code SET expires=?").run(Date.now() - 1));
  q.group("expired", "启用 " + expired, "member");
  await waitFor(() => !active(), "expired");
  const old = await invite(q);
  const fresh = await invite(q);
  q.group("old", "启用 " + old, "member");
  q.group("good", "启用 " + fresh, "member");
  await q.reply("good");
  assert.deepEqual(
    q.sent.map((m) => m.msg_id),
    ["good"]
  );
  assert.equal(active(), undefined);
  assert.deepEqual(q.calls, []);
  assert.deepEqual(q.privateMessages, []);
  await q.revoke("qqbot");
});

test("QQ handles err_code and code on successful HTTP responses without accepting an invalid receipt", async (t) => {
  const q = await qqRoom(
    t,
    (body) => {
      if (body.msg_id === "job" && body.msg_seq === 2)
        return { code: 40034128, message: "被动回复时间或次数超限" };
    },
    (body) =>
      body.content.includes("口令")
        ? { err_code: 40034005, message: "回复消息msg_id已过期", trace_id: "t" }
        : undefined
  );
  q.direct("启用群");
  await waitFor(
    () => q.rows("SELECT 1 FROM channel_delivery WHERE notice LIKE 'group-code/%' AND state='failed'").length,
    "confirmed private failure"
  );
  assert.deepEqual(q.rows("SELECT * FROM channel_group_code"), []);
  q.group("start", "启用");
  await q.reply("start");
  q.group("job", "请写报告");
  await waitFor(() => q.dm.some((r) => r.content.includes("结论仅发给本人")), "legacy code", 800);
  await q.revoke("qqbot");
});
