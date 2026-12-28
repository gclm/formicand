import { test, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { controlAddress, controlRequest } from "../dist/src/kit/link/local.js";
import { availableLocalHttpPort } from "../dist/src/platform/local-http-port.js";
import { stopNativeBackend } from "../test/native-backend-fixture.mjs";
import { modelProtocolFixture } from "../test/model-protocol-fixture.mjs";
import { seedChannelBindings } from "../test/fixtures/queen-channels.mjs";
import { dashboardWindow, launchDesktop, quitDesktop } from "./desktop-runtime-helper.js";
import { closeSettings, openSettings } from "./settings-helper.js";

/** What Queen's own tools get from her local channel. */
function nodes(home) {
  return new Promise((done, fail) => {
    const outgoing = request({ socketPath: join(home, "agent.sock"), path: "/nodes" }, (response) => {
      let text = "";
      response.setEncoding("utf8").on("data", (chunk) => (text += chunk));
      response.on("end", () => done(JSON.parse(text).nodes));
    });
    outgoing.once("error", fail);
    outgoing.end();
  });
}

/** A real Queen in a folder of her own, and the settings of any app that joins her. */
async function startQueen({ telegram = false } = {}) {
  // Short: a Unix socket path is capped near 104 bytes.
  const root = await mkdtemp("/tmp/fqn-");
  const home = join(root, "queen");
  const shared = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:FORMICAND_|PI_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$)/.test(name)
    )
  );
  const env = {
    ...shared,
    FORMICAND_AGENT_HOME: home,
    PI_CODING_AGENT_DIR: join(root, "pi"),
    FORMICAND_DISABLE_MAIN_GUARDIAN: "1",
    FORMICAND_DISABLE_SESSION_TITLES: "1",
    // Two apps on one machine, beside the owner's own: any free port each.
    FORMICAND_COMPUTER_PORT: "0",
    PI_OFFLINE: "1"
  };
  const topic = randomUUID();
  if (telegram) await seedChannelBindings(home, [{ id: topic, title: "Telegram私聊", channel: "telegram" }]);
  const queen = spawn(process.execPath, [resolve("dist/agent/cli.js"), "serve"], {
    env: {
      ...env,
      FORMICAND_AGENT_SECRET_STORE: "file",
      FORMICAND_AGENT_MODEL_CATALOG_URL: "",
      FORMICAND_AGENT_LINK_PORT: String(await availableLocalHttpPort())
    },
    stdio: ["ignore", "pipe", "inherit"]
  });
  const exited = new Promise((done) => queen.once("exit", done));
  const profiles = new Set();
  /** She goes away; the apps stay. */
  const leave = async () => {
    queen.kill("SIGTERM");
    await exited;
  };
  const stop = async () => {
    for (const profile of profiles) await stopNativeBackend(profile);
    await leave();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  try {
    await new Promise((done, fail) => {
      queen.stdout.setEncoding("utf8").on("data", (text) => text.includes("已启动") && done());
      queen.once("exit", (code) => fail(new Error(`Queen exited with ${code}`)));
    });
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    root,
    home,
    topic,
    /** The desktop app of one computer; the same name opens the same one again. */
    launch(name) {
      const profile = join(root, name, "profile");
      profiles.add(profile);
      return launchDesktop({
        executablePath: createRequire(import.meta.url)("electron"),
        args: ["--use-mock-keychain", resolve(".")],
        env: { ...env, FORMICAND_DESKTOP_DATA: profile, FORMICAND_HOME: join(root, name, "home") },
        timeout: 60000
      });
    },
    leave,
    stop
  };
}

/** The app's own page: one that starts slowly shows a page of its own first, which goes away. */
async function appPage(app) {
  const own = () => app.windows().find((page) => !/^(?:data:|about:|$)/.test(page.url()));
  await expect.poll(() => Boolean(own()), { timeout: 30000 }).toBe(true);
  // Wait for this fresh computer's welcome. Its sidebar button disappears during startup.
  await expect(own().locator(".first-use")).toBeVisible({ timeout: 30000 });
  return own();
}

async function addProject(page, name, directory) {
  await mkdir(directory, { recursive: true });
  await page.getByRole("button", { name: "添加项目", exact: true }).filter({ visible: true }).first().click();
  await page.locator("#add-project-name").fill(name);
  await page.locator("#add-project-directory").fill(directory);
  await page.locator("#add-project-submit").click();
  await expect(page.locator("#add-project-modal")).toBeHidden();
}

