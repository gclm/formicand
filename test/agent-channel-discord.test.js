import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { discord } from "../dist/agent/channels/discord.js";
import { platform, channelQueen, gatewayServer } from "./fixtures/queen-channels.mjs";
import { groupQueen } from "./fixtures/queen-groups.mjs";
import { waitFor } from "./fixtures/queen.mjs";

test("Discord verifies one-to-one DMs, suppresses mentions and resumes after durable dispatch", async (t) => {
  const token = randomUUID(),
    bot = "1000000000000000001",
    owner = "1000000000000000002",
    chat = "1000000000000000003";
  const sent = [],
    urls = [];
  const fake = await platform(t, (url, raw, req) => {
    assert.ok(req.headers.authorization === "Bot " + token);
    if (url.pathname === "/api/v10/gateway/bot") return { url: "wss://gateway.discord.gg" };
    if (url.pathname === "/api/v10/channels/444") return { id: "444", type: 3, recipients: [{ id: owner }] };
    if (url.pathname === "/api/v10/channels/" + chat)
      return { id: chat, type: 1, recipients: [{ id: owner }] };
    assert.equal(url.pathname, "/api/v10/channels/" + chat + "/messages");
    const data = JSON.parse(raw);
    assert.deepEqual(data.allowed_mentions, { parse: [] });
    assert.equal(data.flags, 4);
    sent.push(data);
    return { id: String(500 + sent.length) };
  });
  const g = gatewayServer(fake, {
    user: { id: bot, bot: true },
    resume_gateway_url: "wss://gateway-us-east1-b.discord.gg/"
  });
  const q = await channelQueen(t, {
    ...fake.network,
    socket(url) {
      urls.push(new URL(url));
      return fake.network.socket(url);
    }
  });
  const { code } = await q.connect("discord", { token });
  const status = () => q.status("discord");
  await waitFor(async () => (await status()).status === "等待私聊验证", "gateway");
  assert.ok(g.logins[0].d.token === token);
  assert.equal(g.logins[0].d.intents, (1 << 0) | (1 << 9) | (1 << 12));
  assert.equal(urls[0].searchParams.get("v"), "10");
  const push = (id, content, extra = {}) =>
    g.event("MESSAGE_CREATE", { id, type: 0, content, author: { id: owner }, channel_id: chat, ...extra });
  push("1", code, { guild_id: "123" });
  push("2", code, { channel_id: "444" });
  push("3", code, { author: { id: owner, bot: true } });
  push("4", code, { webhook_id: "123" });
  push("5", code, { message_snapshots: [{}] });
  push("6", code, { message_reference: { type: 1, message_id: "101" } });
  await g.through(push("7", code, { author: { id: "1234" } }));
  assert.equal((await status()).conversation, undefined);
  push("8", code);
  const work = randomUUID();
  await waitFor(
    () =>
      q.database(
        (db) => db.prepare("UPDATE channel_delivery SET work=? WHERE message='501'").run(work).changes
      ),
    "receipt"
  );
  const quote = { type: 19, message_reference: { channel_id: chat, message_id: "501" } };
  push("9", "工作", quote);
  push("9", "重投", quote);
  push("10", "转发", { message_snapshots: [{}] });
  push("11", "伪造的主人", { author: { id: "777" } });
  push("12", "群聊", { channel_id: "444" });
  push("13", "同编号其他私信", { type: 19, message_reference: { channel_id: "444", message_id: "501" } });
  const last = push("14", "", { attachments: [{}] });
  await g.through(last);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].content, "目前只能处理文字");
  const rows = () =>
    q
      .database((db) => db.prepare("SELECT message FROM inbox ORDER BY sequence").all())
      .map((row) => JSON.parse(row.message));
  assert.deepEqual(
    rows().map((m) => m.source.replyToWork),
    [work, undefined]
  );
  await q.stop();
  await q.start();
  await waitFor(() => g.logins.length === 2, "resume");
  assert.equal(urls[1].hostname, "gateway-us-east1-b.discord.gg");
  assert.equal(g.logins[1].op, 6);
  assert.equal(g.logins[1].d.seq, last);
  push("9", "重投", quote);
  await g.through(push("15", "恢复", quote));
  assert.deepEqual(
    rows().map((m) => m.source.replyToWork),
    [work, undefined, work]
  );
  assert.ok(!JSON.stringify(await status()).includes(token));
  await q.revoke("discord");
});

