import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { linkRequest } from "../dist/src/kit/link/http.js";
import { dialLink } from "../dist/src/kit/link/link.js";
import { fixture } from "./fixtures/queen-feishu.mjs";
import { github, login, repo, repositories } from "./fixtures/queen-github.mjs";
import { keyPair, waitFor } from "./fixtures/queen.mjs";
import { createPersonalAgentClient } from "../web/assets/controllers/personal-agent-client.js";

test("channel settings keep the opening Queen's fingerprint, even if the selected chat or pairing changes", async () => {
  const calls = [];
  const client = createPersonalAgentClient({
    bridge: {},
    nonce: "window",
    fetchImpl: async (url, init) => {
      calls.push([url, init.headers["x-formicand-agent"], init.headers["x-formicand-desktop-nonce"]]);
      return Response.json([]);
    }
  });
  client.bindAgent("first");
  client.bindConversation("third-party-chat");
  const form = { target: "first", method: "POST", body: { token: "fixture" } };
  await client.request("/channels/slack", form);
  client.bindAgent("second");
  await assert.rejects(client.request("/channels/slack", form), { status: 409 });
  assert.deepEqual(calls, [["/personal-agent/channels/slack", "first", "window"]]);
});

// Join using the local fixture only once. All settings traffic then takes the actual paired link.
async function desktop(t, queen, secrets) {
  const device = keyPair();
  const { agent, port } = await queen.post("/devices", {
    name: "Desktop",
    publicKey: device.raw.toString("base64url")
  });
  const { link, welcome } = await dialLink({
    host: "127.0.0.1",
    port,
    agentKey: Buffer.from(agent.publicKey, "base64url"),
    deviceKey: device.privateKey,
    hello: { name: "Desktop" }
  });
  t.after(() => link.close());
  assert.equal(welcome.state, "ready");
  return async (path, method = "GET", body, expected = 200) => {
    const { status, text } = await linkRequest(link, { method, path, body });
    for (const secret of secrets) assert.ok(secret && !text.includes(secret), "no credential in a reply");
    assert.equal(status, expected, method + " " + path);
    return JSON.parse(text);
  };
}

test("a paired desktop binds through Queen, shares the tray state and can only revoke the chosen session", async (t) => {
  const f = await fixture(t);
  const ask = await desktop(t, f, Object.values(f.credentials));
  const items = await ask("/channels");
  assert.deepEqual(
    items.map((item) => item.id),
    ["feishu", "weixin", "qqbot", "telegram", "discord", "slack", "github"]
  );
  await ask("/channels/feishu", "POST", { appSecret: f.credentials.appSecret }, 400);
  const first = (await ask("/channels/feishu", "POST", f.credentials))[0];
  await waitFor(async () => (await f.status()).status === "等待私聊验证", "awaiting DM");
  assert.equal((await f.status()).code, first.code);
  const conversation = await f.bind(first.code);
  const [bound] = await ask("/channels");
  assert.equal(bound.conversation, conversation);
  assert.equal(bound.code, undefined);
  await ask("/channels/feishu?session=" + randomUUID(), "DELETE", undefined, 400);
  assert.equal((await f.status()).conversation, conversation);
  await ask("/channels/feishu?session=" + bound.session, "DELETE");
  assert.equal((await f.status()).status, "未绑定");
  await f.clean();
});

test("a paired desktop can sign in to GitHub, choose a repository, manage push and disconnect without tokens", async (t) => {
  const f = await github(t);
  const ask = await desktop(t, f, [f.auth.device, f.auth.access, f.auth.refresh]);
  const state = (items) => items.find((item) => item.id === "github");
  assert.equal(state(await ask(login, "POST", {})).code, "CODE-1234");
  f.auth.clock += 5000;
  const { session } = await f.signedIn();
  const list = await ask(repositories + "?session=" + session);
  assert.ok(list.repositories.some((item) => item.id === repo.id));
  assert.equal(
    state(await ask(repositories, "POST", { session, repository: repo.id, enabled: true })).selected,
    1
  );
  const update = await ask("/channels/github/push", "POST", { session, address: "" });
  assert.equal(state(update).push.address, "");
  await ask("/channels/github?session=" + session, "DELETE");
  assert.equal((await f.status()).connected, false);
});
