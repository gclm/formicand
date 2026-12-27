import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { github, repo, other, issue, now } from "./fixtures/queen-github.mjs";
import { fakeHooks, sign, address } from "./fixtures/queen-github-hooks.mjs";
import { waitFor } from "./fixtures/queen.mjs";

const minute = 60_000;
async function setup(t, options = {}) {
  const hooks = fakeHooks();
  hooks.automatic = options.automatic ?? true;
  const scans = [],
    details = [];
  const items = [];
  const f = await github(t, {
    hooks,
    api(url, req, res, auth) {
      const [, , owner, name, kind, number] = url.pathname.split("/");
      if (!number) {
        assert.equal(kind, "issues");
        scans.push([owner + "/" + name, auth.clock]);
        return (options.list ? options.list(items) : items).map((item) => ({
          number: item.number,
          updated_at: item.updated_at,
          ...(item.head ? { pull_request: {} } : {})
        }));
      }
      const item = items.find((r) => r.number === Number(number));
      assert.ok(item, url.pathname);
      assert.equal(kind, item.head ? "pulls" : "issues");
      details.push(Number(number));
      return options.detail?.(item, res, auth) ?? item;
    }
  });
  f.auth.repos.push(other);
  await f.signIn();
  await f.list();
  await f.select();
  const count = (n) => waitFor(() => scans.length >= n, "issue scans " + n);
  const hint = (pattern) => waitFor(async () => pattern.test((await f.status()).hint), String(pattern));
  const keys = async () =>
    (await readdir(join(f.home, "secrets"))).filter((n) => n.startsWith("github-webhook-"));
  return { ...f, hooks, scans, details, items, count, hint, keys };
}

test("only a signed raw POST to the dedicated endpoint can confirm a repository or leave a durable signal", async (t) => {
  const f = await setup(t, { automatic: false });
  const { hooks } = f;
  for (const invalid of [
    "http://public.example.test",
    "https://localhost",
    "https://user:pw@example.test",
    "https://test.example/?secret=x",
    "https://test.example/pairing"
  ]) {
    await assert.rejects(f.push(invalid), /HTTPS/);
  }
  await assert.rejects(f.post("/channels/github/push", { session: randomUUID(), address }), /状态已变化/);
  assert.equal((await f.status()).push.port, 0);
  await f.push(address);
  const hook = await hooks.wait();
  const send = (opts) => hooks.send(hook, "ping", {}, opts);
  await f.count(1);
  for (const path of [
    "/",
    "/pairing",
    "/devices",
    "/api/channels",
    "/channels/github/push",
    "/brain/messages",
    "/github/webhook/",
    "/github/webhook?x",
    "//github/webhook"
  ]) {
    assert.equal(await send({ path }), 404, path);
  }
  assert.equal(await send({ method: "GET" }), 404);
  const bad = Buffer.from("{broken");
  assert.equal(await send({ raw: bad, signature: sign("other", bad) }), 401);
  assert.equal(await send({ raw: bad }), 400);
  assert.equal(await send({ signature: "sha256=aa" }), 401);
  assert.equal(await send({ raw: Buffer.alloc(2 * 1024 * 1024 + 1) }), 413);
  assert.equal(await send({ raw: Buffer.alloc(2 * 1024 * 1024 + 1), split: 1024 * 1024 }), 413);
  assert.equal(await hooks.ping(hook, { hook_id: 999 }), 400);
  assert.equal(await hooks.ping(hook, { repository: other }), 400);
  assert.equal(await hooks.send(hook, "issues", { issue: { number: 1 } }), 409);
  assert.equal((await f.status()).push.active, 0);
  const raw = Buffer.from(
    `{\n "zen": "测试签名", "repository": {"id":${repo.id}}, "hook_id": ${hook.id} }\n`
  );
  assert.equal(await send({ raw, signature: sign(hook.config.secret, raw.toString().trim()) }), 401);
  assert.equal(await send({ raw, split: raw.indexOf("测") + 1 }), 204);
  await hooks.active();
  assert.match((await f.status()).status, /推送中/);
  const entry = issue(1, now + 10000);
  f.items.push(entry);
  const change = { issue: { number: 1, title: "推送中不可信的标题" }, action: "opened" };
  const delivery = randomUUID();
  const signal = () => hooks.send(hook, "issues", change, { delivery });
  f.database((db) =>
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON github_delivery BEGIN SELECT RAISE(ABORT,'test'); END")
  );
  assert.equal(await signal(), 503);
  f.database((db) => db.exec("DROP TRIGGER fail"));
  assert.equal(await signal(), 204);
  assert.equal(f.sql("SELECT number FROM github_delivery WHERE number=1")[0].number, 1);
  assert.equal(await signal(), 204);
  await waitFor(async () => (await f.events()).length === 1, "pushed issue");
  const events = await f.events();
  assert.match(events[0].text, /Details from GitHub/);
  assert.doesNotMatch(events[0].text, /不可信/);
  assert.equal(f.scans.length, 1);
  assert.equal(f.details.length, 1);
  assert.equal(f.sql("SELECT number FROM github_delivery WHERE number=1").length, 1);
  const visible = JSON.stringify([
    await f.status(),
    await f.list(),
    events,
    f.sql("SELECT * FROM github_hook"),
    f.sql("SELECT * FROM github_delivery")
  ]);
  assert.ok(
    !visible.includes(hook.config.secret) && !visible.includes(f.auth.access) && !visible.includes("不可信")
  );
  assert.equal((await f.keys()).length, 1);
  f.auth.clock += 15 * minute;
  await f.count(2);
  await waitFor(
    () => f.sql("SELECT watermark FROM github_repo")[0].watermark === Date.parse(entry.updated_at),
    "catch-up cursor"
  );
  assert.equal((await f.events()).length, 1);
  assert.equal(f.scans.length, 2);
});

