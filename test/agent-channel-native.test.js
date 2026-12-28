import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { ChannelRecords } from "../dist/agent/channels/records.js";
import { questionParts } from "../dist/agent/channels/presentation.js";
import { telegramHtml, plainMarkdown } from "../dist/agent/channels/markdown.js";
import { Rejected, RetryLater, withButtonFallback } from "../dist/agent/channels/transport.js";
import { fixture } from "./fixtures/queen-feishu.mjs";
import { waitFor } from "./fixtures/queen.mjs";
import { gatewayServer, channelQueen, platform } from "./fixtures/queen-channels.mjs";

const table = "**文件对比**\n\n|格式|特点|\n|---|---|\n|PDF|易读|\n|Excel|能编辑|";
const question = "希望收到什么格式？";
const options = ["PDF", "Excel", "两种都要"];
function model(body) {
  const last = body.messages.at(-1);
  if (last.role === "tool") return { text: "已开始" };
  if (body.tools.some((t) => t.function.name === "deliver_work")) {
    if (JSON.stringify(last).includes("主人的答复"))
      return { name: "deliver_work", arguments: { summary: "已选择 Excel" } };
    return { name: "ask_owner", arguments: { question, options } };
  }
  if (JSON.stringify(last).includes("后台做报告"))
    return { name: "start_work", arguments: { title: "报告", message: "先问我需要什么格式" } };
  return { text: table };
}
test("Feishu uses post for Markdown and preserves every background option on a native card", async (t) => {
  const q = await fixture(t, model);
  await q.bind(await q.begin());
  await q.send("对比格式");
  await waitFor(() => q.sent.length >= 2, "table", 800);
  await q.send("后台做报告");
  const ask = await waitFor(() => q.sent.find((m) => m.text.includes(question)), "question", 800);
  for (const option of options) assert.ok(ask.text.includes(option), JSON.stringify(ask));
  assert.equal(q.sent[1].type, "post");
  assert.equal(q.sent[1].text, table);
  assert.equal(ask.type, "interactive");
  const button = ask.card.body.elements[2];
  assert.equal(button.tag, "button");
  const value = button.behaviors[0].value;
  const click = async (user = "owner", message = ask.id) => {
    const ack = await q.send("", {}, user, undefined, (raw) => {
      raw.header.event_type = "card.action.trigger";
      raw.header.event_id = crypto.randomUUID();
      raw.event = {
        operator: { open_id: user },
        context: { open_chat_id: "owner-chat", open_message_id: message },
        action: { tag: "button", value }
      };
    });
    return JSON.parse(Buffer.from(ack.data, "base64")).toast.content;
  };
  assert.match(await click("other"), /不可用/);
  assert.match(await click("owner", q.sent[1].id), /不可用/);
  await q.stop();
  await q.start();
  await waitFor(async () => (await q.status()).status === "已连接", "connected");
  assert.match(await click(), /已选择第 2 项/);
  assert.match(await click(), /已处理|过期/);
  await waitFor(() => q.sent.some((m) => m.text.includes("已选择 Excel")), "worker resumed", 800);
  const edit = await waitFor(() => q.edits.find((e) => e.id === ask.id), "question disabled", 800);
  assert.equal(edit.card.body.elements.length, 1);
  const [work] = (await q.request("/works")).works;
  const detail = await q.request("/works/" + work.id);
  assert.deepEqual(
    detail.steps.filter((s) => s.what === "answered").map((s) => s.text),
    ["Excel"]
  );
});

