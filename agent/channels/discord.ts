import { z } from "zod";
import { gateway } from "./gateway.js";
import { api, post, Rejected, type Provider } from "./transport.js";

const base = "https://discord.com/api/v10";
const id = z.string().regex(/^\d{1,20}$/);
const ready = z.object({ user: z.object({ id, bot: z.literal(true) }), resume_gateway_url: z.string() });
const dm = z.object({ id, type: z.literal(1), recipients: z.array(z.object({ id })).optional() });
const message = z.object({
  id,
  channel_id: id,
  type: z.union([z.literal(0), z.literal(19)]),
  author: z.object({ id, bot: z.literal(false).optional(), system: z.literal(false).optional() }),
  guild_id: z.never().optional(),
  webhook_id: z.never().optional(),
  application_id: z.never().optional(),
  message_snapshots: z.never().optional(),
  message_reference: z
    .object({
      type: z.literal(0).optional(),
      message_id: id.optional(),
      channel_id: id.optional(),
      guild_id: z.never().optional()
    })
    .optional(),
  content: z.string().default(""),
  attachments: z.array(z.unknown()).optional(),
  sticker_items: z.array(z.unknown()).optional()
});

function endpoint(value: string) {
  const url = new URL(value);
  if (url.protocol !== "wss:" || !url.hostname.endsWith(".discord.gg") || url.username || url.password)
    throw new Error("无效的 Discord 网关");
  url.searchParams.set("v", "10");
  url.searchParams.set("encoding", "json");
  return url.href;
}

export const discord: Provider = {
  id: "discord",
  name: "Discord",
  limit: 2000,
  hint: "创建 Bot 并邀请到共同服务器，允许私信，在机器人一对一私信中发送口令。",
  fields: [{ key: "token", label: "Bot Token", secret: true }],
  async run(io) {
    const { token } = io.keys;
    const headers = {
      Authorization: "Bot " + token,
      "User-Agent": "DiscordBot (https://github.com/suntianc/formicand, 1.0)",
      "Content-Type": "application/json"
    };
    const url =
      io.keys.session && io.keys.resumeUrl
        ? io.keys.resumeUrl
        : z.object({ url: z.string() }).parse(await api(io, base + "/gateway/bot", { headers })).url;
    let verified: { channel: string; peer: string } | undefined;
    await gateway(io, endpoint(url), {
      token,
      identify: { intents: 1 << 12, properties: { os: process.platform, browser: "Queen", device: "Queen" } },
      ready(data, resumed) {
        if (!resumed) {
          const login = ready.parse(data);
          io.keys.bot = login.user.id;
          io.keys.resumeUrl = endpoint(login.resume_gateway_url);
        }
        io.ready(id.parse(io.keys.bot), async (address, text, signal) => {
          const result = await api(io, base + "/channels/" + id.parse(address.chat) + "/messages", {
            ...post({ content: text, allowed_mentions: { parse: [] }, flags: 4 }, undefined, signal),
            headers
          });
          const ack = z.object({ id }).safeParse(result);
          return ack.success ? { state: "sent", message: ack.data.id } : { state: "unknown" };
        });
      },
      async event(name, data) {
        if (name !== "MESSAGE_CREATE") return;
        const parsed = message.safeParse(data);
        if (!parsed.success) return;
        const m = parsed.data,
          peer = m.author.id,
          chat = m.channel_id;
        if (peer === io.keys.bot) return;
        // Absence of guild_id also describes group DMs. Verify the actual channel.
        if (verified?.channel !== chat || verified.peer !== peer) {
          let channel;
          try {
            channel = dm.safeParse(await api(io, base + "/channels/" + chat, { headers }));
          } catch (error) {
            if (error instanceof Rejected) return;
            throw error;
          }
          if (!channel.success || channel.data.id !== chat) return;
          const recipients = channel.data.recipients;
          if (recipients && (recipients.length !== 1 || recipients[0].id !== peer)) return;
          verified = { channel: chat, peer };
        }
        const ref = m.message_reference;
        await io.accept({
          id: m.id,
          peer,
          chat,
          text: m.content,
          media: Boolean(m.attachments?.length || m.sticker_items?.length) || !m.content.trim(),
          reply: ref && (!ref.channel_id || ref.channel_id === chat) ? ref.message_id : undefined
        });
      }
    });
  }
};
