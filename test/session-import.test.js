import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { readOmniConversation } from "../dist/src/dashboard/omnisession.js";
import { projectResolver } from "../dist/src/dashboard/session-import-projects.js";
import { LocalWorkspaceStore } from "../dist/src/workspace/workspace-store.js";
import { startDashboard } from "./dashboard-fixture.mjs";
import { fixtureFetch } from "./fixtures/backend-credentials.mjs";
import { seed, isolatedOmniEnv } from "./fixtures/session-import.mjs";
import { modelProtocolFixture } from "./model-protocol-fixture.mjs";

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), "formicand-import-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return realpath(path);
}

test("the selected source and completed messages survive a bundle, secrets and tool records do not", () => {
  const source = { provider: "codex", id: "native" };
  const record = (kind, text, extra = {}) => ({
    kind,
    payload: { text },
    sensitivity: "normal",
    replay_policy: "contextual",
    ...extra
  });
  const events = [
    record("message_user", "First prompt"),
    record("tool_call", "never run"),
    record("message_assistant", "private", { sensitivity: "secret" }),
    record("message_assistant", "Reply"),
    record("message_user", "Unanswered prompt")
  ];
  const bundle = {
    manifest: { schema_version: "1.0", source, event_count: events.length },
    snapshot: { session: source, events }
  };
  const result = readOmniConversation(bundle, "codex:native");
  assert.equal(result.incomplete, true);
  assert.deepEqual(
    result.messages.map((m) => m.text),
    ["First prompt", "Reply"]
  );
  assert.throws(() => readOmniConversation(bundle, "claude:native"), /无法读取/);
  assert.throws(
    () =>
      readOmniConversation({ ...bundle, manifest: { ...bundle.manifest, event_count: 0 } }, "codex:native"),
    /无法读取/
  );
});

test("project matching preserves Git boundaries, path aliases, unavailable folders, and archived names", async (t) => {
  const root = await folder(t);
  const project = join(root, "atlas"),
    alias = join(root, "alias"),
    nested = join(project, "worktrees", "atlas");
  await mkdir(join(nested, "src"), { recursive: true });
  await writeFile(join(nested, ".git"), "gitdir: isolated");
  await symlink(project, alias, "junction");
  const original = { projectId: "project_one", projectName: "Custom title", projectDirectory: project };
  const match = await projectResolver([original]);
  assert.equal((await match(alias)).projectId, original.projectId);
  assert.equal((await match(join(project, "worktrees"))).name, "Custom title");
  assert.deepEqual(await match(join(nested, "src")), { action: "create", name: "atlas", directory: nested });
  assert.equal((await match(join(root, "deleted"))).action, "choose");
  assert.equal((await match("")).action, "choose");
  const archived = await projectResolver([{ ...original, removedAt: "yesterday" }]);
  assert.equal((await archived(alias)).action, "restore");
});

test("a failed initializer never exposes or strands an empty conversation", async (t) => {
  const root = await folder(t);
  const store = new LocalWorkspaceStore(root);
  await assert.rejects(
    store.createNewTask(
      "retry",
      { goal: "import" },
      {
        source: "test",
        initialize: async () => {
          throw new Error("cannot write transcript");
        }
      }
    ),
    /cannot write/
  );
  assert.equal(existsSync(join(root, "retry")), false);
  assert.deepEqual(await store.listTasks(), []);
  await store.createNewTask("retry", { goal: "second attempt" });
  assert.equal((await store.readTask("retry")).goal, "second attempt");
});

