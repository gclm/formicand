import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test, expect, fixtureRequest } from "./renderer-test.js";
import { startConfiguredDashboard } from "../test/dashboard-fixture.mjs";
import { designContext } from "../dist/src/workspace/design.js";
import { readScene } from "../dist/src/workspace/prototype.js";
import { seedAssistantMessage } from "./p45-requirement-fixture.js";
import { publishDesign } from "./prototype-fixture.js";

test("直接改文字、拖动、重做并重新打开同一设计稿", async ({ page }) => {
  const dashboard = await startConfiguredDashboard();
  const taskId = "design-canvas";
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await fixtureRequest(page, "post", dashboard.base + "/api/tasks", { data: { taskId, goal: "移动图层" } });
    const task = { taskId, workspaceRoot: dashboard.workspaceRoot, runId: "design" };
    const saved = await publishDesign(task, [
      "home=Insert(page,{name:'Home',id:'home',width:600,height:400,layout:'none',fill:'#111114'})",
      "Insert(home,{id:'title',type:'text',name:'Title',content:'Old text',x:40,y:50,fontSize:30,fill:'#eeeeee'})",
      "row=Insert(home,{id:'row',x:40,y:140,width:400,height:80,gap:-10})",
      "Insert(row,{id:'one',type:'rectangle',fill:'#ff5379',width:160,height:60})",
      "Insert(row,{id:'two',type:'rectangle',fill:'#fba445',width:80,height:60})"
    ]);
    await seedAssistantMessage(
      page,
      dashboard,
      taskId,
      "[" + saved.displayName + "](<" + saved.absolutePath + ">)"
    );
    await page.goto(dashboard.base + "/?task=" + taskId);
    const card = page.locator("#conversation .prototype-card").first();
    await card.click();
    const pane = page.locator("#design-pane");
    const layer = (id) => pane.locator('.prototype-world [data-layer="' + id + '"]');
    const panel = pane.locator(".prototype-inspector");
    const tool = (key) => pane.locator('[data-studio="' + key + '"]').first();
    const action = (key) => panel.locator('[data-canvas-action="' + key + '"]');
    await tool("inspect").click();
    const box = await layer("title").boundingBox();
    const first = await layer("one").boundingBox();
    const second = await layer("two").boundingBox();
    expect(((second.x - first.x) * 160) / first.width).toBeCloseTo(150, 0);
    await page.mouse.click(box.x + 10, box.y + 10);
    const field = panel.locator("textarea");
    await expect.poll(async () => (await designContext(task)).selection?.[0]?.id).toBe("title");
    await field.fill("New text");
    await panel.locator('[type="submit"]').click();
    await expect(layer("title")).toHaveText("New text");
    await action("undo").click();
    await expect(layer("title")).toHaveText("Old text");
    await action("redo").click();
    await expect(layer("title")).toHaveText("New text");
    const next = await layer("title").boundingBox();
    await page.mouse.move(next.x + 12, next.y + 10);
    await page.mouse.down();
    await page.mouse.move(next.x + 45, next.y + 25, { steps: 4 });
    await page.mouse.up();
    await expect
      .poll(async () => (await readScene(task, saved.artifactPath)).doc.boards[0].layers[0].x)
      .toBeGreaterThan(40);
    await expect(panel.locator('input[name="x"]')).not.toHaveValue("40");
    const resize = await pane.locator(".canvas-resize").boundingBox();
    const oldWidth = (await readScene(task, saved.artifactPath)).doc.boards[0].layers[0].width;
    await page.mouse.move(resize.x + 6, resize.y + 6);
    await page.mouse.down();
    await page.mouse.move(resize.x + 50, resize.y + 6, { steps: 4 });
    await page.mouse.up();
    await expect
      .poll(async () => (await readScene(task, saved.artifactPath)).doc.boards[0].layers[0].width)
      .toBeGreaterThan(oldWidth);
    expect((await readScene(task, saved.artifactPath)).doc.boards[0].layers[0].heightMode).toBe("hug");
    await action("copy").click();
    await expect(pane.locator('.prototype-world [data-shape="text"]')).toHaveCount(2);
    await action("delete").click();
    await action("confirm").click();
    await expect(pane.locator('.prototype-world [data-shape="text"]')).toHaveCount(1);
    await tool("play").click();
    await expect.poll(async () => (await designContext(task)).selectedDoc).toBeUndefined();
    await page.reload();
    await card.click();
    await expect(layer("title")).toHaveText("New text");
    expect(errors).toEqual([]);
  } finally {
    await dashboard.stop();
  }
});

