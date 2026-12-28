import { z } from "zod";
import { choices, type Presentation } from "./presentation.js";
import { plainMarkdown, slackBlocks } from "./markdown.js";
import type { Outcome } from "./records.js";
import { slackText, slackGroup, slackGroups } from "./slack-groups.js";
import { api, listen, post, Rejected, unsent, type Provider } from "./transport.js";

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
const action = z.object({
  type: z.literal("block_actions"),
  api_app_id: id,
  team: z.object({ id }),
  user: z.object({ id }),
  container: z.object({
    type: z.literal("message"),
    channel_id: z.string().regex(/^D[A-Z0-9]+$/),
    message_ts: ts
  }),
  actions: z
    .array(
      z.object({
        type: z.literal("button"),
        action_id: z.string().regex(/^queen_choice_\d+$/),
        value: z.string().max(64)
      })
    )
    .length(1)
});
function blocks(text: string, view?: Presentation) {
  if (!view) return;
  if (view.kind === "markdown") return slackBlocks(text);
  const result: unknown[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 2950, text.length);
    if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    result.push({ type: "section", text: { type: "plain_text", text: text.slice(start, end) } });
    start = end;
  }
  if (view.kind === "question")
    result.push({
      type: "actions",
      elements: choices(view).map(({ text, value }, i) => ({
        type: "button",
        action_id: "queen_choice_" + String(i + 1),
        value,
        text: { type: "plain_text", text }
      }))
    });
  return result;
}

const posted = z.object({
  ok: z.boolean(),
  channel: id.optional(),
  ts: ts.optional(),
  error: z.string().optional()
});
const limited = z.object({ ok: z.literal(false), error: z.enum(["ratelimited", "rate_limited"]) });

export const slack: Provider = {
  id: "slack",
  markdown: true,
  workCards: true,
  replyHint:
    "Slack direct message. Use concise Markdown and compact tables. Work questions include buttons. Ask the owner to reply in the notification thread when a quote is needed.",
  name: "Slack",
  limit: 3900,
  replyTo: (target) => `请在${target}的线程里单独回复`,
  hint: "在同一个 Slack 应用开启 Socket Mode 和 App Home 私信，订阅 message.im，安装到本人工作区。",
  fields: [
    { key: "appToken", label: "App-Level Token (xapp)", secret: true },
    { key: "botToken", label: "Bot User OAuth Token (xoxb)", secret: true }
  ],
  async sendFile(io, address, { name, bytes }) {
    const call = (method: string, body: unknown) =>
      api(
        io,
        base + method,
        body instanceof URLSearchParams
          ? { method: "POST", headers: { Authorization: "Bearer " + io.keys.botToken }, body }
          : post(body, io.keys.botToken),
        30000,
        undefined,
        (value) => limited.safeParse(value).success
      );
    let file: string;
    try {
      const ticket = z
        .object({ ok: z.literal(true), file_id: id, upload_url: z.string() })
        .safeParse(
          await call(
            "files.getUploadURLExternal",
            new URLSearchParams({ filename: name, length: String(bytes.length) })
          )
        );
      if (!ticket.success) return { state: "failed" };
      file = ticket.data.file_id;
      const url = new URL(ticket.data.upload_url);
      if (
        url.origin !== "https://files.slack.com" ||
        !url.pathname.startsWith("/upload/") ||
        url.username ||
        url.password
      )
        return { state: "failed" };
      // The upload URL is signed. Never pass an OAuth token to storage or follow redirects.
      await api(
        io,
        url.href,
        {
          method: "POST",
          body: new Uint8Array(bytes),
          headers: { "Content-Type": "application/octet-stream" }
        },
        60000,
        (text) => text
      );
    } catch (error) {
      if (error instanceof Rejected) throw error;
      return unsent(error);
    }
    const result = z.object({ ok: z.boolean(), files: z.array(z.object({ id })).optional() }).parse(
      await call("files.completeUploadExternal", {
        files: [{ id: file, title: name }],
        channel_id: address.chat
      })
    );
    if (!result.ok) return { state: "failed" };
    return result.files?.some((item) => item.id === file) ? { state: "sent" } : { state: "unknown" };
  },
  async run(io) {
    const { appToken, botToken } = io.keys;
    const scopes = new Set<string>();
    const bot = identity.parse(
      await api(io, base + "auth.test", post({}, botToken), 15000, undefined, undefined, (headers) => {
        for (const scope of (headers.get("x-oauth-scopes") ?? "").split(",")) scopes.add(scope.trim());
      })
    );
    const connection = connected.parse(await api(io, base + "apps.connections.open", post({}, appToken)));
    const url = new URL(connection.url);
    if (!url.hostname.endsWith(".slack.com") || url.username || url.password)
      throw new Error("无效的 Slack 网关");
    const publish = async (
      address: { chat: string; topic?: string },
      text: string,
      signal: AbortSignal,
      view?: Presentation
    ): Promise<Outcome> => {
      const edit = view?.kind === "update" ? view.message : undefined;
      const layout = blocks(text, view);
      const receipt = posted.parse(
        await api(
          // A new Socket Mode URL must not cancel the independent HTTP receipt.
          // Revoking the binding or stopping Queen still aborts this send.
          { network: io.network, signal },
          base + (edit ? "chat.update" : "chat.postMessage"),
          post(
            {
              channel: address.chat,
              ...(edit ? { ts: edit } : {}),
              ...(layout ? { blocks: layout } : {}),
              ...(address.topic ? { thread_ts: ts.parse(address.topic), reply_broadcast: false } : {}),
              text: text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
              mrkdwn: false,
              parse: "none",
              ...(!edit ? { unfurl_links: false, unfurl_media: false } : {})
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
        !edit &&
        layout &&
        receipt.error &&
        ["invalid_blocks", "invalid_blocks_format", "msg_too_long"].includes(receipt.error)
      ) {
        const fallback = await publish(
          address,
          view?.kind === "markdown" ? plainMarkdown(text, slack.limit) : text,
          signal
        );
        return fallback.state === "sent" ? { ...fallback, plain: true } : fallback;
      }
      if (edit && receipt.ok) return { state: "sent" };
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
            (address, text, signal, _reserve, view) => publish(address, text, signal, view),
            slackGroups(io, botToken, publish),
            scopes.has("files:write")
          );
          return;
        }
        if (!app) throw new Error("Slack 尚未就绪");
        if (!frame.envelope_id) return;
        if (frame.type === "interactive") {
          const press = action.safeParse(frame.payload).data;
          if (press && press.api_app_id === app && press.team.id === bot.team_id) {
            const button = press.actions[0];
            if (button.action_id === "queen_choice_" + button.value.split("/")[1]) {
              await io.choose({
                chat: press.container.channel_id,
                peer: press.user.id,
                message: press.container.message_ts,
                value: button.value
              });
            }
          }
        } else if (frame.type === "events_api") {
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
