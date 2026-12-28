import { channel } from "node:diagnostics_channel";
import { ping, ProxyAgent, WebSocket as UndiciSocket } from "undici";
import { createHttpTransport, proxyFor } from "../../src/kit/model/http-transport.js";
import type { Presentation, ChoiceClick } from "./presentation.js";
import type { Binding, Outcome } from "./records.js";

/** No exception text crosses the adapter boundary. Fetch errors can embed a token. */
export function channelProblem(error: unknown, fallback: string) {
  return error instanceof DOMException && error.name === "TimeoutError" ? "平台请求超时" : fallback;
}
export class Rejected extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
  }
}
export class LoginExpired extends Error {}
export class RetryLater extends Error {
  constructor(readonly after = 0) {
    super("平台限流");
  }
}
export function unsent(error: unknown): Outcome {
  return { state: "retry", after: error instanceof RetryLater ? error.after : 0 };
}

export interface Network {
  fetch(url: string, init: RequestInit): Promise<Response>;
  socket(url: string, options?: { controlFrames: boolean }): WebSocket;
  close?(): Promise<void>;
}

/** HTTPS and WSS share Queen's proxy rules, including NO_PROXY and loopback. */
export function channelNetwork(env: NodeJS.ProcessEnv = process.env): Network {
  let http: ReturnType<typeof createHttpTransport> | undefined;
  return {
    fetch: (url, init) => (http ??= createHttpTransport(env)).fetch(url, init),
    socket(url, options) {
      const target = new URL(url);
      target.protocol = target.protocol === "wss:" ? "https:" : "http:";
      const proxy = proxyFor(target, env);
      // The bundled Node 22 WebSocket does not identify its socket in ping/pong diagnostics.
      if (!proxy)
        return options?.controlFrames ? (new UndiciSocket(url) as unknown as WebSocket) : new WebSocket(url);
      const dispatcher = new ProxyAgent({ uri: proxy, proxyTunnel: true });
      const socket = new UndiciSocket(url, { dispatcher });
      const release = () => {
        void dispatcher
          .destroy()
          .catch((error: unknown) => console.error(channelProblem(error, "[channels] 代理连接清理失败")));
      };
      socket.addEventListener("close", release, { once: true });
      return socket as unknown as WebSocket;
    },
    async close() {
      await http?.close();
      http = undefined;
    }
  };
}
export const network = channelNetwork();

export interface PrivateText {
  id: string;
  peer: string;
  chat: string;
  text: string;
  media?: boolean;
  reply?: string;
  replyUntil?: number;
  requestGroupCode?: boolean;
}

/** Already checked by the adapter against the bot's platform identity. */
export interface Mention {
  id: string;
  peer: string;
  chat: string;
  topic: string;
  text: string;
  reply?: string;
  forwarded?: boolean;
  details?: GroupDetails;
  activationCode?: string;
}

/** Only normalized display and reply data can cross the durable group queue. */
export interface GroupDetails {
  author?: string;
  title?: string;
  quotation?: Quotation;
  reference?: string;
  replyUntil?: number;
  workNotice?: string;
}

export type GroupEvent =
  | Mention
  | { removed: true; chat: string; id?: string; topic?: string }
  | { migrateTo: string; chat: string; id: string };

export interface GroupReply {
  chat: string;
  topic: string;
  parent: string;
  uuid: string;
  reference?: string;
  replyUntil?: number;
  index?: number;
}

export interface Quotation {
  author: string;
  text: string;
  forwarded?: boolean;
}

export interface GroupAdapter {
  reply(address: GroupReply, body: string, signal: AbortSignal): Promise<Outcome>;
  quote?(message: Mention, signal: AbortSignal): Promise<Quotation[]>;
  describe?(message: Mention, signal: AbortSignal): Promise<{ chat?: string; author?: string }>;
}

