import { z } from "zod";
import { listen, type Session } from "./transport.js";

const packet = z.object({
  op: z.number(),
  t: z.string().nullish(),
  s: z.number().int().nullish(),
  d: z.unknown().optional()
});
const hello = z.object({ heartbeat_interval: z.number().min(1000).max(300000) });
const ready = z.object({ session_id: z.string().min(1) });

/** Sequence numbers sent in heartbeats and RESUME never advance ahead of the inbox transaction. */
export async function gateway(
  io: Session,
  url: string,
  options: {
    token: string;
    identify: Record<string, unknown>;
    ready: (data: unknown, resumed: boolean) => void;
    event: (name: string, data: unknown, sequence: number) => Promise<void>;
  }
) {
  let last = io.keys.session ? Number(io.keys.sequence) : null;
  let waiting = false,
    interval = 0;
  let next = Date.now() + 15000;
  const heartbeat = (send: (value: string) => void) => {
    if (waiting || !interval) throw new Error("通道心跳超时");
    send(JSON.stringify({ op: 1, d: last }));
    waiting = true;
    next = Date.now() + interval;
  };
  const reset = () => {
    io.keys.session = "";
    io.keys.sequence = "";
  };
  let authenticated = false;
  await listen(io, url, {
    closed(code) {
      if ([4006, 4007, 4009].includes(code)) reset();
    },
    interval: 500,
    heartbeat(send) {
      if (Date.now() >= next) heartbeat(send);
    },
    async message(data, send) {
      if (typeof data !== "string" || data.length > 1024 * 1024) throw new Error("无效的网关消息");
      const { op, d, s, t } = packet.parse(JSON.parse(data));
      if (op === 10) {
        interval = hello.parse(d).heartbeat_interval;
        next = Date.now() + Math.floor(interval / 2);
        const resume = io.keys.session && Number.isSafeInteger(last);
        send(
          JSON.stringify(
            resume
              ? { op: 6, d: { token: options.token, session_id: io.keys.session, seq: last } }
              : { op: 2, d: { token: options.token, ...options.identify } }
          )
        );
      } else if (op === 11) waiting = false;
      else if (op === 1) heartbeat(send);
      else if (op === 7 || op === 9) {
        if (op === 9 && d !== true) reset();
        throw new Error("网关要求重新连接");
      } else if (op === 0 && t && s != null) {
        if (t === "READY" || t === "RESUMED") {
          if (t === "READY") io.keys.session = ready.parse(d).session_id;
          options.ready(d, t === "RESUMED");
          authenticated = true;
        } else {
          // A resumed gateway can replay missed dispatches before RESUMED.
          if (!authenticated && io.keys.session && last !== null) {
            options.ready(undefined, true);
            authenticated = true;
          }
          if (!authenticated) throw new Error("网关尚未就绪");
          await options.event(t, d, s);
        }
        await io.save({ sequence: String(s) });
        last = s;
      }
    }
  });
}
