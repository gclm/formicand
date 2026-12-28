import { sendMediaRange } from "../src/kit/attachments/media-range.js";
import { confirmPreview } from "../src/kit/attachments/preview-version.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { parseToolImageQuery, sendToolImage } from "../src/kit/tool-image.js";
import { attachmentPreview } from "../src/kit/attachments/preview.js";
import type { ComputerUse } from "../src/kit/computer/computer-use.js";
import { isLoopback } from "../src/kit/link/listener.js";
import { checkDeviceName, LinkError } from "../src/kit/link/link.js";
import { AgentTransitionError, localJoinFile } from "../src/kit/link/local.js";
import { RequestInputError } from "../src/kit/request-input-error.js";
import { attachedFiles, keepReference, queenAttachment, queenPaths } from "./brain/attachments.js";
import { parseChoice, parseMessageText } from "./brain/incoming.js";
import { brainPaths } from "./brain/launch.js";
import { saveUpload } from "./brain/uploads.js";
import { handleComputer } from "./computer.js";
import type { Device, Devices } from "./devices.js";
import { streamDirectory } from "./directory.js";
import type { AgentIdentity } from "./identity.js";
import { ModelFieldError } from "./model.js";
import type { Nodes } from "./nodes.js";
import type { PairingCodes } from "./pairing.js";
import { svgQr } from "./qr.js";
import { writePrivate } from "./secrets.js";
import type { Channels } from "./channels/hub.js";
import type { GitHub } from "./channels/github.js";
import type { AgentStatus } from "./service.js";
import { streamEvents, type EventSources } from "./service-events.js";
import { settingsAnswer, type SettingsHome } from "./settings.js";
import { copyDelivery, deliveryFile } from "./work-files.js";
import { tailscaleName } from "./tailscale.js";

function json(response: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  // A fixed length keeps the reply plain for the native programs' small HTTP readers.
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text)
  });
  response.end(text);
}

/** The native menu also probes the control channel while Queen holds the lock. */
export function serviceUnavailable(response: ServerResponse) {
  response.setHeader("connection", "close");
  json(response, 503, { error: "Queen 正在启动或退出，请稍后重试" });
}

const BODY_LIMIT = 64 * 1024;

async function readBytes(request: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new RequestInputError("请求内容太大");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** The JSON object a request carries. */
async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const bytes = await readBytes(request, BODY_LIMIT);
  let body: unknown;
  try {
    body = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) throw new RequestInputError("请求内容不是 JSON");
    throw error;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body))
    throw new RequestInputError("请求内容须为 JSON 对象");
  return body as Record<string, unknown>;
}

/** A device's name from a request, which says what is wrong with one that will not do. */
function givenName(raw: unknown): string {
  try {
    return checkDeviceName(raw);
  } catch (error) {
    if (error instanceof LinkError) throw new RequestInputError(error.message);
    throw error;
  }
}

const CONVERSATION = /^\/conversations\/([^/?]+)$/;
const SCOPED = /^\/conversations\/([^/?]+)(\/(?:brain|proposals|jobs|computer|works)(?:\/.*)?)$/;
const WORK_COPY = /^\/works\/([0-9a-f-]{36})\/copy$/;
const WORK_ITEM = /^\/works\/([0-9a-f-]{36})$/;
const WORK_ACTION = /^\/works\/([0-9a-f-]{36}\/(?:message|answer|stop|check|redeliver|retry-message))$/;
const WORK_FILE = /^\/works\/([0-9a-f-]{36}\/files\/[0-9a-f-]{36})(?:\?.*)?$/;
const PROPOSAL_ANSWER = /^\/proposals\/(\d+)\/answer$/;
const DEVICE = /^\/devices\/([0-9a-f]{4}(?:-[0-9a-f]{4}){3})$/;
const DEVICE_NAME = /^\/devices\/([0-9a-f]{4}(?:-[0-9a-f]{4}){3})\/name$/;
const DEVICE_RESOURCES = /^\/devices\/([0-9a-f]{4}(?:-[0-9a-f]{4}){3})\/resources$/;
const MEMORY = /^\/memory\/([^/?]+)$/;
/** The owner's other computers, as the asking one links to them itself; and where that one is reached. */
const DIRECTORY = /^\/computers$/;
const REACH = /^\/computers\/self$/;
const SKILL_CHANGE = /^\/skills\/(preview|preview-archive|install|enabled|delete)$/;
const MCP_CHANGE = /^\/mcp\/(save|import|test|check|enabled|exposure|remove)$/;

