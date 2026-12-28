import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Nodes } from "../dist/agent/nodes.js";
import { platform, channelQueen } from "./fixtures/queen-channels.mjs";
import { groupQueen } from "./fixtures/queen-groups.mjs";
import { waitFor } from "./fixtures/queen.mjs";

test("Slack Socket Mode commits before ACK, checks app and workspace, and correlates exact threads", async (t) => {
  const appToken = "xapp-" + randomUUID(),
    botToken = "xoxb-" + randomUUID();
  const held = Promise.withResolvers();
  const sent = [],
    acks = new Map();
  let connections = 0,
    socket,
    q;
  const rows = () =>
    q
      .database((db) => db.prepare("SELECT message FROM inbox ORDER BY sequence").all())
      .map((row) => JSON.parse(row.message));
  const fake = await platform(t, (url, raw, req) => {
    assert.equal(req.method, "POST");
    if (url.pathname === "/api/apps.connections.open") {
      assert.ok(req.headers.authorization === "Bearer " + appToken);
      return { ok: true, url: "wss://wss-primary.slack.com/link/?ticket=" + randomUUID() };
    }
    assert.ok(req.headers.authorization === "Bearer " + botToken);
    if (url.pathname === "/api/auth.test") return { ok: true, team_id: "T1", bot_id: "B1", user_id: "U1" };
    assert.equal(url.pathname, "/api/chat.postMessage");
    const body = JSON.parse(raw);
    assert.equal(body.channel, "D1");
    assert.equal(body.mrkdwn, false);
    assert.equal(body.unfurl_links, false);
    sent.push(body.text);
    const receipt = { ok: true, ts: "7777777777.00000" + sent.length, channel: "D1" };
    return sent.length === 3 ? held.promise.then(() => receipt) : receipt;
  });
  fake.sockets.on("connection", (ws) => {
    socket = ws;
    connections++;
    ws.on("message", (raw) => {
      const { envelope_id } = JSON.parse(raw);
      acks.set(envelope_id, rows().length);
    });
    ws.send(JSON.stringify({ type: "hello", connection_info: { app_id: "A1" } }));
  });
  q = await channelQueen(t, fake.network);
  const { code } = await q.connect("slack", { appToken, botToken });
  const status = () => q.status("slack");
  await waitFor(async () => (await status()).status === "等待私聊验证", "hello");
  const push = (n, text, extra = {}, fields = {}) => {
    const envelope_id = randomUUID();
    socket.send(
      JSON.stringify({
        type: "events_api",
        envelope_id,
        payload: {
          type: "event_callback",
          event_id: "E" + n,
          team_id: "T1",
          api_app_id: "A1",
          authorizations: [{ is_bot: true, user_id: "U1" }],
          event: {
            type: "message",
            channel_type: "im",
            channel: "D1",
            user: "U2",
            ts: String(n) + ".000001",
            text,
            ...extra
          },
          ...fields
        }
      })
    );
    return envelope_id;
  };
  const ack = async (id) => {
    await waitFor(() => acks.has(id), "envelope ACK");
    return acks.get(id);
  };
  push(1, code, { channel_type: "mpim" });
  push(2, code, { bot_id: "B1" });
  push(3, code, { attachments: [{ is_share: true }] });
  push(4, code, {}, { team_id: "T2" });
  push(5, code, {}, { api_app_id: "A2" });
  push(6, code, {}, { authorizations: [{ is_bot: true, user_id: "U9" }] });
  await ack(push(7, code, { subtype: "message_changed" }));
  assert.equal((await status()).conversation, undefined);
  await ack(push(8, code));
  const work = randomUUID();
  await waitFor(
    () =>
      q.database(
        (db) =>
          db.prepare("UPDATE channel_delivery SET work=? WHERE message='7777777777.000001'").run(work).changes
      ),
    "receipt"
  );
  const thread = { thread_ts: "7777777777.000001" };
  assert.equal(await ack(push(9, "工作", thread)), 1);
  assert.equal(rows()[0].source.replyToWork, work);
  push(9, "重投", thread);
  push(10, "其他用户", { user: "U3" });
  push(11, "其他私信", { channel: "D2" });
  push(12, "", { files: [{}], subtype: "file_share" });
  assert.equal(await ack(push(12, "", { files: [{}], subtype: "file_share" })), 1);
  await waitFor(() => sent.length === 2, "unsupported media");
  assert.equal(sent[1], "目前只能处理文字");
  q.database((db) =>
    db.exec("CREATE TRIGGER broken BEFORE INSERT ON inbox BEGIN SELECT RAISE(ABORT,'disk'); END")
  );
  const lost = push(13, "写入失败");
  await waitFor(() => connections === 2, "reconnect after failed commit");
  assert.equal(acks.has(lost), false);
  assert.equal(rows().length, 1);
  q.database((db) => db.exec("DROP TRIGGER broken"));
  assert.equal(await ack(push(13, "重试", { thread_ts: "9999999999.000001" })), 2);
  assert.equal(rows()[1].source.replyToWork, undefined);
  await ack(push(14, "", { files: [{}], subtype: "file_share" }));
  await waitFor(() => sent.length === 3, "pending chat.postMessage");
  socket.send(JSON.stringify({ type: "disconnect", reason: "refresh_requested" }));
  await waitFor(() => connections === 3, "fresh socket URL");
  held.resolve();
  await waitFor(async () => (await status()).pending === 0, "receipt after socket replacement");
  assert.equal((await status()).unknown, 0);
  assert.equal(
    q.database(
      (db) => db.prepare("SELECT state FROM channel_delivery WHERE message='7777777777.000003'").get()?.state
    ),
    "sent"
  );
  assert.equal(sent.length, 3);
  assert.equal(await ack(push(13, "重投")), 2);
  const summary = JSON.stringify(await status());
  assert.ok(!summary.includes(appToken) && !summary.includes(botToken));
  await q.revoke("slack");
});

