import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { platform, channelQueen } from "./fixtures/queen-channels.mjs";
import { waitFor } from "./fixtures/queen.mjs";

test("Slack Socket Mode commits before ACK, checks app and workspace, and correlates exact threads", async (t) => {
  const appToken = "xapp-" + randomUUID(),
    botToken = "xoxb-" + randomUUID();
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
    return { ok: true, ts: "7777777777.00000" + sent.length, channel: "D1" };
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
  socket.send(JSON.stringify({ type: "disconnect", reason: "refresh_requested" }));
  await waitFor(() => connections === 3, "fresh socket URL");
  assert.equal(await ack(push(13, "重投")), 2);
  const summary = JSON.stringify(await status());
  assert.ok(!summary.includes(appToken) && !summary.includes(botToken));
  await q.revoke("slack");
});