test("Telegram uses a rich table and restricts the callback to the owner's live question", async (t) => {
  let poll;
  const sent = [],
    edits = [],
    acks = [];
  const fake = await platform(t, async (url, raw, req, res) => {
    const method = url.pathname.split("/").at(-1);
    if (method === "getMe") return { ok: true, result: { is_bot: true, id: 123, username: "QueenTest" } };
    const body = JSON.parse(raw);
    if (method === "getUpdates") {
      assert.ok(body.allowed_updates.includes("callback_query"));
      return new Promise((resolve) => {
        poll = (result) => resolve({ ok: true, result });
        res.on("close", () => resolve(undefined));
      });
    }
    if (method === "answerCallbackQuery") {
      acks.push(body);
      return { ok: true, result: true };
    }
    assert.equal(body.chat_id, 42);
    if (method === "editMessageText") edits.push(body);
    else sent.push({ ...body, method });
    return { ok: true, result: { message_id: sent.length } };
  });
  const q = await channelQueen(t, fake.network, model);
  const { code } = await q.connect("telegram", { token: "123:test_fixture" });
  const from = { id: 42, is_bot: false },
    chat = { type: "private", id: 42 };
  let serial = 0;
  const send = async (item) => {
    const next = await waitFor(() => poll, "poll", 800);
    poll = undefined;
    serial++;
    next([
      {
        update_id: serial,
        ...(typeof item === "string"
          ? { message: { text: item, message_id: serial, from, chat } }
          : { callback_query: item })
      }
    ]);
  };
  await send(code);
  await waitFor(() => sent.length === 1, "bound");
  await send("对比格式");
  await waitFor(() => sent.length >= 2, "table", 800);
  assert.equal(sent[1].method, "sendRichMessage");
  assert.match(sent[1].rich_message.html, /<table>.*<td>Excel<\/td>/s);
  await send("后台做报告");
  const ask = await waitFor(() => sent.find((m) => m.reply_markup), "buttons", 800);
  const message_id = sent.indexOf(ask) + 1;
  const data = ask.reply_markup.inline_keyboard[1][0].callback_data;
  assert.ok(Buffer.byteLength(data) <= 64);
  const click = { id: "q1", data, message: { message_id, chat, from: { id: 123 } }, from };
  await send({ ...click, from: { id: 44, is_bot: false } });
  await waitFor(() => acks.length === 1, "wrong user");
  assert.match(acks[0].text, /不可用/);
  await send({ ...click, id: "q2" });
  await waitFor(() => acks.length === 2, "choice");
  assert.match(acks[1].text, /已选择第 2 项/);
  await waitFor(() => sent.some((m) => m.text === "已选择 Excel"), "work done", 800);
  assert.equal(edits[0].message_id, message_id);
  assert.deepEqual(edits[0].reply_markup.inline_keyboard, []);
});
test("a quoted number also answers the original question after a format rejection", async (t) => {
  const q = await fixture(t, model);
  q.limits.push("reject-card");
  await q.bind(await q.begin());
  await q.send("后台做报告");
  const ask = await waitFor(() => q.sent.find((m) => m.text.includes(question)), "options", 800);
  assert.equal(ask.type, undefined);
  assert.match(ask.text, /2\. Excel/);
  await q.send("2", { parent_id: ask.id });
  await waitFor(() => q.sent.some((m) => m.text === "已选择 Excel"), "answer", 800);
  const [work] = (await q.request("/works")).works;
  const detail = await q.request("/works/" + work.id);
  assert.equal(detail.steps.filter((s) => s.what === "answered").length, 1);
});

test("two real work milestones update one Feishu card and the final answer remains separate", async (t) => {
  let steps = 0;
  const q = await fixture(t, (body) => {
    if (!body.tools.some((t) => t.function.name === "deliver_work")) return model(body);
    steps++;
    if (steps <= 2)
      return { name: "work_progress", arguments: { text: "整理资料 " + steps, completed: steps, total: 3 } };
    if (steps === 3) return { name: "deliver_work", arguments: { summary: "调研结果" } };
    return { text: "完成" };
  });
  await q.bind(await q.begin());
  await q.send("后台做报告");
  await waitFor(() => q.sent.some((m) => m.text === "调研结果"), "result", 800);
  await waitFor(() => q.edits.some((e) => JSON.stringify(e).includes("已完成")), "final status", 800);
  const cards = q.sent.filter((m) => m.type === "interactive");
  assert.equal(cards.length, 1);
  assert.match(cards[0].text, /整理资料 1/);
  assert.ok(q.edits.every((e) => e.id === cards[0].id));
  assert.ok(q.edits.some((e) => JSON.stringify(e).includes("整理资料 2")));
});

