import { test, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  dashboardWindow,
  developmentExecutable,
  launchDesktop,
  quitDesktop
} from "./desktop-runtime-helper.js";
import { stopNativeBackend } from "../test/native-backend-fixture.mjs";
import { isolatedPiEnvironment, startLocalProvider } from "../test/fixtures/pi-process-fixture.mjs";
import { withoutMainState } from "../test/fixtures/main-state.mjs";
import { addProviderThroughUi, checkProvider, leaveSettings, setupDialog } from "./model-provider-ui.js";
import { prototypeProvider } from "./prototype-fixture.js";

test("桌面原型在客户端重启后保留暂存评论并能交给 Maestro 修订", async ({}, testInfo) => {
  await reviewOnDesktop(testInfo, prototypeProvider);
});

test("分批原型在桌面重启后恢复命名图层，并按暂存评论修改原稿", async ({}, testInfo) => {
  let step = 0,
    selection,
    done;
  await reviewOnDesktop(testInfo, () =>
    startLocalProvider({
      model: "browser-fixture",
      async handle(body, requests) {
        const has = (name) => body.tools?.some((t) => t.function.name === name);
        const call = (name, args) => ({ name, arguments: args, callId: "native_design_" + requests.length });
        if (has("formicand_connection_check"))
          return call("formicand_connection_check", { status: "connected", color: "none", code: "none" });
        if (!has("design_execute")) return call("enable_tools", { groups: ["design"] });
        const last = () =>
          JSON.parse(withoutMainState(body.messages.findLast((m) => m.role === "tool").content));
        const run = (input) => call("design_execute", { input });
        switch (step++) {
          case 0:
            return run(`Title('观测首页')
        home=Insert(page,{id:'home',type:'frame',name:'工作概览',width:790,height:714,layout:'none'})
        machines=Insert(home,{id:'computers',type:'frame',name:'电脑状态',x:34,y:125,width:722,height:196,padding:18,gap:12})
        Insert(machines,{id:'devicesTitle',type:'text',content:'电脑状态',fontSize:18})
        Insert(machines,{type:'icon',icon:'server',library:'lucide'})
        inbox=Insert(home,{id:'inbox',type:'frame',name:'待我回复',x:34,y:352,width:722,height:260,padding:18,gap:12})
        Insert(inbox,{type:'icon',icon:'search',library:'Material Symbols Rounded'})
        reply=Insert(inbox,{type:'button',text:'回复任务',focusBoard:'@details'})`);
          case 1:
            return run(`details=Insert(page,{type:'frame',name:'任务',width:500,height:410})
        back=Insert(details,{type:'button',text:'返回',focusBoard:home})
        for(const name of ['回复','已发送']){const b=Insert(page,{type:'frame',name,width:500,height:410});Insert(b,{type:'text',content:name})}
        Play(home,[{click:reply,expect:{board:details}},{click:back,expect:{board:home}}])`);
          case 2:
            return { text: "已完成观测首页。" };
          case 3:
            return call("design_context", {});
          case 4:
            selection = last();
            return run(`Update(inbox,{y:125});Update(machines,{y:482})
          Play(home,[{click:reply,expect:{board:details}},{click:back,expect:{board:home}}])`);
          default:
            done = last();
            return { text: "已把电脑状态移到待我回复下方。" };
        }
      }
    })
  );
  expect(selection.saved).toBe(true);
  expect(selection.editableBoards).toEqual(["home"]);
  expect(selection.selection[0]).toMatchObject({ layerId: "computers", exists: true });
  expect(selection.refs.machines).toBe("computers");
  expect(done.play[0].status).toBe("passed");
});

