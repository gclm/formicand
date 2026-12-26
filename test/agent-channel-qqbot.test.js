import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { platform, channelQueen, gatewayServer } from "./fixtures/queen-channels.mjs";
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
