import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { channelNetwork } from "../dist/agent/channels/transport.js";
import { ChannelRecords } from "../dist/agent/channels/records.js";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

test("channel HTTPS and WSS both tunnel through HTTPS_PROXY and respect NO_PROXY", async (t) => {
  const hits = [];
  const proxy = createServer();
  proxy.on("connect", (request, socket) => {
    hits.push(request.url);
    socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => proxy.close(resolve)));
  const env = { HTTPS_PROXY: "http://127.0.0.1:" + proxy.address().port };
  const check = async (net, host) => {
    try {
      await assert.rejects(net.fetch("https://" + host + "/api", { signal: AbortSignal.timeout(3000) }));
      await new Promise((resolve, reject) => {
        const ws = net.socket("wss://" + host + "/gateway");
        const timeout = setTimeout(() => reject(new Error("socket timeout")), 3000);
        ws.onerror = ws.onclose = () => {
          clearTimeout(timeout);
          resolve();
        };
      });
    } finally {
      await net.close();
    }
  };
  await check(channelNetwork(env), "example.invalid");
  assert.deepEqual(hits, ["example.invalid:443", "example.invalid:443"]);
  await check(channelNetwork({ ...env, NO_PROXY: "127.0.0.2" }), "127.0.0.2:1");
  assert.equal(hits.length, 2);
});

test("a rate-limit deadline survives restart, blocks the next message and expires after a six-minute retry window", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const id = randomUUID();
    const queue = new ChannelRecords(db);
    queue.bind({ conversation: id, provider: "sample", account: "bot", chat: "direct", peer: "me" });
    queue.enqueue(id, "one", "first");
    queue.enqueue(id, "two", "later");
    let waited = 0;
    for (let i = 1; i <= 8; i++) {
      const row = queue.claim(id);
      assert.equal(row.attempt, i);
      assert.equal(row.body, "first");
      queue.finish(row.sequence, row.attempt, { state: "retry", after: i === 2 ? 30000 : 0 });
      if (i < 8) {
        const restarted = new ChannelRecords(db);
        const remaining = restarted.claim(id).wait;
        if (i === 2) assert.ok(remaining > 25000);
        waited += remaining;
        db.exec("UPDATE channel_retry SET due=0");
      }
    }
    assert.ok(waited > 300000 && waited < 600000);
    assert.equal(queue.counts(id).failed, 1);
    assert.equal(queue.claim(id).body, "later");
  } finally {
    db.close();
  }
});

test("passive reply slots survive interruption and only definitive non-delivery releases a slot", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const id = randomUUID();
    let queue = new ChannelRecords(db);
    queue.bind({ conversation: id, provider: "sample", account: "bot", chat: "direct", peer: "me" });
    queue.offerReply(id, "original", Date.now() + 60000);
    for (const name of ["a", "b", "c", "d"]) queue.enqueue(id, name, name);
    const send = (index, state) => {
      const row = queue.claim(id);
      assert.deepEqual(
        queue.reserveReply(id, row.sequence, 2),
        index ? { id: "original", index } : undefined
      );
      if (state) queue.finish(row.sequence, row.attempt, { state });
      else queue = new ChannelRecords(db);
    };
    send(1, "retry");
    db.exec("UPDATE channel_retry SET due=0");
    send(1, "failed");
    send(1, "unknown");
    send(2);
    queue.offerReply(id, "original", Date.now() + 120000);
    send(undefined, "sent");
    queue.offerReply(id, "new", Date.now() + 60000);
    queue.offerReply(id, "original", Date.now() + 120000);
    queue.enqueue(id, "e", "e");
    const row = queue.claim(id);
    assert.deepEqual(queue.reserveReply(id, row.sequence, 2), { id: "new", index: 1 });
  } finally {
    db.close();
  }
});
