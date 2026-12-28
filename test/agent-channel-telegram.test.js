import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { platform, channelQueen } from "./fixtures/queen-channels.mjs";
import { groupQueen } from "./fixtures/queen-groups.mjs";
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
    assert.deepEqual(body.allowed_updates, ["message", "my_chat_member", "callback_query"]);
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

const owner = 1234567891011;
const bot = { id: 123, is_bot: true, username: "QueenBot" };
const privateChat = { type: "private", id: owner };
const basic = { type: "group", id: -42, title: "测试小组" };
const upgraded = { type: "supergroup", id: -1000000000001, title: "升级小组" };
const from = { id: owner, is_bot: false, first_name: "本人" };
const guest = { id: 4321, is_bot: false, first_name: "A" };
const userMessage = (message_id, content, extra = {}) => ({
  message_id,
  chat: basic,
  from,
  text: "@QueenBot " + content,
  entities: [{ type: "mention", offset: 0, length: 9 }],
  ...extra
});
const privateMessage = (message_id, text, reply) => ({
  message_id,
  chat: privateChat,
  from,
  text,
  ...(reply ? { reply_to_message: { chat: privateChat, from: bot, message_id: reply } } : {})
});
const bare = (message_id, text, extra = {}) => ({ message_id, chat: basic, from, text, ...extra });

async function telegramRoom(t, options = {}) {
  const token = "123:" + randomUUID();
  const polls = [],
    sent = [],
    dm = [];
  let pending,
    seq = 0,
    q;
  const fake = await platform(t, async (url, raw, req, res) => {
    const method = url.pathname.split("/").at(-1);
    if (method === "getMe")
      return { ok: true, result: { ...bot, can_join_groups: true, can_read_all_group_messages: false } };
    if (method === "sendDocument") {
      const form = await new Response(raw, {
        headers: { "content-type": req.headers["content-type"] }
      }).formData();
      assert.equal(form.get("chat_id"), String(owner));
      assert.equal(await form.get("document").text(), "私人文件内容");
      const id = 2000 + sent.length + dm.length;
      dm.push({ id, text: form.get("caption"), file: form.get("document").name });
      return { ok: true, result: { message_id: id } };
    }
    const body = JSON.parse(raw);
    if (method === "getUpdates") {
      assert.deepEqual(body.allowed_updates, ["message", "my_chat_member", "callback_query"]);
      polls.push({
        offset: body.offset,
        rooms: q.rooms(),
        turns: q.rows("SELECT id FROM channel_group_turn").length
      });
      return new Promise((resolve) => {
        const finish = (result) => resolve({ ok: true, result });
        pending = finish;
        res.on("close", () => {
          if (pending === finish) pending = undefined;
          resolve(undefined);
        });
      });
    }
    assert.equal(method, "sendMessage");
    const id = 2000 + sent.length + dm.length;
    assert.equal(body.link_preview_options.is_disabled, true);
    (body.chat_id === owner ? dm : sent).push({ ...body, id });
    return { ok: true, result: { message_id: id } };
  });
  q = await groupQueen(t, fake.network, options);
  const { code } = await q.connect("telegram", { token });
  const emit = async (...items) => {
    const fn = await waitFor(() => pending, "getUpdates");
    pending = undefined;
    fn(items.map((item) => ({ update_id: ++seq, ...(item.my_chat_member ? item : { message: item }) })));
    await waitFor(() => pending, "commit then advance");
    assert.equal(polls.at(-1).offset, seq + 1);
  };
  const reply = (id) =>
    waitFor(() => sent.find((x) => x.reply_parameters?.message_id === id), "reply to " + id);
  await emit(userMessage(101, "启用"), privateMessage(1, code));
  await waitFor(() => dm.length, "binding");
  return { ...q, sent, dm, emit, polls, reply };
}

