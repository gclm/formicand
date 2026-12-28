import { imageSize } from "image-size";
import { z } from "zod";
import type { Outcome } from "./records.js";
import { choices, type Presentation } from "./presentation.js";
import { plainMarkdown, telegramHtml } from "./markdown.js";
import { api, post, Rejected, withButtonFallback, type Provider } from "./transport.js";
import { telegramGroup } from "./telegram-groups.js";

const id = z.number().int().positive();
const me = z.object({
  ok: z.literal(true),
  result: z.object({ id, is_bot: z.literal(true), username: z.string().optional() })
});
const batch = z.object({
  ok: z.literal(true),
  result: z.array(
    z.object({
      update_id: z.number().int().nonnegative(),
      message: z.unknown().optional(),
      callback_query: z.unknown().optional(),
      my_chat_member: z.unknown().optional()
    })
  )
});
const callback = z.object({
  id: z.string().min(1),
  from: z.object({ id, is_bot: z.literal(false) }),
  message: z.object({
    message_id: id,
    chat: z.object({ id, type: z.literal("private") }),
    from: z.object({ id })
  }),
  data: z.string().min(1).max(64)
});
const direct = z.object({
  message_id: id,
  chat: z.object({ id, type: z.literal("private") }),
  from: z.object({ id, is_bot: z.literal(false) }),
  text: z.string().optional(),
  reply_to_message: z
    .object({
      message_id: id,
      chat: z.object({ id: z.number().int() }).optional(),
      from: z.object({ id }).optional()
    })
    .optional(),
  forward_origin: z.never().optional(),
  forward_date: z.never().optional(),
  forward_from: z.never().optional(),
  forward_from_chat: z.never().optional(),
  forward_sender_name: z.never().optional(),
  is_automatic_forward: z.never().optional(),
  sender_chat: z.never().optional(),
  via_bot: z.never().optional(),
  sender_business_bot: z.never().optional(),
  business_connection_id: z.never().optional(),
  guest_query_id: z.never().optional()
});
const receipt = z.object({
  ok: z.boolean(),
  result: z.object({ message_id: id }).optional(),
  error_code: z.number().optional()
});
const flood = z.object({ error_code: z.literal(429), parameters: z.object({ retry_after: id }).optional() });

function rateLimit(value: unknown) {
  const limit = flood.safeParse(value);
  return limit.success ? (limit.data.parameters?.retry_after ?? 1) : false;
}

function photo(bytes: Buffer, mime: string) {
  if (!["image/jpeg", "image/png"].includes(mime) || bytes.length > 10000000) return false;
  try {
    const { width, height } = imageSize(bytes);
    return width + height <= 10000 && Math.max(width, height) <= 20 * Math.min(width, height);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return false;
    throw error;
  }
}