const prepared = existsSync(
  new URL("../dist/src/omnisession-bin/omni" + (process.platform === "win32" ? ".exe" : ""), import.meta.url)
);
test(
  "offline import works even when the previously selected model connection is gone",
  { skip: prepared ? false : "npm run prepare:omnisession" },
  async (t) => {
    const home = await folder(t);
    const cwd = join(home, "offline");
    await mkdir(cwd);
    const session = seed(home, cwd);
    const dashboard = await startDashboard({
      defaultProject: false,
      env: isolatedOmniEnv(home),
      config: { roleModels: { version: 1, host: { main: { profileId: "removed-connection" } } } }
    });
    t.after(() => dashboard.stop());
    const post = (action, body) =>
      fixtureFetch(dashboard.base + "/api/session-import/" + action, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      });
    const { sessions } = await (await post("list", { provider: "codex" })).json();
    const response = await post("import", { session, revision: sessions[0].revision });
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    const detail = await (await fixtureFetch(dashboard.base + "/api/tasks/" + result.taskId)).json();
    assert.equal(detail.task.status, "completed");
  }
);

test(
  "real OmniSession imports all three providers once, survives restart and passes history to Pi",
  {
    timeout: 90000,
    skip: prepared ? false : "npm run prepare:omnisession"
  },
  async (t) => {
    const home = await folder(t),
      cwd = join(home, "atlas");
    await mkdir(cwd);
    const codex = seed(home, cwd, {
      zstd: true,
      archive: true,
      messages: ["Codex first", "Original reply", "Another prompt", "Final reply", "DO NOT SEND"]
    });
    const claude = seed(home, cwd, { provider: "claude", messages: ["Claude first", "Claude reply"] });
    const agy = seed(home, cwd, {
      provider: "antigravity",
      short: true,
      messages: ["Antigravity first", "Antigravity reply"]
    });
    const noReply = seed(home, join(home, "missing"), { messages: ["Nothing finished"] });
    const unavailable = seed(home, join(home, "removed"), { messages: ["Unavailable", "Done"] });
    const model = await modelProtocolFixture("openai-completions", () => ({ text: "Continued." }), {
      signal: t.signal
    });
    t.after(() => model.close());
    const d = await startDashboard({
      defaultProject: false,
      modelEndpoint: model.baseUrl,
      model: "protocol-fixture",
      config: { api: "openai-completions" },
      env: isolatedOmniEnv(home)
    });
    t.after(() => d.stop());
    const revisions = new Map();
    const request = async (path, body, headers = {}) => {
      if (body?.session) body = { revision: revisions.get(body.session) ?? "0".repeat(64), ...body };
      const response = await fixtureFetch(d.base + "/api/" + path, {
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json", ...headers },
        body: body && JSON.stringify(body)
      });
      return { status: response.status, ...(await response.json()) };
    };
    const post = async (action, data) => {
      const value = await request("session-import/" + action, data);
      assert.equal(value.status, 200, JSON.stringify(value));
      for (const item of value.sessions ?? []) revisions.set(item.session, item.revision);
      return value;
    };
    assert.equal((await request("session-import/list", { provider: "unknown" })).status, 400);
    assert.equal((await request("session-import/list", { provider: "codex", directory: home })).status, 400);
    assert.equal((await request("session-import/preview", { session: "../../secret" })).status, 400);
    assert.equal((await request("session-import/import", { session: codex })).status, 409);
    const runToken = await readFile(join(d.root, "run-credential"), "utf8");
    assert.equal(
      (await request("session-import/list", { provider: "codex" }, { "x-formicand-token": runToken.trim() }))
        .status,
      403
    );
    const list = await Promise.all(
      ["codex", "claude", "antigravity"].map((provider) => post("list", { provider }))
    );
    for (const session of [codex, claude, agy]) {
      const item = list.flatMap((x) => x.sessions).find((x) => x.session === session);
      assert.equal(item.project.action, "create");
      assert.equal(item.project.directory, cwd);
      assert.equal(item.imported, false);
    }
    assert.equal((await request("tasks")).projects.length, 0);
    assert.equal(
      (await request("session-import/import", { session: codex, revision: "1".repeat(64) })).status,
      409
    );
    const preview = await post("preview", { session: codex });
    assert.equal(preview.incomplete, true);
    assert.deepEqual(
      preview.messages.map((m) => m.text),
      ["Codex first", "Original reply", "Another prompt", "Final reply"]
    );
    assert.equal((await request("session-import/import", { session: noReply })).status, 422);
    assert.equal((await request("tasks")).projects.length, 0);
    const imported = await Promise.all(
      [codex, claude, agy, codex].map((session) => post("import", { session }))
    );
    assert.equal(new Set(imported.map((x) => x.projectId)).size, 1);
    assert.equal(new Set(imported.map((x) => x.taskId)).size, 3);
    assert.equal(imported.filter((row) => row.duplicate).length, 1);
    assert.equal((await request("session-import/import", { session: unavailable })).status, 409);
    await post("import", { session: unavailable, projectId: imported[0].projectId });
    assert.equal(model.requests.length, 0);
    const projects = (await request("tasks")).projects;
    assert.deepEqual(
      projects.map((p) => [p.projectName, p.tasks.length]),
      [["atlas", 4]]
    );
    assert.equal(
      projects[0].tasks.every((row) => row.status === "completed"),
      true
    );
    await d.restart();
    const after = await post("list", { provider: "codex" });
    assert.equal(after.sessions.find((row) => row.session === codex).imported, true);
    assert.equal((await post("import", { session: codex })).duplicate, true);
    const task = "tasks/" + imported[0].taskId;
    const before = await request(task);
    assert.deepEqual(
      before.messages.map((row) => row.role),
      ["user", "assistant", "user", "assistant"]
    );
    assert.equal((await request(task + "/run", { prompt: "Now continue." })).error, undefined);
    await model.waitForCount(1);
    const sent = JSON.stringify(model.requests[0].body.messages);
    for (const expected of ["Codex first", "Final reply", "Now continue."])
      assert.ok(sent.includes(expected), expected);
    assert.ok(!sent.includes("DO NOT SEND"));
    for (let i = 0; i < 300; i++) {
      const detail = await request(task);
      if (!detail.runtime.active && detail.task.status === "completed") {
        assert.match(JSON.stringify(detail.messages.at(-1)), /Continued\./);
        return;
      }
      await delay(50);
    }
    assert.fail("Imported Pi session did not settle");
  }
);