/**
 * What a paired device may ask over its link. Issuing pairing codes,
 * answering a device that wants to pair and adding this machine's own
 * desktop stay with this machine, as do the
 * routes the brain's own tools call, other computers' projects among them.
 */
const DEVICE_ROUTES: [string, RegExp][] = [
  ["GET", /^\/conversations$/],
  ["PUT", CONVERSATION],
  ["GET", /^\/status$/],
  ["GET", /^\/model$/],
  ["PUT", /^\/model$/],
  ["POST", /^\/model\/test$/],
  ["GET", /^\/model\/thinking$/],
  ["PUT", /^\/model\/thinking$/],
  ["POST", /^\/model\/list$/],
  ["GET", /^\/search$/],
  ["PUT", /^\/search$/],
  ["GET", /^\/profile$/],
  ["PUT", /^\/profile$/],
  ["GET", /^\/(?:skills|mcp)$/],
  ["POST", SKILL_CHANGE],
  ["POST", MCP_CHANGE],
  ["GET", /^\/memory$/],
  ["GET", MEMORY],
  ["PUT", MEMORY],
  ["DELETE", MEMORY],
  ["GET", /^\/update$/],
  ["PUT", /^\/update$/],
  ["POST", /^\/update\/(?:check|install)$/],
  ["GET", /^\/brain$/],
  ["GET", /^\/brain\/events$/],
  ["GET", /^\/brain\/history$/],
  ["POST", /^\/brain\/messages$/],
  ["POST", /^\/brain\/files\?/],
  ["GET", /^\/brain\/paths\?/],
  ["GET", /^\/brain\/preview\?/],
  ["GET", /^\/brain\/tool-image\?/],
  ["POST", /^\/brain\/retry$/],
  ["POST", /^\/brain\/stop$/],
  ["GET", /^\/proposals$/],
  ["POST", PROPOSAL_ANSWER],
  ["GET", /^\/devices$/],
  ["GET", DIRECTORY],
  ["PUT", REACH],
  ["GET", DEVICE_RESOURCES],
  ["GET", /^\/works$/],
  ["GET", WORK_ITEM],
  ["GET", WORK_FILE],
  ["POST", WORK_ACTION],
  // The legacy job operations remain private to the brain.
  ["GET", /^\/jobs\/[^/?]+\/reply$/],
  // Every computer with a client is the owner's, so any of them may name or remove any other, as on this machine.
  ["PUT", DEVICE_NAME],
  ["DELETE", DEVICE]
];

/**
 * Whether a paired device may ask this. A server is worked in and given work;
 * all it may ask is whether the versions match, who may work in it, and to be
 * removed itself.
 */
function deviceMay(device: Device, request: IncomingMessage, target: string): boolean {
  if (device.kind === "server")
    return (
      (request.method === "GET" && (request.url === "/status" || DIRECTORY.test(request.url ?? ""))) ||
      (request.method === "PUT" && REACH.test(request.url ?? "")) ||
      (request.method === "DELETE" && request.url === `/devices/${device.id}`)
    );
  return (
    DEVICE_ROUTES.some(([method, path]) => request.method === method && path.test(target)) ||
    CHANNEL_ROUTES.some(
      ([method, path]) =>
        request.method === method &&
        (typeof path === "string" ? request.url === path : path.test(request.url ?? ""))
    )
  );
}

/** The running service's parts, which the routes act on. */
export interface ServiceParts extends EventSources {
  status: AgentStatus;
  channels: Channels;
  github: GitHub;
  loadSelf: () => Promise<AgentIdentity>;
  settings: SettingsHome;
  pairing: PairingCodes;
  devices: Devices;
  nodes: Nodes;
  computer: ComputerUse;
}