test("an unconfirmed test expires at 30 seconds, deletes just its hook, and keeps one-minute polling", async (t) => {
  const f = await setup(t, { automatic: false });
  await f.push(address);
  const hook = await f.hooks.wait();
  await f.count(1);
  await f.hint(/等待.*测试请求/);
  assert.equal(await f.hooks.ping(hook, {}, { signature: sign("another", "") }), 401);
  f.auth.clock += 29999;
  await delay(1100);
  assert.deepEqual(f.hooks.removed, []);
  f.auth.clock++;
  await f.hint(/30 秒.*每分钟查询/);
  assert.deepEqual(f.hooks.removed, [hook.id]);
  assert.deepEqual(await f.keys(), []);
  assert.equal((await f.status()).push.port, 0);
  f.auth.clock += 30000;
  await f.count(2);
  assert.equal(f.hooks.created.length, 1);
  await f.stop();
  await f.start();
  await f.count(3);
  await f.hint(/30 秒.*每分钟查询/);
  assert.equal(f.hooks.created.length, 1);
  f.hooks.automatic = true;
  await f.push(address);
  await f.hooks.active();
  assert.equal(f.hooks.created.length, 2);
  assert.equal(await f.hooks.ping(hook), 401);
});

test("active hooks detect a silent tunnel, fall back to minute scans and recover without recreating", async (t) => {
  const f = await setup(t);
  const { hooks } = f;
  await f.push(address);
  const hook = await hooks.wait();
  await hooks.active();
  await f.count(1);
  const replay = randomUUID();
  assert.equal(await hooks.ping(hook, {}, { delivery: replay }), 204);
  hooks.automatic = false;
  f.auth.clock += 5 * minute;
  await waitFor(() => hooks.probes.length === 1, "GitHub ping requested");
  assert.equal(f.scans.length, 1);
  f.auth.clock += 30000;
  await f.hint(/未收到推送探测.*每分钟/);
  await f.count(2);
  assert.equal(await hooks.ping(hook, {}, { delivery: replay }), 204);
  assert.equal((await f.status()).push.active, 0);
  f.auth.clock += minute;
  await f.count(3);
  f.auth.clock += minute;
  await f.count(4);
  hooks.automatic = true;
  f.auth.clock += minute;
  await hooks.active();
  assert.deepEqual(hooks.probes, [hook.id, hook.id, hook.id]);
  assert.equal(hooks.created.length, 1);
  assert.deepEqual(hooks.removed, []);
  const count = f.scans.length;
  f.auth.clock += minute;
  await delay(1100);
  assert.equal(f.scans.length, count);
  assert.equal((await f.status()).push.problem, "");
});

