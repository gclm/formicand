import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { WebSocketServer } from "ws";
import { Inbox } from "../../dist/agent/brain/inbox.js";
import { channelNetwork } from "../../dist/agent/channels/transport.js";
import { startAgentService } from "../../dist/agent/service.js";
import { controlAddress, controlRequest } from "../../dist/src/kit/link/local.js";
import { modelProtocolFixture } from "../model-protocol-fixture.mjs";
import { seedConversations, waitFor } from "./queen.mjs";

/** Restored bindings without credentials stay offline and never contact a platform. */
export async function seedChannelBindings(home, topics, { legacy = false } = {}) {
  await seedConversations(home, topics);
  if (legacy) return;
  const inbox = await Inbox.open(home);
  try {
    for (const { id, channel } of topics) {
      if (channel)
        inbox.channels.bind({
          provider: channel,
          conversation: id,
          account: "bot",
          peer: "owner",
          chat: "dm"
        });
    }
  } finally {
    inbox.close();
  }
}

/** All requests, including authenticated HTTP and websocket handshakes, end on loopback. */
export async function platform(t, handle, { autoPong = true } = {}) {
  const errors = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const result = await handle(
        new URL(req.url, "http://localhost"),
        req.headers["content-type"]?.startsWith("multipart/")
          ? Buffer.concat(chunks)
          : Buffer.concat(chunks).toString(),
        req,
        res
      );
      if (result !== undefined && !res.destroyed) {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(result));
      }
    } catch (error) {
      errors.push(error);
      res.destroy();
    }
  });
  const sockets = new WebSocketServer({ server, autoPong });
  const loopback = channelNetwork({});
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "127.0.0.1:" + server.address().port;
  const local = (input) => {
    const url = new URL(input);
    return base + url.pathname + url.search;
  };
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    if (errors.length) throw errors[0];
  });
  return {
    sockets,
    network: {
      fetch: (url, init) => fetch("http://" + local(url), init),
      socket: (url, options) => loopback.socket("ws://" + local(url), options)
    }
  };
}

export async function channelQueen(
  t,
  channelNetwork,
  handler,
  { githubNow, githubClientId = "", githubAppSlug = "" } = {}
) {
  const home = await mkdtemp(process.platform === "win32" ? join(tmpdir(), "qc-") : "/tmp/qc-");
  const env = {
    FORMICAND_AGENT_HOME: home,
    FORMICAND_AGENT_SECRET_STORE: "file",
    FORMICAND_AGENT_GITHUB_CLIENT_ID: githubClientId,
    FORMICAND_AGENT_GITHUB_APP_SLUG: githubAppSlug,
    FORMICAND_AGENT_GITHUB_WEBHOOK_PORT: "0",
    FORMICAND_AGENT_LINK_PORT: "0",
    FORMICAND_AGENT_MODEL_CATALOG_URL: "",
    FORMICAND_AGENT_RELEASES_URL: "http://127.0.0.1:1"
  };
  const prior = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  const model = handler && (await modelProtocolFixture("openai-completions", handler));
  let service;
  const start = async () => {
    service = await startAgentService({ home, version: "0.0.0-test", channelNetwork, githubNow });
  };
  const stop = async () => {
    await service?.close();
    service = undefined;
  };
  t.after(async () => {
    await stop();
    await model?.close();
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(home, { recursive: true, force: true });
  });
  await start();
  const request = (path, method = "GET", body) => controlRequest(controlAddress(home), path, method, body);
  const post = (path, body = {}) => request(path, "POST", body);
  if (model) {
    await request("/model", "PUT", {
      api: "openai-completions",
      baseUrl: model.baseUrl,
      model: "protocol-fixture",
      apiKey: randomUUID()
    });
    await waitFor(async () => (await request("/brain")).state === "ready", "model", 800);
  }
  const database = (fn) => {
    const db = new DatabaseSync(join(home, "inbox.sqlite"));
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  const status = async (name) => (await request("/channels")).find((p) => p.id === name);
  const connect = async (name, credentials) =>
    (await post("/channels/" + name, credentials)).find((p) => p.id === name);
  const revoke = async (name) =>
    request("/channels/" + name + "?session=" + (await status(name)).session, "DELETE");
  return { start, stop, request, post, home, database, status, connect, revoke };
}

export function gatewayServer(fake, ready = {}) {
  let socket,
    seq = 0;
  const logins = [],
    beats = [];
  const send = (data) => socket.send(JSON.stringify(data));
  const event = (t, d) => {
    send({ op: 0, t, d, s: ++seq });
    return seq;
  };
  fake.sockets.on("connection", (ws) => {
    socket = ws;
    ws.on("message", (bytes) => {
      const frame = JSON.parse(bytes);
      if (frame.op === 2 || frame.op === 6) {
        logins.push(frame);
        if (frame.op === 2) event("READY", { session_id: "s1", ...ready });
        else event("RESUMED", {});
      } else if (frame.op === 1) {
        beats.push(frame.d);
        send({ op: 11 });
      }
    });
    send({ op: 10, d: { heartbeat_interval: 2000 } });
  });
  return {
    event,
    logins,
    beats,
    send,
    async through(n) {
      await waitFor(() => beats.includes(n), "heartbeat after dispatch", 250);
    }
  };
}
