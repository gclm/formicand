import { PNG } from "pngjs";
import { OFFICE, pairComputers } from "./computers-fixture.js";
import { test, expect, fixtureRequest } from "./renderer-test.js";
import { startConfiguredDashboard } from "../test/dashboard-fixture.mjs";
import { seedArtifact, seedAssistantMessage } from "./p45-requirement-fixture.js";
import { drawBoards, publishDesign } from "./prototype-fixture.js";

async function withPanels(page, check, message = "首页已经完成，附上路线简报。") {
  const dashboard = await startConfiguredDashboard();
  const taskId = "work-panels";
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await fixtureRequest(page, "post", dashboard.base + "/api/tasks", {
      data: { taskId, goal: "首页视觉与交互" }
    });
    await publishDesign({ taskId, workspaceRoot: dashboard.workspaceRoot, runId: "panels" }, drawBoards());
    await seedArtifact(
      page,
      dashboard,
      taskId,
      "路线简报.md",
      "## 行程安排\n\n沿湖徒步，记录天气和距离。\n\n".repeat(85)
    );
    await seedAssistantMessage(page, dashboard, taskId, message);
    await page.goto(dashboard.base + "/?task=" + taskId);
    await page.locator("#composer-input").fill("接着改首页");
    await page.locator("#designs-pane-toggle").click();
    await expect(page.locator(".prototype-world [data-shape=board]").first()).toBeAttached();
    await page.locator("#output-pane-toggle").click();
    await page.locator("#files-pane-toggle").click();
    await check();
    expect(errors).toEqual([]);
  } finally {
    await dashboard.stop();
  }
}

test("会话与画布并排，任务和文件只交换前后，不丢失文档位置", async ({ page }) => {
  await withPanels(page, async () => {
    const canvas = page.locator(".prototype-canvas");
    const file = page.locator("#artifact-drawer");
    const task = page.locator("#agent-pane");
    const show = (name) => page.locator(`[data-raise-panel="${name}"]`).click();
    await expect(file.getByRole("searchbox")).toBeVisible();
    await expect(canvas).toBeVisible({ timeout: 2000 });
    const world = await page.locator(".prototype-world").elementHandle();
    const geometry = async () =>
      Promise.all([page.locator(".chat-body"), canvas, file].map((n) => n.boundingBox()));
    const [chat, art, side] = await geometry();
    expect(chat.x + chat.width).toBeLessThanOrEqual(art.x);
    expect(art.x + art.width).toBeLessThanOrEqual(side.x);
    await file.locator('[data-artifact="路线简报.md"]').click();
    const scroll = file.locator(".drawer-content");
    await expect(scroll).toContainText("行程安排");
    const saved = await scroll.evaluate((el) => ((el.scrollTop = 220), el.scrollTop));
    expect(saved).toBeGreaterThan(100);
    await show("task");
    await expect(task).toBeVisible();
    await expect(scroll).toBeHidden();
    await expect.poll(() => task.boundingBox()).toEqual(side);
    await show("files");
    await expect(scroll).toBeVisible();
    expect(await scroll.evaluate((el) => el.scrollTop)).toBe(saved);
    await expect.poll(geometry).toEqual([chat, art, side]);
    expect(await world.evaluate((el) => el.isConnected)).toBe(true);
    await expect(page.locator("#composer-input")).toHaveValue("接着改首页");
  });
});

