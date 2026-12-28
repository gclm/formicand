import protobuf from "protobufjs";
import { z } from "zod";
import { choices, type Presentation } from "./presentation.js";
import { plainMarkdown } from "./markdown.js";
import { feishuGroups } from "./feishu-groups.js";
import type { Outcome } from "./records.js";
import { api, listen, post, Rejected, unsent, type Provider, type Session } from "./transport.js";

const host = "https://open.feishu.cn";
// Feishu's long-connection wire format (larksuite/oapi-sdk-go, ws/pbbp2).
// Keep the two uint64 correlation ids in protobuf's lossless representation.
const frame = protobuf
  .parse(
    `
  syntax = "proto2";
  message Header { required string key=1; required string value=2; }
  message Frame {
    required uint64 seqID=1; required uint64 logID=2;
    required int32 service=3; required int32 method=4;
    repeated Header headers=5; optional string encoding=6;
    optional string payloadType=7; optional bytes payload=8; optional string logIDNew=9;
  }`
  )
  .root.lookupType("Frame");
const id = z.string().min(1).max(256);
const endpoint = z.object({
  code: z.literal(0),
  data: z.object({
    URL: z.string(),
    ClientConfig: z.object({ PingInterval: z.number().int().min(1).max(600) }).optional()
  })
});
const event = z.object({
  header: z.object({ event_type: z.literal("im.message.receive_v1"), app_id: id }),
  event: z.object({
    sender: z.object({ sender_type: z.literal("user"), sender_id: z.object({ open_id: id }) }),
    message: z.object({
      message_id: id,
      chat_type: z.literal("p2p"),
      message_type: z.enum(["text", "image", "file", "audio", "media", "video", "sticker", "post"]),
      chat_id: id,
      content: z.string(),
      parent_id: z.string().optional(),
      forwarded: z.literal(false).optional(),
      is_forwarded: z.literal(false).optional(),
      merge_forward: z.never().optional()
    })
  })
});
const action = z.object({
  header: z.object({ event_type: z.literal("card.action.trigger"), app_id: id, event_id: id }),
  event: z.object({
    operator: z.object({ open_id: id }),
    action: z.object({ tag: z.literal("button"), value: z.object({ choice: z.string().max(64) }) }),
    context: z.object({ open_chat_id: id, open_message_id: id })
  })
});

function feishuBody(text: string, view?: Presentation) {
  if (!view) return { msg_type: "text", content: JSON.stringify({ text }) };
  if (view.kind === "markdown") {
    const md = text
      .replace(/<(?=\/?at\b)/gi, "&lt;")
      .replace(/!\[([^\]]*)\]\((https?:\/\/[^)]+)\)/gi, "[$1]($2)");
    return { msg_type: "post", content: JSON.stringify({ zh_cn: { content: [[{ tag: "md", text: md }]] } }) };
  }
  const buttons =
    view.kind === "question"
      ? choices(view).map(({ text: label, value }) => ({
          tag: "button",
          text: { tag: "plain_text", content: label },
          type: "default",
          behaviors: [{ type: "callback", value: { choice: value } }]
        }))
      : [];
  return {
    msg_type: "interactive",
    content: JSON.stringify({
      schema: "2.0",
      config: { update_multi: true, enable_forward: false },
      body: { elements: [{ tag: "div", text: { tag: "plain_text", content: text } }, ...buttons] }
    })
  };
}

const payload = z.object({ text: z.string() });

async function receive(io: Session, raw: unknown, groups: ReturnType<typeof feishuGroups>) {
  const parsed = event.safeParse(raw);
  if (!parsed.success) return groups.receive(raw);
  if (parsed.data.header.app_id !== io.keys.appId) return;
  const { message, sender } = parsed.data.event;
  const media = message.message_type !== "text";
  const text = payload.safeParse(media ? { text: "" } : JSON.parse(message.content));
  if (!text.success) return;
  await io.accept({
    id: message.message_id,
    peer: sender.sender_id.open_id,
    chat: message.chat_id,
    text: text.data.text,
    media,
    reply: message.parent_id
  });
}

const tenant = z.object({ code: z.literal(0), tenant_access_token: id, expire: z.number().optional() });
const limited = (data: unknown) =>
  z.object({ code: z.union([z.literal(99991400), z.literal(99991403)]) }).safeParse(data).success;