test("Slack delivers a Block Kit table and resolves a Socket Mode button in the same DM", async (t) => {
  let socket;
  const sent = [],
    edits = [];
  const fake = await platform(t, (url, raw) => {
    if (url.pathname === "/api/apps.connections.open")
      return { ok: true, url: "wss://wss-primary.slack.com/link/?ticket=" + crypto.randomUUID() };
    if (url.pathname === "/api/auth.test") return { ok: true, team_id: "T1", bot_id: "B1", user_id: "U1" };
    const body = JSON.parse(raw);
    if (url.pathname === "/api/chat.update") edits.push(body);
    else sent.push({ ...body, ts: "7777777777.00000" + String(sent.length + 1) });
    return { ok: true, channel: "D1", ts: body.ts ?? sent.at(-1).ts };
  });
  fake.sockets.on("connection", (ws) => {
    socket = ws;
    ws.send(JSON.stringify({ type: "hello", connection_info: { app_id: "A1" } }));
  });
  const q = await channelQueen(t, fake.network, model);
  const { code } = await q.connect("slack", {
    appToken: "xapp-" + crypto.randomUUID(),
    botToken: "xoxb-" + crypto.randomUUID()
  });
  await waitFor(async () => (await q.status("slack")).status === "等待私聊验证", "hello");
  const push = (n, text) =>
    socket.send(
      JSON.stringify({
        type: "events_api",
        envelope_id: crypto.randomUUID(),
        payload: {
          type: "event_callback",
          event_id: "E" + n,
          team_id: "T1",
          api_app_id: "A1",
          authorizations: [{ is_bot: true, user_id: "U1" }],
          event: { type: "message", channel_type: "im", channel: "D1", user: "U2", ts: n + ".000001", text }
        }
      })
    );
  push(1, code);
  await waitFor(() => sent[0], "bound");
  push(2, "对比格式");
  await waitFor(() => sent[1], "table", 800);
  assert.ok(sent[1].blocks.some((b) => b.type === "table"));
  push(3, "后台做报告");
  const ask = await waitFor(() => sent.find((m) => m.text.includes(question)), "question", 800);
  const button = ask.blocks.find((b) => b.type === "actions").elements[1];
  socket.send(
    JSON.stringify({
      type: "interactive",
      envelope_id: crypto.randomUUID(),
      payload: {
        type: "block_actions",
        team: { id: "T1" },
        api_app_id: "A1",
        user: { id: "U2" },
        container: { type: "message", channel_id: "D1", message_ts: ask.ts },
        actions: [button]
      }
    })
  );
  const edit = await waitFor(() => edits.find((m) => m.ts === ask.ts), "remove actions", 800);
  assert.ok(!edit.blocks.some((b) => b.type === "actions"));
  await waitFor(() => sent.some((m) => m.text.includes("已选择 Excel")), "worker resumed", 800);
});

test("Discord sends DM components, acknowledges privately and removes answered buttons", async (t) => {
  const sent = [],
    edits = [],
    acks = [];
  const fake = await platform(t, (url, raw, req) => {
    if (url.pathname === "/api/v10/gateway/bot") return { url: "wss://gateway.discord.gg" };
    if (url.pathname === "/api/v10/channels/33") return { id: "33", type: 1, recipients: [{ id: "22" }] };
    const body = JSON.parse(raw);
    if (url.pathname.includes("/interactions/")) {
      acks.push({ auth: req.headers.authorization, body });
      return {};
    }
    if (req.method === "PATCH") {
      const id = url.pathname.split("/").at(-1);
      edits.push({ id, ...body });
      return { id };
    }
    const id = String(500 + sent.length);
    sent.push({ id, ...body });
    return { id };
  });
  const g = gatewayServer(fake, {
    user: { id: "11", bot: true },
    resume_gateway_url: "wss://gateway-us-east1-b.discord.gg/"
  });
  const q = await channelQueen(t, fake.network, model);
  const { code } = await q.connect("discord", { token: crypto.randomUUID() });
  await waitFor(async () => (await q.status("discord")).status === "等待私聊验证", "gateway");
  const push = (id, content) =>
    g.event("MESSAGE_CREATE", { id, type: 0, content, author: { id: "22" }, channel_id: "33" });
  push("1", code);
  await waitFor(() => sent[0], "bound");
  push("2", "后台做报告");
  const ask = await waitFor(
    () => sent.find((m) => m.embeds?.[0].description.includes(question)),
    "question",
    800
  );
  g.event("INTERACTION_CREATE", {
    id: "123",
    type: 3,
    application_id: "11",
    channel_id: "33",
    user: { id: "22" },
    message: { id: ask.id, author: { id: "11" } },
    token: "fixture",
    data: { component_type: 2, custom_id: ask.components[0].components[1].custom_id }
  });
  const ack = await waitFor(() => acks[0], "ack", 800);
  assert.equal(ack.auth, undefined);
  assert.equal(ack.body.data.flags, 64);
  assert.match(ack.body.data.content, /已选择第 2 项/);
  const edit = await waitFor(() => edits.find((m) => m.id === ask.id), "remove buttons", 800);
  assert.deepEqual(edit.components, []);
  await waitFor(() => sent.some((m) => m.content?.includes("已选择 Excel")), "worker resumed", 800);
});

test("Long numbered questions retain the same choices on every part and offer controls only once", () => {
  const data = {
    work: crypto.randomUUID(),
    run: crypto.randomUUID(),
    question: crypto.randomUUID(),
    options: Array.from({ length: 12 }, (_, i) => "格式" + i + "长".repeat(290))
  };
  for (const id of ["weixin", "qqbot", "discord"]) {
    const parts = questionParts({ id, limit: 1800 }, question, data);
    assert.ok(parts.length > 1);
    assert.ok(parts.every((p) => p.text.length <= 1800 && p.view.token === parts[0].view.token));
    assert.deepEqual(
      parts.filter((p) => !p.view.continuation),
      [parts.at(-1)]
    );
    const text = parts.map((p) => p.text).join("\n");
    data.options.forEach((name, i) => assert.ok(text.includes(String(i + 1) + ". " + name)));
  }
});