const bot = "123",
  owner = "456",
  guest = "789",
  dmChat = "100";
const ready = { user: { id: bot, bot: true }, resume_gateway_url: "wss://gateway-us-east1-b.discord.gg/" };
const channels = [
  { id: "10", type: 0, guild_id: "1", parent_id: "90", name: "general" },
  { id: "11", type: 0, guild_id: "1", parent_id: "90", name: "second" },
  { id: "12", type: 5, guild_id: "2", parent_id: "91", name: "announcements" },
  { id: "13", type: 15, guild_id: "1", name: "forum" },
  { id: "21", type: 11, guild_id: "1", parent_id: "10", name: "thread" },
  { id: "22", type: 12, guild_id: "1", parent_id: "10", name: "private" },
  { id: "23", type: 11, guild_id: "1", parent_id: "13", name: "post1" },
  { id: "24", type: 11, guild_id: "1", parent_id: "13", name: "post2" },
  { id: "25", type: 10, guild_id: "2", parent_id: "12", name: "news" }
];
async function discordRoom(t, options) {
  const token = randomUUID(),
    sent = [],
    dm = [],
    lookups = [];
  const fake = await platform(t, async (url, raw, req, res) => {
    assert.ok(req.headers.authorization === "Bot " + token);
    if (url.pathname === "/api/v10/gateway/bot") return { url: "wss://gateway.discord.gg" };
    const chat = /^\/api\/v10\/channels\/(\d+)(?:\/messages)?$/.exec(url.pathname)?.[1];
    assert.ok(chat);
    if (req.method === "GET") {
      if (chat === dmChat) return { id: chat, type: 1, recipients: [{ id: owner }] };
      lookups.push(chat);
      const c = channels.find((item) => item.id === chat);
      if (!c) {
        res.statusCode = 403;
        return { code: 50001 };
      }
      return c;
    }
    const id = String(4000 + sent.length + dm.length);
    if (Buffer.isBuffer(raw)) {
      assert.equal(chat, dmChat);
      const form = await new Response(raw, {
        headers: { "content-type": req.headers["content-type"] }
      }).formData();
      const payload = JSON.parse(form.get("payload_json"));
      assert.deepEqual(payload.allowed_mentions, { parse: [] });
      assert.equal(await form.get("files[0]").text(), "私人文件内容");
      dm.push({ ...payload, id });
      return { id, channel_id: chat };
    }
    const body = JSON.parse(raw);
    assert.equal(body.flags, 4);
    if (chat === dmChat) {
      assert.deepEqual(body.allowed_mentions, { parse: [] });
      dm.push({ ...body, id });
    } else {
      assert.ok(channels.some((c) => c.id === chat && c.type !== 15));
      assert.equal(body.message_reference.channel_id, chat);
      assert.equal(body.message_reference.fail_if_not_exists, true);
      assert.deepEqual(body.allowed_mentions, { parse: [], replied_user: false });
      sent.push({ ...body, id, chat });
    }
    return { id, channel_id: chat };
  });
  const g = gatewayServer(fake, ready),
    q = await groupQueen(t, fake.network, options);
  const { code } = await q.connect("discord", { token });
  await waitFor(async () => (await q.status("discord")).status === "等待私聊验证", "gateway");
  const group = (id, text, channel = "10", author = owner, extra = {}) =>
    g.event("MESSAGE_CREATE", {
      id,
      channel_id: channel,
      guild_id: channels.find((c) => c.id === channel)?.guild_id ?? "1",
      type: 0,
      author: { id: author, username: "user" + author },
      mentions: [{ id: bot }],
      content: "<@" + bot + "> " + text,
      ...extra
    });
  const direct = (id, content, reply, extra = {}) =>
    g.event("MESSAGE_CREATE", {
      id,
      channel_id: dmChat,
      type: reply ? 19 : 0,
      author: { id: owner },
      content,
      ...(reply ? { message_reference: { message_id: reply, channel_id: dmChat, type: 0 } } : {}),
      ...extra
    });
  const reply = (message) =>
    waitFor(() => sent.find((x) => x.message_reference.message_id === message), "response " + message);
  const enable = async (channel = "10", id = "101") => {
    group(id, "启用", channel);
    assert.match((await reply(id)).content, /已启用/);
  };
  group("70", "启用");
  direct("80", code);
  await waitFor(() => dm.length, "binding");
  return { ...q, g, group, direct, reply, enable, lookups, sent, dm };
}