interface Ask {
  request: IncomingMessage;
  response: ServerResponse;
  /** The device asking, and where its link comes from; undefined for this machine. */
  sender: ReturnType<ServiceParts["link"]["senderOf"]>;
  /** What the path names, such as a device's id. */
  id: string;
  query: URLSearchParams;
  body(): Promise<Record<string, unknown>>;
  reply(status: number, body: unknown): void;
}

type Route = (at: ServiceParts, ask: Ask) => Promise<void> | void;

/** Answer with what came over a link to another computer, or say that it could not be reached. */
async function replyFromLink({ reply }: Ask, read: () => Promise<unknown>) {
  try {
    reply(200, await read());
  } catch (error) {
    if (!(error instanceof LinkError)) throw error;
    reply(502, { error: error.message });
  }
}

/** Who a message in the conversation comes from. */
const owner = ({ sender }: Ask) => ({ from: "owner", via: sender ? "client" : "terminal" }) as const;

/**
 * Only this machine reaches this route, and only its owner can open the local
 * channel, so the device is added without a code or a question; it then
 * connects over loopback like any paired device.
 */
const addLocalDevice: Route = async ({ status, link, loadSelf, devices }, { body: read, reply }) => {
  const body = await read();
  const publicKey = typeof body.publicKey === "string" ? Buffer.from(body.publicKey, "base64url") : undefined;
  if (publicKey?.length !== 32 || publicKey.toString("base64url") !== body.publicKey)
    throw new RequestInputError("publicKey 须为 32 字节 X25519 公钥的 base64url");
  const name = givenName(body.name);
  // A device this Queen cannot hold to what it is must not become one that may do anything.
  if (body.kind !== undefined && body.kind !== "server")
    throw new RequestInputError("不认识这种设备，请升级 Queen");
  const port = link.port;
  if (port === undefined) return reply(503, { error: "Queen 没能在本机监听设备连接" });
  // The key first, so a keychain that refuses leaves no device behind.
  const self = await loadSelf();
  const device = await devices.add(publicKey, name, body.kind);
  link.emit("presence");
  await writePrivate(
    localJoinFile(status.home),
    Buffer.from(JSON.stringify({ publicKey: self.publicKey, port }))
  );
  console.error(`[link] 本机桌面端已接入：${device.name}（${device.id}）`);
  reply(200, {
    device: { id: device.id, name: device.name },
    agent: { publicKey: self.publicKey, fingerprint: self.fingerprint },
    port,
    version: status.version
  });
};

const renameDevice: Route = async ({ devices, link, conversations }, { id, body, reply }) => {
  const { name } = await body();
  // An empty name gives it back its own.
  const device = await conversations.renameDevice(devices, id, name === "" ? undefined : givenName(name));
  if (!device) return reply(404, { error: "没有这台设备" });
  link.emit("presence");
  reply(200, { device: { id, name: device.name } });
};

const removeDevice: Route = async ({ devices, link }, { id, reply }) => {
  if (!(await devices.remove(id))) return reply(404, { error: "没有这台设备" });
  link.emit("presence");
  // A device removing itself hears the answer before its link closes.
  reply(200, { removed: id });
  // Its links close once the answer is on its way, even if the asker has already gone.
  setImmediate(() => link.disconnect(id));
};

/** Where the asking computer is reached, so the owner's others can link to it themselves. */
const reachComputer: Route = async ({ devices, link }, { sender, body, reply }) => {
  if (!sender) return reply(404, { error: "没有这个接口" });
  const { port } = await body();
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0 || port > 65535)
    throw new RequestInputError("port 须为 1 到 65535 的整数");
  // The address is the one its link comes from; a computer beside this one has none of its own.
  const host = isLoopback(sender.host) ? null : sender.host;
  if (await devices.reachedAt(sender.device.id, { host, port })) link.emit("presence");
  reply(200, {});
};