test("Code samples and raw HTML stay inert and a rejected comparison stays readable", () => {
  const code = "\x60\x60\x60\n|a|b|\n|--|--|\n<x> & y\n\x60\x60\x60";
  const { rich, html } = telegramHtml(code);
  assert.equal(rich, false);
  assert.match(html, /&lt;x&gt; &amp; y/);
  assert.doesNotMatch(
    telegramHtml('[copy](javascript:alert) <b onclick="bad">hi</b>').html,
    /javascript:|<b onclick/
  );
  assert.match(plainMarkdown(table, 4000), /^文件对比[\s\S]*Excel.*能编辑/);
});
test("Only explicit button rejection permits a plain repeat", async () => {
  for (const error of [
    new Rejected("invalid", 400),
    new Rejected("permission", 403),
    new RetryLater(200),
    new Error("timeout")
  ]) {
    let count = 0;
    const send = withButtonFallback(async (_address, text, _signal, _reserve, view) => {
      count++;
      if (view) throw error;
      assert.equal(text, question);
      return { state: "sent", message: "1" };
    });
    const result = send({}, question, new AbortController().signal, () => undefined, { kind: "question" });
    if (error.status === 400) {
      assert.deepEqual(await result, { state: "sent", message: "1", plain: true });
      assert.equal(count, 2);
    } else {
      await assert.rejects(result, error);
      assert.equal(count, 1);
    }
  }
});

test("A delayed progress edit cannot supersede a newer revision or prevent a separate final delivery", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const records = new ChannelRecords(db);
  const conversation = crypto.randomUUID(),
    work = crypto.randomUUID(),
    run = crypto.randomUUID();
  records.bind({ conversation, provider: "feishu", account: "app", peer: "owner", chat: "dm" });
  records.enqueueParts(
    conversation,
    "progress",
    [{ text: "准备", view: { kind: "progress", work, run, initial: 1 } }],
    work
  );
  const { sequence } = records.claim(conversation);
  records.finish(sequence, 1, { state: "sent", message: "card" });
  const update = (i) => records.edit(conversation, sequence, "card", String(i), "进度" + i, false);
  update(2);
  const delayed = records.claim(conversation);
  records.finish(delayed.sequence, 1, { state: "retry", after: 60000 });
  update(3);
  update(4);
  update(3);
  const fresh = new ChannelRecords(db);
  const latest = fresh.claim(conversation);
  assert.equal(latest.body, "进度4");
  assert.equal(latest.view.message, "card");
  fresh.enqueue(conversation, "finished", "最终结果", work);
  fresh.finish(latest.sequence, 1, { state: "failed" });
  assert.deepEqual(fresh.activeViews(conversation, work), []);
  assert.equal(fresh.claim(conversation).body, "最终结果");
  assert.equal(fresh.claim(conversation), undefined);
});

test("Feishu ignores an old choice after a desktop answer and after a new binding", async (t) => {
  const q = await fixture(t, model);
  const original = await q.bind(await q.begin());
  await q.send("后台做报告");
  const ask = await waitFor(() => q.sent.find((m) => m.text.includes(question)), "original question", 800);
  const [work] = (await q.request("/works")).works;
  await q.post("/works/" + work.id + "/answer", {
    runId: work.runId,
    question: work.questions[0].id,
    answers: ["PDF"]
  });
  const click = async () => {
    const ack = await q.send("", {}, "owner", undefined, (raw) => {
      raw.header.event_type = "card.action.trigger";
      raw.header.event_id = crypto.randomUUID();
      raw.event = {
        operator: { open_id: "owner" },
        context: { open_chat_id: "owner-chat", open_message_id: ask.id },
        action: { tag: "button", value: ask.card.body.elements[2].behaviors[0].value }
      };
    });
    return JSON.parse(Buffer.from(ack.data, "base64")).toast.content;
  };
  assert.match(await click(), /已处理|过期/);
  await waitFor(async () => (await q.request("/works/" + work.id)).state === "done", "work done", 800);
  await q.revoke();
  assert.notEqual(await q.bind(await q.begin()), original);
  assert.match(await click(), /不可用/);
  const detail = await q.request("/works/" + work.id);
  assert.deepEqual(
    detail.steps.filter((s) => s.what === "answered").map((s) => s.text),
    ["PDF"]
  );
});