test("desktop app is a node of the Queen it joined, and comes back when it opens again", async () => {
  test.skip(process.platform === "win32", "the control socket fixture uses Unix sockets");
  test.setTimeout(120000);
  const queen = await startQueen();
  let native;
  try {
    native = await queen.launch("one");
    const page = await appPage(native);
    await addProject(page, "节点验收项目", join(queen.root, "project"));
    await page.evaluate(() => window.formicandDesktop.personalAgent.pairLocal());
    await expect
      .poll(async () => (await nodes(queen.home)).map((node) => node.projects?.map(({ name }) => name)))
      .toEqual([["节点验收项目"]]);
    const version = await native.evaluate(({ app }) => app.getVersion());
    expect((await nodes(queen.home))[0].version).toBe(version);

    await quitDesktop(native);
    await expect.poll(async () => (await nodes(queen.home))[0].online).toBe(false);

    native = await queen.launch("one");
    await expect.poll(async () => (await nodes(queen.home))[0].projects?.length, { timeout: 30000 }).toBe(1);
  } finally {
    await quitDesktop(native);
    await queen.stop();
  }
});

test("Queen plays live replies and approvals from another topic in the desktop client", async () => {
  test.skip(process.platform === "win32", "the control socket fixture uses Unix sockets");
  test.setTimeout(120000);
  const queen = await startQueen({ telegram: true });
  const model = await modelProtocolFixture("openai-completions", () => ({ text: "整理好了。" }));
  const api = (path, method, body) => controlRequest(controlAddress(queen.home), path, method, body);
  let native;
  try {
    await api("/model", "PUT", {
      api: "openai-completions",
      baseUrl: model.baseUrl,
      model: "protocol-fixture",
      apiKey: "sk-fixture"
    });
    const { topic } = queen;
    native = await queen.launch("tones");
    const page = await appPage(native);
    await addProject(page, "提醒验收", join(queen.root, "project"));
    await native.evaluate(({ webContents }) => {
      for (const item of webContents.getAllWebContents()) item.setAudioMuted(true);
    });
    await page.evaluate(() => {
      window.clips = [];
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        this.addEventListener("ended", () => window.clips.push(new URL(this.currentSrc).pathname));
        return play.call(this);
      };
    });
    const paired = page.waitForResponse("**/personal-agent/profile", { timeout: 30000 });
    await page.evaluate(() => window.formicandDesktop.personalAgent.pairLocal());
    await paired;
    const clips = () => page.evaluate(() => window.clips);
    await api(`/conversations/${topic}/brain/messages`, "POST", { text: "整理好了吗？" });
    await expect.poll(clips, { timeout: 30000 }).toEqual(["/assets/sounds/dew.mp3"]);
    await api(`/conversations/${topic}/proposals`, "POST", {
      kind: "add_mcp_server",
      name: "notes",
      config: { url: "https://mcp.invalid/mcp" }
    });
    await expect.poll(clips).toEqual(["/assets/sounds/dew.mp3", "/assets/sounds/mist.mp3"]);
  } finally {
    await quitDesktop(native);
    await queen.stop();
    await model.close();
  }
});

test("one desktop app works in another that joined the same Queen, also once she is gone", async () => {
  test.skip(process.platform === "win32", "the control socket fixture uses Unix sockets");
  test.setTimeout(120000);
  const queen = await startQueen();
  const apps = [];
  try {
    apps.push(...(await Promise.all([queen.launch("one"), queen.launch("two")])));
    const [here, there] = await Promise.all(apps.map(appPage));
    await Promise.all([
      addProject(here, "本机项目", join(queen.root, "here")),
      addProject(there, "另一台的项目", join(queen.root, "there"))
    ]);
    for (const page of [here, there])
      await page.evaluate(() => window.formicandDesktop.personalAgent.pairLocal());
    // Pairing from the page reads the status at once; here it was called beside it, so the poll finds it.
    const tabs = here.getByRole("tab").and(here.locator(".computer-tab"));
    await expect(tabs).toHaveCount(2, { timeout: 30000 });
    await expect(tabs.nth(1)).not.toHaveClass(/is-offline/, { timeout: 30000 });
    await tabs.nth(1).click();
    await expect(here.locator(".project-name", { hasText: "另一台的项目" })).toBeVisible();
    await expect(here.locator(".project-name", { hasText: "本机项目" })).toHaveCount(0);

    // A change made here is made there, and shows there.
    await addProject(here, "从这边加的项目", join(queen.root, "from-here"));
    await expect(there.locator(".project-name", { hasText: "从这边加的项目" })).toBeVisible({
      timeout: 15000
    });
    // Its live events come back the same way.
    await addProject(there, "那边加的项目", join(queen.root, "from-there"));
    await expect(here.locator(".project-name", { hasText: "那边加的项目" })).toBeVisible({
      timeout: 15000
    });

    // Keep the settings page open across disconnection, without reloading it.
    await openSettings(there, "personal-agent");
    const statusDot = there.locator(".pa-identity").getByRole("img");
    await expect(statusDot).toHaveAccessibleName("已连接");
    const onlineColor = await statusDot.evaluate((el) => getComputedStyle(el).backgroundColor);
    // The two are linked to each other: without her the work goes on.
    await queen.leave();
    await expect
      .poll(() =>
        here.evaluate(async () => (await window.formicandDesktop.personalAgent.status()).agent.connected)
      )
      .toBe(false);
    await expect(statusDot).toHaveAccessibleName("未连接", { timeout: 15000 });
    await expect(statusDot).not.toHaveCSS("background-color", onlineColor);
    await closeSettings(there);
    await addProject(here, "Queen 不在时加的项目", join(queen.root, "without-her"));
    await expect(there.locator(".project-name", { hasText: "Queen 不在时加的项目" })).toBeVisible({
      timeout: 15000
    });

    // It closes: the page says so, and the way home is open.
    await quitDesktop(apps.pop());
    await expect(tabs.nth(1)).toHaveClass(/is-offline/, { timeout: 30000 });
    await tabs.nth(0).click();
    await expect(here.locator(".project-name", { hasText: "本机项目" })).toBeVisible();
  } finally {
    for (const app of apps) await quitDesktop(app);
    await queen.stop();
  }
});

