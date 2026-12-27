import { z } from "zod";
import type { Outcome } from "./records.js";
import { slackText, slackGroup, slackGroups } from "./slack-groups.js";
import { api, listen, post, type Provider } from "./transport.js";

const base = "https://slack.com/api/";
const id = z.string().min(1).max(256);
const ts = z.string().regex(/^\d+\.\d+$/);
const identity = z.object({ ok: z.literal(true), team_id: id, user_id: id, bot_id: id });
const connected = z.object({ ok: z.literal(true), url: z.string() });
const envelope = z.object({
  type: id,
  envelope_id: id.optional(),
  payload: z.unknown().optional(),
  connection_info: z.object({ app_id: id }).optional()
});
const callback = z.object({
  type: z.literal("event_callback"),
  team_id: id,
  api_app_id: id,
  authorizations: z.array(z.object({ user_id: id, is_bot: z.boolean(), team_id: id.nullish() })).optional(),
  event_id: id.optional(),
  event: z.unknown()
});
const direct = z.object({
  type: z.literal("message"),
  channel_type: z.literal("im"),
  channel: z.string().regex(/^D[A-Z0-9]+$/),
  ts,
  user: id,
  thread_ts: ts.optional(),
  text: z.string().default(""),
  bot_id: z.never().optional(),
  bot_profile: z.never().optional(),
  app_id: z.never().optional(),
  subtype: z.literal("file_share").optional(),
  hidden: z.literal(false).optional(),
  files: z.array(z.unknown()).optional(),
  attachments: z.array(z.unknown()).max(0).optional(),
  edited: z.never().optional(),
  forwarded: z.never().optional()
});
const posted = z.object({
  ok: z.boolean(),
  channel: id.optional(),
  ts: ts.optional(),
  error: z.string().optional()
});
const limited = z.object({ ok: z.literal(false), error: z.enum(["ratelimited", "rate_limited"]) });

export const slack: Provider = {
  id: "slack",
  name: "Slack",
  limit: 3900,
  replyTo: (target) => `请在${target}的线程里单独回复`,
  hint: "在同一个 Slack 应用开启 Socket Mode 和 App Home 私信，订阅 message.im，安装到本人工作区。",
  fields: [
    { key: "appToken", label: "App-Level Token (xapp)", secret: true },
    { key: "botToken", label: "Bot User OAuth Token (xoxb)", secret: true }
  ],
  async run(io) {
    const { appToken, botToken } = io.keys;
    const bot = identity.parse(await api(io, base + "auth.test", post({}, botToken)));
    const connection = connected.parse(await api(io, base + "apps.connections.open", post({}, appToken)));
    const url = new URL(connection.url);
    if (!url.hostname.endsWith(".slack.com") || url.username || url.password)
      throw new Error("无效的 Slack 网关");
    const publish = async (
      address: { chat: string; topic?: string },
      text: string,
      signal: AbortSignal
    ): Promise<Outcome> => {
      const receipt = posted.parse(
        await api(
          // A new Socket Mode URL must not cancel the independent HTTP receipt.
          // Revoking the binding or stopping Queen still aborts this send.
          { network: io.network, signal },
          base + "chat.postMessage",
          post(
            {
              channel: address.chat,
              ...(address.topic ? { thread_ts: ts.parse(address.topic), reply_broadcast: false } : {}),
              text: text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
              mrkdwn: false,
              parse: "none",
              unfurl_links: false,
              unfurl_media: false
            },
            botToken
          ),
          15000,
          undefined,
          (value) => limited.safeParse(value).success
        )
      );
      if (
        !receipt.ok &&
        receipt.error &&
        !["internal_error", "fatal_error", "request_timeout"].includes(receipt.error)
      )
        return { state: "failed" };
      return receipt.ok && receipt.channel === address.chat && receipt.ts
        ? { state: "sent", message: receipt.ts }
        : { state: "unknown" };
    };
    let app: string | undefined;
    let started = 0,
      previous = 0;
    await listen(io, connection.url, {
      open() {
        started = previous = Date.now();
      },
      interval: 5000,
      keepAlive: { pingTimeout: 35000, pongTimeout: 20000 },
      heartbeat() {
        const now = Date.now();
        if (!app && now - started >= 15000) throw new Error("Slack 登录超时");
        // Timers stop while the host sleeps. Rotate the URL on wake, even if the
        // OS still reports OPEN. Also refresh periodically without a close event.
        if (now < previous || now - previous >= 15000 || now - started >= 600000) return "reconnect";
        previous = now;
      },
      async message(data, send) {
        if (typeof data !== "string" || data.length > 1024 * 1024) throw new Error("无效的 Slack 消息");
        const frame = envelope.parse(JSON.parse(data));
        if (frame.type === "disconnect") throw new Error("Slack 请求重连");
        if (frame.type === "hello") {
          app = id.parse(frame.connection_info?.app_id);
          io.ready(
            JSON.stringify([app, bot.team_id, bot.bot_id]),
            publish,
            slackGroups(io, botToken, publish)
          );
          return;
        }
        if (!app) throw new Error("Slack 尚未就绪");
        if (!frame.envelope_id) return;
        if (frame.type === "events_api") {
          const payload = callback.safeParse(frame.payload);
          if (payload.success) {
            const { team_id, api_app_id, event, event_id, authorizations } = payload.data;
            if (
              team_id === bot.team_id &&
              api_app_id === app &&
              (!authorizations ||
                authorizations.some(
                  (a) => a.is_bot && a.user_id === bot.user_id && (!a.team_id || a.team_id === bot.team_id)
                ))
            ) {
              const dm = direct.safeParse(event).data;
              if (dm && dm.user !== bot.user_id) {
                await io.accept({
                  id: dm.ts,
                  chat: dm.channel,
                  peer: dm.user,
                  text: slackText(dm.text),
                  media: Boolean(dm.files?.length || dm.subtype) || !dm.text.trim(),
                  reply: dm.thread_ts === dm.ts ? undefined : dm.thread_ts
                });
              } else {
                const group = slackGroup(bot.user_id, event, event_id);
                if (group) io.group(group);
              }
            }
          }
        }
        send(JSON.stringify({ envelope_id: frame.envelope_id }));
      }
    });
  }
};
