import { randomInt } from "node:crypto";
import { z } from "zod";
import { gateway } from "./gateway.js";
import { api, post, unsent, type GroupAdapter, type Provider } from "./transport.js";

const base = "https://api.bot.qq.com";
const id = z.string().min(1).max(512);
const auth = z.object({ access_token: z.string().min(1), expires_in: z.coerce.number().positive() });
const result = z.object({
  id: id.optional(),
  code: z.number().optional(),
  err_code: z.number().optional(),
  ext_info: z.object({ ref_idx: id.optional() }).optional()
});
const direct = z.object({
  id,
  content: z.string().default(""),
  timestamp: z.string().optional(),
  author: z.object({ user_openid: id, bot: z.literal(false).optional() }),
  group_openid: z.never().optional(),
  group_id: z.never().optional(),
  guild_id: z.never().optional(),
  forwarded: z.literal(false).optional(),
  is_forwarded: z.literal(false).optional(),
  forward_messages: z.never().optional(),
  attachments: z.array(z.unknown()).optional(),
  message_type: z.number().optional(),
  message_scene: z.object({ ext: z.array(z.string()).optional() }).optional(),
  msg_elements: z.array(z.object({ msg_idx: id.optional(), message_type: z.number().optional() })).optional(),
  message_reference: z.object({ message_id: id.optional() }).optional()
});

const openId = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/);
const group = direct.extend({
  author: z.object({
    member_openid: openId,
    bot: z.literal(false).optional(),
    is_you: z.literal(false).optional(),
    member_nickname: z.string().optional(),
    username: z.string().optional()
  }),
  group_openid: openId,
  group_id: id.optional(),
  message_type: z.union([z.literal(0), z.literal(103)]).optional()
});
const removal = z.object({ group_openid: openId, timestamp: z.union([z.number(), id]).optional() });
const ready = z.object({ user: z.object({ id }) });
function replyInfo(m: z.infer<typeof direct> | z.infer<typeof group>) {
  const ext = (key: string) =>
    m.message_scene?.ext?.find((value) => value.startsWith(key + "="))?.slice(key.length + 1);
  const reply =
    ext("ref_msg_idx") ||
    (m.message_type === 103 ? m.msg_elements?.find((x) => x.msg_idx)?.msg_idx : undefined) ||
    m.message_reference?.message_id;
  const now = Date.now();
  const sentAt = m.timestamp === undefined ? now : Date.parse(m.timestamp);
  return {
    reply,
    reference: ext("msg_idx"),
    replyUntil: Number.isFinite(sentAt) ? Math.min(now, sentAt) + 59 * 60000 : 0
  };
}
class ReplyExpired extends Error {}
function checkReply(value: unknown) {
  const response = result.safeParse(value).data;
  if (
    [response?.err_code, response?.code].some(
      (code) => code === 304103 || code === 40034005 || code === 40034128
    )
  )
    throw new ReplyExpired();
  return false;
}