test("Queen keeps a local reference and a draft in their own topic across desktop restarts", async () => {
  test.skip(process.platform === "win32", "the control socket fixture uses Unix sockets");
  test.setTimeout(120000);
  const queen = await startQueen({ telegram: true });
  const model = await modelProtocolFixture("openai-completions", () => ({ text: "已经收到。" }));
  const note = join(queen.root, "meeting.txt");
  let native;
  async function open(page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    const sidebar = page.locator("#personal-agent-sidebar");
    await expect(sidebar.locator(".pa-heading")).toBeVisible({ timeout: 30000 });
    if (!(await page.locator("#personal-agent-pane").isVisible()))
      await sidebar.locator(".pa-heading").click();
    const main = sidebar.locator(".pa-group > .project-heading");
    await expect(main).toBeVisible({ timeout: 30000 });
    return {
      main,
      topic: sidebar.locator('[data-pa-topic]:not([data-pa-topic="main"]) .pa-topic-select'),
      input: page.locator("#personal-agent-input"),
      files: page.locator("[data-pa-files]")
    };
  }
  async function checkReference(page, { input, files }) {
    await expect(input).toHaveValue("准备下周例会");
    await expect(files).toContainText("本机引用");
    await files.locator("[data-queen-preview]").click();
    await expect(page.locator("#artifact-drawer")).toContainText("notes for next week");
    await page.keyboard.press("Escape");
  }
  try {
    await writeFile(note, "notes for next week");
    await controlRequest(controlAddress(queen.home), "/model", "PUT", {
      api: "openai-completions",
      baseUrl: model.baseUrl,
      model: "protocol-fixture",
      apiKey: "sk-fixture"
    });
    native = await queen.launch("one");
    const page = await appPage(native);
    await addProject(page, "对话测试", join(queen.root, "project"));
    await page.evaluate(() => window.formicandDesktop.personalAgent.pairLocal());
    const first = await open(page);
    await page.locator('#personal-agent-sidebar [data-pa-channel="telegram"]').click();
    await first.topic.click();
    await expect(first.topic).toHaveAttribute("aria-current", "page");
    await first.input.fill("准备下周例会");
    // Replace only the OS file picker. The preload, host, paired route and file preview all run.
    await native.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, note);
    await page.locator("[data-pa-attach]").click();
    await page.locator('#personal-agent-pane [data-att-pick="file"]').click();
    await checkReference(page, first);
    await first.main.locator("[data-pa-open]").click();
    await expect(first.files).toBeHidden();
    await expect(first.input).toHaveValue("");
    await quitDesktop(native);

    native = await queen.launch("one");
    const reopened = await dashboardWindow(native);
    const second = await open(reopened);
    await expect(second.files).toBeHidden();
    await reopened.locator('#personal-agent-sidebar [data-pa-channel="telegram"]').click();
    await second.topic.click();
    await checkReference(reopened, second);
    await reopened.locator("[data-pa-file-input]").setInputFiles("web/assets/brand/queen-icon.png");
    await second.files.getByRole("button", { name: "预览 queen-icon.png", exact: true }).click();
    const viewer = reopened.locator(".attachment-preview");
    await expect(viewer.locator("[data-preview-content] img")).toHaveAttribute("src", /^blob:/);
    await viewer.locator('[data-zoom="in"]').click();
    await expect(viewer.locator(".preview-zoom-level")).toHaveText("125%");
    await reopened.keyboard.press("Escape");
    await expect(second.input).toHaveValue("准备下周例会");
  } finally {
    await quitDesktop(native);
    await queen.stop();
    await model.close();
  }
});

