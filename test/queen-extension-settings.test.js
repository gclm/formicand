import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import JSZip from "jszip";
import { registerBrainMcp } from "../dist/agent/brain/mcp.js";
import { brainSkills } from "../dist/agent/brain/skills.js";
import { MCP_SECRETS_KEY } from "../dist/agent/brain/installed.js";
import { QueenSkills } from "../dist/agent/skill-settings.js";
import { channelQueen } from "./fixtures/queen-channels.mjs";
import { pairedSettings, waitFor } from "./fixtures/queen.mjs";

const skill = (name) => `---\nname: ${name}\ndescription: Check a locally generated report\n---\nOriginal\n`;
const echo = resolve("test/fixtures/mcp-echo-server.mjs");
const include = (name) => ({
  command: process.execPath,
  args: [echo],
  env: { ECHO_TOKEN: name, ECHO_EXPECT_SHA256: createHash("sha256").update(name).digest("hex") }
});

test("Queen only exposes direct skill and MCP settings to a paired desktop, outside conversation scope", async (t) => {
  const queen = await channelQueen(t);
  const desktop = await pairedSettings(t, queen);
  const server = await pairedSettings(t, queen, [], "server");
  const { features } = await desktop("/status");
  for (const page of ["skills", "mcp"]) {
    assert.ok(features.includes(page));
    await desktop("/" + page);
    await server("/" + page, "GET", undefined, 404);
    await desktop("/conversations/main/" + page, "GET", undefined, 404);
    await assert.rejects(queen.request("/" + page), /404/);
  }
  for (const path of ["/skills/install", "/skills/enabled", "/mcp/save", "/mcp/test", "/mcp/import"]) {
    await server(path, "POST", {}, 404);
    await desktop("/conversations/main" + path, "POST", {}, 404);
    await assert.rejects(queen.post(path, {}), /404/);
  }
  await desktop("/proposals", "POST", { kind: "remove_skill", name: "report" }, 404);
});

test("a skill preview installs only the checked snapshot and enabled skills reach the next real Pi turn", async (t) => {
  const prompts = [];
  const queen = await channelQueen(t, undefined, (body) => {
    prompts.push(body.messages[0].content);
    return { text: "done" };
  });
  const ask = await pairedSettings(t, queen);
  const folder = join(queen.home, "brain", "work", "incoming");
  for (const name of ["report", "ignored"]) {
    await mkdir(join(folder, name), { recursive: true });
    await writeFile(join(folder, name, "SKILL.md"), skill(name));
  }
  const preview = (location) => ask("/skills/preview", "POST", { kind: "folder", location });
  const { stagingId, skills } = await preview(folder);
  assert.equal(skills.length, 2);
  const install = { stagingId, names: ["report"], replace: false };
  await writeFile(join(folder, "report", "SKILL.md"), "changed after preview");
  await ask("/skills/install", "POST", { ...install, names: ["missing"] }, 400);
  await ask("/skills/install", "POST", install);
  await ask("/skills/install", "POST", install, 400);
  assert.equal(await readFile(join(queen.home, "skills", "report", "SKILL.md"), "utf8"), skill("report"));
  assert.deepEqual(
    (await ask("/skills")).skills.map((item) => item.name),
    ["report"]
  );
  assert.deepEqual((await ask("/proposals")).proposals, []);
  const turn = async (text) => {
    const before = prompts.length;
    await ask("/brain/messages", "POST", { text });
    await waitFor(() => prompts.length > before, "next prompt", 900);
    return prompts.at(-1);
  };
  assert.match(await turn("first"), /<name>report<\/name>/);
  await ask("/skills/enabled", "POST", { name: "report", enabled: false });
  assert.doesNotMatch(await turn("second"), /<name>report<\/name>/);
  assert.deepEqual(await brainSkills(queen.home), []);
  await ask("/skills/enabled", "POST", { name: "report", enabled: true });
  assert.deepEqual(
    (await brainSkills(queen.home)).map((s) => s.name),
    ["report"]
  );
  await ask("/skills/preview", "POST", { kind: "folder", location: queen.home }, 400);
  await ask("/skills/delete", "POST", { name: "../brain" }, 400);
  await ask("/skills/delete", "POST", { name: "report" });
  assert.deepEqual((await ask("/skills")).skills, []);
});

