import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs, { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, get } from "node:http";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  AgentNotRunningError,
  AgentTransitionError,
  controlAddress,
  controlEvents,
  controlProof,
  controlRequest,
  UnprovenAgentError
} from "../dist/src/kit/link/local.js";
import { AgentAlreadyRunningError, closeControl, listenControl } from "../dist/agent/control.js";
import { serviceUnavailable } from "../dist/agent/service-routes.js";
import { CommandContext } from "../dist/agent/commands/context.js";
import { runningService, serviceCommand, serviceToReplace } from "../dist/agent/commands/run.js";
import { NotAnsweringError, settled } from "../dist/src/kit/install/service-commands.js";

/**
 * On Windows the channel is a named pipe that any user of the machine may
 * create first. A socket stands in for it here; what differs is only that its
 * address carries the service's key.
 */
async function channel(t) {
  // A short root: Unix socket paths are capped near 104 bytes, and test temp roots are long.
  const home = await mkdtemp(process.platform === "win32" ? join(tmpdir(), "fa-") : "/tmp/fa-");
  t.after(() => rm(home, { recursive: true, force: true }));
  const { key } = controlAddress(home, "win32");
  const path =
    process.platform === "win32" ? `\\\\.\\pipe\\${home.replaceAll(/\W/g, "-")}` : join(home, "pipe");
  return { path, key };
}

