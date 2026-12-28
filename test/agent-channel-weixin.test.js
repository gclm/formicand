import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { channelQueen, platform } from "./fixtures/queen-channels.mjs";
import { waitFor } from "./fixtures/queen.mjs";

test("Weixin self-scan, PIN, owner-only text and uint64 receipts survive a restart without exposing context", async (t) => {
  const token = randomUUID(),
    context = randomUUID(),
    cursor = randomUUID();
  const sendId = "18446744073709550123";
  const sent = [],
    batches = [],
    seen = [];
  const peer = "owner@im.wechat",
    bot = "bot@im.bot";
  let checks = 0,
    qr = 0,
    receivedAtAck;
  const { network } = await platform(t, (url, raw, req, res) => {
    const body = raw ? JSON.parse(raw) : {};
    assert.equal(req.headers["ilink-app-id"], "bot");
    if (url.pathname.endsWith("/get_bot_qrcode")) {
      qr++;
      assert.equal(url.searchParams.get("bot_type"), "3");
      assert.deepEqual(body, { local_token_list: [] });
      return { qrcode: "sample", qrcode_img_content: "https://example.invalid/local-only" };
    }
    if (url.pathname.endsWith("/get_qrcode_status")) {
      checks++;
      assert.ok(!req.headers.authorization);
      if (checks === 1) return { status: "scaned_but_redirect", redirect_host: "test.weixin.qq.com" };
      if (!url.searchParams.get("verify_code")) return { status: "confirmed_but_need_verifycode" };
      assert.ok(url.searchParams.get("verify_code") === "0123");
      return {
        status: "confirmed",
        bot_token: token,
        ilink_bot_id: bot,
        ilink_user_id: peer,
        baseurl: "https://ilinkai.weixin.qq.com"
      };
    }
    assert.ok(req.headers.authorization === "Bearer " + token);
    if (url.pathname.endsWith("/getupdates")) {
      if (body.get_updates_buf === cursor)
        receivedAtAck = queen.database(
          (db) => db.prepare("SELECT count(*) AS n FROM channel_received").get().n
        );
      seen.push(body.get_updates_buf);
      const batch = batches.shift();
      if (!batch) return { ret: 0, msgs: [] };
      res.end(JSON.stringify(batch).replace(/"(18446744073709550\d{3})"/g, "$1"));
      return;
    }
    assert.equal(url.pathname, "/ilink/bot/sendmessage");
    assert.ok(body.msg.context_token === context);
    assert.equal(body.msg.to_user_id, peer);
    sent.push(body.msg.item_list[0].text_item.text);
    res.end('{"ret":0,"message_id":' + sendId + "}");
  });
  const queen = await channelQueen(t, network);
  const status = () => queen.status("weixin");
  const { session } = await queen.connect("weixin", {});
  await waitFor(async () => (await status()).qr?.svg, "scan");
  await waitFor(async () => (await status()).pin, "verify");
  await assert.rejects(queen.connect("weixin", { pin: "0123", session: "stale" }));
  await queen.connect("weixin", { pin: "0123", session });
  const code = await waitFor(async () => (await status()).code, "challenge");
  const msg = (text, id, extra = {}) => ({
    message_id: id,
    from_user_id: peer,
    to_user_id: bot,
    message_type: 1,
    message_state: 2,
    context_token: context,
    item_list: [{ type: 1, text_item: { text } }],
    ...extra
  });
  batches.push({
    ret: 0,
    get_updates_buf: "ok",
    msgs: [
      msg(code, "1", { from_user_id: "other" }),
      msg(code, "2", { group_id: "g" }),
      msg(code, "3", { forwarded: true })
    ]
  });
  await waitFor(() => seen.includes("ok"), "ignored");
  assert.equal((await status()).conversation, undefined);
  batches.push({ ret: 0, get_updates_buf: "bound", msgs: [msg(code, "4")] });
  await waitFor(() => sent.length === 1, "private confirmation");
  const address = (await status()).conversation;
  const topic = async () =>
    (await queen.request("/conversations")).conversations.find((c) => c.id === address);
  assert.equal((await topic()).channel, "weixin");
  await queen.request("/conversations/" + address, "PUT", { title: "安排", archived: true });
  assert.equal((await topic()).channel, "weixin");
  await waitFor(
    () =>
      queen.database((db) => db.prepare("SELECT message FROM channel_delivery").get()?.message === sendId),
    "uint64 server receipt"
  );
  const work = randomUUID();
  queen.database((db) => db.prepare("UPDATE channel_delivery SET work=? WHERE message=?").run(work, sendId));
  const quote = msg("补充", "18446744073709550124");
  quote.item_list[0].ref_msg = { svr_id: sendId, title: "不可信的标题" };
  batches.push({
    ret: 0,
    get_updates_buf: cursor,
    msgs: [quote, quote, msg("再补充", "18446744073709550125"), msg("冒名", "6", { from_user_id: "other" })]
  });
  await waitFor(() => receivedAtAck !== undefined, "next poll");
  assert.equal(receivedAtAck, 2);
  const rows = queen
    .database((db) => db.prepare("SELECT message FROM inbox ORDER BY sequence").all())
    .map((row) => JSON.parse(row.message));
  assert.equal(rows[0].source.replyToWork, work);
  assert.equal(rows[0].text, "补充");
  assert.equal(rows[1].source.replyToWork, undefined);
  await queen.stop();
  seen.length = 0;
  await queen.start();
  await waitFor(() => seen.length, "cursor restored");
  assert.ok(seen[0] === cursor);
  assert.equal(qr, 1);
  assert.equal((await status()).conversation, address);
  assert.equal((await topic()).channel, "weixin");
  const db = await readFile(join(queen.home, "inbox.sqlite"));
  for (const secret of [token, cursor, context])
    assert.ok(!db.includes(secret) && !JSON.stringify(await status()).includes(secret));
  const media = msg("", "20", { item_list: [{ type: 2 }] });
  batches.push({
    ret: 0,
    msgs: [media, media, msg("", "21", { item_list: [{ type: 3 }], group_id: "private-group" })]
  });
  await waitFor(() => sent.includes("目前只能处理文字"), "media hint");
  assert.equal(sent.length, 2);
  assert.equal(
    queen.database((db) => db.prepare("SELECT count(*) AS n FROM inbox").get().n),
    2
  );
  batches.push({ ret: -14 });
  await waitFor(async () => (await status()).status === "微信登录已失效，请撤销后重新扫码", "expired");
  const count = seen.length;
  await new Promise((resolve) => setTimeout(resolve, 1250));
  assert.equal(seen.length, count);
  await queen.revoke("weixin");
  assert.equal((await topic()).channel, undefined);
  await queen.stop();
  await queen.start();
  const history = await topic();
  assert.equal(history.channel, undefined);
  assert.equal(history.title, "安排");
  assert.equal(history.archived, true);
});
