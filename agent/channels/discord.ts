import { z } from "zod";
import { discordGroups, snowflake as id } from "./discord-groups.js";
import { choices, type Presentation } from "./presentation.js";
import type { Outcome } from "./records.js";
import { gateway } from "./gateway.js";
import { api, post, Rejected, withButtonFallback, type Provider } from "./transport.js";

const base = "https://discord.com/api/v10";
const intents = (1 << 0) | (1 << 9) | (1 << 12);
const throttle = z.object({ retry_after: z.number().positive() });
const ready = z.object({ user: z.object({ id, bot: z.literal(true) }), resume_gateway_url: z.string() });
const dm = z.object({ id, type: z.literal(1), recipients: z.array(z.object({ id })).optional() });
const press = z.object({
  type: z.literal(3),
  id,
  application_id: id,
  guild_id: z.never().optional(),
  channel_id: id,
  user: z.object({ id }),
  message: z.object({ id, author: z.object({ id }) }),
  token: z.string().regex(/^[a-zA-Z0-9._-]{1,512}$/),
  data: z.object({ component_type: z.literal(2), custom_id: z.string().max(64) })
});
function components(view: Presentation) {
  if (view.kind !== "question") return [];
  const buttons = choices(view).map((item) => ({
    type: 2,
    style: 2,
    custom_id: item.value,
    label: item.text
  }));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 3) rows.push({ type: 1, components: buttons.slice(i, i + 3) });
  return rows;
}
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

const botHeaders = (token: string) => ({
  Authorization: "Bot " + token,
  "User-Agent": "DiscordBot (https://github.com/suntianc/formicand, 1.0)"
});
export const discord: Provider = {
  id: "discord",
  workCards: true,
  replyHint:
    "Discord direct message. Work questions have buttons. Use short lists and fenced code where helpful. Avoid mentions.",
  name: "Discord",
  limit: 2000,
  hint: "创建 Bot 并邀请到共同服务器，允许私信，在机器人一对一私信中发送口令。",
  fields: [{ key: "token", label: "Bot Token", secret: true }],
  captionLimit: 2000,
  async sendFile(io, address, { name, mimeType, bytes, caption }) {
    const form = new FormData();
    form.set(
      "payload_json",
      JSON.stringify({
        content: caption,
        allowed_mentions: { parse: [] },
        attachments: [{ id: 0, filename: name }]
      })
    );
    form.set("files[0]", new Blob([new Uint8Array(bytes)], { type: mimeType }), name);
    const data = await api(
      io,
      base + "/channels/" + id.parse(address.chat) + "/messages",
      { method: "POST", headers: botHeaders(io.keys.token), body: form },
      60000,
      undefined,
      (value) => throttle.safeParse(value).data?.retry_after ?? false
    );
    const ack = z.object({ id, channel_id: z.literal(address.chat) }).safeParse(data);
    return ack.success ? { state: "sent", message: ack.data.id } : { state: "unknown" };
  },
  async run(io) {
    const { token } = io.keys;
    const headers = {
      ...botHeaders(token),
      "Content-Type": "application/json"
    };
    // RESUME keeps the previous intents. An existing DM-only binding must identify once.
    if (io.keys.intents !== String(intents)) {
      io.keys.session = "";
      io.keys.sequence = "";
    }
    const url =
      io.keys.session && io.keys.resumeUrl
        ? io.keys.resumeUrl
        : z.object({ url: z.string() }).parse(await api(io, base + "/gateway/bot", { headers })).url;
    let verified: { channel: string; peer: string } | undefined;
    const getChannel = (channel: string) => api(io, base + "/channels/" + id.parse(channel), { headers });
    const send = async (
      channel: string,
      text: string,
      signal: AbortSignal,
      reply?: string,
      view?: Presentation
    ): Promise<Outcome> => {
      const edit = view?.kind === "update" ? id.parse(view.message) : undefined;
      const body = {
        ...(view
          ? { embeds: [{ description: text, color: 0xff6418 }], components: components(view) }
          : { content: text, flags: 4 }),
        allowed_mentions: reply ? { parse: [], replied_user: false } : { parse: [] },
        ...(reply
          ? { message_reference: { message_id: reply, channel_id: channel, fail_if_not_exists: true } }
          : {})
      };
      const result = await api(
        io,
        base + "/channels/" + id.parse(channel) + "/messages" + (edit ? "/" + edit : ""),
        {
          ...post(body, undefined, signal),
          method: edit ? "PATCH" : "POST",
          headers
        },
        15000,
        undefined,
        (value) => throttle.safeParse(value).data?.retry_after ?? false
      );
      const ack = z.object({ id }).safeParse(result);
      if (edit) return ack.data?.id === edit ? { state: "sent" } : { state: "unknown" };
      return ack.success ? { state: "sent", message: ack.data.id } : { state: "unknown" };
    };
    const groups = discordGroups(io, getChannel, send);
    await gateway(io, endpoint(url), {
      token,
      identify: { intents, properties: { os: process.platform, browser: "Queen", device: "Queen" } },
      ready(data, resumed) {
        if (!resumed) {
          const login = ready.parse(data);
          io.keys.bot = login.user.id;
          io.keys.intents = String(intents);
          io.keys.resumeUrl = endpoint(login.resume_gateway_url);
        }
        io.ready(
          id.parse(io.keys.bot),
          withButtonFallback((address, text, signal, _reserve, view) =>
            send(address.chat, text, signal, undefined, view)
          ),
          groups.adapter
        );
      },
      async event(name, data, sequence) {
        if (name === "INTERACTION_CREATE") {
          const click = press.safeParse(data).data;
          if (!click || click.application_id !== io.keys.bot || click.message.author.id !== io.keys.bot)
            return;
          const content = await io.choose({
            chat: click.channel_id,
            peer: click.user.id,
            message: click.message.id,
            value: click.data.custom_id
          });
          // Respond on the interaction endpoint, without sending the bot credential.
          try {
            await api(
              io,
              base + "/interactions/" + click.id + "/" + encodeURIComponent(click.token) + "/callback",
              post({ type: 4, data: { content, flags: 64, allowed_mentions: { parse: [] } } }),
              2500,
              () => undefined
            );
          } catch (error) {
            io.signal.throwIfAborted();
            if (!(error instanceof Rejected)) console.error("[discord] 按钮回执未确认");
          }
          return;
        }
        if (name !== "MESSAGE_CREATE" || (typeof data === "object" && data && "guild_id" in data))
          return groups.receive(name, data, sequence);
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
            channel = dm.safeParse(await getChannel(chat));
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