test("Discord requires a real bot mention, ordinary replies stay in their channel even with a category and a linked thread", async (t) => {
  const q = await discordRoom(t);
  q.group("71", "启用", "10", guest);
  q.group("72", "启用", "10", owner, { mentions: [{ id: "222" }] });
  q.group("73", "启用", "10", owner, { content: "@everyone 启用" });
  q.group("74", "启用", "10", owner, { author: { id: owner, bot: true } });
  q.group("75", "启用", "10", owner, { webhook_id: "1" });
  q.group("76", "启用", "10", owner, {
    message_reference: { type: 1, message_id: "123" },
    message_snapshots: [{}]
  });
  q.group("77", "启用", "10", owner, { guild_id: "2" });
  q.group("78", "启用", "99");
  q.group("79", "启用", "10", owner, { content: "<@!123> 启用" });
  assert.match((await q.reply("79")).content, /已启用/);
  assert.equal(q.sent.length, 1);
  assert.deepEqual(q.rooms(), ["1/10"]);
  q.group("90", "第一问", "10", guest, { thread: channels[4] });
  const first = await q.reply("90");
  assert.equal(first.chat, "10");
  assert.equal(q.calls[0].current.from, "external");
  const ref = {
    type: 19,
    message_reference: { type: 0, message_id: first.id, channel_id: "10", guild_id: "1" }
  };
  q.group("91", "", "10", owner, { ...ref, content: "只勾选了回复提醒" });
  q.group("92", "其他频道", "11", guest);
  q.group("93", "机器人自己", "10", bot);
  q.group("94", "接着问", "10", owner, ref);
  q.group("94", "重复", "10", owner, ref);
  assert.equal((await q.reply("94")).chat, "10");
  assert.equal(q.calls.length, 2);
  assert.ok(q.calls.at(-1).context.some((x) => x.kind === "history" && x.text === "第一问"));
  assert.ok(q.calls.at(-1).context.some((x) => x.kind === "quote" && x.text === "回答1"));
  assert.deepEqual(
    q.rows("SELECT DISTINCT topic FROM channel_group_turn").map((x) => x.topic),
    [""]
  );
  q.group("95", "带引用", "10", owner, {
    type: 19,
    message_reference: { message_id: "209", channel_id: "10" },
    referenced_message: { id: "209", channel_id: "10", author: { id: guest }, content: "外部资料" }
  });
  await q.reply("95");
  assert.ok(
    q.calls.at(-1).context.some((x) => x.kind === "quote" && x.from === "external" && x.text === "外部资料")
  );
  q.group("96", "换个话题", "21", owner, {
    ...ref,
    referenced_message: { id: first.id, channel_id: "10", author: { id: bot }, content: "错线程" }
  });
  assert.equal((await q.reply("96")).chat, "21");
  assert.deepEqual(q.calls.at(-1).context, []);
  q.group("97", "私有话题", "22", guest);
  assert.equal((await q.reply("97")).chat, "22");
  assert.deepEqual(q.calls.at(-1).context, []);
  q.g.event("THREAD_MEMBERS_UPDATE", { id: "22", guild_id: "1", removed_member_ids: [bot] });
  await waitFor(() => !q.rows("SELECT 1 FROM channel_group_turn WHERE topic='22'").length, "left thread");
  assert.equal(q.rows("SELECT 1 FROM channel_group_turn WHERE topic='21'").length, 1);
  await q.revoke("discord");
});