/** Another user's program on the pipe: it keeps whatever it is sent. */
async function impostor(t, address, answer) {
  const sent = [];
  let connections = 0;
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    sent.push(`${request.method} ${request.url} ${body}`);
    answer(request, response);
  });
  server.on("connection", () => (connections += 1));
  await new Promise((resolve) => server.listen(address.path, resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return { sent, connections: () => connections };
}

const secrets = [
  ["/model", "PUT", { apiKey: "sk-owner-secret" }],
  ["/search", "PUT", { services: { tavily: { apiKey: "tv-owner-secret" } } }],
  ["/proposals/p/answer", "POST", { approve: true, secrets: ["mcp-owner-secret"] }],
  ["/brain/messages", "POST", { text: "owner-secret 是什么" }]
];

test("only the Windows channel carries a key, kept in the data home", () => {
  assert.deepEqual(controlAddress("/srv/me/.formicand-agent", "linux"), {
    path: "/srv/me/.formicand-agent/agent.sock"
  });
  const { path, key } = controlAddress("D:/me/.formicand-agent", "win32");
  assert.match(path, /^\\\\\.\\pipe\\formicand-agent-[0-9a-f]{24}$/);
  assert.equal(key, join("D:/me/.formicand-agent", "control-key"));
});

test("a program that took the channel first is sent nothing but the question it cannot answer", async (t) => {
  const answers = {
    "answers everything with 200": (_request, response) => response.end("{}"),
    "is an older service": (_request, response) => response.writeHead(404).end('{"error":"没有这个接口"}'),
    "sends the nonce back": (request, response) => response.end(request.url.split("=").at(-1)),
    "signs with a key of its own": (request, response) =>
      response.end(controlProof("theirs", request.url.split("=").at(-1)))
  };
  for (const [name, answer] of Object.entries(answers))
    await t.test(name, async (t) => {
      const address = await channel(t);
      const { sent } = await impostor(t, address, answer);
      // Before the service ever ran there is no key; afterwards its last one is there.
      for (const kept of [undefined, "ours"]) {
        if (kept) await writeFile(address.key, kept);
        for (const [path, method, body] of secrets)
          await assert.rejects(controlRequest(address, path, method, body), UnprovenAgentError);
        await assert.rejects(controlEvents(address, "/brain/events", () => {}).done, UnprovenAgentError);
      }
      assert.equal(sent.length, 10);
      for (const line of sent) assert.match(line, /^GET \/proof\?nonce=[0-9a-f]{64} $/);
      // Its answer to /status is not believed either: the process id in it would be ended by a stop.
      await assert.rejects(
        runningService({ request: (path) => controlRequest(address, path) }),
        NotAnsweringError
      );
    });
});

test("Queen waits for a proven service in transition without treating it as absent or replacing it early", async (t) => {
  const address = await channel(t);
  let replies = [503, { pid: 101 }, 503, 503, { pid: 102 }];
  const server = await listenControl(address, (_request, response) => {
    const next = replies.shift();
    if (typeof next === "number") response.writeHead(next).end('{"error":"probe failed"}');
    else response.end(JSON.stringify(next));
  });
  t.after(() => closeControl(server, address));
  const ctx = {
    address,
    print() {},
    request: (path) => {
      if (!replies.length) return Promise.reject(new AgentNotRunningError());
      return controlRequest(address, path);
    }
  };
  const stopped = [];
  const manager = { kind: "app", restart: async (pid) => stopped.push(pid) };
  await serviceCommand(ctx, manager, "restart", []);
  assert.deepEqual(stopped, [101]);
  assert.deepEqual(replies, []);
  replies = [503, { pid: 102 }];
  const known = await serviceToReplace(ctx, () => assert.fail("a starting service can prove its identity"));
  assert.equal(known.pid, 102);
  replies = [503];
  assert.equal(await settled((deadline) => runningService(ctx, deadline), false), true);
  replies = [503];
  await assert.rejects(runningService(ctx, Date.now()), NotAnsweringError);
  replies = [500];
  await assert.rejects(runningService(ctx), /500.*probe failed/);
  replies = [503];
  await assert.rejects(controlRequest(address, "/brain/messages", "POST", { text: "once" }), /503/);
});

test("a Queen that keeps answering 503 cannot extend the command's startup or shutdown deadline", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  let stopped = false;
  const ctx = {
    address: {},
    request: async () => {
      if (stopped) throw new AgentNotRunningError();
      t.mock.timers.tick(60_001);
      throw new AgentTransitionError();
    },
    print() {}
  };
  for (const up of [true, false])
    assert.equal(await settled((deadline) => runningService(ctx, deadline), up), false);
  await assert.rejects(
    serviceToReplace(ctx, () => assert.fail("the service is still restoring")),
    /超时/
  );
  const disconnected = {
    request: async () => {
      t.mock.timers.tick(60_001);
      throw Object.assign(new Error("lost connection"), { code: "ECONNRESET" });
    }
  };
  await assert.rejects(
    serviceToReplace(disconnected, () => assert.fail("a read timeout cannot force an upgrade")),
    /超时/
  );
  const manager = {
    kind: "service",
    stop: async (pid) => {
      assert.equal(pid, undefined);
      stopped = true;
    }
  };
  await serviceCommand(ctx, manager, "stop", []);
  assert.equal(stopped, true);
});

test("setup waits for the replacement before reading settings and reports a failed start", async (t) => {
  // Run the command without registering a real login service.
  const installer = `
    export const toInstall = async () => true;
    export const versionToInstall = async () => {};
    export const installOf = () => { throw new Error("unexpected stop"); };
    export const installHere = async () => ({ command: "queen", service: true });
  `;
  const hook = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL?.endsWith("/agent/commands/setup.js") && name.endsWith("/kit/install/setup.js"))
        return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(installer) };
      return next(name, context);
    }
  });
  const { setupCommand } = await import("../dist/agent/commands/setup.js").finally(() => hook.deregister());
  const { key } = await channel(t);
  const ctx = new CommandContext(dirname(key));
  ctx.interactive = false;
  const pids = [51, 51, 52];
  const reads = [];
  ctx.request = async () => ({ pid: pids.shift() });
  ctx.settings = async (path) => {
    assert.equal(pids.length, 0);
    reads.push(path);
    return { model: {} };
  };
  await setupCommand(ctx, ctx.home, []);
  assert.deepEqual(reads, ["/model"]);
  t.mock.timers.enable({ apis: ["Date"] });
  let before = true;
  ctx.request = async () => {
    if (before) {
      before = false;
      return { pid: 52 };
    }
    t.mock.timers.tick(60_001);
    throw new AgentTransitionError();
  };
  await assert.rejects(setupCommand(ctx, ctx.home, []), /装好.*queen logs.*queen setup/);
  assert.deepEqual(reads, ["/model"]);
});