export const qqbot: Provider = {
  id: "qqbot",
  replyHint:
    "QQBot direct message. Keep the answer together and lead with the key result. Use plain text and numbered lists. The owner can quote a work question and reply with its option number.",
  name: "QQBot",
  limit: 1800,
  hint: "QQ 开放平台机器人开启单聊和 WebSocket 事件，使用已获授权的本人 QQ。",
  fields: [
    { key: "appId", label: "AppID" },
    { key: "clientSecret", label: "AppSecret", secret: true }
  ],
  async run(io) {
    const { appId, clientSecret } = io.keys;
    let token = "",
      expires = 0;
    const authorize = async () => {
      if (Date.now() >= expires) {
        const grant = auth.parse(
          await api(io, base + "/app/getAppAccessToken", post({ appId, clientSecret }))
        );
        expires = Date.now() + Math.max(0, grant.expires_in - 60) * 1000;
        token = grant.access_token;
      }
      return { Authorization: "QQBot " + token, "Content-Type": "application/json" };
    };
    const connection = z
      .object({ url: z.string() })
      .parse(await api(io, base + "/gateway", { headers: await authorize() }));
    const host = new URL(connection.url);
    if (!host.hostname.endsWith(".qq.com")) throw new Error("无效的 QQ 网关");
    const groups: GroupAdapter = {
      async reply(address, content, signal) {
        const { replyUntil, index, reference } = address;
        if (!replyUntil || Date.now() >= replyUntil || !index || index > 5) return { state: "expired" };
        let headers;
        try {
          headers = await authorize();
        } catch (error) {
          return unsent(error);
        }
        if (Date.now() >= replyUntil) return { state: "expired" };
        const data = {
          msg_type: 0,
          content,
          msg_id: address.parent,
          msg_seq: index,
          ...(reference ? { message_reference: { message_id: reference } } : {})
        };
        // The API can return the same business code in a 400 or a 200 response.
        try {
          const ack = result.parse(
            await api(
              io,
              base + "/v2/groups/" + encodeURIComponent(address.chat) + "/messages",
              {
                ...post(data, undefined, signal),
                headers
              },
              15000,
              undefined,
              checkReply
            )
          );
          if (ack.err_code || ack.code) return { state: "failed" };
          return ack.id
            ? { state: "sent", message: ack.id, reference: ack.ext_info?.ref_idx }
            : { state: "unknown" };
        } catch (error) {
          if (error instanceof ReplyExpired) return { state: "expired" };
          throw error;
        }
      }
    };
    await gateway(io, connection.url, {
      token: "QQBot " + token,
      identify: { intents: 1 << 25, shard: [0, 1] },
      ready(data, resumed) {
        if (!resumed) io.keys.bot = ready.safeParse(data).data?.user.id ?? "";
        io.ready(
          appId,
          async (address, text, signal, reserveReply) => {
            let headers;
            try {
              headers = await authorize();
            } catch (error) {
              return unsent(error);
            }
            const passive = reserveReply(4);
            const data = {
              msg_type: 0,
              content: text,
              msg_seq: passive?.index ?? randomInt(1, 65536),
              ...(passive ? { msg_id: passive.id } : {})
            };
            const ack = result.parse(
              await api(io, base + "/v2/users/" + encodeURIComponent(address.peer) + "/messages", {
                ...post(data, undefined, signal),
                headers
              })
            );
            if (ack.err_code || ack.code) return { state: "failed" };
            return ack.id
              ? { state: "sent", message: ack.id, reference: ack.ext_info?.ref_idx }
              : { state: "unknown" };
          },
          groups
        );
      },
      async event(name, data) {
        if (name === "GROUP_DEL_ROBOT") {
          const event = removal.safeParse(data).data;
          if (event)
            io.group({
              removed: true,
              chat: event.group_openid,
              id: event.timestamp === undefined ? undefined : "removed/" + event.timestamp
            });
          return;
        }
        // Only the targeted event is a mention. QQ already removed the leading @.
        if (name === "GROUP_AT_MESSAGE_CREATE") {
          const m = group.safeParse(data).data;
          if (
            !m ||
            m.author.member_openid === io.keys.bot ||
            m.msg_elements?.some((e) => e.message_type === 102)
          )
            return;
          const { reference, reply, replyUntil } = replyInfo(m);
          const text = m.content.trim();
          const activationCode = /^启用\s+(.+)$/s.exec(text)?.[1];
          if (activationCode && (reply || m.attachments?.length)) return;
          io.group({
            chat: m.group_openid,
            peer: m.author.member_openid,
            id: m.id,
            topic: "",
            text: activationCode ? "启用" : text,
            activationCode,
            reply,
            details: {
              reference,
              replyUntil,
              author: m.author.member_nickname || m.author.username,
              workNotice: "超过 QQ 群回复时限或次数后，工作结论只发给本人私聊。"
            }
          });
          return;
        }
        if (name !== "C2C_MESSAGE_CREATE") return;
        const parsed = direct.safeParse(data);
        if (!parsed.success) return;
        const m = parsed.data,
          peer = m.author.user_openid;
        if (m.message_type === 102 || m.msg_elements?.some((e) => e.message_type === 102)) return;
        const { reply, replyUntil } = replyInfo(m);
        await io.accept({
          id: m.id,
          peer,
          chat: peer,
          text: m.content,
          requestGroupCode:
            m.content.trim() === "启用群" &&
            !m.attachments?.length &&
            (!m.message_type || m.message_type === 0),
          media: Boolean(m.attachments?.length) || !m.content.trim(),
          reply,
          replyUntil
        });
      }
    });
  }
};