test("Queen work restores private drafts on restart and honors the first of two desktop replies", async ({}, info) => {
  test.skip(process.platform === "win32", "the control socket fixture uses Unix sockets");
  test.setTimeout(150000);
  const queen = await startQueen();
  const model = await modelProtocolFixture("openai-completions", ({ messages }) => {
    const last = messages.at(-1);
    const content = JSON.stringify(last.content);
    if (last.role === "tool") {
      if (last.name === "write" || content.includes("Successfully wrote")) {
        return {
          name: "deliver_work",
          arguments: { summary: "采购预算已经整理好了。", files: ["budget.txt"] }
        };
      }
      return { text: "已记录" };
    }
    if (content.includes("确认团队规模"))
      return { name: "ask_owner", arguments: { question: "按几人做预算？", options: ["六人", "十人"] } };
    return {
      name: "write",
      arguments: { path: "budget.txt", content: content.includes("十人") ? "十人预算明细" : "六人预算明细" }
    };
  });
  const api = (path, method, body) => controlRequest(controlAddress(queen.home), path, method, body);
  let first, second;
  try {
    await api("/model", "PUT", {
      api: "openai-completions",
      baseUrl: model.baseUrl,
      model: "protocol-fixture",
      apiKey: "sk-fixture"
    });
    const work = await api("/works", "POST", { title: "采购预算", message: "确认团队规模" });
    const open = async (app, name) => {
      const page = name ? await appPage(app) : await dashboardWindow(app);
      await page.setViewportSize({ width: 1440, height: 900 });
      if (name) {
        await addProject(page, name, join(queen.root, name));
        await page.evaluate(() => window.formicandDesktop.personalAgent.pairLocal());
      }
      const heading = page.locator("#personal-agent-sidebar .pa-heading");
      await expect(heading).toBeVisible({ timeout: 30000 });
      if (!(await page.locator("#personal-agent-pane").isVisible())) await heading.click();
      const pane = page.locator("#queen-pane");
      await pane.locator(`.qw-row[data-queen-job="${work.id}"]`).click({ timeout: 30000 });
      return { page, pane };
    };
    first = await queen.launch("here");
    const a = await open(first, "预算甲");
    await a.pane.getByText("其他答复", { exact: true }).click();
    await a.pane.locator("[data-work-text]").fill("先按八人算");
    await quitDesktop(first);
    first = await queen.launch("here");
    const b = await open(first);
    await expect(b.pane.locator("[data-work-text]")).toHaveValue("先按八人算");
    second = await queen.launch("there");
    const c = await open(second, "预算乙");
    await expect(c.pane.locator("[data-work-text]")).toHaveCount(0);
    await c.pane.getByText("十人", { exact: true }).click();
    await c.pane.locator('[data-work-action="answer"]').click();
    await expect(b.pane).toContainText("已在另一台设备上处理", { timeout: 15000 });
    await expect(b.pane).toContainText("先按八人算");
    await expect(b.pane.locator('[data-work-action="answer"]')).toHaveCount(0);
    const receipt = b.page.locator('#personal-agent-conversation [data-work-file="' + work.id + '"]');
    await expect(receipt).toHaveCount(1, { timeout: 20000 });
    await b.page.screenshot({ path: info.outputPath("desktop-other-reply.png"), animations: "disabled" });
    await receipt.click();
    await expect(b.page.locator("#artifact-drawer")).toContainText("十人预算明细");
    await b.page.keyboard.press("Escape");
    await c.pane.locator(".qw-file").first().click();
    await expect(c.page.locator("#artifact-drawer")).toContainText("十人预算明细");
    await c.page.keyboard.press("Escape");
    await b.pane.locator('[data-work-action="compose"]').click();
    await b.pane.locator("[data-work-message]").fill("下周再加上培训费用");
    await quitDesktop(first);
    first = await queen.launch("here");
    const d = await open(first);
    await d.pane.locator('[data-work-action="compose"]').click();
    await expect(d.pane.locator("[data-work-message]")).toHaveValue("下周再加上培训费用");
    await expect(d.page.locator("#personal-agent-input")).toHaveValue("");
    await d.page.screenshot({ path: info.outputPath("desktop-resume-draft.png"), animations: "disabled" });
    const current = await api("/works/" + work.id, "GET");
    expect(current.versions).toHaveLength(1);
    expect(current.questions).toHaveLength(0);
    expect(current.steps.filter((step) => step.what === "answered").map((step) => step.text)).toEqual([
      "十人"
    ]);
  } finally {
    await quitDesktop(second);
    await quitDesktop(first);
    await queen.stop();
    await model.close();
  }
});