test("Queen clones a skill from a local Git server and installs just the previewed files", async (t) => {
  const queen = await channelQueen(t);
  const ask = await pairedSettings(t, queen);
  const cwd = join(queen.home, "test-repository");
  const git = (...args) => promisify(execFile)("git", args, { cwd, windowsHide: true });
  await mkdir(join(cwd, "publish"), { recursive: true });
  await writeFile(join(cwd, "publish/SKILL.md"), skill("publish"));
  await git("init", "-q");
  await git("add", "publish");
  await git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "test skill"
  );
  // Serve only this temporary repository, ignoring the path in the initial git:// packet.
  const server = createServer((socket) =>
    socket.once("data", () => {
      const child = spawn("git", ["upload-pack", cwd], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"]
      });
      socket.pipe(child.stdin);
      child.stdout.pipe(socket);
      socket.once("close", () => child.kill());
    })
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const location = `git://127.0.0.1:${server.address().port}/publish.git`;
  const { stagingId } = await ask("/skills/preview", "POST", { kind: "git", location });
  await ask("/skills/install", "POST", { stagingId, names: ["publish"], replace: false });
  assert.equal(await readFile(join(queen.home, "skills/publish/SKILL.md"), "utf8"), skill("publish"));
});

test("Queen refuses unsafe archives, arbitrary paths, unpreviewed replacements and invalid Git sources", async (t) => {
  const queen = await channelQueen(t);
  const target = new QueenSkills(queen.home);
  const archive = async (name, content) => {
    const zip = new JSZip();
    zip.file(name, content, { createFolders: false });
    return target.preview({ kind: "archive", bytes: await zip.generateAsync({ type: "nodebuffer" }) });
  };
  await assert.rejects(archive("../escape/SKILL.md", skill("escaped")), /压缩包/);
  await assert.rejects(archive("sk/SKILL.md", skill("../escape")), /名称/);
  await assert.rejects(archive("sk/SKILL.md", skill("CON")), /名称/);
  await assert.rejects(archive("sk/SKILL.md", skill("trailing.")), /名称/);
  await assert.rejects(target.preview({ kind: "git", location: "--upload-pack=fake" }), /仓库地址/);
  await assert.rejects(target.preview({ kind: "folder", location: "relative" }), /绝对路径/);
  const a = await archive("a/SKILL.md", skill("a"));
  const b = await archive("a/SKILL.md", skill("a") + "replacement");
  await target.installPreview(a.stagingId, ["a"], false);
  await assert.rejects(target.installPreview(b.stagingId, ["a"], true), /同名/);
  const c = await archive("a/SKILL.md", skill("a") + "replacement");
  const before = (await target.list()).skills[0].revision;
  const stale = await archive("a/SKILL.md", skill("a") + "stale");
  assert.equal(c.skills[0].exists, true);
  await target.installPreview(c.stagingId, ["a"], true);
  await assert.rejects(target.installPreview(stale.stagingId, ["a"], true), /重新预览/);
  await assert.rejects(target.change("a", "delete", undefined, before), /已变化/);
  assert.match(await readFile(join(queen.home, "skills/a/SKILL.md"), "utf8"), /replacement/);
});

