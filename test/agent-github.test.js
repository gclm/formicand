import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Nodes } from "../dist/agent/nodes.js";
import { channelQueen, platform } from "./fixtures/queen-channels.mjs";
import { waitFor } from "./fixtures/queen.mjs";

const repo = { id: 71, full_name: "demo/one" };
const other = { id: 72, full_name: "demo/two" };
const login = "/channels/github/login";
const repositories = "/channels/github/repositories";
const user = { id: 101, login: "fixture-owner" };
const now = Date.parse("2026-12-26T18:00:00Z");
const iso = (millis) => new Date(millis).toISOString();

function issue(number, updated, overrides = {}) {
  return {
    number,
    user: { id: 22, login: "contributor" },
    title: "Details from GitHub",
    state: "open",
    comments: 0,
    created_at: iso(updated),
    updated_at: iso(updated),
    ...overrides
  };
}

async function github(t, customize = {}) {
  const clientId = "client-fixture";
  const auth = {
    clock: now,
    device: randomUUID(),
    access: randomUUID(),
    refresh: randomUUID(),
    requests: [],
    grants: [],
    refreshes: [],
    installations: [{ id: 37 }],
    repos: [repo],
    account: user
  };
  const fake = await platform(t, async (url, body, req, res) => {
    const path = url.pathname;
    if (customize.telegram && path.startsWith("/bot")) return customize.telegram(url, body, req, res);
    if (path.startsWith("/login/")) {
      const input = Object.fromEntries(new URLSearchParams(body));
      assert.equal(req.method, "POST");
      assert.equal(req.headers.authorization, undefined);
      assert.equal(input.client_id, clientId);
      assert.equal(input.client_secret, undefined);
      if (path === "/login/device/code") {
        assert.deepEqual(Object.keys(input), ["client_id"]);
        return {
          device_code: auth.device,
          user_code: "CODE-1234",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
          ...customize.device
        };
      }
      assert.equal(path, "/login/oauth/access_token");
      if (input.grant_type === "refresh_token") {
        assert.ok(input.refresh_token === auth.refresh);
        auth.refreshes.push(auth.clock);
        if (auth.refuse) return { error: "bad_refresh_token", error_description: auth.refresh };
        auth.access = randomUUID();
        auth.refresh = randomUUID();
      } else {
        assert.equal(input.grant_type, "urn:ietf:params:oauth:grant-type:device_code");
        assert.ok(input.device_code === auth.device);
        auth.grants.push(auth.clock);
        const reply = customize.authorize?.(auth);
        if (reply) return reply;
      }
      return {
        access_token: auth.access,
        expires_in: 28_800,
        refresh_token: auth.refresh,
        refresh_token_expires_in: 15_552_000
      };
    }
    assert.equal(req.method, "GET");
    assert.ok(req.headers.authorization === "Bearer " + auth.access);
    assert.equal(req.headers.accept, "application/vnd.github+json");
    auth.requests.push({ path, query: url.search, etag: req.headers["if-none-match"] });
    if (path === "/user") return auth.account;
    if (path === "/user/installations") return { installations: auth.installations };
    if (path === "/user/installations/37/repositories") return { repositories: auth.repos };
    if (customize.api) return customize.api(url, req, res, auth);
    assert.fail("unexpected path " + path);
  });
  const network = {
    ...fake.network,
    fetch(url, init) {
      const target = new URL(url);
      assert.equal(
        target.origin,
        target.pathname.startsWith("/login/")
          ? "https://github.com"
          : target.pathname.startsWith("/bot")
            ? "https://api.telegram.org"
            : "https://api.github.com"
      );
      if (!target.pathname.startsWith("/bot")) assert.equal(init.redirect, "error");
      return fake.network.fetch(url, init);
    }
  };
  const q = await channelQueen(t, network, undefined, {
    githubClientId: customize.unconfigured ? "" : clientId,
    githubNow: () => auth.clock
  });
  const status = () => q.status("github");
  const begin = async () => {
    const reply = await q.post(login, { session: (await status()).session });
    const pending = reply.find((item) => item.id === "github");
    assert.equal(pending.code, "CODE-1234");
    assert.equal(pending.connected, false);
    return pending;
  };
  const signedIn = () =>
    waitFor(async () => {
      const item = await status();
      return item.connected && item;
    }, "GitHub sign-in");
  const signIn = async () => {
    await begin();
    auth.clock += 5000;
    return signedIn();
  };
  const list = async () => q.request(repositories + "?session=" + (await status()).session);
  const select = async (repository = repo.id, target, enabled = true) =>
    q.post(repositories, { session: (await status()).session, repository, enabled, target });
  const sql = (query) => q.database((db) => db.prepare(query).all());
  const events = async () =>
    (await q.request("/conversations/" + (await status()).conversation + "/brain/history")).events;
  return { ...q, auth, status, begin, signIn, signedIn, list, select, sql, events };
}

