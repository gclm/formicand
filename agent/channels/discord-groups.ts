import { z } from "zod";
import { Rejected, type GroupAdapter, type Session } from "./transport.js";

export const snowflake = z.string().regex(/^\d{1,20}$/);
const id = snowflake;
const guild = z.object({ id, unavailable: z.boolean().optional() });
const members = z.object({ id, guild_id: id, removed_member_ids: z.array(id) });
const channel = z.object({
  id,
  type: z.number().int(),
  guild_id: id,
  parent_id: id.nullish(),
  name: z.string().optional()
});
const author = z.object({ id, username: z.string().optional(), global_name: z.string().nullish() });
const member = z.object({ nick: z.string().nullish() });
const reference = z.object({
  message_id: id.optional(),
  channel_id: id.optional(),
  guild_id: id.optional(),
  type: z.union([z.literal(0), z.literal(1)]).optional()
});
const parent = z.object({
  id,
  channel_id: id,
  guild_id: id.optional(),
  author,
  content: z.string(),
  message_reference: reference.optional(),
  message_snapshots: z.array(z.unknown()).optional()
});
const incoming = z.object({
  id,
  guild_id: id,
  channel_id: id,
  type: z.union([z.literal(0), z.literal(19)]),
  content: z.string().min(1),
  mentions: z.array(z.object({ id })),
  author: author.extend({ bot: z.literal(false).optional(), system: z.literal(false).optional() }),
  member: member.optional(),
  webhook_id: z.never().optional(),
  application_id: z.never().optional(),
  message_reference: reference.optional(),
  referenced_message: z.unknown().optional(),
  message_snapshots: z.array(z.unknown()).optional()
});
const isThread = (type: number) => type === 10 || type === 11 || type === 12;
const room = (guild: string, channel: string) => guild + "/" + channel;

function quotation(m: z.infer<typeof incoming>) {
  const ref = m.message_reference;
  if (
    m.type !== 19 ||
    !ref?.message_id ||
    ref.type === 1 ||
    (ref.channel_id && ref.channel_id !== m.channel_id) ||
    (ref.guild_id && ref.guild_id !== m.guild_id)
  )
    return {};
  const reply = ref.message_id;
  const item = parent.safeParse(m.referenced_message).data;
  if (
    !item?.content ||
    item.id !== reply ||
    item.channel_id !== m.channel_id ||
    (item.guild_id && item.guild_id !== m.guild_id)
  )
    return { reply };
  return {
    reply,
    quote: {
      author: item.author.id,
      text: item.content.slice(0, 2000),
      forwarded: item.message_reference?.type === 1 || Boolean(item.message_snapshots?.length)
    }
  };
}

export function discordGroups(
  io: Session,
  getChannel: (channel: string) => Promise<unknown>,
  send: (
    channel: string,
    text: string,
    signal: AbortSignal,
    reply?: string
  ) => ReturnType<GroupAdapter["reply"]>
) {
  const channels = new Map<string, z.infer<typeof channel>>();
  const adapter: GroupAdapter = {
    reply(address, body, signal) {
      const target = address.topic || address.chat.split("/")[1];
      return send(id.parse(target), body, signal, id.parse(address.parent));
    }
  };
  async function receive(name: string, data: unknown, sequence: number) {
    const eventId = "removed/" + io.keys.session + "/" + sequence;
    if (name === "GUILD_DELETE") {
      const g = guild.safeParse(data).data;
      if (!g || g.unavailable) return;
      for (const [key, c] of channels) if (c.guild_id === g.id) channels.delete(key);
      for (const chat of io.activeGroups()) {
        if (chat.startsWith(g.id + "/")) io.group({ removed: true, chat, id: eventId });
      }
      return;
    }
    if (name === "THREAD_MEMBERS_UPDATE") {
      const change = members.safeParse(data).data;
      if (!change?.removed_member_ids.includes(io.keys.bot)) return;
      channels.delete(change.id);
      // This event has no parent id. The thread's snowflake is unique in its guild.
      for (const chat of io.activeGroups()) {
        if (chat.startsWith(change.guild_id + "/"))
          io.group({ removed: true, chat, topic: change.id, id: eventId });
      }
      return;
    }
    if (name === "THREAD_DELETE" || name === "CHANNEL_DELETE") {
      const c = channel.safeParse(data).data;
      if (!c) return;
      channels.delete(c.id);
      if (isThread(c.type) && c.parent_id)
        io.group({ removed: true, chat: room(c.guild_id, c.parent_id), topic: c.id, id: eventId });
      else if (name === "CHANNEL_DELETE") {
        for (const [key, item] of channels)
          if (item.guild_id === c.guild_id && item.parent_id === c.id) channels.delete(key);
        io.group({ removed: true, chat: room(c.guild_id, c.id), id: eventId });
      }
      return;
    }
    if (
      name === "CHANNEL_CREATE" ||
      name === "THREAD_CREATE" ||
      name === "CHANNEL_UPDATE" ||
      name === "THREAD_UPDATE"
    ) {
      const c = channel.safeParse(data).data;
      if (c && channels.size < 256) channels.set(c.id, c);
      return;
    }
    if (name !== "MESSAGE_CREATE") return;
    const m = incoming.safeParse(data).data;
    const self = io.keys.bot;
    // A reply alone can add the author to mentions. Require an actual tag in the new message too.
    if (!m || m.author.id === self || !m.mentions.some((u) => u.id === self)) return;
    const text = m.content.replaceAll("<@" + self + ">", " ").replaceAll("<@!" + self + ">", " ");
    if (text === m.content || !text.trim()) return;
    let c = channels.get(m.channel_id);
    if (!c) {
      try {
        c = channel.safeParse(await getChannel(m.channel_id)).data;
      } catch (error) {
        if (error instanceof Rejected) return;
        throw error;
      }
      if (!c || c.id !== m.channel_id || c.guild_id !== m.guild_id) return;
      if (channels.size >= 256) channels.clear();
      channels.set(c.id, c);
    }
    if (c.guild_id !== m.guild_id) return;
    // A normal text channel's parent is a category. Only real thread channel types
    // use their parent as the room. A reply or a thread attached to a message cannot change it.
    const threaded = isThread(c.type);
    if (!threaded && c.type !== 0 && c.type !== 5) return;
    const parentId = threaded ? c.parent_id : c.id;
    if (!parentId) return;
    const chat = room(c.guild_id, parentId);
    if (!io.acceptsGroup(chat, m.author.id)) return;
    const { reply, quote } = quotation(m);
    io.group({
      id: m.id,
      peer: m.author.id,
      chat,
      topic: threaded ? c.id : "",
      text: text.trim(),
      reply,
      forwarded: m.message_reference?.type === 1 || Boolean(m.message_snapshots?.length),
      details: {
        title: c.name,
        author: m.member?.nick || m.author.global_name || m.author.username,
        quotation: quote
      }
    });
  }
  return { receive, adapter };
}