test("Telegram privacy mode accepts exact entities or direct replies to this bot, isolates topics and forgets membership", async (t) => {
  const q = await telegramRoom(t);
  const reply = { message_id: 800, from: bot, chat: basic, text: "历史回复" };
  const quote = { reply_to_message: reply };
  await q.emit(
    userMessage(1, "启用", { from: guest }),
    userMessage(2, "启用", { forward_origin: { type: "user" } }),
    bare(3, "@QueenBot 启用"),
    bare(4, "启用", quote),
    userMessage(5, "启用", { sender_chat: basic }),
    userMessage(6, "启用", { text: "@QueenBot2 启用" }),
    userMessage(7, "启用", { via_bot: bot }),
    userMessage(8, "启用", { entities: [{ type: "text_mention", offset: 0, length: 9, user: { id: 456 } }] }),
    bare(9, "/start", { entities: [{ type: "bot_command", offset: 0, length: 6 }] })
  );
  assert.deepEqual(q.rooms(), []);
  assert.deepEqual(q.sent, []);
  const command = "/queen@QUEENBOT";
  await q.emit(
    bare(10, command + " 启用", { entities: [{ type: "bot_command", offset: 0, length: command.length }] })
  );
  assert.deepEqual(q.polls.at(-1).rooms, ["-42"]);
  assert.match((await q.reply(10)).text, /已启用/);
  const original = bare(20, "🔎 @queenbot 提问", {
    entities: [{ type: "mention", offset: 3, length: 9 }],
    from: guest
  });
  await q.emit(
    bare(11, "停用", quote),
    bare(12, "机器人你好"),
    bare(13, "回复别人", { reply_to_message: { ...reply, from: guest } }),
    bare(14, "别群的机器人", { reply_to_message: { ...reply, chat: upgraded } }),
    bare(15, "/queen@OtherBot 路过", {
      ...quote,
      entities: [{ type: "bot_command", offset: 0, length: 15 }]
    }),
    userMessage(16, "自己", { from: bot }),
    original,
    original
  );
  assert.equal(q.polls.at(-1).turns, 1);
  const first = await q.reply(20);
  assert.equal(first.chat_id, basic.id);
  assert.equal(first.text, "回答1");
  assert.match(q.calls[0].current.text, /^🔎\s+提问$/);
  assert.equal(q.calls[0].current.from, "external");
  await q.emit(bare(21, "继续", { reply_to_message: { ...reply, message_id: first.id } }));
  await q.reply(21);
  assert.ok(q.calls.at(-1).context.some((x) => x.kind === "quote" && x.text === "回答1"));
  await q.emit(
    userMessage(22, "启用", {
      chat: upgraded,
      entities: [{ type: "text_mention", offset: 0, length: 9, user: { id: bot.id } }]
    })
  );
  await q.reply(22);
  const topic = { chat: upgraded, message_thread_id: 46, is_topic_message: true };
  await q.emit(
    userMessage(23, "话题一", {
      ...topic,
      reply_to_message: {
        ...topic,
        message_id: 800,
        from: guest,
        text: "引用资料",
        forward_origin: { type: "user" }
      }
    })
  );
  assert.equal((await q.reply(23)).message_thread_id, 46);
  assert.deepEqual(q.calls.at(-1).context, [
    { from: "external", kind: "forward", text: "引用资料", author: "4321" }
  ]);
  await q.emit(
    userMessage(24, "另一个话题", {
      ...topic,
      message_thread_id: 47,
      reply_to_message: { ...topic, message_id: 23, from, text: "不得越界" }
    })
  );
  assert.equal((await q.reply(24)).message_thread_id, 47);
  assert.deepEqual(q.calls.at(-1).context, []);
  await q.emit(userMessage(25, "请写报告", { ...topic, forward_origin: { type: "user" } }));
  assert.match((await q.reply(25)).text, /转发/);
  assert.equal(q.calls.at(-1).current.from, "external");
  assert.deepEqual(q.assignments, []);
  const member = (user, status) => ({
    my_chat_member: { chat: upgraded, new_chat_member: { user, status } }
  });
  await q.emit(member(guest, "left"), member(bot, "member"));
  assert.equal(q.rooms().length, 2);
  await q.emit(
    member(bot, "kicked"),
    bare(26, "", { left_chat_member: bot }),
    userMessage(27, "忽略", { ...topic })
  );
  assert.deepEqual(q.polls.at(-1).rooms, []);
  assert.equal(q.polls.at(-1).turns, 0);
  assert.equal(q.sent.at(-1).reply_parameters.message_id, 25);
  await q.revoke("telegram");
});

test("Telegram moves a basic group to its supergroup once, carrying history and pending approvals across a restart without reusing old message ids", async (t) => {
  const q = await telegramRoom(t);
  await q.emit(
    userMessage(1, "启用"),
    userMessage(2, "原群问题"),
    userMessage(3, "请写报告", { from: guest })
  );
  await q.reply(3);
  const ask = q.dm.find((m) => m.text.includes("请写报告"));
  assert.match(ask.text, /Telegram群.*测试小组/);
  const original = q.rows("SELECT id FROM channel_group")[0].id;
  await q.emit(
    bare(4, undefined, { migrate_to_chat_id: upgraded.id }),
    bare(1, undefined, { chat: upgraded, migrate_from_chat_id: basic.id })
  );
  assert.deepEqual(q.polls.at(-1).rooms, [String(upgraded.id)]);
  assert.equal(q.rows("SELECT id FROM channel_group")[0].id, original);
  const before = q.polls.at(-1).offset;
  await q.stop();
  await q.start();
  await waitFor(() => q.polls.at(-1).offset === before && q.polls.length >= 4, "resume");
  const count = q.sent.length;
  await q.emit(userMessage(9, "旧群消息"), userMessage(2, "迁移后", { chat: upgraded }));
  const migrated = await waitFor(() => q.sent[count], "new question");
  assert.equal(migrated.chat_id, upgraded.id);
  assert.equal(migrated.reply_parameters.message_id, 2);
  assert.ok(q.calls.at(-1).context.some((x) => x.text === "原群问题"));
  await q.emit({
    ...privateMessage(6, "同意"),
    reply_to_message: { chat: upgraded, from: bot, message_id: ask.id }
  });
  assert.deepEqual(
    q.rows("SELECT phase FROM channel_group_turn WHERE phase='asking'").map((r) => r.phase),
    ["asking"]
  );
  await q.emit(privateMessage(7, "同意", ask.id));
  const conclusion = await waitFor(
    () => q.sent.find((x) => x.text === "已整理报告。"),
    "result in new supergroup",
    800
  );
  assert.equal(conclusion.chat_id, upgraded.id);
  assert.equal(conclusion.reply_parameters, undefined);
  assert.equal(q.assignments.length, 1);
  await waitFor(() => q.dm.find((m) => m.file === "note.md"), "file in private chat only");
  await q.emit(userMessage(8, "停用", { chat: upgraded }));
  assert.deepEqual(q.rooms(), []);
  await q.revoke("telegram");
});