const sent = z.object({ code: z.number(), data: z.object({ message_id: id }).nullish() });
async function accessToken(io: Pick<Session, "keys" | "network" | "signal">, signal: AbortSignal) {
  return tenant.parse(
    await api(
      io,
      host + "/open-apis/auth/v3/tenant_access_token/internal",
      post({ app_id: io.keys.appId, app_secret: io.keys.appSecret }, undefined, signal)
    )
  );
}
export const feishu: Provider = {
  id: "feishu",
  markdown: true,
  workCards: true,
  replyHint:
    "Feishu direct message. Use short replies, Markdown links, fenced code and compact tables. Queen renders background questions as cards with a numbered text alternative.",
  name: "飞书",
  limit: 3800,
  hint: "企业自建机器人用长连接接收消息，授权读取单聊和发送消息。群聊另开群 @ 权限，订阅移出和解散事件。绑定后在群里 @ 机器人说「启用」。",
  fields: [
    { key: "appId", label: "App ID" },
    { key: "appSecret", label: "App Secret", secret: true }
  ],
  async sendFile(io, address, { name, bytes, mimeType, original }) {
    const image = !original && bytes.length < 10000000 && ["image/jpeg", "image/png"].includes(mimeType);
    const type = image ? "image" : "file";
    const key = type + "_key";
    const form = new FormData();
    form.set(type + "_type", image ? "message" : "stream");
    if (!image) form.set("file_name", name);
    form.set(type, new Blob([new Uint8Array(bytes)], { type: mimeType }), name);
    let token: string;
    let resource: string;
    try {
      token = (await accessToken(io, io.signal)).tenant_access_token;
      const uploaded = await api(
        io,
        host + "/open-apis/im/v1/" + type + "s",
        {
          method: "POST",
          headers: { Authorization: "Bearer " + token },
          body: form
        },
        60000,
        undefined,
        limited
      );
      const handle = z.object({ code: z.literal(0), data: z.object({ [key]: id }) }).safeParse(uploaded);
      if (!handle.success) return { state: "failed" };
      resource = handle.data.data[key];
    } catch (error) {
      if (error instanceof Rejected) throw error;
      return unsent(error);
    }
    const result = sent.parse(
      await api(
        io,
        host + "/open-apis/im/v1/messages?receive_id_type=chat_id",
        post(
          { receive_id: address.chat, msg_type: type, content: JSON.stringify({ [key]: resource }) },
          token
        ),
        15000,
        undefined,
        limited
      )
    );
    if (result.code !== 0) return { state: "failed" };
    return result.data ? { state: "sent", message: result.data.message_id } : { state: "unknown" };
  },
  async run(io) {
    const { appId, appSecret } = io.keys;
    const { data } = endpoint.parse(
      await api(io, host + "/callback/ws/endpoint", post({ AppID: appId, AppSecret: appSecret }))
    );
    const url = new URL(data.URL);
    const service = Number(url.searchParams.get("service_id"));
    if (!url.hostname.endsWith(".feishu.cn") || !Number.isSafeInteger(service) || !service)
      throw new Error("无效的飞书长连接");
    let token = "";
    let expires = 0;
    let waiting = false;
    const parts = new Map<string, Map<number, Buffer>>();
    const ping = frame
      .encode({ seqID: 0, logID: 0, service, method: 0, headers: [{ key: "type", value: "ping" }] })
      .finish();
    async function authenticate(signal: AbortSignal) {
      if (Date.now() >= expires) {
        const auth = await accessToken(io, signal);
        token = auth.tenant_access_token;
        expires = Date.now() + Math.max(0, (auth.expire ?? 0) - 60) * 1000;
      }
      signal.throwIfAborted();
      return token;
    }
    async function send(
      path: string,
      fields: object,
      body: string,
      signal: AbortSignal,
      view?: Presentation
    ): Promise<Outcome> {
      let access: string;
      try {
        access = await authenticate(signal);
      } catch (error) {
        return unsent(error);
      }
      const root = host + "/open-apis/im/v1/messages";
      const rendered = feishuBody(body, view);
      if (view?.kind === "update") {
        const data = z
          .object({ code: z.number() })
          .parse(
            await api(
              io,
              root + "/" + encodeURIComponent(view.message),
              { ...post({ content: rendered.content }, access, signal), method: "PATCH" },
              15000,
              undefined,
              limited
            )
          );
        return data.code === 0 ? { state: "sent" } : { state: "failed" };
      }
      const payload = { ...fields, ...rendered };
      const plain = async (): Promise<Outcome> => {
        const outcome = await send(
          path,
          fields,
          view?.kind === "markdown" ? plainMarkdown(body, feishu.limit) : body,
          signal
        );
        return outcome.state === "sent" ? { ...outcome, plain: true } : outcome;
      };
      if (view && Buffer.byteLength(JSON.stringify(payload)) > 30000) return plain();
      let result: z.infer<typeof sent>;
      try {
        result = sent.parse(
          await api(io, root + path, post(payload, access, signal), 15000, undefined, limited)
        );
      } catch (error) {
        if (view && error instanceof Rejected && error.status === 400) return plain();
        throw error;
      }
      if (view && [230001, 230025, 230099, 200621, 200861].includes(result.code)) return plain();
      if (result.code !== 0) {
        expires = 0;
        return { state: "failed" };
      }
      return result.data ? { state: "sent", message: result.data.message_id } : { state: "unknown" };
    }
    const groups = feishuGroups(
      io,
      async (path, signal) => {
        const access = await authenticate(signal);
        return api(
          io,
          host + "/open-apis" + path,
          { headers: { Authorization: "Bearer " + access }, signal },
          5000
        );
      },
      (address, body, signal) =>
        send(
          "/" + encodeURIComponent(address.parent) + "/reply",
          {
            reply_in_thread: Boolean(address.topic),
            uuid: address.uuid
          },
          body,
          signal
        )
    );
    await listen(io, data.URL, {
      open() {
        io.ready(
          appId,
          (address, body, signal, _reserve, view) =>
            send("?receive_id_type=chat_id", { receive_id: address.chat }, body, signal, view),
          groups.adapter
        );
      },
      interval: (data.ClientConfig?.PingInterval ?? 120) * 1000,
      heartbeat(send) {
        if (waiting) throw new Error("飞书心跳超时");
        waiting = true;
        send(ping);
      },
      async message(raw, send) {
        if (!(raw instanceof ArrayBuffer) || raw.byteLength > 1024 * 1024) return;
        const item = frame.decode(new Uint8Array(raw)) as protobuf.Message & {
          method: number;
          headers: { key: string; value: string }[];
          payload: Uint8Array;
        };
        const h = new Map(item.headers.map((x) => [x.key, x.value]));
        if (item.method === 0) {
          if (h.get("type") === "pong") waiting = false;
          return;
        }
        if (item.method !== 1 || h.get("type") !== "event") return;
        let bytes = Buffer.from(item.payload);
        const sum = Number(h.get("sum") ?? 1);
        if (sum > 1) {
          const key = h.get("message_id");
          const index = Number(h.get("seq"));
          if (
            !key ||
            !Number.isInteger(sum) ||
            sum > 32 ||
            !Number.isInteger(index) ||
            index < 0 ||
            index >= sum ||
            parts.size > 32
          )
            throw new Error("无效的飞书消息分片");
          const chunks = parts.get(key) ?? new Map<number, Buffer>();
          parts.set(key, chunks);
          chunks.set(index, bytes);
          if (chunks.size !== sum) return;
          parts.delete(key);
          bytes = Buffer.concat(Array.from({ length: sum }, (_, i) => chunks.get(i) ?? Buffer.alloc(0)));
        }
        const start = Date.now();
        const event: unknown = JSON.parse(bytes.toString("utf8"));
        const click = action.safeParse(event).data;
        let data: string | undefined;
        if (click && click.header.app_id === appId) {
          const { operator, context, action } = click.event;
          const content = await io.choose({
            chat: context.open_chat_id,
            peer: operator.open_id,
            message: context.open_message_id,
            value: action.value.choice
          });
          data = Buffer.from(JSON.stringify({ toast: { type: "info", content } })).toString("base64");
        } else await receive(io, event, groups);
        item.headers.push({ key: "biz_rt", value: String(Date.now() - start) });
        item.payload = Buffer.from(JSON.stringify({ code: 200, data }));
        send(frame.encode(item).finish());
      }
    });
  }
};
