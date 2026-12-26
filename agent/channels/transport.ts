import type { Binding, Outcome } from "./records.js";

/** No exception text crosses the adapter boundary. Fetch errors can embed a token. */
export function channelProblem(error: unknown, fallback: string) {
  return error instanceof DOMException && error.name === "TimeoutError" ? "平台请求超时" : fallback;
}
export class Rejected extends Error {}

export interface Network {
  fetch(url: string, init: RequestInit): Promise<Response>;
  socket(url: string): WebSocket;
}

export const network: Network = {
  fetch: (url, init) => fetch(url, init),
  socket: (url) => new WebSocket(url)
};

export interface PrivateText {
  id: string;
  peer: string;
  chat: string;
  text: string;
  reply?: string;
}

export type Send = (address: Binding, body: string, signal: AbortSignal) => Promise<Outcome>;
export interface Session {
  keys: Record<string, string>;
  network: Network;
  signal: AbortSignal;
  qr(content?: string): void;
  pin(): Promise<string>;
  /** Updates opaque credentials or cursors. Never part of a public status. */
  save(fields: Record<string, string>): Promise<void>;
  ready(account: string, send: Send): void;
  /** Resolve only after a durable commit (or deliberate rejection). */
  accept(message: PrivateText): Promise<void>;
}

export interface Provider {
  id: string;
  name: string;
  hint: string;
  fields: { key: string; label: string; secret?: boolean }[];
  limit: number;
  run(io: Session): Promise<void>;
}

/** Never forward a platform response, URL, or request exception to a client or log. */
export async function api(
  io: Session,
  url: string,
  init: RequestInit = {},
  timeout = 15000,
  parse?: (text: string) => unknown
): Promise<unknown> {
  const response = await io.network.fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.any([io.signal, AbortSignal.timeout(timeout), ...(init.signal ? [init.signal] : [])])
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status >= 400 && response.status < 500) throw new Rejected("平台拒绝请求");
    throw new Error("通道请求失败");
  }
  return parse ? parse(await response.text()) : response.json();
}

export function post(body: unknown, token?: string, signal?: AbortSignal): RequestInit {
  return {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: JSON.stringify(body)
  };
}

/** Keep events ordered, including the time needed to save the owner's first message. */
export function listen(
  io: Session,
  url: string,
  handlers: {
    open?(send: (frame: string | Uint8Array) => void): void;
    message(data: unknown, send: (frame: string | Uint8Array) => void): Promise<void>;
    heartbeat?: (send: (frame: string | Uint8Array) => void) => void;
    interval?: number;
  }
): Promise<void> {
  io.signal.throwIfAborted();
  if (new URL(url).protocol !== "wss:") throw new Error("通道地址无效");
  const socket = io.network.socket(url);
  socket.binaryType = "arraybuffer";
  return new Promise<void>((resolve, reject) => {
    let pending = Promise.resolve();
    let closed = false;
    let beat: NodeJS.Timeout | undefined;
    const opening = setTimeout(() => finish(true), 15000);
    const abort = () => finish(false);
    function finish(failed: boolean, error?: unknown) {
      if (closed) return;
      closed = true;
      io.signal.removeEventListener("abort", abort);
      clearTimeout(opening);
      clearInterval(beat);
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
        clearTimeout(opening);
        handlers.open?.(send);
        if (handlers.heartbeat && handlers.interval)
          beat = setInterval(() => safe(() => handlers.heartbeat?.(send)), handlers.interval);
      });
    socket.onmessage = ({ data }) => {
      pending = pending
        .then(async () => {
          if (!closed) await handlers.message(data, send);
        })
        .catch((error: unknown) => finish(true, error));
    };
    socket.onclose = socket.onerror = () => finish(true);
  });
}