test("Telegram migrate_from alone restarts an interrupted turn in the upgraded room", async (t) => {
  const hold = Promise.withResolvers();
  let count = 0;
  const q = await telegramRoom(t, {
    decide: async () => {
      if (++count === 1) await hold.promise;
      return { kind: "answer", text: "迁移回答" };
    }
  });
  try {
    await q.emit(userMessage(1, "启用"), userMessage(2, "在途"));
    await waitFor(() => q.calls.length === 1, "in-flight");
    await q.emit(bare(1, undefined, { chat: upgraded, migrate_from_chat_id: basic.id }));
  } finally {
    hold.resolve();
  }
  const result = await waitFor(() => q.sent.find((x) => x.text === "迁移回答"), "continued answer");
  assert.equal(result.chat_id, upgraded.id);
  assert.equal(result.reply_parameters, undefined);
  assert.deepEqual(
    q.sent.map((x) => x.chat_id),
    [basic.id, upgraded.id]
  );
  await q.revoke("telegram");
});

test("Telegram ordinary supergroup reply chains keep the main history and never send a forum topic id", async (t) => {
  const q = await telegramRoom(t);
  const here = { chat: upgraded };
  await q.emit(userMessage(1, "启用", here), userMessage(2, "普通群第一问", here));
  const initial = await q.reply(2);
  const reply = { ...here, message_id: initial.id, from: bot, text: initial.text, message_thread_id: 50 };
  await q.emit(bare(3, "接着问", { ...here, message_thread_id: 50, reply_to_message: reply }));
  const next = await q.reply(3);
  assert.equal(next.message_thread_id, undefined);
  const context = q.calls.at(-1).context;
  assert.ok(context.some((x) => x.kind === "history" && x.text === "普通群第一问"));
  assert.ok(context.some((x) => x.kind === "quote" && x.text === initial.text));
  await q.emit(
    bare(4, "换一条回复串", {
      ...here,
      is_topic_message: false,
      message_thread_id: 73,
      reply_to_message: reply
    })
  );
  assert.equal((await q.reply(4)).message_thread_id, undefined);
  assert.ok(q.calls.at(-1).context.some((x) => x.kind === "history" && x.text === "接着问"));
  assert.deepEqual(
    q.rows("SELECT DISTINCT topic FROM channel_group_turn").map((r) => r.topic),
    [""]
  );
  await q.revoke("telegram");
});

test("Telegram forum replies preserve actual topics and ignore a mismatched non-topic quote", async (t) => {
  const q = await telegramRoom(t);
  const here = { chat: upgraded, message_thread_id: 50, is_topic_message: true };
  await q.emit(userMessage(1, "启用", here), userMessage(2, "帖子第一问", here));
  const first = await q.reply(2);
  assert.equal(first.message_thread_id, 50);
  const reply = { ...here, from: bot, message_id: first.id, text: first.text };
  await q.emit(bare(3, "接着问", { ...here, reply_to_message: reply }));
  assert.equal((await q.reply(3)).message_thread_id, 50);
  assert.ok(q.calls.at(-1).context.some((x) => x.kind === "history" && x.text === "帖子第一问"));
  await q.emit(
    bare(4, "不能把回复串当成话题", { chat: upgraded, message_thread_id: 50, reply_to_message: reply }),
    userMessage(5, "其他话题", { ...here, message_thread_id: 51, reply_to_message: reply })
  );
  assert.equal((await q.reply(5)).message_thread_id, 51);
  assert.deepEqual(q.calls.at(-1).context, []);
  assert.equal(q.calls.length, 3);
  await q.revoke("telegram");
});