test("GitHub requires a configured client, a trusted device URL and a live code", async (t) => {
  await t.test("unconfigured", async (t) => {
    const f = await github(t, { unconfigured: true });
    assert.equal((await f.status()).configured, false);
    await assert.rejects(f.post(login), /Client ID/);
    assert.deepEqual(f.auth.requests, []);
  });
  await t.test("verification URL is fixed", async (t) => {
    const f = await github(t, { device: { verification_uri: "https://unexpected.invalid/" } });
    await assert.rejects(f.post(login), /连接失败/);
    assert.equal((await f.status()).code, undefined);
  });
  await t.test("cancel, expiry and slow_down", async (t) => {
    const f = await github(t, {
      authorize: ({ grants }) =>
        [{ error: "authorization_pending" }, { error: "slow_down" }][grants.length - 1]
    });
    const first = await f.begin();
    await f.revoke("github");
    const next = await f.begin();
    await assert.rejects(f.request("/channels/github?session=" + first.session, "DELETE"), /状态已变化/);
    f.auth.clock = next.expires;
    await waitFor(async () => (await f.status()).status.includes("已失效"), "expired code");
    assert.deepEqual(f.auth.grants, []);
    await f.begin();
    for (let n = 1; n <= 2; n++) {
      f.auth.clock += 5000;
      await waitFor(() => f.auth.grants.length === n, "poll device");
      await delay(50);
    }
    f.auth.clock += 9999;
    await delay(1100);
    assert.equal(f.auth.grants.length, 2);
    f.auth.clock++;
    const account = await f.signedIn();
    assert.equal(account.code, undefined);
    assert.equal(account.account, user.login);
  });
});