async function reviewOnDesktop(testInfo, createProvider) {
  test.setTimeout(150000);
  const root = await mkdtemp(join(tmpdir(), "formicand-prototype-desktop-"));
  const provider = await createProvider();
  const env = isolatedPiEnvironment({
    FORMICAND_DESKTOP_DATA: root,
    FORMICAND_HOME: join(root, "home"),
    PI_CODING_AGENT_DIR: join(root, "pi"),
    FORMICAND_DISABLE_MAIN_GUARDIAN: "1",
    FORMICAND_DISABLE_SESSION_TITLES: "1",
    PI_OFFLINE: "1"
  });
  delete env.ELECTRON_RUN_AS_NODE;
  let native, page;
  const errors = [];
  async function launch() {
    native = await launchDesktop({
      executablePath: await developmentExecutable({ signingIdentity: "-" }),
      args: ["--use-mock-keychain", resolve(".")],
      env,
      timeout: 90000
    });
    page = await dashboardWindow(native);
    page.on("pageerror", (error) => errors.push(error.message));
    await expect(page.locator("#composer-input")).toBeAttached();
  }
  const tool = (name) => page.locator(`#design-pane [data-studio="${name}"]`).first();
  const cards = () => page.locator("#conversation .prototype-card");
  try {
    await launch();
    await page.locator('[data-first-use="model"]').click();
    await expect(setupDialog(page)).toBeVisible();
    await addProviderThroughUi(page, {
      baseUrl: provider.baseUrl,
      model: "browser-fixture",
      apiKey: "local-native-fixture"
    });
    await expect(await checkProvider(page)).toContainText("连接通过");
    await leaveSettings(page);
    await page.locator("#composer-input").fill("做一个观测首页的交互原型，我要试试在首页回复任务。");
    await page.locator("#send-button").click();
    await expect(cards()).toHaveCount(1, { timeout: 30000 });
    await expect(cards().first()).toContainText("4 个画板", { timeout: 30000 });
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 30000 });
    const task = await page.locator(".conversation-item.active").getAttribute("data-task");
    await cards().first().click();
    await expect(page.locator(".prototype-space .prototype-world > [data-shape=board]")).toHaveCount(4);
    // Exercise both local formats through Electron's bundled web protocol.
    const glyphs = page.locator(
      '.prototype-world [data-icon="search"] path, .prototype-world [data-icon="server"] use'
    );
    await expect
      .poll(() =>
        glyphs.evaluateAll(
          (nodes) => new Set(nodes.filter((n) => n.getBBox().width > 0).map((n) => n.localName)).size
        )
      )
      .toBe(2);
    await tool("boards").click();
    await page.locator('[data-board="home"]').click();
    await tool("comment").click();
    const heading = await page.locator('[data-layer="devicesTitle"]').boundingBox();
    await page.mouse.click(heading.x + 18, heading.y + heading.height / 2);
    await page.locator(".prototype-editor select").selectOption("computers");
    await page.locator(".prototype-editor textarea").fill("把电脑状态放到待我回复下面。");
    await page.locator('[data-note="save"]').click();
    await expect(tool("pending")).toContainText("1");
    await quitDesktop(native);
    await launch();
    await page.locator(`.conversation-item[data-task="${task}"]`).click({ timeout: 30000 });
    await page.locator("#designs-pane-toggle").click();
    await expect(page.locator(".app-layout")).toHaveAttribute("data-reader", "design");
    await expect(tool("pending")).toContainText("1");
    await tool("expand").click();
    await tool("pending").click();
    await expect(page.locator(".prototype-menu")).toContainText("把电脑状态放到待我回复下面。");
    await page.screenshot({ path: testInfo.outputPath("desktop-pending.png") });
    await page.locator('[data-note="send"]').click();
    await expect(cards()).toHaveCount(2, { timeout: 40000 });
    await expect(cards().last()).toContainText("4 个画板", { timeout: 30000 });
    await tool("expand").click();
    await expect(page.locator("#conversation")).toBeVisible();
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 30000 });
    await cards().last().click();
    await expect(tool("versions")).toHaveCount(0);
    expect(await cards().last().getAttribute("data-message-artifact")).toBe(
      await cards().first().getAttribute("data-message-artifact")
    );
    await expect(page.locator('[data-layer="computers"]')).toHaveCSS("top", "482px");
    await expect(page.locator(".prototype-review")).toContainText("电脑状态");
    await page.screenshot({ path: testInfo.outputPath("desktop-revised.png") });
    expect(errors).toEqual([]);
  } finally {
    if (testInfo.status !== testInfo.expectedStatus && page && !page.isClosed()) {
      await page.screenshot({ path: testInfo.outputPath("failure.png") });
      console.log("Renderer errors", errors, "local provider turns", provider.requests.length);
    }
    await quitDesktop(native);
    await stopNativeBackend(root);
    await provider.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