const previewDelivery: Route = async ({ status, conversations }, { id, query, response, reply, request }) => {
  const [workId, , key] = id.split("/");
  const work = conversations.workCard(workId);
  const item = work?.versions.flatMap((v) => v.files).find((f) => f.id === key);
  if (!item) throw new RequestInputError("找不到这一版交付的文件");
  const range = query.get("raw") === "1" && !query.has("download") && request.headers.range;
  const input = await deliveryFile(status.home, workId, item, Boolean(range));
  const { file, bytes } = input;
  if (range && ["audio", "video"].includes(file.kind))
    return sendMediaRange(response, range, file.mimeType, bytes, true);
  if (confirmPreview(response, query, bytes)) return;
  if (query.get("raw") !== "1") return reply(200, { file, ...(await attachmentPreview(input, query)) });
  const inline = ["audio", "video", "image"].includes(file.kind) && file.mimeType !== "image/svg+xml";
  response.writeHead(200, {
    "content-type": inline ? file.mimeType : "application/octet-stream",
    ...(!inline || query.has("download")
      ? { "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(file.name) }
      : {}),
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-length": bytes.length
  });
  response.end(bytes);
};

const previewFile: Route = async (
  { status, conversationId, outputs },
  { query, response, reply, request }
) => {
  const range = query.get("raw") === "1" && !query.has("download") && request.headers.range;
  const input = await queenAttachment(status.home, query.get("path") ?? "", conversationId, Boolean(range));
  const { file, bytes } = input;
  const download = query.get("download") === "1";
  if (download && file.kind === "directory") throw new RequestInputError("不能下载文件夹");
  const disk = file.path.startsWith("work/")
    ? outputs.list().some((output) => output.path === file.path)
    : file.path.startsWith("uploads/") && query.get("sent") === "1";
  if (range && ["audio", "video"].includes(file.kind))
    return sendMediaRange(response, range, file.mimeType, bytes, disk);
  if (file.kind !== "directory" && confirmPreview(response, query, bytes, { memory: true, disk })) return;
  if (query.get("raw") !== "1" || (!download && !["audio", "video", "image", "archive"].includes(file.kind)))
    return reply(200, { file, ...(await attachmentPreview(input, query)) });
  response.writeHead(200, {
    "content-type": download ? "application/octet-stream" : file.mimeType,
    ...(download
      ? { "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(file.name) }
      : file.kind === "archive"
        ? { "content-disposition": "attachment" }
        : {}),
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-length": bytes.length
  });
  response.end(bytes);
};

const sendMessage: Route = async ({ status, brain, conversationId }, ask) => {
  const body = await ask.body();
  const files = await attachedFiles(status.home, body.files, conversationId);
  const text = parseMessageText(body.text, { withFiles: files.length > 0 });
  if (body.choice !== undefined && (!ask.sender || files.length))
    throw new RequestInputError("选择记录须由配对客户端随文字消息提交");
  const choice = body.choice === undefined ? undefined : parseChoice(body.choice);
  ask.reply(200, brain.send(text, { ...owner(ask), choice }, files));
};

const answerProposal: Route = async (
  { proposals, brain, conversations, conversationId },
  { id, body: read, reply }
) => {
  const body = await read();
  if (typeof body.approve !== "boolean") throw new RequestInputError("approve 须为 true 或 false");
  const answer = await proposals.answer(id, body.approve, body.secrets, conversationId);
  // The brain starts again to see the change before it reads the answer.
  if (answer.changed) conversations.reload();
  // The answer stands once applied; a brain that cannot take the message now only misses hearing it.
  let message: string | null = null;
  try {
    message = brain.send(answer.message, { from: "owner", via: "confirmation" }).id;
  } catch (error) {
    console.error(
      `[proposals] 答复已生效，但没能告诉大脑：${error instanceof Error ? error.message : String(error)}`
    );
  }
  reply(200, { approved: answer.approved, message });
};

/** Shared by the local tray and the owner's paired clients. Match the original URL, never a conversation scope. */
const CHANNEL_ROUTES: [string, string | RegExp, Route][] = [
  [
    "GET",
    "/channels",
    ({ channels, github }, { reply }) => reply(200, [...channels.list(), github.status()])
  ],
  [
    "POST",
    "/channels/github/login",
    async ({ channels, github }, { body, reply }) => {
      await github.login((await body()).session);
      reply(200, [...channels.list(), github.status()]);
    }
  ],
  [
    "GET",
    /^\/channels\/github\/repositories\?session=[a-f0-9-]{36}$/,
    async ({ github }, { query, reply }) => reply(200, await github.repositories(query.get("session")))
  ],
  [
    "POST",
    "/channels/github/push",
    async ({ channels, github }, { body, reply }) => {
      await github.configurePush(await body());
      reply(200, [...channels.list(), github.status()]);
    }
  ],
  [
    "POST",
    "/channels/github/repositories",
    async ({ channels, github }, { body, reply }) => {
      await github.configure(await body());
      reply(200, [...channels.list(), github.status()]);
    }
  ],
  [
    "POST",
    /^\/channels\/(feishu|weixin|qqbot|telegram|discord|slack)$/,
    async ({ channels, github }, { id, body, reply }) =>
      reply(200, [...channels.connect(id, await body()), github.status()])
  ],
  [
    "DELETE",
    /^\/channels\/(feishu|weixin|qqbot|telegram|discord|slack|github)\?session=[a-f0-9-]{36}$/,
    async ({ channels, github }, { id, query, reply }) => {
      const session = query.get("session");
      if (id === "github") await github.revoke(session);
      else await channels.revoke(id, session);
      reply(200, [...channels.list(), github.status()]);
    }
  ]
];

function namesOf(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string" && item.length > 0))
    throw new RequestInputError("请提供名称列表");
  return value;
}

/** Only a paired desktop can make direct changes. The brain's local API only accepts proposals. */
const EXTENSION_ROUTES: [string, string | RegExp, Route][] = [
  ["GET", "/skills", async ({ proposals }, { reply }) => reply(200, await proposals.skills.list())],
  [
    "POST",
    SKILL_CHANGE,
    async ({ proposals, conversations }, { id, request, body, reply }) => {
      const { skills } = proposals;
      if (id === "preview-archive") {
        const bytes = await readBytes(request, 20 * 1024 * 1024);
        return reply(200, await skills.preview({ kind: "archive", bytes }));
      }
      const data = await body();
      if (id === "preview") {
        if (
          (data.kind !== "folder" && data.kind !== "git") ||
          typeof data.location !== "string" ||
          !data.location.trim()
        )
          throw new RequestInputError("请填写技能来源");
        return reply(200, await skills.preview({ kind: data.kind, location: data.location.trim() }));
      }
      const result = await proposals.change(async () => {
        if (id === "install" && typeof data.stagingId === "string" && typeof data.replace === "boolean") {
          return skills.installPreview(data.stagingId, namesOf(data.names), data.replace);
        }
        if ((id === "enabled" || id === "delete") && typeof data.name === "string") {
          await skills.change(data.name, id, data.enabled, data.revision);
          return { name: data.name };
        }
        throw new RequestInputError("请检查技能名称或安装来源");
      });
      conversations.reload();
      reply(200, result);
    }
  ],
  ["GET", "/mcp", async ({ proposals }, { reply }) => reply(200, await proposals.mcp.list())],
  [
    "POST",
    MCP_CHANGE,
    async ({ proposals, conversations }, { id, body, reply }) => {
      const { mcp } = proposals;
      const data = await body();
      if (id === "test") return reply(200, await mcp.test(data));
      if (id === "check") return reply(200, await mcp.check(namesOf(data.names)));
      const result = await proposals.change(() => mcp.change(id, data));
      conversations.reload();
      reply(200, { ...(await mcp.list()), ...result });
    }
  ]
];

/** Every route but the settings and the brain's computer tools, which answer in their own modules. */
const ROUTES: [string, string | RegExp, Route][] = [
  ...CHANNEL_ROUTES,
  ["GET", "/works", ({ conversations }, { reply }) => reply(200, { works: conversations.workList() })],
  // A bounded index for read_work. The model can ask for one full record by id.
  [
    "GET",
    /^\/works\?offset=(\d{1,9})$/,
    ({ conversations }, { id, reply }) => {
      const offset = Number(id);
      const all = conversations.workCards();
      const works = all.slice(offset, offset + 20).map((work) => {
        const { id, origin, kind, title, runId, state, updatedAt, questions, versions, steps } = work;
        return {
          id,
          origin,
          kind,
          ...(kind === "maestro" ? { computerName: work.computerName, projectName: work.projectName } : {}),
          title,
          runId,
          state,
          updatedAt,
          versions: versions.length,
          questions: questions.length,
          latest: (questions.at(0)?.parts.at(0)?.question ?? steps.at(-1)?.text)?.slice(0, 240)
        };
      });
      const next = offset + works.length;
      reply(200, { works, ...(next < all.length ? { nextOffset: next } : {}) });
    }
  ],
  [
    "GET",
    WORK_ITEM,
    ({ conversations }, { id, reply }) => {
      const work = conversations.workCard(id);
      if (!work) throw new RequestInputError("找不到这件工作");
      reply(200, work);
    }
  ],
  [
    "POST",
    "/works",
    async ({ conversations, conversationId, brain }, { body, reply }) => {
      const input = await body();
      const turn = brain.status().activeId;
      if (turn && typeof input.operationId === "string") input.operationId = turn + "/" + input.operationId;
      reply(200, await conversations.work.create(conversationId, input, undefined, brain.replyVia()));
    }
  ],
  [
    "POST",
    /^\/works\/([0-9a-f-]{36})\/report$/,
    async ({ conversations }, { body, reply, id }) =>
      reply(200, await conversations.work.report(id, await body()))
  ],
  [
    "POST",
    WORK_ACTION,
    async ({ conversations, conversationId }, { body, reply, id }) => {
      const [work, action] = id.split("/");
      const input = await body();
      if (conversations.work.has(work))
        return reply(200, await conversations.work.act(work, action, input, conversationId));
      await conversations.workJob(work).act(work, action, input);
      reply(200, conversations.workCard(work));
    }
  ],
  [
    "POST",
    WORK_COPY,
    async ({ status, conversations, conversationId }, { id, body, reply }) => {
      const { version, file } = await body();
      const work = conversations.workCard(id);
      const item =
        typeof version === "number" && Number.isSafeInteger(version) && version > 0
          ? work?.versions[version - 1]?.files.find((f) => f.id === file)
          : undefined;
      if (!item) throw new RequestInputError("找不到这一版交付的文件");
      reply(200, await copyDelivery(status.home, conversationId, id, item));
    }
  ],
  ["GET", WORK_FILE, previewDelivery],
  [
    "GET",
    "/conversations",
    ({ conversations }, { reply }) => reply(200, { conversations: conversations.list() })
  ],
  [
    "PUT",
    CONVERSATION,
    async ({ conversations }, { id, body, reply }) =>
      reply(200, { conversation: await conversations.update(id, await body()) })
  ],
  ["GET", "/status", ({ status }, { reply }) => reply(200, status)],
  [
    "POST",
    "/pairing",
    async ({ loadSelf, link, pairing }, { reply }) => {
      const [self, host] = await Promise.all([loadSelf(), tailscaleName()]);
      await link.setAddresses("name" in host ? host.addresses : []);
      const offer = pairing.issue(self, host, link.port);
      reply(200, { ...offer, qrSvg: svgQr(offer.code) });
    }
  ],
  [
    "POST",
    "/pairing/answer",
    async ({ link }, { body: read, reply }) => {
      const body = await read();
      if (typeof body.id !== "string" || typeof body.allow !== "boolean")
        throw new RequestInputError("须给出请求的 id 和 allow（true 或 false）");
      reply(200, { answered: await link.answer(body.id, body.allow) });
    }
  ],
  [
    "GET",
    "/link",
    ({ link }, { reply }) => reply(200, { port: link.port ?? null, addresses: link.addresses })
  ],
  [
    "GET",
    "/devices",
    ({ deviceViews, link }, { reply }) => reply(200, { devices: deviceViews(), request: link.request })
  ],
  ["POST", "/devices", addLocalDevice],
  ["PUT", DEVICE_NAME, renameDevice],
  ["DELETE", DEVICE, removeDevice],
  ["GET", DEVICE_RESOURCES, ({ nodes }, ask) => replyFromLink(ask, () => nodes.resources(ask.id))],
  [
    "GET",
    DIRECTORY,
    ({ devices, link }, { sender, response, reply }) =>
      sender
        ? streamDirectory(sender.device, sender.host, devices, link, response)
        : reply(404, { error: "没有这个接口" })
  ],
  ["PUT", REACH, reachComputer],
  ["GET", "/nodes", async ({ nodes }, { reply }) => reply(200, { nodes: await nodes.list() })],
  ["GET", "/jobs", ({ jobs }, { reply }) => reply(200, { jobs: jobs.list() })],
  [
    "POST",
    "/jobs",
    async ({ jobs, brain }, { body, reply }) =>
      reply(200, await jobs.dispatch(await body(), brain.replyVia()))
  ],
  ["GET", /^\/jobs\/([^/?]+)$/, async ({ jobs }, { id, reply }) => reply(200, await jobs.read(id))],
  [
    "GET",
    /^\/jobs\/([^/?]+)\/reply$/,
    ({ jobs }, ask) => replyFromLink(ask, async () => ({ reply: await jobs.reply(ask.id) }))
  ],
  [
    "POST",
    /^\/jobs\/([^/?]+)\/message$/,
    async ({ jobs }, { id, body, reply }) => reply(200, await jobs.message(id, await body()))
  ],
  [
    "POST",
    /^\/jobs\/([^/?]+)\/answer$/,
    async ({ jobs }, { id, body, reply }) => reply(200, await jobs.answer(id, await body()))
  ],
  ["POST", /^\/jobs\/([^/?]+)\/stop$/, async ({ jobs }, { id, reply }) => reply(200, await jobs.stop(id))],
  ["GET", "/update", ({ updater }, { reply }) => reply(200, updater.status())],
  ["POST", "/update/check", async ({ updater }, { reply }) => reply(200, await updater.check())],
  ["POST", "/update/install", async ({ updater }, { reply }) => reply(200, await updater.install())],
  [
    "PUT",
    "/update",
    async ({ updater }, { body, reply }) => {
      const { auto } = await body();
      if (typeof auto !== "boolean") throw new RequestInputError("auto 须为 true 或 false");
      reply(200, await updater.setAuto(auto));
    }
  ],
  ["GET", "/brain", ({ brain }, { reply }) => reply(200, brain.status())],
  ["GET", "/brain/history", ({ brain }, { reply }) => reply(200, { events: brain.history() })],
  ["GET", "/brain/events", (at, { response }) => streamEvents(at, response)],
  [
    "POST",
    "/brain/local-reference",
    async ({ status, loadSelf, conversationId }, { sender, body: read, reply }) => {
      if (sender) return reply(404, { error: "没有这个接口" });
      const body = await read();
      if (body.publicKey !== (await loadSelf()).publicKey)
        throw new RequestInputError("Queen 已切换，请重新选择文件");
      reply(200, await keepReference(status.home, body.path, conversationId));
    }
  ],
  [
    "GET",
    /^\/brain\/paths\?/,
    async ({ status, conversationId }, { query, reply }) =>
      reply(200, { files: await queenPaths(status.home, query.get("q") ?? "", conversationId) })
  ],
  ["GET", /^\/brain\/preview\?/, previewFile],
  [
    "GET",
    /^\/brain\/tool-image\?/,
    ({ brain }, { query, reply, response }) => {
      const image = brain.toolImage(parseToolImageQuery(query));
      if (!image) return reply(404, { error: "未找到这次工具调用的图片" });
      sendToolImage(response, image);
    }
  ],
  [
    "POST",
    /^\/brain\/files\?/,
    async ({ status, conversationId }, { query, request, reply }) =>
      reply(200, await saveUpload(brainPaths(status.home, conversationId).work, query, request))
  ],
  [
    "POST",
    "/brain/reply-files",
    async ({ brain, channels, conversationId }, { body, reply }) => {
      const input = await body();
      if (!channels.presentation(conversationId).media) throw new RequestInputError("当前绑定不支持附件");
      reply(200, await brain.selectReplyFiles(input.attempt, input.files));
    }
  ],
  [
    "GET",
    "/brain/reply-context",
    ({ brain, channels, conversationId }, { reply }) => {
      const context = brain.replyContext();
      reply(200, { ...context, ...(context.via === "channel" ? channels.presentation(conversationId) : {}) });
    }
  ],
  ["POST", "/brain/messages", sendMessage],
  [
    "POST",
    "/brain/retry",
    async ({ brain }, ask) => {
      const { id } = await ask.body();
      if (typeof id !== "string") throw new RequestInputError("须给出要重试的一轮的 id");
      ask.reply(200, brain.retry(id, owner(ask)));
    }
  ],
  [
    "POST",
    "/brain/stop",
    async ({ brain, scoped }, { body, reply }) => {
      if (!scoped) return reply(200, await brain.stop());
      const { id } = await body();
      if (typeof id !== "string" || !id) throw new RequestInputError("须给出要停止的一轮的 id");
      reply(200, await brain.stop(id));
    }
  ],
  [
    "GET",
    "/proposals",
    ({ proposals, conversationId }, { reply }) => reply(200, { proposals: proposals.list(conversationId) })
  ],
  [
    "POST",
    "/proposals",
    async ({ proposals, conversationId }, { body, reply }) =>
      reply(200, await proposals.propose(await body(), conversationId))
  ],
  ["POST", PROPOSAL_ANSWER, answerProposal]
];

async function handle(at: ServiceParts, request: IncomingMessage, response: ServerResponse) {
  const sender = at.link.senderOf(request.socket);
  const raw = request.url ?? "";
  const scope = SCOPED.exec(raw);
  const path = scope?.[2] ?? raw;
  const reply = (status: number, body: unknown) => json(response, status, body);
  const body = () => readBody(request);
  if (sender && !deviceMay(sender.device, request, path)) return reply(404, { error: "没有这个接口" });
  if (
    scope?.[1] &&
    path.startsWith("/works") &&
    ((path !== "/works" &&
      !WORK_COPY.test(path) &&
      (sender || !/^\/works\/[0-9a-f-]{36}\/(?:message|answer)$/.test(path))) ||
      request.method !== "POST")
  )
    return reply(404, { error: "没有这个接口" });
  if (!sender && scope?.[1] && path.startsWith("/computer/") && at.conversations.work.working(scope[1])) {
    if (
      await handleComputer(
        at.computer,
        request,
        response,
        body,
        reply,
        path,
        at.conversations.workerTask(scope[1])
      )
    )
      return;
    return reply(404, { error: "没有这个接口" });
  }
  if (scope?.[1]) {
    at = { ...at, ...(await at.conversations.get(scope[1])), scoped: true };
    // Loading a cold transcript can outlive the window that requested the stream.
    if (response.destroyed) return;
  }
  if (!sender && (await handleComputer(at.computer, request, response, body, reply, path, at.task))) return;
  const settled = settingsAnswer(at.settings, {
    method: request.method ?? "",
    path,
    body,
    fromDevice: sender !== undefined
  });
  if (settled) {
    const answer = await settled;
    return reply(answer.status, answer.body);
  }
  const routes =
    sender && !scope && (path.startsWith("/skills") || path.startsWith("/mcp")) ? EXTENSION_ROUTES : ROUTES;
  for (const [method, pattern, run] of routes) {
    if (request.method !== method) continue;
    const match = typeof pattern === "string" ? path === pattern && [] : pattern.exec(path);
    if (!match) continue;
    const query = new URL(path, "http://agent").searchParams;
    return run(at, { request, response, sender, id: match[1] ?? "", query, body, reply });
  }
  reply(404, { error: "没有这个接口" });
}

/** Answers this machine's requests and those of paired devices allowed by deviceMay. */
export function serviceHandler(at: ServiceParts) {
  return (request: IncomingMessage, response: ServerResponse) => {
    handle(at, request, response).catch((error: unknown) => {
      if (error instanceof AgentTransitionError) serviceUnavailable(response);
      else if (error instanceof RequestInputError)
        json(response, 400, {
          error: error.message,
          ...(error instanceof ModelFieldError ? { field: error.field } : {})
        });
      else if (response.headersSent) {
        console.error(error);
        response.destroy();
      } else {
        console.error(error);
        json(response, 500, { error: error instanceof Error ? error.message : String(error) });
      }
    });
  };
}