test("GitHub lists installed repositories, validates the exact project locally and rotates stored grants", async (t) => {
  let online = true;
  const computer = { id: "one", name: "Mac", online: true, projects: [{ id: "p1", name: "One" }] };
  t.mock.method(Nodes.prototype, "list", async () => (online ? [computer] : []));
  t.mock.method(Nodes.prototype, "find", async (id) => (online && id === computer.id ? computer : undefined));
  const f = await github(t, {
    api: (url) => {
      assert.equal(url.pathname, "/repos/demo/one/issues");
      return [];
    }
  });
  const signed = await f.signIn();
  const { auth } = f;
  auth.installations = [];
  assert.deepEqual((await f.list()).repositories, []);
  auth.installations = [{ id: 37 }, { id: 89, suspended_at: iso(now) }];
  assert.deepEqual((await f.list()).repositories, [
    { id: 71, name: repo.full_name, enabled: false, available: true }
  ]);
  await assert.rejects(f.select(100), /有权访问/);
  await assert.rejects(f.select(71, { computer: "one", project: "other" }), /项目不可用/);
  await assert.rejects(f.select(71, { computer: "other", project: "p1" }), /项目不可用/);
  const target = { computer: "one", project: "p1" };
  await f.select(71, target);
  online = false;
  const current = await f.list();
  assert.equal(current.targets.length, 0);
  assert.deepEqual(current.repositories[0].target, target);
  await assert.rejects(f.select(71, target), /项目不可用/);
  const before = auth.refresh;
  auth.clock += 8 * 3600 * 1000;
  await Promise.all([f.list(), f.list()]);
  assert.equal(auth.refreshes.length, 1);
  const stored = await readFile(join(f.home, "secrets", "channel-github"), "utf8");
  assert.ok(stored.includes(auth.access) && stored.includes(auth.refresh) && !stored.includes(before));
  const publicData = JSON.stringify([
    await f.status(),
    current,
    f.sql("SELECT * FROM github_account"),
    await f.events()
  ]);
  for (const secret of [auth.access, auth.refresh, auth.device, before])
    assert.ok(!publicData.includes(secret));
  await f.stop();
  await f.start();
  assert.equal((await f.status()).session, signed.session);
  assert.deepEqual((await f.list()).repositories[0].target, target);
  auth.refuse = true;
  auth.clock += 8 * 3600 * 1000;
  await assert.rejects(f.list(), /重新登录/);
  assert.equal((await f.status()).connected, false);
  auth.account = { id: 222, login: "different" };
  await f.begin();
  auth.clock += 5000;
  await waitFor(async () => (await f.status()).hint.includes("与原账号不同"), "reject different account");
  auth.account = user;
  const restored = await f.signIn();
  assert.equal(restored.conversation, signed.conversation);
  assert.notEqual(restored.session, signed.session);
  await assert.rejects(
    f.post(repositories, { session: signed.session, repository: 71, enabled: false }),
    /状态已变化/
  );
  assert.deepEqual((await f.list()).repositories[0].target, target);
  await f.select();
  assert.equal((await f.list()).repositories[0].target, undefined);
  await f.select(71, undefined, false);
  assert.equal((await f.status()).selected, 0);
  await f.revoke("github");
  assert.equal((await f.status()).account, undefined);
  assert.equal((await readdir(join(f.home, "secrets"))).includes("channel-github"), false);
  assert.deepEqual(f.sql("SELECT * FROM github_account"), []);
});

