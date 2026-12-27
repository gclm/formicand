import { z } from "zod";
import type { GroupEvent } from "./transport.js";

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
  // A thread parent may itself have thread_ts === ts. Keep it in the channel.
  const topic = m.thread_ts && m.thread_ts !== m.ts ? m.thread_ts : "";
  return {
    // Socket envelopes, event ids and event_ts differ across app_mention and message.*.
    // Slack's ts is the id shared by both deliveries within this channel.
    id: m.ts,
    chat: m.channel,
    peer: m.user,
    topic,
    text: slackText(text.trim()),
    forwarded: Boolean(m.forwarded || m.attachments?.length),
    reply: topic || undefined,
    details: { author: m.user_profile?.display_name, threadRoot: Boolean(topic) }
  };
}
