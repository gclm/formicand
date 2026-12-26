import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { platform, channelQueen } from "./fixtures/queen-channels.mjs";
import { waitFor } from "./fixtures/queen.mjs";

test("Telegram confirms durable private updates, restores offset and routes only exact message replies", async (t) => {
  const token = "123:" + randomUUID();
  const sent = [],
    polls = [];
  const owner = 4123456789000;
  let q, waiting;
  const rows = () =>
    q
      .database((db) => db.prepare("SELECT message FROM inbox ORDER BY sequence").all())
      .map((row) => JSON.parse(row.message));
  const fake = await platform(t, async (url, raw, req, res) => {
    assert.ok(url.pathname.startsWith("/bot" + token + "/"));
    const method = url.pathname.split("/").at(-1);
    if (method === "getMe") return { ok: true, result: { is_bot: true, id: 123 } };
    const body = JSON.parse(raw);
    assert.equal(req.method, "POST");
    if (method === "sendMessage") {
      assert.equal(body.chat_id, owner);
      assert.equal(body.link_preview_options.is_disabled, true);
      sent.push(body.text);
      if (sent.length === 1) {
        res.statusCode = 429;
        return { ok: false, error_code: 429, parameters: { retry_after: 2 } };
      }
      return { ok: true, result: { message_id: 200 + sent.length } };
    }
    assert.equal(method, "getUpdates");
    assert.deepEqual(body.allowed_updates, ["message"]);
    assert.ok(body.timeout > 0);
    polls.push({ offset: body.offset, durable: rows().length });
    return new Promise((resolve) => {
      const finish = (result) => resolve({ ok: true, result });
      waiting = finish;
      res.on("close", () => {
        if (waiting === finish) waiting = undefined;
        resolve(undefined);
      });
    });
  });
  q = await channelQueen(t, fake.network);
  const { code } = await q.connect("telegram", { token });
  const emit = async (...messages) => {
    const resolve = await waitFor(() => waiting, "pending poll");
    waiting = undefined;
    resolve(messages.map((message, i) => ({ update_id: polls.at(-1).offset + i, message })));
  };
  const msg = (message_id, text, more = {}) => ({
    message_id,
    text,
    chat: { type: "private", id: owner },
    from: { id: owner, is_bot: false },
    ...more
  });
  await emit(
    msg(1, code, { forward_origin: { type: "user" } }),
    msg(2, code, { chat: { type: "group", id: owner } }),
    msg(3, code, { from: { id: owner, is_bot: true } }),
    msg(4, code, { via_bot: {} }),
    msg(5, code, { from: { id: 19, is_bot: false } })
  );
  await waitFor(() => polls.length === 2, "ignored");
  assert.equal((await q.status("telegram")).conversation, undefined);
  await emit(msg(6, code));
  const due = await waitFor(
    () => q.database((db) => db.prepare("SELECT due FROM channel_retry").get()?.due),
    "flood control"
  );
  assert.ok(due - Date.now() > 1000);
  const work = randomUUID();
  await waitFor(
    () =>
      q.database(
        (db) => db.prepare("UPDATE channel_delivery SET work=? WHERE message='202'").run(work).changes
      ),
    "sent receipt"
  );
  const reply = msg(7, "进度", { reply_to_message: { message_id: 202 } });
  const media = msg(8, undefined, { photo: [{}] });
  await emit(
    reply,
    reply,
    media,
    media,
    msg(9, "别人的消息", { chat: { type: "private", id: 98 }, from: { id: 98, is_bot: false } })
  );
  await waitFor(() => polls.length === 4 && sent.length === 3, "durable confirmation");
  assert.deepEqual(polls.at(-1), { offset: 11, durable: 1 });
  assert.equal(sent[2], "目前只能处理文字");
  assert.equal(rows()[0].source.replyToWork, work);
  q.database((db) =>
    db.exec("CREATE TRIGGER refuse BEFORE INSERT ON inbox BEGIN SELECT RAISE(ABORT,'disk'); END")
  );
  const unknown = msg(10, "普通消息", { reply_to_message: { message_id: 999 } });
  await emit(unknown);
  await waitFor(() => polls.length === 5, "poll failed update again");
  assert.deepEqual(polls.at(-1), { offset: 11, durable: 1 });
  q.database((db) => db.exec("DROP TRIGGER refuse"));
  await emit(unknown);
  await waitFor(() => polls.length === 6, "retry committed");
  assert.equal(rows()[1].source.replyToWork, undefined);
  await q.stop();
  await q.start();
  await waitFor(() => polls.length === 7, "resumed poll");
  assert.deepEqual(polls.at(-1), { offset: 12, durable: 2 });
  await emit(reply);
  await waitFor(() => polls.length === 8, "duplicate");
  assert.equal(rows().length, 2);
  assert.ok(!JSON.stringify(await q.status("telegram")).includes(token));
  await q.revoke("telegram");
});