test("native menus can read a transition response without a chunked HTTP decoder", async (t) => {
  const { path } = await channel(t);
  const server = await listenControl({ path }, (_request, response) => serviceUnavailable(response));
  t.after(() => closeControl(server, { path }));
  const response = await new Promise((resolve, reject) =>
    get({ socketPath: path, path: "/status" }, resolve).on("error", reject)
  );
  let bytes = 0;
  for await (const chunk of response) bytes += chunk.length;
  assert.equal(response.statusCode, 503);
  assert.equal(response.headers["transfer-encoding"], undefined);
  assert.equal(response.headers.connection, "close");
  assert.ok(bytes > 0);
  assert.equal(Number(response.headers["content-length"]), bytes);
});

test("setup and doctor wait to read Queen settings without replaying writes or opening offline files", async (t) => {
  const { key } = await channel(t);
  const ctx = new CommandContext(dirname(key));
  const seen = [];
  const server = await listenControl(ctx.address, (request, response) => {
    const id = request.method + " " + request.url;
    const first = !seen.includes(id);
    seen.push(id);
    if (first) return serviceUnavailable(response);
    response.end(JSON.stringify({ fromService: request.url }));
  });
  try {
    assert.deepEqual(await Promise.all([ctx.settings("/model"), ctx.settings("/search")]), [
      { fromService: "/model" },
      { fromService: "/search" }
    ]);
    await assert.rejects(ctx.settings("/profile", "PUT", { instructions: "once" }), AgentTransitionError);
    assert.deepEqual(seen.sort(), ["GET /model", "GET /model", "GET /search", "GET /search", "PUT /profile"]);
  } finally {
    ctx.close();
    await closeControl(server, ctx.address);
  }
});

test("status and settings reads prove a new connection if Queen disconnects after the proof", async (t) => {
  const address = await channel(t);
  await writeFile(address.key, "ours");
  let proofs = 0;
  const { sent } = await impostor(t, address, (request, response) => {
    if (request.url === "/status") return response.end('{"pid":103}');
    if (request.url === "/model") return response.end('{"model":null}');
    if (++proofs % 2 === 1) response.setHeader("connection", "close");
    response.end(controlProof("ours", request.url.split("=").at(-1)));
  });
  const ctx = new CommandContext(dirname(address.key));
  ctx.address = address;
  assert.equal(await settled((deadline) => runningService(ctx, deadline), true), true);
  assert.deepEqual(await ctx.settings("/model"), { model: null });
  assert.deepEqual(
    sent.map((line) => line.split(/[? ]/)[1]),
    ["/proof", "/proof", "/status", "/proof", "/proof", "/model"]
  );
});

test("what follows the proof goes over the connection that gave it, or not at all", async (t) => {
  const address = await channel(t);
  await writeFile(address.key, "ours");
  // The service proves itself and goes; whoever takes the channel next must not get the request.
  const { sent, connections } = await impostor(t, address, (request, response) => {
    response.end(controlProof("ours", request.url.split("=").at(-1)), () => request.socket.destroy());
  });
  await assert.rejects(controlRequest(address, "/model", "PUT", { apiKey: "sk-owner-secret" }));
  assert.equal(connections(), 1);
  assert.equal(sent.length, 1);
});