test("60-second scans use ETags and page through issues and PRs, fetching exact details only after selection", async (t) => {
  let stage = 0;
  const then = now + 10000;
  const f = await github(t, {
    api: (url, req, res) => {
      const name = url.pathname.startsWith("/repos/demo/one/") ? repo.full_name : other.full_name;
      const first = name === repo.full_name;
      const prefix = "/repos/" + name;
      if (url.pathname === prefix + "/issues") {
        const page = Number(url.searchParams.get("page"));
        assert.equal(url.search, `?state=all&sort=updated&direction=desc&per_page=100&page=${page}`);
        const version = first ? stage : Math.min(stage, 1);
        const tag = `"v${version}"`;
        if (page === 1 && req.headers["if-none-match"] === tag) {
          res.statusCode = 304;
          return {};
        }
        if (page === 1) res.setHeader("etag", tag);
        if (!stage) return [{ number: 1, updated_at: iso(now) }];
        if (first && page === 1) {
          res.setHeader("link", '<https://untrusted.invalid/page2>; rel="next"');
          return [{ number: 10, updated_at: iso(then), title: "untrusted preview" }];
        }
        if (first) {
          assert.equal(req.headers["if-none-match"], undefined);
          assert.equal(page, 2);
          return [
            { number: 11, updated_at: iso(then), pull_request: {} },
            { number: 1, updated_at: iso(now) }
          ];
        }
        return [{ number: 10, updated_at: iso(then) }];
      }
      if (first && url.pathname === prefix + "/pulls/11")
        return issue(11, then, { head: { sha: (stage === 1 ? "a" : "b").repeat(40) } });
      assert.equal(url.pathname, prefix + "/issues/10");
      return issue(10, then, { title: "Details <!-- hidden -->from\u200b GitHub", comments: stage - 1 });
    }
  });
  f.auth.repos.push(other);
  const account = await f.signIn();
  assert.equal(
    (await f.request("/conversations")).conversations.find((c) => c.id === account.conversation).title,
    "GitHub"
  );
  await f.list();
  assert.equal(f.auth.requests.filter((r) => r.path.startsWith("/repos")).length, 0);
  await f.select();
  await f.select(other.id);
  const tags = () => f.sql("SELECT etag FROM github_repo ORDER BY id").map((r) => r.etag);
  await waitFor(() => tags().every((tag) => tag === '"v0"'), "initial watermark");
  assert.deepEqual(await f.events(), []);
  stage = 1;
  f.auth.clock += 59999;
  await delay(1100);
  assert.equal(f.auth.requests.filter((r) => r.path.endsWith("/issues")).length, 2);
  f.auth.clock++;
  await waitFor(async () => (await f.events()).length === 3, "initial notifications");
  const events = await f.events();
  assert.ok(
    events.every(
      (e) => e.type === "external-notice" && e.source.from === "external" && e.source.author === "contributor"
    )
  );
  assert.deepEqual(
    events.map((e) => e.source.location),
    [
      "https://github.com/demo/one/issues/10",
      "https://github.com/demo/one/pull/11",
      "https://github.com/demo/two/issues/10"
    ]
  );
  assert.match(events[0].text, /Issue新建\nDetails from GitHub/);
  assert.doesNotMatch(events[0].text, /untrusted preview|hidden|\u200b/);
  assert.match(events[1].text, /PR新建/);
  assert.equal(f.auth.requests.filter((r) => r.etag === '"v0"').length, 2);
  stage = 2;
  f.auth.clock += 60000;
  await waitFor(async () => (await f.events()).length === 5, "comment and new head even within one second");
  const updated = await f.events();
  assert.match(updated[3].text, /有新评论/);
  assert.match(updated[4].text, /有新提交/);
  assert.deepEqual(tags(), ['"v2"', '"v1"']);
  assert.equal(f.sql("SELECT * FROM github_item").length, 3);
  assert.deepEqual((await f.request("/brain/history")).events, []);
  assert.deepEqual((await f.request("/works")).works, []);
  assert.deepEqual(f.sql("SELECT * FROM inbox"), []);
  // Simulate a shutdown after the transcript fsync but before the receipt was marked delivered.
  await f.stop();
  f.database((db) =>
    db.prepare("UPDATE github_notice SET pending=? WHERE id=?").run(JSON.stringify(events[0]), events[0].id)
  );
  const last = f.auth.requests.length;
  await f.start();
  await waitFor(
    () =>
      f.auth.requests.slice(last).filter((r) => r.etag).length === 2 &&
      f.sql("SELECT id FROM github_notice WHERE pending IS NOT NULL").length === 0,
    "restart and 304"
  );
  assert.deepEqual(await f.events(), updated);
  assert.deepEqual(
    f.auth.requests
      .slice(last)
      .filter((r) => r.path.startsWith("/repos"))
      .map((r) => r.etag),
    tags()
  );
  await f.revoke("github");
  assert.deepEqual(f.sql("SELECT * FROM github_notice"), []);
  assert.deepEqual(
    (await f.request("/conversations/" + account.conversation + "/brain/history")).events,
    updated
  );
});

