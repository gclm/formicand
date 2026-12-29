import { PNG } from "pngjs";
import { test, expect, fixtureRequest } from "./renderer-test.js";
import { startConfiguredDashboard } from "../test/dashboard-fixture.mjs";
import { designComments } from "../dist/src/workspace/design-comments.js";
import { seedAssistantMessage } from "./p45-requirement-fixture.js";
import { drawBoards, publishDesign } from "./prototype-fixture.js";

test("设计评论挂在图层上，带图片发布，与 Maestro 回复，解决后跨窗口重新打开", async ({ page }) => {
  const dashboard = await startConfiguredDashboard();
  const taskId = "design-comments";
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await fixtureRequest(page, "post", dashboard.base + "/api/tasks", {
      data: { taskId, goal: "给原型加评论" }
    });
    const task = { taskId, workspaceRoot: dashboard.workspaceRoot, runId: "design" };
    const saved = await publishDesign(task, drawBoards());
    await seedAssistantMessage(page, dashboard, taskId, `[${saved.displayName}](<${saved.absolutePath}>)`);
    await page.goto(dashboard.base + "/?task=" + taskId);
    const card = page.locator("#conversation .prototype-card").first();
    await expect(card).toBeVisible();
    await card.click();
    const drawer = page.locator("#design-pane");
    const tool = (name) => drawer.locator(`[data-studio="${name}"]`).first();
    const note = (name) => drawer.locator(`[data-note="${name}"]`).first();
    const editor = drawer.locator(".prototype-editor");
    const menu = drawer.locator('.prototype-menu[data-menu="threads"]');
    await tool("boards").click();
    await drawer.locator('[data-board="home"]').click();
    await tool("comment").click();
    const layer = drawer.locator('.prototype-world [data-layer="devicesTitle"]');
    const box = await layer.boundingBox();
    await page.mouse.click(box.x + box.width * 0.16, box.y + box.height * 0.4);
    await editor.locator("textarea").fill("按这张图调整");
    await editor.locator('input[type="file"]').setInputFiles({
      name: "check.png",
      mimeType: "image/png",
      buffer: PNG.sync.write(new PNG({ width: 6, height: 5 }))
    });
    await expect(note("save")).toBeHidden();
    await note("post").click();
    await expect(editor.locator(".prototype-thread")).toContainText("按这张图调整");
    await expect(editor.locator("img")).toHaveJSProperty("naturalWidth", 6);
    await expect(tool("pending")).toBeHidden();
    await note("cancel").click();
    const {
      threads: [thread]
    } = await designComments(task, { action: "list", doc: saved.doc });
    expect(thread.nodeId).toBe("devicesTitle");
    await designComments(task, {
      action: "reply",
      doc: saved.doc,
      threadId: thread.threadId,
      body: "已调整颜色"
    });
    await drawer.locator(".prototype-pin.is-thread button").click();
    await expect(editor.locator(".prototype-thread")).toContainText("Maestro · AI");
    await expect(editor.locator(".prototype-thread")).toContainText("已调整颜色");
    await editor.locator("textarea").fill("可以了");
    await note("reply").click();
    await expect(editor.locator(".prototype-thread li")).toHaveCount(3);
    await note("resolve").click();
    await expect(note("reopen")).toBeVisible();
    await note("cancel").click();
    await tool("threads").click();
    await expect(menu).toContainText("暂无评论");
    await menu.locator('[data-thread="resolved"]').click();
    await expect(menu.locator('[data-note="thread"]')).toContainText("可以了");
    await page.reload();
    await expect(card).toBeVisible();
    await card.click();
    await tool("threads").click();
    await menu.locator('[data-thread="all"]').click();
    await menu.locator('[data-note="thread"]').click();
    await expect(editor.locator(".prototype-thread li")).toHaveCount(3);
    await note("reopen").click();
    await expect(note("resolve")).toBeVisible();
    expect((await designComments(task, { action: "list" })).threads[0].threadId).toBe(thread.threadId);
    expect(errors).toEqual([]);
  } finally {
    await dashboard.stop();
  }
});