test("restart reuses the saved hook, rotation, unsubscribe, disable and disconnect remove only owned ids", async (t) => {
  const f = await setup(t);
  const { hooks } = f;
  await f.push(address + "/");
  const first = await hooks.wait();
  await hooks.active();
  await f.stop();
  assert.deepEqual(hooks.removed, []);
  await f.start();
  await hooks.active();
  assert.deepEqual(hooks.probes, [first.id]);
  assert.equal(hooks.created.length, 1);
  await f.select(other.id);
  await hooks.active(2);
  const second = hooks.created[1];
  assert.notEqual(first.config.secret, second.config.secret);
  assert.equal(await hooks.ping(second, {}, { headers: { "X-GitHub-Hook-ID": String(first.id) } }), 401);
  await f.select(other.id, undefined, false);
  assert.deepEqual(hooks.removed, [second.id]);
  assert.equal(await hooks.ping(second), 401);
  const next = "https://changed.example.test";
  await f.push(next);
  await hooks.active();
  assert.deepEqual(hooks.removed, [second.id, first.id]);
  const third = hooks.created[2];
  assert.equal(third.config.url, next + "/github/webhook");
  assert.equal(await hooks.ping(first), 401);
  await f.push("");
  assert.deepEqual(hooks.removed, [second.id, first.id, third.id]);
  assert.deepEqual(await f.keys(), []);
  assert.equal((await f.status()).push.address, "");
  await f.push(next);
  await hooks.active();
  await f.revoke("github");
  assert.deepEqual(hooks.removed, [second.id, first.id, third.id, hooks.created[3].id]);
  assert.deepEqual(await f.keys(), []);
  assert.equal((await f.status()).push.port, 0);
  assert.deepEqual(f.sql("SELECT * FROM github_hook"), []);
  assert.deepEqual(f.sql("SELECT * FROM github_delivery"), []);
});