test("a partial scan preserves committed receipts, honors Retry-After and reset across restart, then replays safely", async (t) => {
  let tries = 0;
  const f = await github(t, {
    api: (url, req, res, auth) => {
      if (url.pathname.endsWith("/issues")) {
        assert.equal(req.headers["if-none-match"], undefined);
        res.setHeader("etag", '"complete"');
        return [
          { number: 1, updated_at: iso(now + 11000) },
          { number: 2, updated_at: iso(now + 9000) }
        ];
      }
      if (url.pathname.endsWith("/1")) return issue(1, now + 11000);
      if (++tries === 1) {
        res.statusCode = 429;
        res.setHeader("Retry-After", "150");
        return { message: auth.access };
      }
      if (tries === 2) {
        res.statusCode = 403;
        res.setHeader("X-RateLimit-Remaining", "0");
        res.setHeader("X-RateLimit-Reset", String((auth.clock + 120000) / 1000));
        return { message: "limit" };
      }
      return issue(2, now + 9000);
    }
  });
  await f.signIn();
  await f.list();
  await f.select();
  const paused = () => f.sql("SELECT pause FROM github_account")[0].pause;
  await waitFor(
    async () => paused() === f.auth.clock + 150000 && (await f.events()).length === 1,
    "partial scan paused"
  );
  const status = await f.status();
  assert.match(status.hint, /限流/);
  assert.ok(!JSON.stringify(status).includes(f.auth.access));
  assert.equal(f.sql("SELECT etag FROM github_repo")[0].etag, null);
  const count = f.auth.requests.length;
  await f.stop();
  f.auth.clock += 149999;
  await f.start();
  await assert.rejects(f.list(), /限流/);
  assert.equal(f.auth.requests.length, count);
  f.auth.clock++;
  await waitFor(() => paused() === f.auth.clock + 120000, "rate limit reset");
  assert.equal((await f.events()).length, 1);
  f.auth.clock += 120000;
  await waitFor(async () => (await f.events()).length === 2, "completed scan");
  assert.equal(f.sql("SELECT etag FROM github_repo")[0].etag, '"complete"');
  assert.equal(tries, 3);
  assert.deepEqual(
    (await f.events()).map((e) => e.source.location.split("/").at(-1)),
    ["1", "2"]
  );
});

