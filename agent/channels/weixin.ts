import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { api, post, LoginExpired, type Session, type Provider } from "./transport.js";

// Tencent/openclaw-weixin docs/protocol.md, self bind only. No contact import.
const base = "https://ilinkai.weixin.qq.com";
const headers = { "iLink-App-Id": "bot", "iLink-App-ClientVersion": String(0x030001) };
const baseInfo = { channel_version: "3.0.1/formicand-queen", bot_agent: "FormicandQueen/0.3.0" };
const id = z.string().min(1).max(512);
const scan = z.object({ qrcode: z.string().min(1), qrcode_img_content: z.string().min(1).max(2048) });
const login = z.object({
  status: z.string(),
  bot_token: z.string().min(1).optional(),
  ilink_bot_id: id.optional(),
  ilink_user_id: id.optional(),
  baseurl: z.string().optional(),
  redirect_host: z.string().optional()
});
const result = z.object({
  ret: z.number().optional(),
  errcode: z.number().optional(),
  message_id: id.optional()
});
const updates = result.extend({
  msgs: z.array(z.unknown()).default([]),
  get_updates_buf: z.string().optional(),
  longpolling_timeout_ms: z.number().optional()
});
const incoming = z.object({
  message_type: z.literal(1),
  message_state: z.literal(2).optional(),
  group_id: z.literal("").optional(),
  message_id: id,
  from_user_id: id,
  to_user_id: z.string().optional(),
  context_token: z.string().min(1),
  is_forwarded: z.literal(false).optional(),
  forwarded: z.literal(false).optional()
});
const media = incoming.extend({
  item_list: z
    .array(z.object({ type: z.number() }))
    .refine((items) => items.some((x) => [2, 3, 4, 5].includes(x.type)))
});
const message = incoming.extend({
  item_list: z.tuple([
    z.object({
      type: z.literal(1),
      text_item: z.object({ text: z.string() }),
      ref_msg: z
        .object({ svr_id: id.optional(), message_item: z.object({ msg_id: id.optional() }).optional() })
        .optional()
    })
  ])
});

// A server message id may be a JSON uint64 beyond Number.MAX_SAFE_INTEGER.
function parse(text: string): unknown {
  return JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value === "number" && ["message_id", "svr_id", "msg_id"].includes(key))
      return context?.source ?? (Number.isSafeInteger(value) ? String(value) : undefined);
    return value;
  });
}
function origin(value: string) {
  const url = new URL(value.includes("://") ? value : "https://" + value);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !url.hostname.endsWith(".weixin.qq.com")
  )
    throw new Error("微信返回的服务地址不受支持");
  return url.origin;
}
function body(data: unknown, token?: string, signal?: AbortSignal) {
  const request = post(data, token, signal);
  return {
    ...request,
    headers: {
      ...request.headers,
      ...headers,
      AuthorizationType: "ilink_bot_token",
      "X-WECHAT-UIN": Buffer.from(String(randomBytes(4).readUInt32BE())).toString("base64")
    }
  };
}
async function selfBind(io: Session) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const q = scan.parse(
      await api(io, base + "/ilink/bot/get_bot_qrcode?bot_type=3", body({ local_token_list: [] }))
    );
    io.qr(q.qrcode_img_content);
    let host = base;
    let pin = "";
    while (!io.signal.aborted) {
      const query = new URLSearchParams({ qrcode: q.qrcode });
      if (pin) query.set("verify_code", pin);
      let status;
      try {
        status = login.parse(
          await api(io, host + "/ilink/bot/get_qrcode_status?" + query.toString(), { headers }, 35000)
        );
      } catch (error) {
        if (error instanceof DOMException && error.name === "TimeoutError") continue;
        throw error;
      }
      if (status.status === "confirmed") {
        if (!status.bot_token || !status.ilink_bot_id || !status.ilink_user_id)
          throw new Error("未获得微信绑定身份");
        await io.save({
          token: status.bot_token,
          bot: status.ilink_bot_id,
          owner: status.ilink_user_id,
          base: origin(status.baseurl || base)
        });
        io.qr();
        return;
      }
      if (status.status === "expired" || status.status === "verify_code_blocked") break;
      if (status.status === "scaned_but_redirect" && status.redirect_host)
        host = origin(status.redirect_host);
      if (status.status.includes("need_verifycode")) pin = await io.pin();
      else if (status.status === "scaned") pin = "";
      else if (status.status === "binded_redirect") throw new Error("微信账号已经绑定");
      await delay(300, undefined, { signal: io.signal });
    }
  }
  throw new Error("微信扫码超时");
}

