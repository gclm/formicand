import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startDashboard } from "./dashboard-fixture.mjs";
import { fixtureFetch } from "./fixtures/backend-credentials.mjs";
import { maestroPrograms, lines, json } from "./fixtures/local-agent.mjs";
import { eventually } from "./fixtures/local-programs.mjs";
import { modelProtocolFixture } from "./model-protocol-fixture.mjs";
import { providerConfig } from "./model-provider-fixture.mjs";

const models = { codex: "mini", claude: "sonnet", antigravity: "pro" };
async function fixture(t, main, config = {}) {
  const home = await mkdtemp(join(tmpdir(), "maestro-program-"));
  const programs = await maestroPrograms(home);
  const project = join(home, "project");
  const dashboard = await startDashboard({
    defaultProject: false,
    env: programs.env,
    config: {
      ...programs.config,
      ...config,
      ...(main ? { roleModels: { version: 1, host: { main: { profileId: main } } } } : {})
    }
  });
  const id = "maestro-local";
  const root = join(dashboard.workspaceRoot, id);
  const path = "/api/tasks/" + id;
  async function api(url, body, expected) {
    const response = await fixtureFetch(dashboard.base + url, {
      ...(body === undefined
        ? {}
        : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000)
    });
    const data = await response.json();
    assert.ok(
      expected ? response.status === expected : response.ok,
      url + " " + response.status + " " + JSON.stringify(data).slice(0, 500)
    );
    return data;
  }
  t.after(async () => {
    try {
      await api(path + "/action", { action: "cancel" });
    } finally {
      await dashboard.stop();
      await rm(home, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  const created = await api("/api/projects", { projectDirectory: project, projectName: "Maestro fixture" });
  await api("/api/tasks", { taskId: id, goal: "Maestro test", projectId: created.project.projectId });
  const calls = () => lines(join(home, "calls.jsonl"));
  async function send(prompt, choice = {}, failure = false) {
    const run = await api(path + "/run", { prompt, ...choice });
    const dir = join(root, "runs", run.runId);
    const end = Date.now() + 45_000;
    let detail;
    do {
      await delay(130);
      detail = await api(path);
      if (!detail.runtime.active) break;
    } while (Date.now() < end);
    if (failure && !detail.runtime.active && detail.task?.status === "failed") return { detail, run, dir };
    if (
      failure ||
      detail.runtime.active ||
      detail.task?.status === "failed" ||
      !detail.messages.some((message) => message.role === "assistant")
    ) {
      const stderr = await readFile(join(dir, "runtime-stderr.log"), "utf8").catch(() => "");
      const output = await readFile(join(dir, "runtime-output.log"), "utf8").catch(() => "");
      assert.fail(
        JSON.stringify({
          run,
          status: detail.task?.status,
          active: detail.runtime.active,
          stderr: stderr.slice(-1800),
          output: output.slice(-1100),
          calls: (await calls()).map((v) => v.message ?? v.kind)
        })
      );
    }
    return { detail, run, dir };
  }
  return { api, calls, send, root, path, project };
}

test(
  "native quota exhaustion stops the turn and blocks the next dispatch without fallback",
  { timeout: 90000 },
  async (t) => {
    const f = await fixture(t, "local:codex#mini");
    const { detail, dir } = await f.send("Task from Maestro: quota", {}, true);
    assert.match(JSON.stringify(detail), /额度|限额/);
    const status = (await f.api("/api/local-programs")).programs.find((row) => row.program === "codex");
    assert.match(await readFile(join(dir, "runtime-output.log"), "utf8"), /formicand_local_limit/);
    assert.ok(status.models.find((row) => row.id === "mini").exhaustedLimit);
    const denied = await f.api(f.path + "/run", { prompt: "Please continue" }, 400);
    assert.match(denied.error, /额度|限额/);
    assert.equal((await f.calls()).filter((row) => row.kind === "run").length, 1);
    const next = await f.send("MAESTRO_CHECK another program", {
      profileId: "local:claude#sonnet",
      model: "sonnet"
    });
    assert.match(JSON.stringify(next.detail.messages), /Maestro reply from claude/);
  }
);

test(
  "retrying a failed API step with a local program preserves the last successful tool result",
  { timeout: 90000 },
  async (t) => {
    const relay = await modelProtocolFixture("openai-completions", (_body, requests) =>
      requests.length === 1
        ? { name: "bash", arguments: { command: "echo TOOL_RESULT_42" } }
        : { status: 400, error: { type: "invalid_request_error", message: "fixture rejected the request" } }
    );
    t.after(() => relay.close());
    const f = await fixture(
      t,
      "relay#api",
      providerConfig([{ id: "relay", model: "api", baseUrl: relay.baseUrl, apiKey: "fixture-relay-key" }])
    );
    const { detail } = await f.send("MAESTRO_CHECK original ask", {}, true);
    const previous = relay.requests.length;
    const retried = await f.send(undefined, {
      resume: true,
      profileId: "local:codex#mini",
      model: "mini",
      retryRequestId: detail.retryRequest.requestId
    });
    assert.equal(retried.detail.retryRequest, undefined);
    assert.equal(relay.requests.length, previous);
    const prompts = (await f.calls()).filter((row) => row.kind === "prompt");
    assert.equal(prompts.length, 1);
    assert.match(prompts[0].text, /MAESTRO_CHECK original ask/);
    assert.match(prompts[0].text, /TOOL_RESULT_42/);
    assert.doesNotMatch(prompts[0].text, /fixture-relay-key/);
    assert.match(JSON.stringify(retried.detail.messages), /Maestro reply from codex/);
  }
);

test(
  "a tool changing Maestro's checkout retires the old CLI before the next write",
  { timeout: 90000 },
  async (t) => {
    const f = await fixture(t, undefined, {
      roleModels: { version: 1, host: { main: { profileId: "local:codex#mini", runPermission: "full" } } }
    });
    const git = (...args) => promisify(execFile)("git", args, { cwd: f.project });
    await git("init", "-b", "main");
    await git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "--allow-empty",
      "-m",
      "base"
    );
    await f.send("MAESTRO_DRAFT");
    const calls = await f.calls();
    assert.deepEqual(
      calls.filter((row) => row.kind === "run").map((row) => row.sandbox.type),
      ["dangerFullAccess", "readOnly"]
    );
    const enabled = calls.find((row) => row.kind === "enable-preview");
    assert.ok(enabled?.success && enabled.listed, JSON.stringify(enabled));
    const stale = calls.find((row) => row.kind === "old-process-continued");
    if (stale)
      assert.deepEqual(stale.result, { content: [{ type: "text", text: "Tool cancelled" }], isError: true });
    const result = calls.find((row) => row.kind === "draft-write");
    assert.ok(result, JSON.stringify(calls.map((row) => row.kind)));
    assert.equal(result.write.isError, false, JSON.stringify(result.write));
    assert.equal(result.denied.isError, true, JSON.stringify(result.denied));
    assert.equal(await readFile(join(result.cwd, "maestro.txt"), "utf8"), "draft only");
    for (const name of ["maestro.txt", "should-not-exist"])
      await assert.rejects(readFile(join(f.project, name)), { code: "ENOENT" });
  }
);

test(
  "unbound Executor follows a local Maestro and returns its callback through Pi",
  { timeout: 90000 },
  async (t) => {
    const f = await fixture(t, "local:codex#mini");
    await f.send("MAESTRO_DELEGATE");
    const calls = await f.calls();
    const assigned = calls.find((row) => row.kind === "assigned")?.assigned;
    assert.ok(assigned && !assigned.isError, JSON.stringify(assigned));
    const received = calls.find((row) => row.kind === "received")?.result;
    assert.match(JSON.stringify(received ?? null), /Completed the assigned work/);
    assert.ok(
      calls.some((row) => row.kind === "prompt" && row.text.includes("Task from Maestro: handle this work"))
    );
  }
);

test(
  "switching to a same-name API model delegates on that connection and switching back rebuilds the native thread",
  { timeout: 120000 },
  async (t) => {
    let stage = 0;
    const relay = await modelProtocolFixture(
      "openai-completions",
      (body) => {
        if (!body.tools?.some((tool) => tool.function.name === "call_subagent"))
          return { text: "API child report" };
        if (stage++ === 0)
          return { name: "call_subagent", arguments: { role: "executor", task: "API child request" } };
        if (stage === 2) return { name: "wait_for_subagents", arguments: {} };
        return { text: "API Maestro report" };
      },
      { models: [{ id: "mini" }] }
    );
    t.after(() => relay.close());
    const f = await fixture(
      t,
      "local:codex#mini",
      providerConfig([{ id: "relay", model: "mini", baseUrl: relay.baseUrl, apiKey: "fixture-relay-key" }])
    );
    await f.send("MAESTRO_CHECK before API");
    assert.equal(relay.requests.length, 0);
    const { detail } = await f.send("Delegate via API", { model: "mini", profileId: "relay#mini" });
    assert.match(JSON.stringify(detail.messages), /API Maestro report/);
    assert.ok(relay.requests.some(({ body }) => JSON.stringify(body.messages).includes("API child request")));
    assert.ok(relay.requests.some(({ body }) => JSON.stringify(body.messages).includes("API child report")));
    for (const request of relay.requests) assert.equal(request.authorization, "Bearer fixture-relay-key");
    const count = relay.requests.length;
    await f.send("MAESTRO_CHECK after API", { model: "mini", profileId: "local:codex#mini" });
    assert.equal(relay.requests.length, count);
    const calls = await f.calls();
    const prompts = calls.filter((row) => row.kind === "prompt");
    assert.equal(prompts.length, 2);
    assert.notEqual(prompts[0].threadId, prompts[1].threadId);
    assert.match(prompts[1].text, /API Maestro report/);
    assert.doesNotMatch(JSON.stringify(calls), /fixture-relay-key/);
  }
);

test(
  "an invalid native checkpoint does not strand an intact Maestro conversation",
  { timeout: 90000 },
  async (t) => {
    const f = await fixture(t, "local:codex#mini");
    await f.send("MAESTRO_CHECK before damage");
    const cache = join(f.root, "agents", "main", "local", "codex", "local-session.json");
    const old = await json(cache);
    await writeFile(cache, "{");
    await f.send("MAESTRO_CHECK after damage");
    const recovered = await json(cache);
    assert.notEqual(recovered.sessionId, old.sessionId);
    assert.ok(recovered.main.responseId);
    const prompt = (await f.calls()).filter((row) => row.kind === "prompt").at(-1);
    assert.match(prompt.text, /before damage/);
    assert.match(prompt.text, /after damage/);
  }
);

test(
  "cancelling Maestro stops the native process and leaves no reusable checkpoint",
  { timeout: 90000 },
  async (t) => {
    const f = await fixture(t, "local:codex#mini");
    await f.api(f.path + "/run", { prompt: "Task from Maestro: hold" });
    const peer = await eventually(async () => (await f.calls()).find((row) => row.kind === "waiting"), 30000);
    await f.api(f.path + "/action", { action: "cancel" });
    await eventually(async () => {
      try {
        process.kill(peer.pid, 0);
        return false;
      } catch (error) {
        if (error.code === "ESRCH") return true;
        throw error;
      }
    }, 15000);
    const saved = await json(join(f.root, "agents", "main", "local", "codex", "local-session.json"));
    assert.equal(saved?.main, undefined);
  }
);

for (const [program, model] of Object.entries(models)) {
  test(
    "Maestro uses " + program + " with real Pi tools and resumes without API credentials",
    { timeout: 120_000 },
    async (t) => {
      const profileId = "local:" + program + "#" + model;
      const f = await fixture(t, program === "codex" ? profileId : undefined);
      const first = await f.send("MAESTRO_CHECK first", program === "codex" ? {} : { profileId, model });
      assert.equal(first.run.model, model);
      const events = await lines(join(first.dir, "runtime-output.log"));
      if (program === "codex") {
        const native = events.filter((row) => row.toolCallId?.startsWith("local-read-"));
        assert.deepEqual(
          native.map((event) => event.type),
          ["tool_execution_start", "tool_execution_end"]
        );
        assert.equal(native[0].toolName, "read");
        assert.match(JSON.stringify(native[1]), /Native file result/);
        const commands = events.filter((row) => row.toolCallId?.startsWith("local-check-"));
        assert.deepEqual(
          commands.map((row) => row.type),
          ["tool_execution_start", "tool_execution_end"]
        );
        assert.equal(commands[0].toolName, "bash");
        assert.match(JSON.stringify(commands[1]), /Native command result/);
      }
      assert.equal(
        events.filter((row) => row.toolName === "get_task_status" && row.type === "tool_execution_start")
          .length,
        1
      );
      assert.ok(!events.some((row) => row.toolCallId?.startsWith("local-mcp-")));
      assert.match(JSON.stringify(first.detail.messages), new RegExp("Maestro reply from " + program));
      const session = () => json(join(f.root, "agents", "main", "local", program, "local-session.json"));
      const initial = await session();
      assert.equal(initial.program, program);
      assert.equal(initial.model, model);
      const second = await f.send("MAESTRO_CHECK next");
      assert.equal(second.run.runId, first.run.runId);
      const input = await json(join(second.dir, "main-input.json"));
      assert.equal(input.thinkingLevel, second.detail.task.mainSelection.thinkingLevel);
      assert.equal((await session()).sessionId, initial.sessionId);
      const calls = await f.calls();
      const runs = calls.filter((row) => row.kind === "run");
      assert.equal(runs.length, 2);
      for (const row of runs) {
        if (program !== "codex") assert.match(row.system, /Maestro/);
        assert.deepEqual(row.leaked ?? [], []);
      }
      const listed = calls.find((row) => row.kind === "list");
      assert.ok(listed.names.includes("call_subagent"));
      assert.ok(listed.names.includes("askhuman"));
      assert.ok(!listed.names.includes("ask_main"));
      const replies = calls.filter((row) => row.kind === "maestro");
      assert.equal(replies.length, 2);
      for (const row of replies) {
        assert.ok(!row.status.isError, JSON.stringify(row));
        assert.match(JSON.stringify(row.status), /maestro-local/);
      }
      const prompts = calls.filter((row) => row.kind === "prompt");
      if (program === "codex") {
        for (const row of runs) assert.equal(row.sandbox.type, "readOnly");
        for (const row of prompts) assert.match(row.system, /Maestro/);
      }
      assert.match(prompts[1].text, /MAESTRO_CHECK next/);
      assert.doesNotMatch(prompts[1].text, /MAESTRO_CHECK first/);
    }
  );
}