test("a Webhooks 403 explains the permission and still polls, failed cleanup tells the owner where to look", async (t) => {
  const f = await setup(t);
  const { hooks } = f;
  hooks.refuse = (res) => {
    res.statusCode = 403;
    return { message: "Resource not accessible by integration" };
  };
  await f.push(address);
  await f.hint(/应用安装设置.*Webhooks.*每分钟/);
  assert.equal((await f.status()).connected, true);
  assert.deepEqual(await f.keys(), []);
  await f.count(1);
  f.auth.clock += minute;
  await f.count(2);
  hooks.refuse = undefined;
  await f.push(address);
  await hooks.active();
  hooks.failDelete = (res) => {
    res.statusCode = 403;
    return { message: f.auth.access };
  };
  await f.revoke("github");
  const after = await f.status();
  assert.match(after.hint, /demo\/one.*Settings.*Webhooks.*#700/);
  assert.ok(!after.hint.includes(f.auth.access));
  assert.equal(after.connected, false);
  assert.deepEqual(await f.keys(), []);
});

test("a failed detail survives restart and neither a transferred item nor a transient error blocks later signals", async (t) => {
  let unavailable = true;
  const f = await setup(t, {
    list: () => [],
    detail(item, res) {
      if (item.number === 7 || (unavailable && item.number === 8)) {
        res.statusCode = item.number === 7 ? 404 : 503;
        return { message: "temporarily unavailable" };
      }
    }
  });
  await f.push(address);
  const hook = await f.hooks.wait();
  await f.hooks.active();
  await f.count(1);
  for (const number of [7, 8, 9]) {
    f.items.push(issue(number, now + 10000));
    assert.equal(await f.hooks.send(hook, "issues", { issue: { number } }), 204);
  }
  await f.hint(/查询失败/);
  await waitFor(async () => (await f.events()).some((e) => e.text.includes("#9")), "later issue");
  assert.deepEqual(
    f.sql("SELECT number FROM github_delivery WHERE pending=1").map((r) => r.number),
    [8]
  );
  await f.stop();
  // The ETag/list cannot help recover this hint: only the committed delivery points to the item.
  unavailable = false;
  await f.start();
  await f.hooks.active();
  await waitFor(async () => (await f.events()).length === 2, "durable retry");
  assert.deepEqual(f.sql("SELECT * FROM github_delivery WHERE pending=1"), []);
  assert.equal(f.details.filter((n) => n === 7).length, 1);
  assert.equal((await f.events()).filter((e) => e.text.includes("#8")).length, 1);
});

test("an event arriving while the previous version is being read stays pending until a second fetch", async (t) => {
  let release;
  const done = new Promise((resolve) => (release = resolve));
  let started = false;
  const f = await setup(t, {
    async detail(item) {
      const snapshot = { ...item };
      started = true;
      await done;
      return snapshot;
    }
  });
  await f.push(address);
  const hook = await f.hooks.wait();
  await f.hooks.active();
  await f.count(1);
  const current = issue(18, now + 10000);
  f.items.push(current);
  try {
    assert.equal(await f.hooks.send(hook, "issues", { issue: { number: 18 } }), 204);
    await waitFor(() => started, "in-flight detail");
    current.comments++;
    current.updated_at = new Date(now + 20000).toISOString();
    assert.equal(await f.hooks.send(hook, "issue_comment", { issue: { number: 18 } }), 204);
    assert.equal(f.sql("SELECT * FROM github_delivery WHERE pending=1").length, 2);
  } finally {
    release();
  }
  await waitFor(async () => (await f.events()).length === 2, "comment on in-flight issue");
  assert.match((await f.events())[1].text, /有新评论/);
  assert.deepEqual(f.details, [18, 18]);
});

test("hook setup observes GitHub's retry-after without mistaking a rate limit for missing permission", async (t) => {
  const f = await setup(t);
  await f.count(1);
  let calls = 0;
  f.hooks.refuse = (res) => {
    calls++;
    res.statusCode = 403;
    res.setHeader("retry-after", "90");
    return { message: "secondary rate limit" };
  };
  await f.push(address);
  await f.hint(/限流/);
  assert.doesNotMatch((await f.status()).hint, /同意 Webhooks/);
  f.hooks.refuse = undefined;
  f.auth.clock += 89999;
  await delay(1100);
  assert.equal(calls, 1);
  assert.equal(f.hooks.created.length, 0);
  assert.equal(f.scans.length, 1);
  f.auth.clock++;
  await f.hooks.active();
  assert.equal(f.hooks.created.length, 1);
});

test("a lost creation response is recovered by the signed ping after restart without adopting hooks by URL", async (t) => {
  const f = await setup(t, { automatic: false });
  f.hooks.loseResponse = true;
  await f.push(address);
  const hook = await f.hooks.wait();
  await f.list();
  assert.equal(f.sql("SELECT id FROM github_hook")[0].id, null);
  await f.stop();
  await f.start();
  await f.hint(/等待.*测试请求/);
  assert.equal(f.hooks.created.length, 1);
  const unrelated = { ...hook, id: 1, config: { ...hook.config, secret: randomUUID() } };
  assert.equal(await f.hooks.ping(unrelated), 401);
  assert.equal(await f.hooks.ping(hook), 204);
  await f.hooks.active();
  await f.push("");
  assert.deepEqual(f.hooks.removed, [hook.id]);
});

test("a busy webhook port does not prevent polling, and a later retry can enable just the reachable repository", async (t) => {
  const f = await setup(t);
  const busy = createServer();
  await new Promise((resolve) => busy.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    if (busy.listening) busy.close();
  });
  await f.count(1);
  await f.stop();
  process.env.FORMICAND_AGENT_GITHUB_WEBHOOK_PORT = String(busy.address().port);
  await f.start();
  await f.list();
  await f.push(address);
  await f.hint(/端口.*占用/);
  assert.equal(f.hooks.created.length, 0);
  await f.count(2);
  await new Promise((resolve) => busy.close(resolve));
  f.hooks.refusedRepo = other.id;
  f.hooks.refuse = (res, repository) => {
    assert.equal(repository.id, other.id);
    res.statusCode = 403;
    return {};
  };
  await f.select(other.id);
  await f.push(address);
  await f.hint(/demo\/two.*Webhooks/);
  await f.hooks.active();
  assert.equal((await f.status()).status, "部分推送中");
  await f.count(3);
  f.auth.clock += minute;
  await f.count(4);
  assert.equal(f.scans[3][0], other.full_name);
  f.hooks.refuse = undefined;
  await f.push(address);
  await f.hooks.active(2);
  assert.equal(f.hooks.created.length, 2);
});