export const weixin: Provider = {
  id: "weixin",
  replyHint:
    "WeChat private chat. Use compact paragraphs, numbered choices and plain links for phone screens. Turn tables into short lists. For a work question ask the owner to reply with the chosen option in words.",
  name: "微信 Bot",
  limit: 2000,
  fields: [],
  hint: "用本人微信扫码。按手机提示验证后，在微信 ClawBot 私聊中发送绑定口令。",
  async run(io) {
    const keys = io.keys;
    if (!keys.token) await selfBind(io);
    const host = origin(keys.base) + "/ilink/bot/";
    const send = (path: string, data: Record<string, unknown>, timeout = 15000, signal?: AbortSignal) =>
      api(io, host + path, body({ ...data, base_info: baseInfo }, keys.token, signal), timeout, parse);
    io.ready(keys.bot, async (address, text, signal) => {
      if (address.peer !== keys.owner || !keys.context) return { state: "failed" };
      const ack = result.parse(
        await send(
          "sendmessage",
          {
            msg: {
              from_user_id: "",
              to_user_id: address.peer,
              client_id: randomUUID(),
              message_type: 2,
              message_state: 2,
              context_token: keys.context,
              item_list: [{ type: 1, text_item: { text } }]
            }
          },
          15000,
          signal
        )
      );
      if (ack.ret || ack.errcode) return { state: "failed" };
      if (!ack.message_id && ack.ret !== 0) return { state: "unknown" };
      return { state: "sent", message: ack.message_id };
    });
    let timeout = 45000;
    while (!io.signal.aborted) {
      let batch;
      try {
        batch = updates.parse(await send("getupdates", { get_updates_buf: keys.cursor || "" }, timeout));
      } catch (error) {
        if (error instanceof DOMException && error.name === "TimeoutError") continue;
        throw error;
      }
      if (batch.ret === -14 || batch.errcode === -14)
        throw new LoginExpired("微信登录已失效，请撤销后重新扫码");
      if (batch.ret || batch.errcode) throw new Error("微信收件失败");
      for (const raw of batch.msgs) {
        const item = message.safeParse(raw);
        if (!item.success) {
          const other = media.safeParse(raw);
          if (!other.success) continue;
          const m = other.data;
          if (m.from_user_id !== keys.owner || (m.to_user_id && m.to_user_id !== keys.bot)) continue;
          if (keys.context !== m.context_token) await io.save({ context: m.context_token });
          await io.accept({
            id: m.message_id,
            peer: m.from_user_id,
            chat: m.from_user_id,
            text: "",
            media: true
          });
          continue;
        }
        const m = item.data;
        if (m.from_user_id !== keys.owner || (m.to_user_id && m.to_user_id !== keys.bot)) continue;
        const part = m.item_list[0];
        if (keys.context !== m.context_token) await io.save({ context: m.context_token });
        const quote = part.ref_msg;
        await io.accept({
          id: m.message_id,
          peer: m.from_user_id,
          chat: m.from_user_id,
          text: part.text_item.text,
          reply: quote?.svr_id ?? quote?.message_item?.msg_id
        });
      }
      // The next long poll acknowledges this entire batch.
      if (batch.get_updates_buf && keys.cursor !== batch.get_updates_buf)
        await io.save({ cursor: batch.get_updates_buf });
      timeout = Math.min(90000, Math.max(35000, (batch.longpolling_timeout_ms ?? 35000) + 10000));
      if (!batch.msgs.length) await delay(500, undefined, { signal: io.signal });
    }
  }
};
