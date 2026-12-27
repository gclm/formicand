import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { channelQueen, platform } from "./queen-channels.mjs";
import { waitFor } from "./queen.mjs";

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
        if (auth.refreshFailure) return auth.refreshFailure(res);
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
    assert.ok(req.headers.authorization === "Bearer " + auth.access);
    assert.equal(req.headers.accept, "application/vnd.github+json");
    auth.requests.push({ path, query: url.search, etag: req.headers["if-none-match"] });
    if (customize.hooks && path.includes("/hooks")) return customize.hooks.handle(url, body, req, res, auth);
    assert.equal(req.method, "GET");
    if (path === "/user") return auth.account;
    if (path === "/user/installations") return { installations: auth.installations };
    if (path === "/user/installations/37/repositories") return { repositories: auth.repos };
    if (customize.api) return customize.api(url, req, res, auth);
    assert.fail("unexpected path " + path);
  });
  const network = {
    ...fake.network,
    socket: customize.slack?.socket ?? fake.network.socket,
    fetch(url, init) {
      const target = new URL(url);
      if (customize.slack && target.origin === "https://slack.com") return customize.slack.fetch(url, init);
      assert.equal(
        target.origin,
        target.pathname.startsWith("/login/")
          ? "https://github.com"
          : target.pathname.startsWith("/bot")
            ? "https://api.telegram.org"
            : "https://api.github.com"
      );
      if (!target.pathname.startsWith("/bot")) assert.equal(init.redirect, "error");
      if (auth.offline && target.pathname === "/login/oauth/access_token") throw auth.offline;
      return fake.network.fetch(url, init);
    }
  };
  const q = await channelQueen(t, network, customize.model, {
    githubClientId: customize.unconfigured ? "" : clientId,
    githubAppSlug: customize.appSlug,
    githubNow: () => auth.clock
  });
  const status = () => q.status("github");
  if (customize.hooks) customize.hooks.status = status;
  const push = async (address) =>
    q.post("/channels/github/push", { session: (await status()).session, address });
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
  const select = async (repository = repo.id, target, enabled = true, automatic) =>
    q.post(repositories, { session: (await status()).session, repository, enabled, target, automatic });
  const sql = (query) => q.database((db) => db.prepare(query).all());
  const events = async () =>
    (await q.request("/conversations/" + (await status()).conversation + "/brain/history")).events;
  return { ...q, auth, status, begin, signIn, signedIn, list, select, sql, events, push };
}

export { github, repo, other, login, repositories, user, now, iso, issue };