export type Send = (
  address: Binding,
  body: string,
  signal: AbortSignal,
  reserveReply: (limit: number) => { id: string; index: number } | undefined,
  view?: Presentation
) => Promise<Outcome>;
export interface Session {
  keys: Record<string, string>;
  network: Network;
  signal: AbortSignal;
  qr(content?: string): void;
  pin(): Promise<string>;
  /** Updates opaque credentials or cursors. Never part of a public status. */
  save(fields: Record<string, string>): Promise<void>;
  ready(account: string, send: Send, groups?: GroupAdapter, canUpload?: boolean): void;
  acceptsGroup(chat: string, peer: string): boolean;
  activeGroups(): string[];
  group(event: GroupEvent): void;
  /** Resolve only after a durable commit (or deliberate rejection). */
  choose(click: ChoiceClick): Promise<string>;
  accept(message: PrivateText): Promise<void>;
}

/** Retry only an explicitly rejected layout. A timeout may already have delivered the message. */
export function withButtonFallback(send: Send): Send {
  return async (address, body, signal, reserve, view) => {
    try {
      return await send(address, body, signal, reserve, view);
    } catch (error) {
      if (view?.kind !== "question" || !(error instanceof Rejected) || error.status !== 400) throw error;
      const plain = await send(address, body, signal, reserve);
      return plain.state === "sent" ? { ...plain, plain: true } : plain;
    }
  };
}

/** How the owner can address a particular private notice on this platform. */
export type ReplyTo = (target: string) => string;
export const quoteReply: ReplyTo = (target) => `请引用${target}单独回复`;

export interface Provider {
  id: string;
  name: string;
  hint: string;
  replyHint?: string;
  markdown?: boolean;
  workCards?: boolean;
  captionLimit?: number;
  sendFile?(
    io: Pick<Session, "keys" | "network" | "signal">,
    address: Binding,
    attachment: { name: string; mimeType: string; bytes: Buffer; original: boolean; caption: string }
  ): Promise<Outcome>;
  fields: { key: string; label: string; secret?: boolean }[];
  limit: number;
  replyTo?: ReplyTo;
  run(io: Session): Promise<void>;
}

/** Never forward a platform response, URL, or request exception to a client or log. */
export async function api(
  io: Pick<Session, "network" | "signal">,
  url: string,
  init: RequestInit = {},
  timeout = 15000,
  parse?: (text: string) => unknown,
  limited?: (data: unknown) => boolean | number,
  headers?: (value: Headers) => void
): Promise<unknown> {
  const response = await io.network.fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.any([io.signal, AbortSignal.timeout(timeout), ...(init.signal ? [init.signal] : [])])
  });
  if (!response.ok) {
    const retry = Number(response.headers.get("retry-after"));
    if ((response.status === 400 || response.status === 429) && limited) {
      let data: unknown;
      try {
        data = await response.json();
      } catch (error) {
        if (response.status === 429) throw new RetryLater(Number.isFinite(retry) ? retry * 1000 : 0);
        if (!(error instanceof SyntaxError)) throw error;
      }
      const seconds = limited(data);
      if (seconds)
        throw new RetryLater(
          1000 * Math.max(typeof seconds === "number" ? seconds : 0, Number.isFinite(retry) ? retry : 0)
        );
    } else await response.body?.cancel();
    if (response.status === 429) throw new RetryLater(Number.isFinite(retry) ? retry * 1000 : 0);
    if (response.status >= 400 && response.status < 500) throw new Rejected("平台拒绝请求", response.status);
    throw new Error("通道请求失败");
  }
  headers?.(response.headers);
  const result: unknown = parse ? parse(await response.text()) : await response.json();
  const seconds = limited?.(result);
  if (seconds) throw new RetryLater(typeof seconds === "number" ? seconds * 1000 : 0);
  return result;
}

export function post(body: unknown, token?: string, signal?: AbortSignal): RequestInit {
  return {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: JSON.stringify(body)
  };
}

