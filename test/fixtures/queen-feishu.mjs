import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import protobuf from "protobufjs";
import { channelQueen, platform } from "./queen-channels.mjs";
import { waitFor } from "./queen.mjs";

const wire = protobuf
  .parse(
    `syntax="proto2";
message Pair { required string key=1; required string value=2; }
message Packet { required uint64 seq=1; required uint64 log=2; required int32 service=3; required int32 method=4; repeated Pair headers=5; optional bytes body=8; }`
  )
  .root.lookupType("Packet");

export async function fixture(t, handler, groupApi) {
  const appId = randomUUID(),
    appSecret = randomUUID(),
    token = randomUUID();
  const sent = [],
    acks = [],
    limits = [],
    edits = [];
  let offlineToken = false;
  let lose = false,
    client,
    serial = 0,
    online = true;
  const fake = await platform(t, (url, body, req, res) => {
    if (url.pathname === "/callback/ws/endpoint") {
      if (!online) {
        res.statusCode = 503;
        return {};
      }
      const input = JSON.parse(body);
      assert.ok(input.AppID === appId && input.AppSecret === appSecret);
      return {
        code: 0,
        data: { URL: "wss://msg-frontier.feishu.cn/events?service_id=5", ClientConfig: { PingInterval: 90 } }
      };
    }
    if (url.pathname.endsWith("/tenant_access_token/internal")) {
      if (offlineToken) {
        res.statusCode = 503;
        return {};
      }
      assert.ok(JSON.parse(body).app_secret === appSecret);
      return { code: 0, tenant_access_token: token, expire: 7200 };
    }
    assert.ok(req.headers.authorization === "Bearer " + token);
    if (url.pathname === "/open-apis/im/v1/files" || url.pathname === "/open-apis/im/v1/images") {
      assert.ok(Buffer.isBuffer(body));
      return { code: 0, data: { file_key: "fixture-file", image_key: "fixture-image" } };
    }
    if (req.method === "PATCH" && url.pathname.startsWith("/open-apis/im/v1/messages/")) {
      const card = JSON.parse(JSON.parse(body).content);
      assert.equal(card.config.update_multi, true);
      edits.push({ id: url.pathname.split("/").at(-1), card });
      return { code: 0 };
    }
    if (groupApi && url.pathname !== "/open-apis/im/v1/messages") return groupApi(url, body, req, res);
    assert.equal(url.pathname, "/open-apis/im/v1/messages");
    assert.equal(url.searchParams.get("receive_id_type"), "chat_id");
    const data = JSON.parse(body);
    assert.equal(data.receive_id, "owner-chat");
    const limit = limits[0] === "reject-card" ? undefined : limits.shift();
    if (limit) {
      res.statusCode = limit;
      return { code: limit === 403 ? 99991663 : 99991400 };
    }
    const id = "out-" + sent.length;
    if (data.msg_type === "interactive" && limits[0] === "reject-card") {
      limits.shift();
      res.statusCode = 400;
      return { code: 200621 };
    }
    if (data.msg_type === "text") sent.push({ id, text: JSON.parse(data.content).text });
    else if (data.msg_type === "interactive") {
      const card = JSON.parse(data.content);
      assert.equal(card.schema, "2.0");
      assert.equal(card.config.update_multi, true);
      sent.push({ id, type: data.msg_type, text: card.body.elements[0].text.content, card });
    } else if (data.msg_type === "post") {
      const [md] = JSON.parse(data.content).zh_cn.content[0];
      assert.equal(md.tag, "md");
      sent.push({ id, type: data.msg_type, text: md.text });
    } else {
      const key = JSON.parse(data.content)[data.msg_type + "_key"];
      assert.equal(key, "fixture-" + data.msg_type);
      sent.push({ id, text: "", resource: key });
    }
    if (lose) {
      lose = false;
      res.destroy();
      return;
    }
    return { code: 0, data: { message_id: id } };
  });
  const q = await channelQueen(t, fake.network, handler);
  const received = () => q.database((db) => db.prepare("SELECT count(*) AS n FROM channel_received").get().n);
  fake.sockets.on("connection", (socket) => {
    client = socket;
    socket.on("message", (bytes) => {
      const packet = wire.decode(bytes);
      if (packet.method === 1)
        acks.push({ seq: packet.seq.toNumber(), ...JSON.parse(packet.body), received: received() });
    });
  });
  const push = (text, extra = {}, user = "owner", id = randomUUID(), override) => {
    const seq = ++serial;
    const body = {
      header: { app_id: appId, event_type: "im.message.receive_v1" },
      event: {
        sender: { sender_type: "user", sender_id: { open_id: user }, name: "主人" },
        message: {
          chat_id: "owner-chat",
          message_id: id,
          message_type: "text",
          chat_type: "p2p",
          content: JSON.stringify({ text }),
          ...extra
        }
      }
    };
    override?.(body);
    client.send(
      wire
        .encode({
          seq,
          log: 63,
          service: 5,
          method: 1,
          headers: [{ key: "type", value: "event" }],
          body: Buffer.from(JSON.stringify(body))
        })
        .finish()
    );
    return seq;
  };
  const send = async (...args) => {
    const seq = push(...args);
    return waitFor(() => acks.find((a) => a.seq === seq && a.code === 200), "committed ACK");
  };
  const status = () => q.status("feishu");
  const begin = async () => {
    const { code } = await q.connect("feishu", { appId, appSecret });
    await waitFor(async () => (await status()).status === "等待私聊验证", "waiting");
    return code;
  };
  const bind = async (code) => {
    await send(code);
    await waitFor(() => sent.some((m) => m.text.includes("已绑定")), "confirmation");
    return (await status()).conversation;
  };
  const clean = async () => {
    for (const s of [appId, appSecret, token]) {
      assert.ok(!JSON.stringify(await q.request("/channels")).includes(s));
      assert.ok(!(await readFile(join(q.home, "inbox.sqlite"))).includes(s));
    }
  };
  return {
    ...q,
    credentials: { appId, appSecret },
    token: (down) => {
      offlineToken = down;
    },
    limits,
    edits,
    received,
    begin,
    bind,
    status,
    sent,
    acks,
    send,
    push,
    clean,
    lose: () => {
      lose = true;
    },
    offline: () => {
      online = false;
      client?.close();
    },
    online: () => {
      online = true;
    },
    revoke: () => q.revoke("feishu")
  };
}