test("GitHub receipt and bound private delivery roll back together and recover once with the platform message id", async (t) => {
  let reply, throttle;
  const sent = [];
  const item = issue(19, now + 10000, { title: "需要核对的标题" });
  const f = await github(t, {
    api: (url) => (url.pathname.endsWith("/issues") ? [item] : item),
    telegram: (url, body, req, res) => {
      const op = url.pathname.split("/").at(-1);
      if (op === "getMe") return { ok: true, result: { id: 99, is_bot: true } };
      if (op === "sendMessage") {
        const message = JSON.parse(body);
        assert.equal(message.chat_id, 111);
        sent.push(message.text);
        if (sent.length === 3) {
          return new Promise((resolve) => {
            throttle = () => {
              res.statusCode = 429;
              resolve({ ok: false, error_code: 429, parameters: { retry_after: 1 } });
            };
          });
        }
        return { ok: true, result: { message_id: sent.length + 100 } };
      }
      assert.equal(op, "getUpdates");
      return new Promise((resolve) => {
        reply = (text) =>
          resolve({
            ok: true,
            result: [
              {
                update_id: 1,
                message: {
                  message_id: 27,
                  chat: { type: "private", id: 111 },
                  from: { id: 111, is_bot: false },
                  text
                }
              }
            ]
          });
        res.on("close", () => resolve(undefined));
      });
    }
  });
  const { code } = await f.connect("telegram", { token: "99:" + randomUUID() });
  await waitFor(() => reply, "Telegram binding");
  reply(code);
  await waitFor(() => sent.length === 1, "bound");
  await f.signIn();
  await f.list();
  f.database((db) =>
    db.exec("CREATE TRIGGER blocked BEFORE INSERT ON channel_delivery BEGIN SELECT RAISE(ABORT,'disk'); END;")
  );
  await f.select();
  await waitFor(async () => (await f.status()).hint.includes("查询失败"), "failed transaction");
  assert.deepEqual(f.sql("SELECT * FROM github_notice"), []);
  assert.deepEqual(f.sql("SELECT * FROM github_item"), []);
  assert.deepEqual(await f.events(), []);
  assert.equal(sent.length, 1);
  await f.stop();
  f.database((db) => db.exec("DROP TRIGGER blocked"));
  await f.start();
  const receipt = await waitFor(
    () => f.sql("SELECT * FROM channel_delivery WHERE message='102'")[0],
    "platform receipt"
  );
  await waitFor(async () => (await f.events()).length === 1, "GitHub conversation");
  const [notice] = await f.events();
  assert.equal(receipt.notice, notice.id);
  assert.equal(receipt.work, null);
  assert.equal(sent[1], notice.text);
  assert.match(sent[1], /demo\/one#19/);
  await f.stop();
  const calls = f.auth.requests.length;
  await f.start();
  await waitFor(() => f.auth.requests.length >= calls + 4, "detail replay");
  await f.list();
  assert.equal((await f.events()).length, 1);
  assert.equal(sent.length, 2);
  assert.equal(f.sql("SELECT id FROM github_notice").length, 1);

  // A late rate-limit response must not queue the same text again after the owner disconnects.
  f.auth.clock += 60_000;
  item.updated_at = iso(f.auth.clock);
  item.comments++;
  await waitFor(() => throttle, "send started");
  await f.revoke("github");
  throttle();
  await delay(1300);
  assert.equal(sent.length, 3);
  assert.deepEqual(f.sql("SELECT * FROM channel_retry"), []);
  assert.deepEqual(f.sql("SELECT * FROM channel_delivery WHERE state IN ('pending','sending')"), []);
  assert.equal(f.sql("SELECT message FROM channel_delivery WHERE message='102'").length, 1);
});

test("a final successful response with zero quota delays the detail, including after a restart", async (t) => {
  let lists = 0,
    details = 0;
  const item = issue(28, now + 10000, { user: null });
  const f = await github(t, {
    api: (url, req, res, auth) => {
      if (url.pathname.endsWith("/issues")) {
        if (++lists === 1) {
          res.setHeader("x-ratelimit-remaining", "0");
          res.setHeader("x-ratelimit-reset", String((auth.clock + 120000) / 1000));
        }
        res.setHeader("etag", '"quota"');
        return [item];
      }
      details++;
      return item;
    }
  });
  await f.signIn();
  await f.list();
  await f.select();
  await waitFor(async () => (await f.status()).status === "等待限流解除", "last API allowance used");
  assert.equal(details, 0);
  assert.equal(f.sql("SELECT etag FROM github_repo")[0].etag, null);
  await f.stop();
  f.auth.clock += 119999;
  await f.start();
  await assert.rejects(f.list(), /限流/);
  assert.equal(lists, 1);
  f.auth.clock++;
  await waitFor(async () => (await f.events()).length === 1, "resumed detail");
  assert.equal(details, 1);
  assert.equal((await f.events())[0].source.author, "作者已不可用");
});

test("disconnect aborts a pending GitHub detail without publishing or resurrecting the subscription", async (t) => {
  let reading = false,
    canceled = false;
  const f = await github(t, {
    api: (url, req, res) => {
      if (url.pathname.endsWith("/issues")) return [issue(22, now + 10000)];
      reading = true;
      return new Promise((resolve) =>
        res.on("close", () => {
          canceled = true;
          resolve(undefined);
        })
      );
    }
  });
  const account = await f.signIn();
  await f.list();
  await f.select();
  await waitFor(() => reading, "pending request");
  await f.revoke("github");
  await waitFor(() => canceled, "abort");
  await f.stop();
  await f.start();
  assert.equal((await f.status()).session, undefined);
  assert.deepEqual(f.sql("SELECT * FROM github_repo"), []);
  assert.deepEqual((await f.request("/conversations/" + account.conversation + "/brain/history")).events, []);
});