type KeepAlive = { pingTimeout: number; pongTimeout: number };

/** Control frames are not messages. Match their socket identity, never a global activity timestamp. */
function probeConnection(socket: UndiciSocket, limits: KeepAlive) {
  const pings = channel("undici:websocket:ping");
  const pongs = channel("undici:websocket:pong");
  let lastPing: number | undefined;
  let lastPong = Date.now();
  const own = (value: unknown) =>
    typeof value === "object" && value !== null && "websocket" in value && value.websocket === socket;
  const onPing = (value: unknown) => {
    if (own(value)) lastPing = Date.now();
  };
  const onPong = (value: unknown) => {
    if (own(value)) lastPong = Date.now();
  };
  pings.subscribe(onPing);
  pongs.subscribe(onPong);
  return {
    check() {
      const now = Date.now();
      if (
        now - lastPong >= limits.pongTimeout ||
        (lastPing !== undefined && now - lastPing >= limits.pingTimeout)
      )
        throw new Error("通道心跳超时");
      ping(socket);
    },
    close() {
      pings.unsubscribe(onPing);
      pongs.unsubscribe(onPong);
    }
  };
}

/** Keep events ordered, including the time needed to save the owner's first message. */
export function listen(
  io: Session,
  url: string,
  handlers: {
    closed?(code: number): void;
    open?(send: (frame: string | Uint8Array) => void): void;
    message(data: unknown, send: (frame: string | Uint8Array) => void): Promise<void>;
    heartbeat?: (send: (frame: string | Uint8Array) => void) => void | "reconnect";
    keepAlive?: KeepAlive;
    interval?: number;
  }
): Promise<void> {
  io.signal.throwIfAborted();
  if (new URL(url).protocol !== "wss:") throw new Error("通道地址无效");
  const socket = io.network.socket(url, { controlFrames: Boolean(handlers.keepAlive) });
  socket.binaryType = "arraybuffer";
  return new Promise<void>((resolve, reject) => {
    let pending = Promise.resolve();
    let closed = false;
    let beat: NodeJS.Timeout | undefined;
    let probe: ReturnType<typeof probeConnection> | undefined;
    const opening = setTimeout(() => finish(true), 15000);
    const abort = () => finish(false);
    function finish(failed: boolean, error?: unknown) {
      if (closed) return;
      closed = true;
      io.signal.removeEventListener("abort", abort);
      clearTimeout(opening);
      clearInterval(beat);
      probe?.close();
      socket.close();
      if (failed) reject(new Error(channelProblem(error, "通道连接中断")));
      else resolve();
    }
    const send = (frame: string | Uint8Array) => {
      if (closed || socket.readyState !== 1) throw new Error("通道已断开");
      socket.send(typeof frame === "string" ? frame : Buffer.from(frame));
    };
    const safe = (call: () => void) => {
      try {
        call();
      } catch (error) {
        finish(true, error);
      }
    };
    io.signal.addEventListener("abort", abort, { once: true });
    socket.onopen = () =>
      safe(() => {
        if (closed) return;
        clearTimeout(opening);
        handlers.open?.(send);
        if (handlers.keepAlive && socket instanceof UndiciSocket)
          probe = probeConnection(socket, handlers.keepAlive);
        if ((handlers.heartbeat || probe) && handlers.interval)
          beat = setInterval(
            () =>
              safe(() => {
                if (handlers.heartbeat?.(send) === "reconnect") finish(false);
                else probe?.check();
              }),
            handlers.interval
          );
      });
    socket.onmessage = ({ data }) => {
      pending = pending
        .then(async () => {
          if (!closed) await handlers.message(data, send);
        })
        .catch((error: unknown) => finish(true, error));
    };
    socket.onclose = (event) => {
      handlers.closed?.(event.code);
      finish(true);
    };
    socket.onerror = () => finish(true);
  });
}