test(
  "a batch keeps parent and child projects separate and restores a directory alias by its original ID",
  {
    timeout: 60000,
    skip: prepared ? false : "npm run prepare:omnisession"
  },
  async (t) => {
    const home = await folder(t);
    const parent = join(home, "parent"),
      child = join(parent, "child"),
      other = join(home, "original"),
      alias = join(home, "link");
    await mkdir(child, { recursive: true });
    await mkdir(other);
    await symlink(other, alias, "junction");
    const refs = [parent, child, other].map((dir) => seed(home, dir));
    const d = await startDashboard({ defaultProject: false, env: isolatedOmniEnv(home) });
    t.after(() => d.stop());
    const post = async (path, body) => {
      const response = await fixtureFetch(d.base + "/api/" + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      });
      const result = await response.json();
      assert.ok(response.ok, JSON.stringify(result));
      return result;
    };
    const { project } = await post("projects", { projectName: "Archive alias", projectDirectory: alias });
    await post("projects/" + project.projectId + "/archive", {});
    const { sessions } = await post("session-import/list", { provider: "codex" });
    const saved = [];
    for (const session of refs) {
      const item = sessions.find((row) => row.session === session);
      saved.push(await post("session-import/import", { session, revision: item.revision }));
    }
    assert.equal(new Set(saved.map((row) => row.projectId)).size, 3);
    assert.equal(saved[2].projectId, project.projectId);
    const list = await (await fixtureFetch(d.base + "/api/tasks")).json();
    assert.deepEqual(list.projects.map((p) => p.projectName).sort(), ["Archive alias", "child", "parent"]);
  }
);
