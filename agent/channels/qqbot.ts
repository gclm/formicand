import { randomInt } from "node:crypto";
import { z } from "zod";
import { gateway } from "./gateway.js";
import { api, post, unsent, type Provider } from "./transport.js";

const base = "https://api.bot.qq.com";
const id = z.string().min(1).max(512);
const auth = z.object({ access_token: z.string().min(1), expires_in: z.coerce.number().positive() });
const result = z.object({
  id: id.optional(),
  code: z.number().optional(),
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
  msg_elements: z.array(z.object({ msg_idx: id.optional() })).optional(),
  message_reference: z.object({ message_id: id.optional() }).optional()
});

export const qqbot: Provider = {
  id: "qqbot",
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
    await gateway(io, connection.url, {
      token: "QQBot " + token,
      identify: { intents: 1 << 25, shard: [0, 1] },
      ready() {
        io.ready(appId, async (address, text, signal, reserveReply) => {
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
          if (ack.code) return { state: "failed" };
          return ack.id
            ? { state: "sent", message: ack.id, reference: ack.ext_info?.ref_idx }
            : { state: "unknown" };
        });
      },
      async event(name, data) {
        if (name !== "C2C_MESSAGE_CREATE") return;
        const parsed = direct.safeParse(data);
        if (!parsed.success) return;
        const m = parsed.data,
          peer = m.author.user_openid;
        const ext = m.message_scene?.ext?.find((value) => value.startsWith("ref_msg_idx="));
        const reply =
          ext?.slice("ref_msg_idx=".length) ||
          (m.message_type === 103 ? m.msg_elements?.find((x) => x.msg_idx)?.msg_idx : undefined) ||
          m.message_reference?.message_id;
        const now = Date.now();
        const sentAt = m.timestamp === undefined ? now : Date.parse(m.timestamp);
        await io.accept({
          id: m.id,
          peer,
          chat: peer,
          text: m.content,
          media: Boolean(m.attachments?.length) || !m.content.trim(),
          reply,
          replyUntil: Number.isFinite(sentAt) ? Math.min(now, sentAt) + 59 * 60000 : 0
        });
      }
    });
  }
};
