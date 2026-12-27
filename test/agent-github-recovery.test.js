import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { readFile, rename, mkdir, rmdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { GitHubRecords } from "../dist/agent/channels/github-records.js";
import { ChannelRecords } from "../dist/agent/channels/records.js";
import { github, repo, now, iso, issue } from "./fixtures/queen-github.mjs";
import { waitFor } from "./fixtures/queen.mjs";

test("network failures, timeouts, server errors and temporary OAuth failures never expire a refresh credential", async (t) => {
  const f = await github(t, { api: () => [] });
  const signed = await f.signIn();
  await f.list();
  await f.select();
  const auth = f.auth;
  auth.offline = new TypeError("offline");
  auth.clock += 8 * 3600000;
  await assert.rejects(f.list(), /连接失败/);
  assert.equal((await f.status()).connected, true);
  assert.equal(f.sql("SELECT expired FROM github_account")[0].expired, 0);
  auth.offline = new DOMException("request timed out", "TimeoutError");
  await assert.rejects(f.list(), /连接失败|超时/);
  auth.offline = undefined;
  auth.refreshFailure = (res) => {
    res.statusCode = 503;
    return { error: "bad_refresh_token" };
  };
  await assert.rejects(f.list(), /连接失败/);
  auth.refreshFailure = () => ({ error: "temporarily_unavailable" });
  await assert.rejects(f.list(), /连接失败/);
  auth.refreshFailure = undefined;
  auth.clock += 300000;
  await waitFor(
    () => auth.requests.some((r) => r.path.endsWith("/issues")) && auth.refreshes.length >= 3,
    "automatic recovery"
  );
  assert.equal((await f.status()).session, signed.session);
  await f.stop();
  await f.start();
  await f.list();
  assert.equal((await f.status()).connected, true);
  auth.clock += 16000000 * 1000;
  await assert.rejects(f.list(), /重新登录/);
  assert.equal((await f.status()).connected, false);
});

test("a rotated token survives a temporary local write failure and saves on retry without spending the old token twice", async (t) => {
  const f = await github(t);
  await f.signIn();
  const path = join(f.home, "secrets", "channel-github");
  await rename(path, path + ".saved");
  await mkdir(path);
  f.auth.clock += 8 * 3600000;
  await assert.rejects(f.list(), /存储/);
  assert.equal((await f.status()).connected, true);
  await rmdir(path);
  await rename(path + ".saved", path);
  f.auth.clock += 60000;
  await waitFor(
    async () => (await readFile(path, "utf8")).includes(f.auth.refresh),
    "persist rotated refresh token"
  );
  await f.stop();
  await f.start();
  await f.list();
  assert.equal(f.auth.refreshes.length, 1);
});

test("only six observable GitHub changes notify, metadata advances silently, and merged PRs stay merged", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const channels = new ChannelRecords(db);
  channels.bind({
    provider: "telegram",
    conversation: "0c5bf244-5c31-473f-b4c1-77e9ecc9d990",
    account: "a",
    chat: "c",
    peer: "p"
  });
  const records = new GitHubRecords(db, channels);
  records.subscribe(repo, now);
  const [sub] = records.subscriptions();
  const item = issue(3, now + 1000, { head: { sha: "a".repeat(40) }, merged: false });
  let cursor = now;
  function change(patch, expected) {
    cursor += 1000;
    Object.assign(item, patch, { updated_at: iso(cursor) });
    records.receive(sub, item, cursor);
    const notice = records.next();
    if (expected) {
      assert.ok(notice.text.includes("PR" + expected), notice.text);
      records.delivered(notice.id);
    } else assert.equal(notice, undefined);
    assert.equal(db.prepare("SELECT updated FROM github_item WHERE number=3").get().updated, cursor);
  }
  change({}, "新建");
  change({ labels: ["bug"] });
  change({ assignee: "someone" });
  change({ state: "closed" }, "已关闭");
  change({ state: "open" }, "重新打开");
  change({ head: { sha: "b".repeat(40) } }, "有新提交");
  change({ comments: 1 }, "有新评论");
  change({ state: "closed", merged: true }, "已合并");
  change({ title: "edited" });
  records.receive(sub, issue(6, cursor, { created_at: iso(now - 3600000) }), cursor);
  assert.equal(records.next(), undefined);
  assert.equal(db.prepare("SELECT count(*) n FROM channel_delivery").get().n, 6);
});

test("only a configured app slug is available for opening the GitHub installation page", async (t) => {
  for (const appSlug of ["fixture-queen", "bad/name?redirect=elsewhere", ""]) {
    await t.test(appSlug || "unset", async (t) => {
      const f = await github(t, { appSlug });
      f.auth.installations = [];
      await f.signIn();
      assert.equal((await f.list()).appSlug, appSlug === "fixture-queen" ? appSlug : undefined);
    });
  }
});