test("uncertain setup or cleanup tells the owner where to look without deleting any unconfirmed id", async (t) => {
  const f = await setup(t, { automatic: false });
  f.hooks.failDelete = (res) => {
    res.statusCode = 503;
    return { message: f.auth.access };
  };
  await f.push(address);
  const hook = await f.hooks.wait();
  await f.list();
  f.auth.clock += 30000;
  await f.hint(/Settings.*Webhooks.*#700/);
  await f.stop();
  await f.start();
  await f.hint(/Settings.*Webhooks.*#700/);
  assert.ok(!(await f.status()).hint.includes(f.auth.access));
  assert.deepEqual(f.hooks.removed, []);
  f.hooks.loseResponse = true;
  f.hooks.failDelete = undefined;
  await f.push("https://another.example.test");
  const uncertain = await f.hooks.wait(2);
  await f.list();
  assert.notEqual(uncertain.id, hook.id);
  await f.push("");
  await f.hint(/未取得 demo\/one.*Settings.*Webhooks/);
  assert.deepEqual(f.hooks.removed, [hook.id]);
  assert.doesNotMatch((await f.status()).hint, /#700/);
  assert.deepEqual(await f.keys(), []);
});

test("failed delete retries once per push settings save or start and clears the warning only on 204 or 404", async (t) => {
  const f = await setup(t);
  const { hooks } = f;
  await f.push(address);
  const { id } = await hooks.wait();
  await hooks.active();
  const failure = (code) => (res) => {
    res.statusCode = code;
    return {};
  };
  hooks.failDelete = failure(503);
  await f.push("");
  await f.hint(/#700/);
  assert.deepEqual(hooks.attempts, [id]);
  await f.stop();
  await f.start();
  await f.list();
  assert.deepEqual(hooks.attempts, [id, id]);
  await f.hint(/#700/);
  f.auth.clock += minute;
  await f.count(3);
  assert.deepEqual(hooks.attempts, [id, id]);
  hooks.failDelete = failure(200);
  await f.push("");
  assert.deepEqual(hooks.attempts, [id, id, id]);
  await f.hint(/#700/);
  hooks.failDelete = failure(404);
  await f.push(address);
  await hooks.active();
  assert.deepEqual(hooks.attempts, [id, id, id, id]);
  assert.doesNotMatch((await f.status()).hint, /#700/);
  hooks.failDelete = failure(403);
  await f.select(repo.id, undefined, false);
  await f.hint(/#701/);
  hooks.failDelete = undefined;
  await f.stop();
  await f.start();
  await f.list();
  assert.deepEqual(hooks.removed, [701]);
  assert.equal((await f.status()).push.warning, "");
  await f.push("");
  assert.deepEqual(hooks.attempts, [id, id, id, id, 701, 701]);
});

test("disconnect forgets credentials but retries a retired hook only after the same account returns", async (t) => {
  const f = await setup(t);
  await f.push(address);
  await f.hooks.active();
  f.hooks.failDelete = (res) => {
    res.statusCode = 503;
    return {};
  };
  await f.revoke("github");
  await f.stop();
  await f.start();
  const original = f.auth.account;
  f.auth.account = { id: 222, login: "another-owner" };
  f.hooks.failDelete = undefined;
  await f.signIn();
  await f.push("");
  assert.deepEqual(f.hooks.attempts, [700]);
  assert.doesNotMatch((await f.status()).hint, /demo\/one/);
  await f.revoke("github");
  f.auth.account = original;
  await f.signIn();
  await waitFor(() => f.hooks.removed.length === 1, "cleanup on account return");
  assert.deepEqual(f.hooks.attempts, [700, 700]);
  assert.equal((await f.status()).push.warning, "");
});