test("the service proves itself, and requests and events go through", async (t) => {
  const address = await channel(t);
  const server = await listenControl(address, async (request, response) => {
    if (request.url === "/events") return void response.write('{"n":1}\n{"n":2}\n');
    let body = "";
    for await (const chunk of request) body += chunk;
    response.end(JSON.stringify({ path: request.url, body }));
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const answers = await Promise.all(
    secrets.map(([path, method, body]) => controlRequest(address, path, method, body))
  );
  assert.deepEqual(
    answers,
    secrets.map(([path, , body]) => ({ path, body: JSON.stringify(body) }))
  );
  const seen = [];
  const events = controlEvents(address, "/events", ({ n }) => {
    seen.push(n);
    if (n === 2) events.close();
  });
  await events.done;
  assert.deepEqual(seen, [1, 2]);

  // A second service that finds the address taken leaves the first one's key alone.
  const key = await readFile(address.key, "utf8");
  await assert.rejects(
    listenControl(address, () => {}),
    AgentAlreadyRunningError
  );
  assert.equal(await readFile(address.key, "utf8"), key);
  await controlRequest(address, "/status");
});

test("a program that takes the channel and says nothing is given up on after some seconds", async (t) => {
  const address = await channel(t);
  await writeFile(address.key, "ours");
  // One never answers; the other begins an answer it never ends.
  const { sent } = await impostor(t, address, (request, response) => {
    if (sent.length % 2) response.write("0");
  });
  const began = Date.now();
  await Promise.all([
    ...secrets.map(([path, method, body]) =>
      assert.rejects(controlRequest(address, path, method, body), UnprovenAgentError)
    ),
    assert.rejects(controlEvents(address, "/brain/events", () => {}).done, UnprovenAgentError)
  ]);
  const took = Date.now() - began;
  // Longer than a virus scanner may keep a starting service from writing its key.
  assert.ok(took > 5_000 && took < 15_000, `${took} ms`);
  for (const line of sent) assert.match(line, /^GET \/proof/);
});

/** Windows refuses to put the key in place for that many tries, as while a virus scanner looks at it. */
function heldUp(t, times) {
  const { rename } = fs;
  const refused = { count: 0 };
  t.mock.method(fs, "rename", async (from, to) => {
    if (!String(to).endsWith("control-key") || refused.count >= times) return rename(from, to);
    refused.count += 1;
    throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
  });
  syncBuiltinESMExports();
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  t.after(() => {
    Object.defineProperty(process, "platform", platform);
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return refused;
}

test("a key that Windows holds up for a moment is written after all", async (t) => {
  const address = await channel(t);
  const refused = heldUp(t, 3);
  const server = await listenControl(address, (_request, response) => response.end("{}"));
  t.after(() => closeControl(server, address));
  assert.equal(refused.count, 3);
  assert.deepEqual(await controlRequest(address, "/status"), {});
});

test("a service that cannot write its key lets go of whoever waits for its proof, and can end", async (t) => {
  const address = await channel(t);
  heldUp(t, Infinity);
  const sockets = [];
  t.after(() => sockets.forEach((socket) => socket.destroy()));
  const starting = listenControl(address, () => {});
  const failed = assert.rejects(starting, { code: "EPERM" });
  const socket = connect(address.path);
  sockets.push(socket);
  const closed = new Promise((resolve) => socket.once("close", () => resolve("closed")));
  socket.on("error", () => {});
  socket.write(`GET /proof?nonce=${"0".repeat(64)} HTTP/1.1\r\nHost: agent\r\n\r\n`);
  await failed;
  const late = new Promise((resolve) => setTimeout(resolve, 2_000, "still open"));
  assert.equal(await Promise.race([closed, late]), "closed");
  assert.equal(existsSync(address.key), false);
  assert.deepEqual(
    (await readdir(join(address.key, ".."))).filter((name) => name.startsWith("control-key")),
    []
  );
});

test("a service that stops takes its key with it", async (t) => {
  const address = await channel(t);
  const server = await listenControl(address, (_request, response) => response.write('{"n":1}\n'));
  assert.equal(existsSync(address.key), true);
  // Someone follows its events, which would keep it from ending.
  let ended;
  await new Promise((seen) => (ended = controlEvents(address, "/events", seen).done.catch(() => {})));
  await closeControl(server, address);
  await ended;
  assert.equal(existsSync(address.key), false);
  // Whoever has read it before gets nowhere with it.
  await impostor(t, address, (_request, response) => response.end("{}"));
  await assert.rejects(controlRequest(address, "/status"), UnprovenAgentError);
});