export const telegram: Provider = {
  id: "telegram",
  markdown: true,
  workCards: true,
  replyHint:
    "Telegram direct message. Use Markdown for emphasis, code, links and compact comparison tables. Background choices use inline buttons. Send viewable images as photos by default and use original mode for uncompressed files. Keep captions brief. Use numbered choices the owner can answer by text.",
  name: "Telegram",
  limit: 4000,
  captionLimit: 1024,
  hint: "用 @BotFather 创建专用机器人，关闭 webhook 和其他轮询，在私聊点「开始」。",
  fields: [{ key: "token", label: "Bot Token", secret: true }],
  async sendFile(io, address, { name, bytes, mimeType, original, caption }) {
    const preview = !original && photo(bytes, mimeType);
    const form = new FormData();
    form.set("chat_id", address.chat);
    if (caption) form.set("caption", caption);
    form.set(preview ? "photo" : "document", new Blob([new Uint8Array(bytes)], { type: mimeType }), name);
    const url =
      "https://api.telegram.org/bot" + io.keys.token + "/" + (preview ? "sendPhoto" : "sendDocument");
    const data = receipt.parse(
      await api(io, url, { method: "POST", body: form }, 60000, undefined, rateLimit)
    );
    if (!data.ok) return { state: "failed" };
    return data.result ? { state: "sent", message: String(data.result.message_id) } : { state: "unknown" };
  },
  async run(io) {
    const { token } = io.keys;
    if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new Error("无效的机器人令牌");
    const base = "https://api.telegram.org/bot" + token + "/";
    const bot = me.parse(await api(io, base + "getMe")).result;
    const send = async (
      address: { chat: string; topic?: string; parent?: string },
      text: string,
      signal: AbortSignal,
      view?: Presentation
    ): Promise<Outcome> => {
      // Service migrations preserve a room but do not map its old message numbers.
      const parent = Number(address.parent);
      if (view?.kind === "markdown") {
        const { rich, html } = telegramHtml(text);
        if (html) {
          try {
            const formatted = receipt.parse(
              await api(
                io,
                base + (rich ? "sendRichMessage" : "sendMessage"),
                post(
                  {
                    chat_id: Number(address.chat),
                    ...(rich
                      ? { rich_message: { html } }
                      : { text: html, parse_mode: "HTML", link_preview_options: { is_disabled: true } })
                  },
                  undefined,
                  signal
                ),
                15000,
                undefined,
                rateLimit
              )
            );
            if (formatted.ok)
              return formatted.result
                ? { state: "sent", message: String(formatted.result.message_id) }
                : { state: "unknown" };
            if (formatted.error_code !== 400 && formatted.error_code !== 404) return { state: "failed" };
          } catch (error) {
            if (!(error instanceof Rejected && (error.status === 400 || error.status === 404))) throw error;
          }
        }
        return send(address, plainMarkdown(text, telegram.limit), signal);
      }
      if (view?.kind === "update") {
        const updated = receipt.parse(
          await api(
            io,
            base + "editMessageText",
            post(
              {
                chat_id: Number(address.chat),
                message_id: Number(view.message),
                text,
                reply_markup: { inline_keyboard: [] },
                link_preview_options: { is_disabled: true }
              },
              undefined,
              signal
            ),
            15000,
            undefined,
            rateLimit
          )
        );
        return updated.ok ? { state: "sent" } : { state: "failed" };
      }
      const data = receipt.parse(
        await api(
          io,
          base + "sendMessage",
          post(
            {
              chat_id: Number(address.chat),
              ...(address.topic ? { message_thread_id: Number(address.topic) } : {}),
              ...(Number.isSafeInteger(parent) && parent > 0
                ? { reply_parameters: { message_id: parent } }
                : {}),
              text,
              ...(view?.kind === "question"
                ? {
                    reply_markup: {
                      inline_keyboard: choices(view).map((c) => [{ text: c.text, callback_data: c.value }])
                    }
                  }
                : {}),
              link_preview_options: { is_disabled: true }
            },
            undefined,
            signal
          ),
          15000,
          undefined,
          rateLimit
        )
      );
      if (!data.ok && data.error_code === 400 && view?.kind === "question")
        throw new Rejected("平台拒绝按钮", 400);
      if (!data.ok) return { state: "failed" };
      return data.result ? { state: "sent", message: String(data.result.message_id) } : { state: "unknown" };
    };
    io.ready(
      String(bot.id),
      withButtonFallback((address, text, signal, _reserve, view) => send(address, text, signal, view)),
      {
        reply: send
      }
    );
    let offset = Number(io.keys.offset) || 0;
    while (!io.signal.aborted) {
      const { result } = batch.parse(
        await api(
          io,
          base + "getUpdates",
          post({ offset, timeout: 25, allowed_updates: ["message", "my_chat_member", "callback_query"] }),
          35000
        )
      );
      if (!result.length) continue;
      let next = offset;
      for (const update of result) {
        next = Math.max(next, update.update_id + 1);
        const click = callback.safeParse(update.callback_query).data;
        if (click) {
          const m = click.message;
          const text =
            m.from.id === bot.id && m.chat.id === click.from.id
              ? await io.choose({
                  peer: String(click.from.id),
                  chat: String(m.chat.id),
                  message: String(m.message_id),
                  value: click.data
                })
              : "此操作不可用";
          try {
            await api(io, base + "answerCallbackQuery", post({ callback_query_id: click.id, text }), 2500);
          } catch (error) {
            // An expired callback must not hold up a durable answer or later updates.
            io.signal.throwIfAborted();
            if (!(error instanceof Rejected)) console.error("[telegram] 按钮回执未确认");
          }
          continue;
        }
        const parsed = direct.safeParse(update.message);
        if (!parsed.success) {
          const event = telegramGroup(bot, update);
          if (event) io.group(event);
          continue;
        }
        const m = parsed.data;
        if (m.from.id !== m.chat.id) continue;
        const parent = m.reply_to_message;
        if (parent?.chat && parent.chat.id !== m.chat.id) continue;
        await io.accept({
          id: String(m.message_id),
          peer: String(m.from.id),
          chat: String(m.chat.id),
          text: m.text ?? "",
          media: !m.text?.trim(),
          reply: parent && (!parent.from || parent.from.id === bot.id) ? String(parent.message_id) : undefined
        });
      }
      // The next getUpdates request with a higher offset confirms all earlier updates.
      await io.save({ offset: String(next) });
      offset = next;
    }
  }
};