test("直接点标题交换前后，连续切换时两栏留在原位，关闭按钮只关所在层", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1420, height: 780 });
  await withPanels(page, async () => {
    const task = page.locator("#agent-pane");
    const files = page.locator("#artifact-drawer");
    const open = page.locator("[data-raise-panel=task]");
    await expect(open).toBeVisible();
    await expect(page.locator("#files-pane-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#output-pane-toggle")).toHaveAttribute("aria-expanded", "true");
    const motion = await page.evaluate(async () => {
      const task = document.querySelector("#agent-pane");
      const files = document.querySelector("#artifact-drawer");
      const metrics = () =>
        ["#design-pane", ".chat-body"].map((s) => {
          const { x, width, height } = document.querySelector(s).getBoundingClientRect();
          return [x, width, height];
        });
      const start = metrics();
      const click = (name) => document.querySelector("[data-raise-panel=" + name + "]").click();
      click("task");
      const header = task.querySelector(".requirement-panel-head");
      const switching = header
        .getAnimations()
        .find((a) => a.effect.getKeyframes().some((f) => f.transform?.startsWith("translate")));
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      await frame();
      const steady = JSON.stringify(metrics()) === JSON.stringify(start);
      // A second click can interrupt the first transition before it settles.
      click("files");
      await frame();
      click("task");
      await Promise.all(header.getAnimations().map((a) => a.finished));
      return {
        duration: switching?.effect.getTiming().duration,
        steady,
        start,
        end: metrics(),
        inactive: files.inert,
        opacity: getComputedStyle(task).opacity
      };
    });
    expect(motion.duration).toBe(250);
    expect(motion.steady).toBe(true);
    expect(motion.end).toEqual(motion.start);
    expect(motion.inactive).toBe(true);
    expect(motion.opacity).toBe("1");
    await expect(page.locator("[data-leaving-panel]")).toHaveCount(0);
    await page.locator("[data-raise-panel=files]").press("Enter");
    await expect(files).toHaveCSS("opacity", "1");
    await expect(task).toBeHidden();
    await page.locator("[data-dismiss-panel=task]").click();
    await expect(page.locator("#output-pane-toggle")).toHaveAttribute("aria-expanded", "false");
    await expect(files).toBeVisible();
    await page.locator("#output-pane-toggle").click();
    await expect(task).toBeVisible();
    await page.locator("[data-dismiss-panel=files]").click();
    await expect(page.locator("#files-pane-toggle")).toHaveAttribute("aria-expanded", "false");
    await expect(task).toBeVisible();
    await page.locator("[data-panel-collapse]").click();
    await expect(task).toBeHidden();
    await page.locator("[data-studio=close]").click();
    await expect(page.locator("#composer-input")).toHaveValue("接着改首页");
    await expect(page.locator(".app-layout")).not.toHaveAttribute("data-work-panels");
  });
});

test("放大画布时浮层可切换，收回后恢复原来的前后顺序和分栏宽度", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 800 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await withPanels(page, async () => {
    const geometry = () =>
      page.evaluate(() =>
        ["#work-entry .chat-body", "#design-pane", "#artifact-drawer"].map((s) =>
          document.querySelector(s).getBoundingClientRect().toJSON()
        )
      );
    const expand = page.locator("[data-studio=expand]");
    const handle = page.locator("[data-divider=side]");
    const field = page.locator("#design-pane");
    const world = await field.locator(".prototype-world").elementHandle();
    const [chat, art, files] = await geometry();
    await handle.press("ArrowLeft");
    const split = await geometry();
    expect(split[0]).toEqual(chat);
    expect(split[1].width).toBe(art.width - 16);
    expect(split[2].width).toBe(files.width + 16);
    await expand.click();
    await expect(page.locator("#work-entry")).toHaveAttribute("data-panel-focus", "design");
    const full = await field.boundingBox();
    expect(full).toEqual(await page.locator("#work-entry").boundingBox());
    await page.locator("#files-pane-toggle").click();
    await page.locator("#output-pane-toggle").click();
    await expect(page.locator("#agent-pane")).toBeVisible();
    await page.locator("[data-raise-panel=files]").click();
    await expect(page.locator("#artifact-drawer input[type=search]")).toBeVisible();
    expect(await field.boundingBox()).toEqual(full);
    await expand.click();
    await expect.poll(geometry).toEqual(split);
    await expect(page.locator("[data-raise-panel=task]")).toBeVisible();
    await expect(page.locator("#artifact-drawer")).toBeVisible();
    expect(await world.evaluate((el) => el.isConnected)).toBe(true);
    await page.locator("[data-dismiss-panel=task]").click();
    await page.locator("#artifact-drawer [data-close]").click();
    await expand.click();
    await page.locator("#output-pane-toggle").click();
    await expect(page.locator("#agent-pane")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#agent-pane")).toBeHidden();
    await expect(field).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#work-entry")).not.toHaveAttribute("data-panel-focus");
    await expect(page.locator("#agent-pane")).toBeHidden();
    await expect(page.locator("#artifact-drawer")).toBeHidden();
    await expect(page.locator("#composer-input")).toHaveValue("接着改首页");
  });
});

