import { z } from "zod";
import {
  api,
  channelProblem,
  Rejected,
  type GroupAdapter,
  type GroupEvent,
  type Session
} from "./transport.js";

const channel = z.string().regex(/^[CG][A-Z0-9]{1,255}$/);
const user = z.string().regex(/^[UW][A-Z0-9]{1,255}$/);
const ts = z.string().regex(/^\d+\.\d+$/);
const exit = z.object({
  type: z.enum(["member_left_channel", "channel_left", "group_left", "channel_deleted", "group_deleted"]),
  channel,
  user: user.optional(),
  event_ts: z.string().optional()
});
const mention = z.object({
  type: z.enum(["app_mention", "message"]),
  channel,
  channel_type: z.enum(["channel", "group"]).optional(),
  ts,
  thread_ts: ts.optional(),
  text: z.string().min(1),
  user,
  user_profile: z.object({ display_name: z.string().optional() }).optional(),
  bot_id: z.never().optional(),
  bot_profile: z.never().optional(),
  app_id: z.never().optional(),
  hidden: z.literal(false).optional(),
  edited: z.never().optional(),
  subtype: z.literal("thread_broadcast").optional(),
  forwarded: z.unknown().optional(),
  attachments: z.array(z.unknown()).optional()
});

export function slackText(text: string) {
  return text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

export function slackGroup(self: string, raw: unknown, eventId?: string): GroupEvent | undefined {
  const left = exit.safeParse(raw).data;
  if (left) {
    if (left.type === "member_left_channel" && left.user !== self) return;
    if ((left.type === "channel_left" || left.type === "group_left") && left.user && left.user !== self)
      return;
    const receipt = eventId ?? left.event_ts;
    return { removed: true, chat: left.channel, id: receipt ? "removed/" + receipt : undefined };
  }
  const m = mention.safeParse(raw).data;
  if (!m || m.user === self || (m.type === "message" && !m.channel_type)) return;
  // Verify the raw tag first. An escaped example in plain text is not a mention.
  const text = m.text.replace(/<@([UW][A-Z0-9]+)(?:\|[^<>\r\n]+)?>/g, (tag: string, target: string) =>
    target === self ? " " : tag
  );
  if (text === m.text || !text.trim()) return;
  return {
    // Socket envelopes, event ids and event_ts differ across app_mention and message.*.
    // Slack's ts is the id shared by both deliveries within this channel.
    id: m.ts,
    chat: m.channel,
    peer: m.user,
    // The first reply creates a thread under the top-level mention itself.
    topic: m.thread_ts ?? m.ts,
    text: slackText(text.trim()),
    forwarded: Boolean(m.forwarded || m.attachments?.length),
    details: { author: m.user_profile?.display_name }
  };
}

const conversationInfo = z.object({
  ok: z.literal(true),
  channel: z.object({ id: channel, name: z.string() })
});
const memberInfo = z.object({
  ok: z.literal(true),
  user: z.object({
    id: user,
    name: z.string().trim().optional(),
    real_name: z.string().trim().optional(),
    profile: z
      .object({ real_name: z.string().trim().optional(), display_name: z.string().trim().optional() })
      .optional()
  })
});

export function slackGroups(io: Session, token: string, publish: GroupAdapter["reply"]): GroupAdapter {
  async function info(path: string, signal: AbortSignal) {
    try {
      return await api(
        io,
        "https://slack.com/api/" + path,
        {
          headers: { Authorization: "Bearer " + token },
          signal
        },
        5000
      );
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof Rejected))
        console.warn(channelProblem(error, "[channels] 暂时无法补全 Slack 频道信息"));
      return undefined;
    }
  }
  return {
    reply(address, body, signal) {
      // Deliver pending pre-thread replies under their original parent as well.
      return publish({ ...address, topic: address.topic || address.parent }, body, signal);
    },
    async describe(m, signal) {
      const [chat, member] = await Promise.all([
        info("conversations.info?channel=" + encodeURIComponent(m.chat), signal),
        info("users.info?user=" + encodeURIComponent(m.peer), signal)
      ]);
      const room = conversationInfo.safeParse(chat).data?.channel;
      const person = memberInfo.safeParse(member).data?.user;
      return {
        chat: room?.id === m.chat ? room.name : undefined,
        author:
          person?.id === m.peer
            ? person.real_name || person.profile?.real_name || person.profile?.display_name || person.name
            : undefined
      };
    }
  };
}