test("selecting a parent skill does not silently install nested skills or index its reference pages", async (t) => {
  const queen = await channelQueen(t);
  const target = new QueenSkills(queen.home);
  const zip = new JSZip();
  zip.file("reports/SKILL.md", skill("reports"));
  zip.file("reports/references/guide.md", skill("reference-only"));
  zip.file("reports/private/SKILL.md", skill("private"));
  zip.file("reports/private/scripts/extra.js", "// not selected");
  const preview = await target.preview({
    kind: "archive",
    bytes: await zip.generateAsync({ type: "nodebuffer" })
  });
  assert.deepEqual(preview.skills.map((s) => s.name).sort(), ["private", "reports"]);
  await target.installPreview(preview.stagingId, ["reports"], false);
  assert.deepEqual(
    (await brainSkills(queen.home)).map((s) => s.name),
    ["reports"]
  );
  await assert.rejects(readFile(join(queen.home, "skills/reports/private/scripts/extra.js")), {
    code: "ENOENT"
  });
  assert.equal(
    await readFile(join(queen.home, "skills/reports/references/guide.md"), "utf8"),
    skill("reference-only")
  );
});

test("paired MCP settings reach the next Pi turn and hide excluded tools", async (t) => {
  const calls = [];
  const queen = await channelQueen(t, undefined, (body) => {
    calls.push(body.tools.map((tool) => tool.function.name).filter((name) => name.startsWith("mcp__")));
    return { text: "done" };
  });
  const ask = await pairedSettings(t, queen);
  const turn = async (text) => {
    const before = calls.length;
    await ask("/brain/messages", "POST", { text });
    await waitFor(() => calls.length > before, "MCP tools in next turn", 900);
    return calls.at(-1);
  };
  await ask("/mcp/save", "POST", {
    name: "demo",
    config: { ...include(randomUUID()), exposure: "direct", toolExposure: { erase: "hidden" } }
  });
  assert.deepEqual(await turn("first"), ["mcp__demo__echo"]);
  await ask("/mcp/enabled", "POST", { name: "demo", enabled: false });
  assert.deepEqual(await turn("second"), []);
});

test("Queen tests MCP drafts privately, retains secrets through edits and restores enabled state on restart", async (t) => {
  const queen = await channelQueen(t);
  const secret = randomUUID();
  const ask = await pairedSettings(t, queen, [secret]);
  const mcpFile = join(queen.home, "mcp.json");
  const secrets = join(queen.home, "secrets", MCP_SECRETS_KEY);
  const draft = { name: "echo", config: include(secret) };
  const tested = await ask("/mcp/test", "POST", draft);
  assert.deepEqual(tested.tools, ["echo", "erase"]);
  const broken = structuredClone(draft);
  broken.config.env.ECHO_EXPECT_SHA256 = "wrong";
  const failed = await ask("/mcp/test", "POST", broken);
  assert.equal(failed.state, "failed");
  assert.deepEqual((await ask("/mcp")).servers, []);
  const {
    servers: [saved]
  } = await ask("/mcp/save", "POST", draft);
  assert.ok(!(await readFile(mcpFile, "utf8")).includes(secret));
  assert.equal(saved.config.env.ECHO_TOKEN, "{{saved}}");
  const edit = { name: "renamed", previousName: saved.name, revision: saved.revision, config: saved.config };
  const changed = structuredClone(edit);
  changed.config.args = ["--version"];
  await ask("/mcp/test", "POST", changed, 400);
  await ask("/mcp/save", "POST", changed, 400);
  assert.equal((await ask("/mcp/test", "POST", edit)).state, "connected");
  await ask("/mcp/save", "POST", edit);
  await ask("/mcp/save", "POST", edit, 400);
  const checked = (await ask("/mcp/check", "POST", { names: ["renamed"] })).servers[0];
  assert.equal(checked.status.state, "connected");
  const exposed = (await ask("/mcp/exposure", "POST", { name: "renamed", tools: { erase: "hidden" } }))
    .servers[0];
  assert.equal(exposed.config.toolExposure.erase, "hidden");
  assert.deepEqual(exposed.status.tools, ["echo", "erase"]);
  await ask("/mcp/remove", "POST", { name: "renamed", revision: checked.revision }, 400);
  await ask("/mcp/exposure", "POST", { name: "renamed", exposure: "bad" }, 400);
  const mounted = async () => {
    const current = new Map();
    assert.deepEqual(
      await registerBrainMcp(
        { registerMcpServer: (id, config) => current.set(id, config) },
        queen.home,
        await readFile(secrets, "utf8")
      ),
      []
    );
    return current;
  };
  assert.equal((await mounted()).get("renamed").env.ECHO_TOKEN, secret);
  await ask("/mcp/enabled", "POST", { name: "renamed", enabled: false });
  assert.equal((await mounted()).size, 0);
  await queen.stop();
  await queen.start();
  const next = await pairedSettings(t, queen, [secret]);
  assert.equal((await next("/mcp")).servers[0].status.state, "disabled");
  await next("/mcp/enabled", "POST", { name: "renamed", enabled: true });
  assert.equal((await mounted()).get("renamed").env.ECHO_TOKEN, secret);
  await next("/mcp/remove", "POST", { name: "renamed" });
  await assert.rejects(readFile(secrets), { code: "ENOENT" });
  assert.deepEqual((await next("/mcp")).servers, []);
});

