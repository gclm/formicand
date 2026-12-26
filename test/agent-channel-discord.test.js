import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { platform, channelQueen, gatewayServer } from "./fixtures/queen-channels.mjs";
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
  assert.equal(g.logins[0].d.intents, 1 << 12);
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