async function idleSlack(t) {
  const sockets = [];
  const diagnostics = ["undici:websocket:ping", "undici:websocket:pong"].map((name) => channel(name));
  const subscribed = diagnostics.map((c) => c.hasSubscribers);
  let respond = true,
    tickets = 0;
  const fake = await platform(
    t,
    (url) => {
      if (url.pathname === "/api/auth.test") return { ok: true, team_id: "T1", bot_id: "B1", user_id: "U1" };
      assert.equal(url.pathname, "/api/apps.connections.open");
      return { ok: true, url: "wss://wss-primary.slack.com/link/?ticket=" + String(++tickets) };
    },
    { autoPong: false }
  );
  fake.sockets.on("connection", (ws) => {
    sockets.push(ws);
    ws.on("ping", (data) => {
      if (respond) ws.pong(data);
    });
    ws.send(JSON.stringify({ type: "hello", connection_info: { app_id: "A1" } }));
  });
  const q = await channelQueen(t, fake.network);
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
  await q.connect("slack", { appToken: randomUUID(), botToken: randomUUID() });
  const online = async () => (await q.status("slack")).status === "等待私聊验证";
  await waitFor(online, "hello");
  return {
    async healthyTick(serverPing = true) {
      const ws = sockets[0];
      const ping = once(ws, "ping", { signal: AbortSignal.timeout(1500) });
      t.mock.timers.tick(5000);
      await ping;
      if (serverPing) {
        const pong = once(ws, "pong", { signal: AbortSignal.timeout(1500) });
        ws.ping();
        await pong;
      } else await new Promise((resolve) => setTimeout(resolve, 10));
    },
    unrelated() {
      for (const c of diagnostics) c.publish({ websocket: {} });
    },
    silence() {
      respond = false;
    },
    async recovered() {
      await waitFor(
        async () => sockets.length === 2 && (await online()),
        "new socket after lost heartbeat",
        125
      );
      assert.equal(tickets, 2);
      assert.equal(sockets[0].readyState, 3);
      await q.revoke("slack");
      assert.deepEqual(
        diagnostics.map((c) => c.hasSubscribers),
        subscribed
      );
    }
  };
}
test("Slack replaces the live-looking socket on the first heartbeat after sleep", async (t) => {
  const f = await idleSlack(t);
  t.mock.timers.tick(16000);
  await f.recovered();
});
test("Slack rejects silent connections even while other sockets receive heartbeats", async (t) => {
  const f = await idleSlack(t);
  for (let i = 0; i < 6; i++) await f.healthyTick();
  f.silence();
  for (let i = 0; i < 6; i++) {
    f.unrelated();
    t.mock.timers.tick(5000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  await f.recovered();
});

test("Slack refreshes if peer pings stop even though outgoing probes still get pongs", async (t) => {
  const f = await idleSlack(t);
  await f.healthyTick();
  for (let i = 0; i < 6; i++) {
    f.unrelated();
    await f.healthyTick(false);
  }
  t.mock.timers.tick(5000);
  await f.recovered();
});

test("Slack rotates a healthy socket at ten minutes", async (t) => {
  const f = await idleSlack(t);
  for (let i = 0; i < 119; i++) await f.healthyTick();
  t.mock.timers.tick(5000);
  await f.recovered();
});

const timestamp = (n) => String(n) + ".000001";
async function slackRoom(t, options) {
  const appToken = randomUUID(),
    botToken = randomUUID();
  const sent = [],
    dm = [],
    lookups = [],
    acks = new Map(),
    sockets = [];
  let q;
  const server = await platform(t, (url, raw, req, res) => {
    if (url.pathname === "/api/apps.connections.open") {
      assert.ok(req.headers.authorization === "Bearer " + appToken);
      return { ok: true, url: "wss://wss-primary.slack.com/link/?ticket=" + randomUUID() };
    }
    if (url.pathname === "/upload/v1/fixture") {
      assert.equal(req.headers.authorization, undefined);
      assert.equal(raw, "私人文件内容");
      return { ok: true };
    }
    assert.ok(req.headers.authorization === "Bearer " + botToken);
    if (url.pathname === "/api/files.getUploadURLExternal") {
      assert.match(req.headers["content-type"], /^application\/x-www-form-urlencoded/);
      const ticket = new URLSearchParams(raw);
      assert.equal(ticket.get("filename"), "note.md");
      assert.equal(ticket.get("length"), String(Buffer.byteLength("私人文件内容")));
      return { ok: true, file_id: "F1", upload_url: "https://files.slack.com/upload/v1/fixture" };
    }
    if (url.pathname === "/api/files.completeUploadExternal") {
      assert.equal(JSON.parse(raw).channel_id, "D1");
      dm.push({ text: "", file: "F1" });
      return { ok: true, files: [{ id: "F1" }] };
    }
    if (url.pathname === "/api/auth.test") {
      res.setHeader("x-oauth-scopes", "chat:write,files:write");
      return { ok: true, team_id: "T1", bot_id: "B1", user_id: "U1" };
    }
    if (url.pathname === "/api/conversations.info" || url.pathname === "/api/users.info") {
      assert.equal(req.method, "GET");
      const field = url.pathname === "/api/conversations.info" ? "channel" : "user";
      const id = url.searchParams.get(field);
      assert.deepEqual([...url.searchParams.keys()], [field]);
      lookups.push([field, id]);
      if (options?.info) return options.info(field, id);
      return field === "channel"
        ? { ok: true, channel: { id, name: "开发频道" } }
        : { ok: true, user: { id, real_name: "小明", name: "alias" } };
    }
    assert.equal(url.pathname, "/api/chat.postMessage");
    const body = JSON.parse(raw);
    assert.equal(body.mrkdwn, false);
    assert.equal(body.parse, "none");
    assert.equal(body.unfurl_links, false);
    assert.equal(body.unfurl_media, false);
    const ts = timestamp(5000 + sent.length + dm.length);
    if (body.channel === "D1") {
      assert.equal(body.thread_ts, undefined);
      dm.push({ ...body, ts });
    } else {
      assert.match(body.channel, /^[CG]/);
      if (body.thread_ts) assert.equal(body.reply_broadcast, false);
      sent.push({ ...body, ts });
    }
    return { ok: true, channel: body.channel, ts };
  });
  server.sockets.on("connection", (ws) => {
    sockets.push(ws);
    ws.on("message", (raw) => {
      const { envelope_id } = JSON.parse(raw);
      acks.set(envelope_id, {
        rooms: q.rooms(),
        turns: q.rows("SELECT message FROM channel_group_turn ORDER BY sequence").map((x) => x.message)
      });
    });
    ws.send(JSON.stringify({ type: "hello", connection_info: { app_id: "A1" } }));
  });
  q = await groupQueen(t, server.network, options);
  const { code } = await q.connect("slack", { appToken, botToken });
  await waitFor(async () => (await q.status("slack")).status === "等待私聊验证", "hello");
  const emit = (event, extra = {}) => {
    const envelope_id = randomUUID();
    sockets.at(-1).send(
      JSON.stringify({
        type: "events_api",
        envelope_id,
        payload: {
          type: "event_callback",
          team_id: "T1",
          api_app_id: "A1",
          event_id: randomUUID(),
          authorizations: [{ user_id: "U1", team_id: "T1", is_bot: true }],
          event: { event_ts: timestamp(Date.now()), ...event },
          ...extra
        }
      })
    );
    return envelope_id;
  };
  const ack = (id) => waitFor(() => acks.get(id), "committed ACK");
  const group = (n, text, extra = {}, wrapper = {}) =>
    emit(
      {
        type: "app_mention",
        channel: "C1",
        ts: timestamp(n),
        text: "<@U1> " + text,
        user: "U2",
        ...extra
      },
      wrapper
    );
  const direct = (n, text, thread_ts, extra = {}) =>
    emit({
      type: "message",
      channel: "D1",
      channel_type: "im",
      ts: timestamp(n),
      text,
      user: "U2",
      thread_ts,
      ...extra
    });
  const enable = async (channel = "C1", n = 10) => {
    const next = sent.length;
    const state = await ack(group(n, "启用", { channel }));
    assert.ok(state.rooms.includes(channel));
    const response = await waitFor(() => sent[next], "activation reply");
    assert.equal(response.channel, channel);
    assert.match(response.text, /已启用/);
  };
  await ack(group(1, "启用"));
  await ack(direct(2, code));
  await waitFor(() => dm.length, "bound");
  return { ...q, dm, sent, lookups, acks, sockets, emit, ack, group, direct, enable };
}

test("Slack verifies the workspace, bot and raw mention, then deduplicates both event orders by channel and ts", async (t) => {
  const q = await slackRoom(t);
  q.group(3, "启用", { user: "U3" });
  q.group(4, "启用", { text: "&lt;@U1&gt; 启用" });
  q.group(5, "启用", { text: "<@U12> 启用" });
  q.group(6, "启用", { attachments: [{ is_share: true }] });
  q.group(7, "启用", { channel_type: "mpim", channel: "G9" });
  q.group(8, "启用", { bot_id: "B9" });
  q.group(9, "启用", { channel: "D1" });
  q.group(11, "启用", {}, { team_id: "T2" });
  q.group(12, "启用", {}, { api_app_id: "A2" });
  q.group(13, "启用", {}, { authorizations: [{ user_id: "U9", is_bot: true }] });
  q.group(14, "启用", {}, { authorizations: [{ user_id: "U1", is_bot: true, team_id: "T2" }] });
  await q.ack(q.group(15, "启用", { subtype: "message_changed" }));
  assert.deepEqual(q.rooms(), []);
  assert.deepEqual(q.sent, []);
  await q.enable();
  const ordinary = { type: "message", channel_type: "channel" };
  q.group(16, "路过", { ...ordinary, text: "hello" });
  q.group(17, "机器人", { user: "U1" });
  q.group(18, "修改", { edited: {} });
  const state = await q.ack(q.group(20, "问题 &amp; 原文", { user: "U3" }));
  assert.deepEqual(state.turns, [timestamp(20)]);
  await q.ack(q.group(20, "重复", { ...ordinary, user: "U3" }));
  q.group(21, "问题二", ordinary);
  await q.ack(q.group(21, "重复"));
  q.group(22, "问题三", { text: "<@U1|Queen> 问题三", thread_ts: timestamp(22), parent_user_id: "U3" });
  await q.ack(q.group(22, "问题三", ordinary));
  await waitFor(() => q.sent.length === 4, "one answer per ts");
  assert.deepEqual(
    q.calls.map((x) => x.current.text),
    ["问题 & 原文", "问题二", "问题三"]
  );
  assert.equal(q.calls[0].current.from, "external");
  assert.equal(q.calls.at(-1).current.from, "owner");
  assert.ok(q.calls.every((x) => x.context.length === 0));
  assert.ok(q.sent.every((m) => m.channel === "C1"));
  assert.deepEqual(
    q.sent.map((m) => m.thread_ts),
    [10, 20, 21, 22].map(timestamp)
  );
  assert.deepEqual(q.lookups, []);
  await q.enable("G1", 30);
  await q.ack(q.group(20, "同编号不同群", { type: "message", channel_type: "group", channel: "G1" }));
  await waitFor(() => q.sent.length === 6, "other channel");
  assert.equal(q.sent.at(-1).channel, "G1");
  assert.deepEqual(q.calls.at(-1).context, []);
  assert.equal(q.rows("SELECT * FROM inbox").length, 0);
  await q.ack(q.group(29, "停用"));
  await waitFor(() => q.sent.length === 7, "deactivation");
  assert.equal(q.sent.at(-1).thread_ts, timestamp(29));
  assert.match(q.sent.at(-1).text, /已停用/);
  await q.revoke("slack");
});

test("Slack keeps the opening question and answer in their own thread and requires exact private approval", async (t) => {
  const q = await slackRoom(t);
  await q.enable();
  await q.ack(q.group(31, "频道里的其他内容"));
  await q.ack(q.group(32, "线程起点", { user: "U3" }));
  await waitFor(() => q.sent.length === 3, "roots");
  const thread = { thread_ts: timestamp(32) };
  await q.ack(q.group(33, "线程问题", thread));
  await waitFor(() => q.sent.length === 4, "thread reply");
  assert.equal(q.sent.at(-1).thread_ts, thread.thread_ts);
  assert.deepEqual(q.calls.at(-1).context, [
    { kind: "history", from: "external", author: "U3", text: "线程起点" },
    { kind: "history", from: "external", author: "Queen", text: "回答2" }
  ]);
  await q.ack(
    q.group(34, "接着问", {
      ...thread,
      type: "message",
      channel_type: "channel",
      subtype: "thread_broadcast"
    })
  );
  await waitFor(() => q.sent.length === 5, "thread continuity");
  assert.ok(q.calls.at(-1).context.some((x) => x.kind === "history" && x.text === "线程问题"));
  assert.doesNotMatch(JSON.stringify(q.calls.at(-1)), /频道里的其他内容/);
  await q.ack(q.group(35, "别的线程", { thread_ts: timestamp(999) }));
  await waitFor(() => q.sent.length === 6, "second thread");
  assert.deepEqual(q.calls.at(-1).context, []);
  await q.ack(q.group(36, "请写报告", { ...thread, user: "U3" }));
  await q.ack(q.group(36, "请写报告", { ...thread, type: "message", channel_type: "channel", user: "U3" }));
  const ask = await waitFor(() => q.dm.find((x) => x.text.includes("请写报告")), "private ask");
  assert.match(ask.text, /Slack群「开发频道 \(C1\)」.*话题 32\.000001.*\n小明 \(U3\)/);
  assert.match(ask.text, /请在这条通知的线程里单独回复「同意」/);
  assert.deepEqual(q.lookups.sort(), [
    ["channel", "C1"],
    ["user", "U3"]
  ]);
  await waitFor(() => q.sent.length === 7, "handed off");
  assert.equal(q.dm.filter((x) => x.text.includes("请写报告")).length, 1);
  await q.ack(q.direct(363, "同意"));
  await waitFor(
    () => q.dm.some((x) => x.text.includes("群请求通知的线程里单独回复「同意」")),
    "thread reminder"
  );
  q.direct(37, "同意", ask.ts, { channel: "D9" });
  q.direct(38, "同意", ask.ts, { user: "U3" });
  q.direct(39, "同意", ask.ts, { attachments: [{ is_share: true }] });
  await q.ack(q.direct(40, "同意", timestamp(123)));
  assert.deepEqual(q.assignments, []);
  await q.ack(q.direct(41, "同意", ask.ts));
  const result = await waitFor(() => q.sent.find((x) => x.text === "已整理报告。"), "public conclusion", 800);
  assert.equal(result.channel, "C1");
  assert.equal(result.thread_ts, thread.thread_ts);
  assert.equal(q.assignments.length, 1);
  await waitFor(() => q.dm.find((m) => m.file === "F1"), "Slack DM upload");
  assert.doesNotMatch(JSON.stringify(q.sent), /内部详情|note\.md|private|私人文件/);
  await q.revoke("slack");
});

test("Slack falls back to verified IDs and sends top-level work results only to the originating thread", async (t) => {
  const q = await slackRoom(t, {
    info: (field) =>
      field === "channel"
        ? { ok: true, channel: { id: "C2", name: "其他频道" } }
        : { ok: false, error: "missing_scope" }
  });
  await q.enable();
  await q.ack(q.group(70, "请写报告", { user: "U3" }));
  const ask = await waitFor(() => q.dm.find((x) => x.text.includes("请求交办")), "private request");
  assert.match(ask.text, /Slack群「C1」.*话题 70\.000001\nU3 请求交办/);
  assert.doesNotMatch(ask.text, /其他频道|missing_scope/);
  await q.ack(q.direct(71, "同意", ask.ts));
  await waitFor(() => q.sent.some((x) => x.text === "已整理报告。"), "top-level conclusion", 800);
  assert.ok(q.sent.slice(1).every((m) => m.thread_ts === timestamp(70)));
  await q.revoke("slack");
});

test("Slack project selection, refresh and invalid replies point back to the right private thread", async (t) => {
  const nodes = [];
  t.mock.method(Nodes.prototype, "list", async () => nodes);
  const q = await slackRoom(t, {
    decide: () => ({ kind: "work", target: "project" }),
    info: (field, id) =>
      field === "channel"
        ? { ok: false, error: "channel_not_found" }
        : { ok: true, user: { id, profile: { real_name: "小明\n<工程>" } } }
  });
  await q.enable();
  await q.ack(q.group(80, "查登录", { user: "U4" }));
  const ask = await waitFor(() => q.dm.find((x) => x.text.includes("请求交办")), "project request");
  assert.match(ask.text, /Slack群「C1」.*\n小明工程 \(U4\)/);
  await q.ack(q.direct(81, "同意，再改一下", ask.ts));
  await waitFor(
    () => q.dm.some((x) => x.text.includes("原通知的线程里单独回复「同意」或「不同意」")),
    "approve only"
  );
  await q.ack(q.direct(82, "同意", ask.ts));
  const refresh = await waitFor(() => q.dm.find((x) => x.text.includes("暂无在线项目")), "refresh");
  assert.match(refresh.text, /请在这条通知的线程里单独回复「刷新」/);
  nodes.push({
    id: "mac",
    online: true,
    name: "电脑",
    projects: [
      { id: "p", name: "项目甲" },
      { id: "q", name: "项目乙" }
    ]
  });
  await q.ack(q.direct(83, "刷新", refresh.ts));
  const menu = await waitFor(() => q.dm.find((x) => x.text.includes("项目乙")), "selection");
  assert.match(menu.text, /请在这条通知的线程里单独回复项目名/);
  await q.ack(q.direct(84, "无此项目", menu.ts));
  await waitFor(
    () => q.dm.some((x) => x.text.includes("原列表的线程里单独回复「电脑名 / 项目名」")),
    "selection reminder"
  );
  assert.ok(q.dm.every((m) => !m.text.includes("引用")));
  await q.revoke("slack");
});

test("Slack replays after a failed group commit and clears only the removed channels and requests", async (t) => {
  const q = await slackRoom(t);
  await q.enable();
  q.database((db) =>
    db.exec(
      "CREATE TRIGGER block_group BEFORE INSERT ON channel_group_turn BEGIN SELECT RAISE(ABORT,'write failed'); END"
    )
  );
  const lost = q.group(42, "重新投递");
  await waitFor(() => q.sockets.length === 2, "reconnect after commit failure");
  assert.equal(q.acks.has(lost), false);
  assert.deepEqual(q.calls, []);
  q.database((db) => db.exec("DROP TRIGGER block_group"));
  assert.deepEqual((await q.ack(q.group(42, "重新投递"))).turns, [timestamp(42)]);
  await waitFor(() => q.sent.length === 2, "answer");
  await q.stop();
  await q.start();
  await waitFor(async () => (await q.status("slack")).status === "已连接", "resumed");
  await q.ack(q.group(42, "恢复后重复", { type: "message", channel_type: "channel" }));
  assert.equal(q.calls.length, 1);
  await q.enable("G1", 51);
  await q.enable("C2", 52);
  await q.ack(q.group(53, "请写报告", { user: "U3" }));
  const ask = await waitFor(() => q.dm.find((x) => x.text.includes("请写报告")), "request");
  const left = (user) =>
    q.emit({ type: "member_left_channel", channel: "C1", user, channel_type: "C", team: "T1" });
  assert.equal((await q.ack(left("U3"))).rooms.length, 3);
  assert.deepEqual((await q.ack(left("U1"))).rooms, ["C2", "G1"]);
  await q.ack(q.direct(54, "同意", ask.ts));
  await q.ack(q.emit({ type: "group_deleted", channel: "G1" }));
  assert.deepEqual(q.rooms(), ["C2"]);
  await q.ack(q.emit({ type: "channel_deleted", channel: "C2", user: "U3" }));
  assert.deepEqual(q.rooms(), []);
  assert.deepEqual(q.rows("SELECT * FROM channel_group_context"), []);
  assert.deepEqual(q.assignments, []);
  await q.revoke("slack");
});

test("Slack user-specific leave events are scoped to the bot, and a repeated removal cannot disable a fresh activation", async (t) => {
  const q = await slackRoom(t);
  await q.enable();
  await q.enable("G1", 60);
  const left = { type: "channel_left", channel: "C1" };
  await q.ack(q.emit({ ...left, user: "U3" }));
  await q.ack(q.emit(left, { api_app_id: "A2" }));
  assert.deepEqual(q.rooms(), ["C1", "G1"]);
  const event = { event_id: "removed-once" };
  await q.ack(q.emit(left, event));
  assert.deepEqual(q.rooms(), ["G1"]);
  await q.enable("C1", 61);
  await q.ack(q.emit(left, event));
  await q.ack(q.emit({ type: "group_left", channel: "G1" }));
  assert.deepEqual(q.rooms(), ["C1"]);
  await q.revoke("slack");
});
