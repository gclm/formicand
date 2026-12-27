import { z } from "zod";
import { Rejected, channelProblem, type GroupAdapter, type Quotation, type Session } from "./transport.js";

// Platform identifiers, never display names, select a bot, member, group, thread or API path.
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/);
const optionalId = z.union([id, z.literal("")]).optional();
const header = z.object({ app_id: id, event_id: id.optional(), event_type: z.string() });
const removed = z.object({ chat_id: id });
const botInfo = z.object({ code: z.literal(0), bot: z.object({ open_id: id }) });
const mention = z.object({
  key: z.string().regex(/^@_user_\d+$/),
  id: z.object({ open_id: id }),
  mentioned_type: z.enum(["bot", "user"]).optional()
});
const groupEvent = z.object({
  sender: z.object({ sender_type: z.literal("user"), sender_id: z.object({ open_id: id }) }),
  message: z.object({
    chat_type: z.literal("group"),
    chat_id: id,
    thread_id: optionalId,
    message_id: id,
    parent_id: optionalId,
    message_type: z.enum(["text", "post"]),
    content: z.string(),
    mentions: z.array(z.unknown()).min(1),
    forwarded: z.boolean().optional(),
    is_forwarded: z.boolean().optional(),
    merge_forward: z.unknown().optional()
  })
});

const textContent = z.object({ text: z.string() });
const postContent = z.object({
  title: z.string().optional(),
  content: z.array(
    z.array(z.object({ tag: z.string(), text: z.string().optional(), user_id: z.string().optional() }))
  )
});

function content(type: string, raw: string, own?: Set<string>) {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
  const found = new Set<string>();
  const at = (key: string) => {
    if (!own?.has(key)) return key;
    found.add(key);
    return " ";
  };
  let value: string;
  if (type === "text") {
    const parsed = textContent.safeParse(data);
    if (!parsed.success) return;
    value = parsed.data.text.replace(/@_user_\d+/g, at);
  } else if (type === "post") {
    const parsed = postContent.safeParse(data);
    if (!parsed.success) return;
    const lines = parsed.data.content.map((line) =>
      line.map((item) => (item.tag === "at" ? at(item.user_id ?? "") : (item.text ?? ""))).join("")
    );
    value = [parsed.data.title, ...lines].join("\n");
  } else return;
  if (!own || found.size) return value.trim();
}

const reference = z.object({
  message_id: id,
  chat_id: id.optional(),
  thread_id: optionalId,
  upper_message_id: optionalId,
  deleted: z.boolean().optional(),
  msg_type: z.string(),
  sender: z.object({ id }).optional(),
  body: z.object({ content: z.string() }).optional()
});
const messages = z.object({ code: z.literal(0), data: z.object({ items: z.array(reference) }) });
const chatInfo = z.object({ code: z.literal(0), data: z.object({ name: z.string() }) });
const memberInfo = z.object({
  code: z.literal(0),
  data: z.object({ user: z.object({ open_id: id, name: z.string() }) })
});
function label(name: string | undefined, identifier: string) {
  const safe = name
    ?.replace(/[\p{C}\p{Zl}\p{Zp}<>]/gu, "")
    .trim()
    .slice(0, 80);
  return safe ? safe + " (" + identifier + ")" : identifier;
}

export function feishuGroups(
  io: Session,
  get: (path: string, signal: AbortSignal) => Promise<unknown>,
  reply: GroupAdapter["reply"]
) {
  let self: string | undefined;
  async function receive(raw: unknown) {
    const packet = z.object({ header, event: z.unknown() }).safeParse(raw);
    if (!packet.success || packet.data.header.app_id !== io.keys.appId) return;
    const { header: h, event } = packet.data;
    if (h.event_type === "im.chat.member.bot.deleted_v1" || h.event_type === "im.chat.disbanded_v1") {
      const chat = removed.safeParse(event);
      if (chat.success) io.group({ removed: true, chat: chat.data.chat_id, id: h.event_id });
      return;
    }
    if (h.event_type !== "im.message.receive_v1") return;
    const parsed = groupEvent.safeParse(event);
    if (!parsed.success) return;
    const { message: m, sender } = parsed.data;
    const peer = sender.sender_id.open_id;
    if (!io.acceptsGroup(m.chat_id, peer)) return;
    const mentions = m.mentions.flatMap((value) => {
      const entry = mention.safeParse(value);
      return entry.success && entry.data.mentioned_type !== "user" ? [entry.data] : [];
    });
    if (!mentions.length) return;
    // Fetch lazily. A private-only bot never depends on this endpoint.
    self ??= botInfo.parse(await get("/bot/v3/info", io.signal)).bot.open_id;
    if (peer === self) return;
    const own = new Set(mentions.filter((item) => item.id.open_id === self).map((item) => item.key));
    if (!own.size) return;
    const text = content(m.message_type, m.content, own);
    if (!text) return;
    io.group({
      id: m.message_id,
      chat: m.chat_id,
      topic: m.thread_id ?? "",
      peer,
      text,
      reply: m.parent_id,
      forwarded: Boolean(m.forwarded || m.is_forwarded || m.merge_forward !== undefined)
    });
  }

  // A name or an explicitly quoted message can be unavailable with @-only scopes.
  // Never fall back to listing the thread, the chat's members or its history.
  async function optional(path: string, signal: AbortSignal) {
    try {
      return await get(path, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof Rejected))
        console.warn(channelProblem(error, "[channels] 暂时无法补全飞书群消息信息"));
      return undefined;
    }
  }
  const adapter: GroupAdapter = {
    reply,
    async describe(m, signal) {
      const [chat, member] = await Promise.all([
        optional("/im/v1/chats/" + m.chat, signal),
        optional("/contact/v3/users/" + m.peer + "?user_id_type=open_id", signal)
      ]);
      const user = memberInfo.safeParse(member).data?.data.user;
      return {
        chat: label(chatInfo.safeParse(chat).data?.data.name, m.chat),
        author: label(user?.open_id === m.peer ? user.name : undefined, m.peer)
      };
    },
    async quote(m, signal) {
      if (!m.reply) return [];
      const result = messages.safeParse(
        await optional("/im/v1/messages/" + m.reply + "?user_id_type=open_id", signal)
      );
      if (!result.success) return [];
      const { items } = result.data.data;
      const root = items.find((item) => item.message_id === m.reply);
      if (
        !root ||
        root.upper_message_id ||
        root.deleted ||
        root.chat_id !== m.chat ||
        (root.thread_id ?? "") !== m.topic
      )
        return [];
      const forwarded = root.msg_type === "merge_forward";
      const quotes: Quotation[] = [];
      for (const item of items) {
        if (forwarded ? item.upper_message_id !== root.message_id : item !== root) continue;
        if (
          item.deleted ||
          !item.sender ||
          !item.body ||
          (item.chat_id && item.chat_id !== m.chat) ||
          (item.thread_id && item.thread_id !== m.topic)
        )
          continue;
        const text = content(item.msg_type, item.body.content);
        if (text) quotes.push({ author: item.sender.id, text: text.slice(0, 2000), forwarded });
        if (quotes.length === 8) break;
      }
      return quotes;
    }
  };
  return { adapter, receive };
}