test("desktop edits and approved chat proposals share an ordered store and never reveal each other's credentials", async (t) => {
  const queen = await channelQueen(t);
  const one = randomUUID(),
    two = randomUUID();
  const ask = await pairedSettings(t, queen, [one, two]);
  const proposal = await queen.post("/proposals", {
    kind: "add_mcp_server",
    name: "source",
    config: { url: "https://example.invalid/mcp", headers: { Authorization: "Bearer {{secret:token}}" } }
  });
  const text = JSON.stringify({
    mcpServers: {
      local: { ...include(two), args: [echo, "--api-key=" + two] },
      web: { url: "https://example.invalid/mcp?token=" + two, headers: { "X-Key": two } }
    }
  });
  await Promise.all([
    ask("/mcp/import", "POST", { text, replace: false }),
    ask("/proposals/" + proposal.id + "/answer", "POST", { approve: true, secrets: { token: one } })
  ]);
  const list = (await ask("/mcp")).servers;
  assert.deepEqual(list.map((server) => server.name).sort(), ["local", "source", "web"]);
  await ask("/mcp/import", "POST", { text, replace: false }, 400);
  await ask(
    "/mcp/import",
    "POST",
    { text: JSON.stringify({ mcpServers: { other: include(two), bad: {} } }), replace: true },
    400
  );
  assert.equal((await ask("/mcp")).servers.length, 3);
  const web = list.find((s) => s.name === "web");
  const local = list.find((s) => s.name === "local");
  assert.equal(web.config.url, "https://example.invalid/mcp?{{saved}}");
  assert.deepEqual(local.config.args, [echo, "--api-key={{saved}}"]);
  for (const { name, revision, config } of [web, local])
    await ask("/mcp/save", "POST", { previousName: name, name, revision, config });
  const saved = await readFile(join(queen.home, "mcp.json"), "utf8");
  assert.ok(!saved.includes(one) && !saved.includes(two));
  const fromChat = list.find((s) => s.name === "source");
  const moved = {
    name: "source",
    previousName: "source",
    revision: fromChat.revision,
    config: { ...fromChat.config, url: "http://127.0.0.1:1/changed" }
  };
  await ask("/mcp/test", "POST", moved, 400);
  await ask("/mcp/save", "POST", moved, 400);
  await ask("/mcp/save", "POST", {
    name: "reader",
    previousName: "source",
    revision: fromChat.revision,
    config: fromChat.config
  });
  const registered = new Map();
  await registerBrainMcp(
    { registerMcpServer: (id, config) => registered.set(id, config) },
    queen.home,
    await readFile(join(queen.home, "secrets", MCP_SECRETS_KEY), "utf8")
  );
  assert.equal(registered.get("reader").headers.Authorization, "Bearer " + one);
  assert.equal(registered.get("web").url, "https://example.invalid/mcp?token=" + two);
  assert.equal(registered.get("web").headers["X-Key"], two);
  assert.equal(registered.get("local").env.ECHO_TOKEN, two);
  assert.deepEqual(registered.get("local").args, [echo, "--api-key=" + two]);
});