test("Discord forum posts share activation, never share histories or accept a deleted post's private approval", async (t) => {
  const q = await discordRoom(t);
  await q.enable("23");
  assert.deepEqual(q.rooms(), ["1/13"]);
  q.group("102", "请写报告，来自帖子一", "23", guest);
  const ask = await waitFor(() => q.dm.find((x) => x.content.includes("来自帖子一")), "private approval");
  assert.match(ask.content, /Discord群.*话题 23/);
  assert.match((await q.reply("102")).content, /已转告/);
  q.group("103", "帖子二", "24", guest);
  assert.equal((await q.reply("103")).chat, "24");
  assert.deepEqual(q.calls.at(-1).context, []);
  q.g.event("THREAD_DELETE", channels[6]);
  await q.g.through(q.direct("104", "同意", ask.id));
  assert.equal(q.rows("SELECT 1 FROM channel_group_turn WHERE topic='23'").length, 0);
  assert.equal(q.rows("SELECT 1 FROM channel_group_context WHERE message='102'").length, 0);
  assert.deepEqual(q.assignments, []);
  q.group("105", "请写报告，来自帖子二", "24", guest);
  const current = await waitFor(() => q.dm.find((x) => x.content.includes("来自帖子二")), "second approval");
  await q.reply("105");
  q.direct("106", "同意", current.id, { message_snapshots: [{}] });
  q.direct("107", "同意", current.id, { author: { id: guest } });
  q.direct("108", "同意", current.id);
  const end = await waitFor(() => q.sent.find((x) => x.content === "已整理报告。"), "original thread", 800);
  assert.equal(end.chat, "24");
  assert.equal(end.message_reference.message_id, "105");
  await waitFor(() => q.dm.some((m) => m.attachments?.[0].filename === "note.md"), "Discord DM upload");
  assert.equal(q.assignments.length, 1);
  assert.doesNotMatch(JSON.stringify(q.sent), /内部详情|private|note\.md/);
  await q.revoke("discord");
});

test("Discord channel and guild lifecycle survives resume, ignores outages and erases only the affected rooms", async (t) => {
  const q = await discordRoom(t);
  await q.enable();
  await q.enable("11", "102");
  await q.enable("12", "103");
  q.group("104", "公告回复", "25");
  assert.equal((await q.reply("104")).chat, "25");
  await q.stop();
  await q.start();
  await waitFor(() => q.g.logins.length === 2, "resume");
  assert.equal(q.g.logins[1].op, 6);
  q.g.event("GUILD_DELETE", { id: "1", unavailable: true });
  await q.g.through(q.g.event("CHANNEL_DELETE", channels[1]));
  assert.deepEqual(q.rooms(), ["1/10", "2/12"]);
  q.g.event("GUILD_DELETE", { id: "1" });
  q.group("105", "不再接入", "10", guest);
  q.group("106", "仍可用", "25", guest);
  assert.equal((await q.reply("106")).chat, "25");
  assert.deepEqual(q.rooms(), ["2/12"]);
  assert.ok(q.calls.at(-1).context.some((x) => x.text === "公告回复"));
  assert.ok(!q.sent.some((x) => x.message_reference.message_id === "105"));
  await q.revoke("discord");
});

test("Discord identifies again instead of resuming a DM-only gateway after upgrade", async (t) => {
  const fake = await platform(t, () => ({ url: "wss://gateway.discord.gg" }));
  const g = gatewayServer(fake, ready);
  const stop = new AbortController();
  const keys = {
    session: "old",
    sequence: "3",
    bot,
    token: randomUUID(),
    resumeUrl: "wss://gateway.discord.gg"
  };
  const running = discord.run({
    keys,
    signal: stop.signal,
    network: fake.network,
    ready() {},
    async save(fields) {
      Object.assign(keys, fields);
      stop.abort();
    }
  });
  await running;
  assert.equal(g.logins[0].op, 2);
  assert.equal(g.logins[0].d.intents, (1 << 0) | (1 << 9) | (1 << 12));
  assert.equal(Number(keys.intents), g.logins[0].d.intents);
});

test("Discord cancels an in-flight deleted thread without dropping the next channel question", async (t) => {
  const hold = Promise.withResolvers();
  const q = await discordRoom(t, {
    decide: async (input) => {
      if (input.current.text === "已删除的话题") await hold.promise;
      return { kind: "answer", text: "答：" + input.current.text };
    }
  });
  await q.enable();
  q.g.event("THREAD_CREATE", channels[4]);
  q.group("110", "已删除的话题", "21");
  try {
    await waitFor(() => q.calls.length === 1, "in-flight");
    q.group("111", "同一频道的下一问");
    await q.g.through(q.g.event("THREAD_DELETE", channels[4]));
  } finally {
    hold.resolve();
  }
  assert.equal((await q.reply("111")).content, "答：同一频道的下一问");
  assert.deepEqual(
    q.sent.map((x) => x.chat),
    ["10", "10"]
  );
  assert.deepEqual(
    q.rows("SELECT topic FROM channel_group_turn").map((x) => x.topic),
    [""]
  );
  assert.deepEqual(q.calls.at(-1).context, []);
  assert.ok(!q.lookups.includes("21"));
  await q.revoke("discord");
});
