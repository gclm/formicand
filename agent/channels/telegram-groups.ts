import { z } from "zod";
import type { GroupEvent, Quotation } from "./transport.js";

const id = z.number().int().positive();
const chatId = z.number().int().negative();
const chat = z.object({ id: chatId, type: z.enum(["group", "supergroup"]), title: z.string().optional() });
const user = z.object({
  id,
  is_bot: z.boolean(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  username: z.string().optional()
});
const membership = z.object({
  chat,
  new_chat_member: z.object({ user, status: z.string(), is_member: z.boolean().optional() })
});
const envelope = z.object({
  message_id: id,
  chat,
  sender_chat: z.never().optional(),
  via_bot: z.never().optional(),
  business_connection_id: z.never().optional(),
  sender_business_bot: z.never().optional(),
  guest_query_id: z.never().optional(),
  is_automatic_forward: z.never().optional()
});
const service = envelope.extend({
  left_chat_member: user.optional(),
  migrate_from_chat_id: chatId.optional(),
  migrate_to_chat_id: chatId.optional(),
  forward_origin: z.never().optional(),
  forward_date: z.never().optional(),
  forward_from: z.never().optional(),
  forward_from_chat: z.never().optional(),
  forward_sender_name: z.never().optional()
});
const forward = z.object({
  forward_origin: z.unknown().optional(),
  forward_date: z.unknown().optional(),
  forward_from: z.unknown().optional(),
  forward_from_chat: z.unknown().optional(),
  forward_sender_name: z.unknown().optional()
});
const topicFields = z.object({ message_thread_id: id.optional(), is_topic_message: z.boolean().optional() });
// Ordinary supergroup replies also have a thread id, but sendMessage accepts a forum topic only.
function topicOf(m: z.infer<typeof topicFields>) {
  return m.is_topic_message && m.message_thread_id ? String(m.message_thread_id) : "";
}
const quoted = forward.extend({
  message_id: id,
  chat: z.object({ id: z.number().int() }).optional(),
  ...topicFields.shape,
  text: z.string().optional(),
  from: user.optional(),
  sender_chat: z.unknown().optional(),
  via_bot: z.unknown().optional()
});
const entity = z.object({
  type: z.string(),
  offset: z.number().int().nonnegative(),
  length: id,
  user: z.object({ id }).optional()
});
const message = envelope.extend({
  ...forward.shape,
  from: user,
  text: z.string().min(1),
  ...topicFields.shape,
  entities: z.array(entity).optional(),
  reply_to_message: quoted.optional()
});
type Bot = { id: number; username?: string };

function forwarded(m: z.infer<typeof forward>) {
  return Boolean(
    m.forward_origin || m.forward_date || m.forward_from || m.forward_from_chat || m.forward_sender_name
  );
}

function name(u: z.infer<typeof user>) {
  return [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username;
}

// Bot API offsets and JS string offsets are both in UTF-16 code units.
// A command explicitly addressed to this bot also works under Group Privacy.
function addressed(m: z.infer<typeof message>, bot: Bot, ownReply: boolean) {
  const username = bot.username && "@" + bot.username.toLowerCase();
  let text = m.text,
    explicit = false;
  const entities = (m.entities ?? []).sort((a, b) => b.offset - a.offset);
  let right = text.length;
  for (const { type, offset, length, user } of entities) {
    if (type !== "mention" && type !== "text_mention" && type !== "bot_command") continue;
    const end = offset + length;
    if (end > right) return;
    right = offset;
    const part = m.text.slice(offset, end).toLowerCase();
    if (type === "bot_command") {
      if (offset !== 0 || !username || part !== "/queen" + username) return;
    } else if (type === "mention" ? part !== username : user?.id !== bot.id) continue;
    if (type !== "text_mention" && /[a-z0-9_]/i.test(m.text[end] ?? "")) return;
    text = text.slice(0, offset) + " " + text.slice(end);
    explicit = true;
  }
  text = text.trim();
  if (!explicit && (!ownReply || text === "启用" || text === "停用" || text.startsWith("/"))) return;
  return text;
}

export function telegramGroup(
  bot: Bot,
  update: { update_id: number; message?: unknown; my_chat_member?: unknown }
): GroupEvent | undefined {
  const removed = (chat: number) => ({
    removed: true as const,
    chat: String(chat),
    id: "removed/" + update.update_id
  });
  if (update.my_chat_member) {
    const member = membership.safeParse(update.my_chat_member).data;
    if (!member) return;
    const next = member.new_chat_member;
    if (
      next.user.is_bot &&
      next.user.id === bot.id &&
      (next.status === "left" ||
        next.status === "kicked" ||
        (next.status === "restricted" && next.is_member === false))
    )
      return removed(member.chat.id);
    return;
  }
  const event = service.safeParse(update.message).data;
  if (event) {
    if (event.left_chat_member?.is_bot && event.left_chat_member.id === bot.id) return removed(event.chat.id);
    const from = event.chat.type === "group" ? event.chat.id : event.migrate_from_chat_id;
    const to = event.chat.type === "supergroup" ? event.chat.id : event.migrate_to_chat_id;
    if (from && to && from !== to)
      return { chat: String(from), migrateTo: String(to), id: "move/" + from + "/" + to };
  }
  const m = message.safeParse(update.message).data;
  if (!m || m.from.is_bot || m.from.id === bot.id) return;
  const parent = m.reply_to_message;
  const topic = topicOf(m);
  const same = parent && (!parent.chat || parent.chat.id === m.chat.id) && topicOf(parent) === topic;
  const own = Boolean(
    same &&
    parent.from?.id === bot.id &&
    parent.from.is_bot &&
    !parent.sender_chat &&
    !parent.via_bot &&
    !forwarded(parent)
  );
  const text = addressed(m, bot, own);
  if (!text) return;
  let quotation: Quotation | undefined;
  if (same && parent.chat && parent.text && !parent.sender_chat && parent.from) {
    quotation = {
      author: String(parent.from.id),
      text: parent.text.slice(0, 2000),
      forwarded: forwarded(parent)
    };
  }
  return {
    id: String(m.message_id),
    peer: String(m.from.id),
    chat: String(m.chat.id),
    topic,
    text,
    forwarded: forwarded(m),
    reply: same ? String(parent.message_id) : undefined,
    details: { author: name(m.from), title: m.chat.title, quotation }
  };
}