test("重开同一稿件时复用嵌入字体，恢复图层的初始显隐状态", async ({ page }) => {
  const dashboard = await startConfiguredDashboard();
  const taskId = "design-reopen";
  try {
    await fixtureRequest(page, "post", dashboard.base + "/api/tasks", { data: { taskId, goal: "预览字体" } });
    const task = { taskId, workspaceRoot: dashboard.workspaceRoot, runId: "maker" };
    const dir = join(task.workspaceRoot, taskId, "artifacts");
    await mkdir(dir, { recursive: true });
    await copyFile("web/assets/fonts/FormicandDesignIBMPlexMono-Regular.woff2", join(dir, "brand.woff2"));
    const saved = await publishDesign(task, [
      "LoadFont('Studio','./brand.woff2')",
      "home=Insert(page,{width:400,height:230,layout:'none'})",
      "title=Insert(home,{id:'title',type:'text',x:24,y:24,content:'Gallery',fontFamily:'Studio',fontSize:26})",
      "Insert(home,{id:'switch',type:'button',x:24,y:100,width:150,height:60,text:'Toggle',toggle:title})"
    ]);
    await seedAssistantMessage(
      page,
      dashboard,
      taskId,
      "[" + saved.displayName + "](<" + saved.absolutePath + ">)"
    );
    await page.goto(dashboard.base + "/?task=" + taskId);
    const toggle = page.locator("#designs-pane-toggle");
    const title = page.locator('.prototype-world [data-layer="title"]');
    await toggle.click();
    await expect(title).toBeVisible();
    const font = await page.evaluateHandle(async () => {
      await document.fonts.ready;
      return [...document.fonts].find((entry) => /FC-[a-f0-9]{32}/.test(entry.family));
    });
    expect(await font.evaluate((face) => face.status)).toBe("loaded");
    await page.locator('.prototype-world [data-layer="switch"]').click();
    await expect(title).toBeHidden();
    await toggle.click();
    await expect(page.locator("#design-pane")).toBeHidden();
    expect(await font.evaluate((face) => document.fonts.has(face))).toBe(false);
    await toggle.click();
    await expect(title).toBeVisible();
    expect(await font.evaluate((face) => document.fonts.has(face))).toBe(true);
    await font.dispose();
  } finally {
    await dashboard.stop();
  }
});

test("等宽时长不换行，移动第二页画板不叠加展示偏移", async ({ page }) => {
  const dashboard = await startConfiguredDashboard();
  const taskId = "design-local";
  try {
    await fixtureRequest(page, "post", dashboard.base + "/api/tasks", { data: { taskId, goal: "排版" } });
    const task = { taskId, workspaceRoot: dashboard.workspaceRoot, runId: "maker" };
    const saved = await publishDesign(task, [
      "home=Insert(page,{name:'Landing',id:'landing',width:500,height:300,padding:32,fill:'#111114'})",
      "Insert(home,{name:'Time',id:'time',type:'text',fontFamily:'IBM Plex Mono',fontSize:13,content:'12345678901234567890123456 h',fill:'#ffffff'})",
      "more=Insert(document,{type:'page',name:'More'})",
      "Insert(more,{name:'Archive',id:'archive',x:0,y:0,width:400,height:300,layout:'none',fill:'#cccccc'})",
      "Insert(more,{name:'Aside',id:'aside',x:450,y:0,width:200,height:300,layout:'none'})",
      "for (const id of ['archive','aside'])Insert(id,{type:'rectangle',x:140,y:90,width:28,height:30,fill:'#666666'})"
    ]);
    await seedAssistantMessage(
      page,
      dashboard,
      taskId,
      "[" + saved.displayName + "](<" + saved.absolutePath + ">)"
    );
    await page.goto(dashboard.base + "/?task=" + taskId);
    await page.locator("#conversation .prototype-card").first().click();
    const pane = page.locator("#design-pane");
    await pane.locator('[data-studio="inspect"]').click();
    const time = pane.locator('.prototype-world [data-layer="time"]');
    const lines = await time.evaluate(async (element) => {
      await document.fonts.ready;
      const range = document.createRange();
      range.selectNodeContents(element.querySelector("span") ?? element);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
    expect(lines).toBe(1);
    const box = await pane.locator('.prototype-world [data-layer="archive"]').boundingBox();
    await page.mouse.click(box.x + 20, box.y + 20);
    await expect(pane.locator('.canvas-properties input[name="y"]')).toHaveValue("0");
    await page.keyboard.press("ArrowRight");
    const board = async () =>
      (await readScene(task, saved.artifactPath)).doc.boards.find((b) => b.id === "archive");
    await expect.poll(async () => (await board()).x).toBe(1);
    expect((await board()).y).toBe(480);
    expect((await board()).designInfo.pageY).toBe(0);
  } finally {
    await dashboard.stop();
  }
});