test("目录、画布底边连成一片，窄屏只露出标题，减少动态效果时直接切换", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1350, height: 777 });
  await page.addInitScript(() => localStorage.setItem("formicand.appearance", "ecosia"));
  const other = await startConfiguredDashboard();
  const queen = await pairComputers(page, {
    others: [{ id: OFFICE, name: "公司电脑", dashboard: other, system: "windows" }]
  });
  try {
    await withPanels(page, async () => {
      const tab = (name) => page.locator('[data-raise-panel="' + name + '"]');
      const canvas = page.locator("#design-pane");
      await expect(page.locator(".computer-tabs")).toBeVisible();
      await page.locator("[data-studio=expand]").click();
      const box = await canvas.boundingBox();
      const list = await page.locator(".sidebar-scroll").boundingBox();
      const at = Math.floor(box.y + box.height);
      expect(list.y + list.height).toBe(at);
      const image = PNG.sync.read(await page.screenshot({ scale: "css", animations: "disabled" }));
      const pixel = (x, y) => image.data.readUInt32BE((y * image.width + x) * 4);
      const field = pixel(Math.round(box.x) - 8, at - 15);
      // The first column inside the canvas contains the dotted grid. Check
      // the seam up to the border, then across the entire bottom edge.
      for (let x = Math.round(box.x) - 5; x <= Math.round(box.x); x++)
        for (let y = at - 10; y < at; y++) expect(pixel(x, y)).toBe(field);
      for (let x = Math.round(box.x); x < Math.round(box.x) + 60; x++) expect(pixel(x, at - 1)).toBe(field);
      await page.locator("#sidebar-toggle").click();
      const full = await canvas.boundingBox();
      const dock = page.locator("#rail-dock button").first();
      await page.locator("#rail-projects").click();
      await dock.click();
      await expect(dock).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Escape");
      await expect(dock).toHaveAttribute("aria-expanded", "false");
      await page.keyboard.press("Escape");
      await expect(dock).toBeHidden();
      await expect(page.locator("#work-entry")).toHaveAttribute("data-panel-focus", "design");
      expect(await canvas.boundingBox()).toEqual(full);
      await page.locator("[data-studio=expand]").click();
      for (const width of [752, 390]) {
        await page.setViewportSize({ width, height: 700 });
        await expect(tab("chat")).toBeVisible();
        const front = page.locator("#artifact-drawer");
        await expect(front).toBeVisible();
        expect((await front.boundingBox()).width).toBeGreaterThan(width - 82);
        await tab("design").click();
        await expect(canvas).toBeVisible();
        await expect(page.locator(".prototype-dock")).toBeInViewport({ ratio: 1 });
        await expect(page.locator(".prototype-map")).toBeHidden();
        expect(await canvas.evaluate((el) => el.getAnimations().length)).toBe(0);
        await tab("task").click();
        await expect(page.locator("#agent-pane")).toBeVisible();
        await tab("chat").click();
        await expect(page.locator("#composer-input")).toHaveValue("接着改首页");
        await expect(page.locator("#composer-input")).toBeInViewport();
        await tab("files").click();
        await expect(front).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      }
      await page.setViewportSize({ width: 1460, height: 800 });
      await expect(tab("chat")).toBeHidden();
      await expect(tab("task")).toBeVisible();
      await expect(canvas).toBeVisible();
    });
  } finally {
    queen.close();
    await other.stop();
  }
});

test("放大文件后能直接回到设计稿，换层和调整栏宽保留长回复的阅读位置", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1490, height: 810 });
  const paragraphs = "沿途逐一核对天气、接驳和路况。".repeat(96);
  await withPanels(
    page,
    async () => {
      const marker = page.locator("#conversation").getByText("正在阅读第二天的安排。", { exact: true });
      await expect(marker).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await marker.evaluate((el) => el.scrollIntoView({ block: "start" }));
      const read = async () => (await marker.boundingBox()).y;
      const y = await read();
      const check = () => expect.poll(async () => Math.abs((await read()) - y)).toBeLessThan(2);
      const file = page.locator("#artifact-drawer");
      await file.locator('[data-artifact="路线简报.md"]').click();
      await expect(file.locator(".drawer-content")).toContainText("行程安排");
      await page.locator("[data-divider=design]").press("ArrowRight");
      await check();
      await page.locator("[data-raise-panel=task]").click();
      await page.locator("[data-raise-panel=files]").click();
      await check();
      await file.locator("[data-reader-full]").click();
      await expect(page.locator("#work-entry")).toHaveAttribute("data-panel-focus", "files");
      await page.locator("#designs-pane-toggle").click();
      await expect(page.locator("#design-pane")).toBeVisible();
      await expect(file).toBeVisible();
      await check();
      const expand = page.locator("[data-studio=expand]");
      await expand.click();
      await expand.click();
      await check();
      await file.locator("[data-reader-full]").click();
      await file.locator("[data-reader-files]").click();
      await page.locator("#designs-pane-toggle").click();
      await expect(page.locator("#design-pane")).toBeVisible();
      await expect(file.locator("input[type=search]")).toBeVisible();
      await page.locator("#conversation").evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.locator("[data-divider=design]").press("ArrowLeft");
      const gap = () =>
        page.locator("#conversation").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
      await expect.poll(gap).toBeLessThanOrEqual(1);
    },
    paragraphs + "\n\n正在阅读第二天的安排。\n\n" + paragraphs
  );
});
