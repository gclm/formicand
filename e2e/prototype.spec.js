import { test, expect, fixtureRequest } from "./renderer-test.js";
import { startConfiguredDashboard, startDashboard } from "../test/dashboard-fixture.mjs";
import { seedAssistantMessage } from "./p45-requirement-fixture.js";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  drawBoards,
  overviewBoards,
  pauseDesignMotion,
  publishDesign,
  prototypeProvider
} from "./prototype-fixture.js";

test("从会话打开多画板原型，暂存元素与区域反馈，一起发送并在最新内容回看", async ({ page }, testInfo) => {
  test.setTimeout(110000);
  const provider = await prototypeProvider();
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const errors = [],
    runs = [],
    discussions = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.endsWith("/design-comments")) discussions.push(req.url());
    if (req.method() === "POST" && /\/(run|interject)$/.test(new URL(req.url()).pathname))
      runs.push(req.postDataJSON());
  });
  const shot = async (name) =>
    page.screenshot({ path: testInfo.outputPath(name + ".png"), animations: "disabled" });
  try {
    await page.addInitScript(() => localStorage.setItem("formicand.appearance", "light"));
    await page.goto(dashboard.base);
    const composer = page.locator("#composer-input");
    await composer.fill("帮我做一版观测首页，把电脑状态和待我回复的任务放在一起。");
    await page.locator("#send-button").click();
    const cards = page.locator("#conversation .prototype-card");
    await expect(cards.first()).toBeVisible({ timeout: 35000 });
    await expect(cards.first()).toContainText("4 个画板");
    await expect(cards.first().locator(".prototype-mark")).toHaveJSProperty("complete", true);
    expect(
      await cards
        .first()
        .locator(".prototype-mark")
        .evaluate((el) => el.naturalWidth)
    ).toBeGreaterThan(0);
    const taskId = await page.locator(".conversation-item.active").getAttribute("data-task");
    const detail = async () =>
      (await fixtureRequest(page, "get", dashboard.base + "/api/tasks/" + taskId)).json();
    await expect.poll(async () => (await detail()).runtime.active).toBe(false);
    await expect(cards).toHaveCount(1);
    const drawer = page.locator("#design-pane");
    await expect(drawer.locator(".prototype-space")).toBeVisible();
    await page.locator("#designs-pane-toggle").click();
    await expect(page.locator(".prototype-space")).toHaveCount(0);
    await shot("01-delivery");
    await cards.first().click();
    const tool = (key) => drawer.locator(`[data-studio="${key}"]`).first();
    const layer = (id) => drawer.locator(`.prototype-world [data-layer="${id}"]`);
    const note = (name) => drawer.locator(`[data-note="${name}"]`).first();
    const board = async (id) => {
      await tool("boards").click();
      await drawer.locator(`[data-board="${id}"]`).click();
    };
    const world = drawer.locator(".prototype-world");
    await expect(world.locator('[data-shape="board"]')).toHaveCount(4);
    await expect(cards.first().locator(".prototype-open")).toBeVisible();
    await expect(cards.first().locator(".prototype-open .ui-icon")).toBeVisible();
    await expect(drawer.locator(".prototype-caption")).toHaveCount(4);
    await shot("02-canvas");
    await tool("boards").click();
    await expect(drawer.locator(".prototype-thumbnail")).toHaveCount(4);
    await shot("03-boards");
    await drawer.locator('[data-board="home"]').click();
    await expect(layer("reply")).toHaveAttribute("aria-disabled", "true");
    await layer("answer0").click();
    await expect(layer("reply")).toHaveAttribute("aria-disabled", "false");
    await layer("reply").click();
    await expect(layer("done")).toBeInViewport({ ratio: 0.95 });
    await layer("back").click();
    await tool("restart").click();
    await expect(layer("reply")).toHaveAttribute("aria-disabled", "true");
    const zoom = await tool("zoom").innerText();
    await tool("plus").click();
    await expect(tool("zoom")).not.toHaveText(zoom);
    await tool("pan").click();
    const before = await world.getAttribute("style");
    const center = await drawer.locator(".prototype-canvas").boundingBox();
    await page.mouse.move(center.x + 200, center.y + 200);
    await page.mouse.down();
    await page.mouse.move(center.x + 255, center.y + 218, { steps: 4 });
    await page.mouse.up();
    await expect(world).not.toHaveAttribute("style", before);
    await board("home");
    await tool("comment").click();
    const editor = drawer.locator(".prototype-editor");
    const select = async (id, fx = 0.5, fy = 0.5) => {
      const box = await layer(id).boundingBox();
      await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
      await expect(editor).toBeVisible();
    };
    const input = editor.locator("textarea");
    await select("devicesTitle", 0.16, 0.4);
    await expect(editor.locator("strong")).toHaveText("电脑状态");
    expect(await tool("threads").count()).toBe(0);
    expect(await note("post").count()).toBe(0);
    await editor.locator("select").selectOption("computers");
    await input.fill("把电脑状态移到「待我回复」下面，画板加蓝色描边。");
    await shot("04-annotate");
    await note("save").click();
    await expect(tool("pending")).toContainText("1");
    await tool("expand").click();
    await expect(page.locator(".app-layout")).toHaveAttribute("data-reader", "full");
    await tool("comment").click();
    const left = await layer("answer0").boundingBox();
    const right = await layer("reply").boundingBox();
    await page.mouse.move(left.x - 8, left.y - 6);
    await page.mouse.down();
    await page.mouse.move(right.x + right.width + 8, right.y + right.height + 6, { steps: 8 });
    await page.mouse.up();
    await expect(editor.locator("strong")).toHaveText("框选区域");
    await input.fill("回复按钮放到两个选项旁。");
    await shot("05-region");
    await note("save").click();
    await tool("expand").click();
    await tool("boards").click();
    await expect(drawer.locator('[data-board="home"] .prototype-number')).toHaveText("2");
    await drawer.locator('[data-board="home"]').click();
    await page.locator("#designs-pane-toggle").click();
    await expect(drawer).toBeHidden();
    await cards.first().click();
    await expect(tool("pending")).toContainText("2");
    await tool("pending").click();
    await drawer.getByRole("button", { name: "编辑评论" }).last().click();
    await input.fill("把「回复」按钮移到两个选项旁边。");
    await note("save").click();
    await select("heading");
    await input.fill("这条不发送");
    await note("save").click();
    await tool("pending").click();
    await drawer.getByRole("button", { name: "删除评论" }).last().click();
    await expect(tool("pending")).toContainText("2");
    await shot("06-batch");
    await composer.fill("另一个未发送的草稿");
    if (!(await note("send").isVisible())) await tool("pending").click();
    const camera = await world.evaluate((node) => node.style.transform);
    const magnification = await tool("zoom").innerText();
    await note("send").click();
    await expect(tool("pending")).toBeHidden({ timeout: 15000 });
    await expect(composer).toHaveValue("另一个未发送的草稿");
    await expect(cards).toHaveCount(2, { timeout: 35000 });
    await expect(cards.last()).toContainText("4 个画板");
    expect(runs).toHaveLength(2);
    const sent = runs[1].prompt;
    const payload = JSON.parse(sent.slice(sent.indexOf("\n") + 1));
    expect(payload.comments).toHaveLength(2);
    expect(payload.comments[0]).toMatchObject({
      layerId: "computers",
      boardId: "home",
      bounds: { x: 34, y: 125, width: 722, height: 201 }
    });
    expect(payload.comments[1].bounds.width).toBeGreaterThan(600);
    expect(payload.comments[1].text).toBe("把「回复」按钮移到两个选项旁边。");
    expect(sent).not.toContain("这条不发送");
    expect(sent).not.toContain("另一个未发送的草稿");
    expect(
      provider.requests.some((req) =>
        JSON.stringify(req.messages).includes("把「回复」按钮移到两个选项旁边。")
      )
    ).toBeTruthy();
    await expect.poll(async () => (await detail()).runtime.active).toBe(false);
    await expect(cards).toHaveCount(2);
    await expect(tool("versions")).toHaveCount(0);
    await expect(layer("reply")).toHaveCSS("left", "395px");
    await expect(layer("home")).toHaveCSS("outline-width", "2px");
    await expect(layer("home")).toHaveCSS("outline-color", "rgb(54, 95, 224)");
    expect(await world.evaluate((node) => node.style.transform)).toBe(camera);
    await expect(tool("zoom")).toHaveText(magnification);
    await expect(drawer.locator(".prototype-update")).toHaveCount(0);
    await expect(tool("comment")).toHaveAttribute("aria-pressed", "true");
    await shot("07-updated");
    expect(await cards.first().getAttribute("data-message-artifact")).toBe(
      await cards.last().getAttribute("data-message-artifact")
    );
    expect(payload.docId).toMatch(/^[a-f0-9]{20}$/);
    await page.reload();
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toContainText("4 个画板");
    const review = page.locator("#conversation .prototype-review");
    await expect(review).toHaveCount(1);
    await expect(review.locator("button")).toHaveCount(2);
    await review.locator("button").first().click();
    await expect(editor).toContainText("已发送");
    await expect(review.locator("button").first()).toHaveAttribute("aria-pressed", "true");
    await expect(layer("reply")).toHaveCSS("left", "395px");
    await shot("08-revisit");
    await review.locator("button").last().click();
    await expect(editor).toContainText("把「回复」按钮移到两个选项旁边。");
    await expect(review.locator("button").last()).toHaveAttribute("aria-pressed", "true");
    expect(await note("thread").count()).toBe(0);
    expect(discussions).toEqual([]);
    for (const comment of payload.comments) expect(comment).not.toHaveProperty("threadId");
    await tool("history").click();
    await expect(drawer.locator(".prototype-pin")).toHaveCount(0);
    await expect(drawer.locator("[data-version]")).toHaveCount(0);
    await expect(tool("pending")).toBeHidden();
    await page.setViewportSize({ width: 390, height: 780 });
    await tool("fit").click();
    await expect(drawer.locator(".prototype-dock")).toBeInViewport({ ratio: 1 });
    await shot("09-narrow");
    expect(errors).toEqual([]);
  } finally {
    if (testInfo.status !== testInfo.expectedStatus) {
      await shot("failure");
      console.log("Renderer errors", errors, "provider turns", provider.requests.length);
    }
    await dashboard.stop();
    await provider.close();
  }
});

test("聊天框改稿跟随未操作的体验画布，切换评论目标只暂存非空意见", async ({ page }) => {
  const provider = await prototypeProvider();
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  try {
    await page.goto(dashboard.base);
    const send = async (text) => {
      await page.locator("#composer-input").fill(text);
      await page.locator("#send-button").click();
    };
    await send("设计一版观测首页");
    await expect(page.locator("#conversation .prototype-card").first()).toContainText("4 个画板", {
      timeout: 25000
    });
    await expect(page.locator("#stop-button")).toBeHidden();
    await page.locator("#conversation .prototype-card").first().click();
    const drawer = page.locator("#design-pane");
    const tool = (id) => drawer.locator(`[data-studio="${id}"]`).first();
    await tool("boards").click();
    await drawer.locator('[data-board="home"]').click();
    await expect(drawer.locator('[data-layer="reply"]')).toBeInViewport();
    await send("把回复按钮移到选项旁边");
    await expect(page.locator("#conversation .prototype-card")).toHaveCount(2, { timeout: 20000 });
    await expect(tool("play")).toHaveAttribute("aria-pressed", "true");
    await expect(drawer.locator('[data-layer="reply"]')).toHaveCSS("left", "395px");
    await tool("comment").click();
    const select = async (id) => {
      const box = await drawer.locator(`.prototype-world [data-layer="${id}"]`).boundingBox();
      await page.mouse.click(box.x + 14, box.y + box.height / 2);
    };
    const editor = drawer.locator(".prototype-editor");
    await select("heading");
    await editor.locator("textarea").fill("把标题调小");
    await select("devicesTitle");
    await expect(editor.locator("strong")).toHaveText("电脑状态");
    await expect(editor.locator("textarea")).toHaveValue("");
    await expect(tool("pending")).toContainText("1");
    await select("heading");
    await expect(editor.locator("strong")).toHaveText("工作概览");
    await expect(tool("pending")).toContainText("1");
    await tool("pending").click();
    await expect(drawer.locator(".prototype-menu")).toContainText("把标题调小");
  } finally {
    await dashboard.stop();
    await provider.close();
  }
});

for (const scenario of ["editing", "playing", "draft", "loading"]) {
  test(`saving preserves user input while ${scenario}`, async ({ page }, testInfo) => {
    const publish = Promise.withResolvers();
    const requested = Promise.withResolvers();
    const loaded = Promise.withResolvers();
    const provider = await prototypeProvider({ beforeRevision: () => publish.promise });
    const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
    try {
      await page.goto(dashboard.base);
      await page.locator("#composer-input").fill("设计一个观测首页");
      await page.locator("#send-button").click();
      const cards = page.locator("#conversation .prototype-card");
      await expect(cards.first()).toContainText("4 个画板", { timeout: 25000 });
      await expect(page.locator("#stop-button")).toBeHidden();
      await cards.first().click();
      const drawer = page.locator("#design-pane");
      const tool = (id) => drawer.locator(`[data-studio="${id}"]`).first();
      const note = (id) => drawer.locator(`[data-note="${id}"]`).first();
      const layer = (id) => drawer.locator(`.prototype-world [data-layer="${id}"]`);
      const draft = drawer.locator(".prototype-editor textarea");
      const annotate = async (text) => {
        const box = await layer("heading").boundingBox();
        await page.mouse.click(box.x + 15, box.y + 10);
        await draft.fill(text);
      };
      await tool("boards").click();
      await drawer.locator('[data-board="home"]').click();
      await tool("comment").click();
      await annotate("工作概览加蓝色描边，把回复按钮移到选项旁边。");
      await note("save").click();
      await tool("pending").click();
      await note("send").click();
      await expect(tool("pending")).toBeHidden();
      if (scenario === "loading") {
        await page.route(
          (url) => url.pathname.endsWith("/artifact") && url.searchParams.get("path")?.includes(".formicand"),
          async (route) => {
            requested.resolve();
            await loaded.promise;
            await route.continue();
          }
        );
        publish.resolve();
        await requested.promise;
      }
      if (scenario === "playing") {
        await tool("play").click();
        await layer("answer0").click();
      } else {
        await annotate("还在写的第二条意见");
        if (scenario === "draft") await note("save").click();
      }
      const ready =
        scenario === "loading"
          ? page.waitForResponse((res) => decodeURIComponent(res.url()).includes(".formicand"))
          : undefined;
      publish.resolve();
      loaded.resolve();
      await ready;
      await expect(cards).toHaveCount(2);
      await expect(tool("versions")).toHaveCount(0);
      await expect(cards.first().locator(".prototype-open")).toBeVisible();
      if (scenario === "playing") {
        await expect(layer("reply")).toHaveCSS("left", "395px");
        await expect(layer("answer0")).toHaveAttribute("aria-checked", "true");
      } else if (scenario === "draft") {
        await expect(tool("pending")).toContainText("1");
      } else {
        await expect(draft).toHaveValue("还在写的第二条意见");
      }
      await page.screenshot({ path: testInfo.outputPath(scenario + ".png"), animations: "disabled" });
      if (scenario === "editing" || scenario === "loading") await note("cancel").click();
      if (scenario === "playing") await tool("restart").click();
      await expect(layer("reply")).toHaveCSS("left", "395px");
      if (scenario === "draft") {
        await expect(tool("pending")).toContainText("1");
        await tool("pending").click();
        await expect(drawer.locator(".prototype-menu")).toContainText("还在写的第二条意见");
      } else await expect(tool("pending")).toBeHidden();
    } finally {
      publish.resolve();
      loaded.resolve();
      await dashboard.stop();
      await provider.close();
    }
  });
}

test("comments stay with their task and document, survive a rejected batch, and retry without unrelated uploads", async ({
  page
}, testInfo) => {
  const dashboard = await startConfiguredDashboard();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const taskId = "review-a";
    for (const id of [taskId, "review-b"]) {
      await fixtureRequest(page, "post", dashboard.base + "/api/tasks", {
        data: { taskId: id, goal: "Review prototype " + id }
      });
    }
    const task = { taskId, workspaceRoot: dashboard.workspaceRoot, runId: "prototype-seed" };
    const first = await publishDesign(task, drawBoards());
    const second = await publishDesign(task, drawBoards(overviewBoards(), "独立稿"), "new");
    const link = (ref) => `[${ref.displayName}](<${ref.absolutePath}>)`;
    await seedAssistantMessage(page, dashboard, taskId, link(first) + "\n\n" + link(second));
    // Even a copy of the same artifact in another task gets a separate draft.
    const other = join(dashboard.workspaceRoot, "review-b", "artifacts", first.artifactPath);
    await mkdir(dirname(other), { recursive: true });
    await copyFile(first.absolutePath, other);
    await seedAssistantMessage(
      page,
      dashboard,
      "review-b",
      link({ displayName: "观测首页", absolutePath: other })
    );
    await page.addInitScript(() => {
      localStorage.setItem("formicand.language", "en");
      localStorage.setItem("formicand.appearance", "dark");
    });
    await page.goto(dashboard.base + "/?task=" + taskId);
    const cards = page.locator(".prototype-card");
    const drawer = page.locator("#design-pane");
    const tool = (name) => drawer.locator(`[data-studio="${name}"]`).first();
    await expect(cards).toHaveCount(2);
    await page.route("**/prototype-canvas.css", (route) => route.abort(), { times: 1 });
    await cards.first().click();
    await expect(drawer.locator(".drawer-state")).toContainText("Could not");
    await expect(page.locator('link[href$="prototype-canvas.css"]')).toHaveCount(0);
    await cards.first().click();
    await expect(drawer.locator(".prototype-world [data-layer=home]")).toBeInViewport();
    await tool("comment").click();
    const addComment = async (id, text) => {
      const box = await drawer.locator(`[data-layer="${id}"]`).boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await drawer.getByRole("textbox", { name: "Suggested change" }).fill(text);
      await drawer.getByRole("button", { name: "Save draft" }).click();
    };
    await addComment("heading", "Use a short title");
    await addComment("task", "This refers to the second board");
    await expect(tool("pending")).toContainText("Drafts");
    await tool("boards").click();
    await expect(drawer.locator("[data-board] .prototype-number")).toHaveText(["1", "1"]);
    await page.screenshot({ path: testInfo.outputPath("dark-en.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(drawer.locator(".prototype-menu")).toBeHidden();
    await cards.last().click();
    await expect(drawer.locator(".prototype-head strong")).toHaveText("独立稿");
    await expect(tool("pending")).toBeHidden();
    // Simulate a saved draft from the version that attached discussion IDs.
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find((name) => name.startsWith("formicand.prototype."));
      const notes = JSON.parse(localStorage.getItem(key));
      notes[0].threadId = "c" + "a".repeat(32);
      localStorage.setItem(key, JSON.stringify(notes));
    });
    await page.goto(dashboard.base + "/?task=review-b");
    await cards.first().click();
    await expect(drawer.locator(".prototype-head strong")).toHaveText("观测首页");
    await expect(tool("pending")).toBeHidden();
    await page.goto(dashboard.base + "/?task=" + taskId);
    await cards.first().click();
    await expect(tool("pending")).toContainText("2");
    const composer = page.locator("#composer-input");
    await composer.fill("Pending composer text");
    await page
      .locator("#file-input")
      .setInputFiles({ name: "unsent.txt", mimeType: "text/plain", buffer: Buffer.from("UNSENT") });
    await expect(page.locator("#attachment-strip")).toContainText("unsent.txt");
    const posts = [];
    await page.route("**/api/tasks/review-a/run", async (route) => {
      posts.push(route.request().postDataJSON());
      if (posts.length === 1) return route.fulfill({ status: 503, json: { error: "Disconnected" } });
      await route.fulfill({ json: { status: "queued", queuePosition: 1 } });
    });
    await tool("pending").click();
    const send = drawer.locator('[data-note="send"]');
    await expect(send).toContainText("Send 2 comments");
    await send.click();
    await expect.poll(() => posts.length).toBe(1);
    await expect(send).toBeEnabled();
    await expect(page.locator("#toast .toast-card")).toHaveCount(1);
    await expect(page.locator("#toast")).toContainText("Drafts saved");
    await expect(tool("pending")).toContainText("2");
    await expect(drawer.locator(".prototype-menu li")).toHaveCount(2);
    await send.click();
    await expect(tool("pending")).toBeHidden();
    expect(posts).toHaveLength(2);
    expect(posts[1].prompt).toBe(posts[0].prompt);
    expect(posts[1].attachmentIds).toEqual([]);
    expect(posts[1].prompt).toContain("Use a short title");
    expect(posts[1].prompt).toContain("This refers to the second board");
    expect(posts[1].prompt).not.toContain("threadId");
    expect(posts[1].prompt).not.toContain("Pending composer text");
    expect(posts[1].prompt).not.toContain("UNSENT");
    await expect(composer).toHaveValue("Pending composer text");
    await expect(page.locator("#attachment-strip")).toContainText("unsent.txt");
    expect(errors).toEqual([]);
  } finally {
    if (testInfo.status !== testInfo.expectedStatus)
      await page.screenshot({ path: testInfo.outputPath("failure.png") });
    await dashboard.stop();
  }
});

test("原生控件可单独标注，运行中暂存的批次在重开后只补充一次", async ({ page }) => {
  const dashboard = await startConfiguredDashboard();
  const taskId = "review-controls";
  const endpoint = `${dashboard.base}/api/tasks/${taskId}`;
  const gate = Promise.withResolvers();
  const posts = [];
  try {
    await fixtureRequest(page, "post", dashboard.base + "/api/tasks", { data: { taskId, goal: "设置页" } });
    const control = (type, y, name, props = {}) => ({
      id: type,
      type,
      name,
      x: 24,
      y,
      width: 200,
      height: 36,
      ...props
    });
    const layers = [
      control("switch", 16, "启用通知", { text: "启用通知", toggle: "icon" }),
      control("input", 66, "邮箱", { text: "收件邮箱", enabledBy: "switch", stroke: "#CCCCCC" }),
      control("checkbox", 116, "发送副本", { text: "发送副本" }),
      control("radio", 166, "每周", { text: "每周", group: "period" }),
      control("icon", 216, "已启用", { icon: "check", width: 36, hidden: true })
    ];
    const ref = await publishDesign(
      { taskId, workspaceRoot: dashboard.workspaceRoot, runId: "design-settings" },
      drawBoards(
        [
          { id: "settings", name: "设置", width: 300, height: 290, layers },
          ...Array.from({ length: 10 }, (_, i) => ({
            id: "extra" + i,
            name: "详情 " + i,
            width: 300,
            height: 290,
            layers: [
              {
                id: "detail" + i,
                type: "text",
                text: "详情 " + i,
                x: 12,
                y: 12,
                width: 100,
                height: 24,
                fontSize: 16,
                fill: "#202020"
              }
            ]
          }))
        ],
        "通知"
      )
    );
    await seedAssistantMessage(page, dashboard, taskId, `[通知](<${ref.absolutePath}>)`);
    const original = await (await fixtureRequest(page, "get", endpoint)).json();
    await page.route(endpoint, (route) =>
      route.fulfill({
        json: { ...original, task: { ...original.task, status: "running" }, runtime: { active: true } }
      })
    );
    await page.route(endpoint + "/interject", async (route) => {
      posts.push(route.request().postDataJSON());
      await gate.promise;
      await route.fulfill({ json: { messageId: "accepted-review" } });
    });
    await page.goto(dashboard.base + "/?task=" + taskId);
    const designs = page.locator("#designs-pane-toggle");
    await expect(page.locator(".prototype-card")).toHaveCount(0);
    const drawer = page.locator("#design-pane");
    const tool = (id) => drawer.locator(`[data-studio="${id}"]`).first();
    const layer = (id) => drawer.locator(`.prototype-world [data-layer="${id}"]`);
    await designs.click();
    await tool("expand").click();
    const focus = async (id) => {
      await tool("boards").click();
      await drawer.locator(`[data-board="${id}"]`).click();
      await expect(layer(id)).toBeInViewport();
    };
    await focus("settings");
    const email = layer("input").locator("input");
    await expect(email).toBeDisabled();
    await expect(layer("icon")).toBeHidden();
    await layer("switch").click();
    await expect(layer("icon")).toBeVisible();
    for (let i = 0; i < 4; i++) await page.keyboard.down("Space");
    await expect(layer("switch")).toHaveAttribute("aria-checked", "true");
    await expect(drawer.locator(".prototype-canvas")).toHaveClass(/can-pan/);
    await page.keyboard.up("Space");
    await expect(layer("switch")).toHaveAttribute("aria-checked", "false");
    await layer("switch").press("Space");
    await expect(layer("switch")).toHaveAttribute("aria-checked", "true");
    await email.fill("test@example.invalid");
    await layer("checkbox").press("Space");
    await focus("extra9");
    await expect(layer("settings")).toHaveCount(0);
    await focus("settings");
    await expect(email).toHaveValue("test@example.invalid");
    await expect(email).toBeEnabled();
    await expect(layer("icon")).toBeVisible();
    await expect(layer("checkbox")).toHaveAttribute("aria-checked", "true");
    await tool("comment").click();
    for (const item of layers) {
      const box = await layer(item.id).boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(drawer.locator(".prototype-editor strong")).toHaveText(item.name);
      if (item.id !== "icon") await page.keyboard.press("Escape");
    }
    await drawer.locator(".prototype-editor textarea").fill("把图标和开关放在同一行");
    await drawer.locator('[data-note="save"]').click();
    await tool("play").click();
    await expect(email).toHaveValue("test@example.invalid");
    await tool("restart").click();
    await expect(email).toHaveValue("");
    await expect(email).toBeDisabled();
    await expect(layer("icon")).toBeHidden();
    await expect(layer("checkbox")).toHaveAttribute("aria-checked", "false");
    await tool("pending").click();
    await drawer.locator('[data-note="edit"]').first().click();
    await expect(layer("icon")).toBeVisible();
    await drawer.locator('[data-note="cancel"]').click();
    await expect(layer("icon")).toBeHidden();
    await tool("pending").click();
    const send = drawer.locator('[data-note="send"]');
    await send.click();
    await expect.poll(() => posts.length).toBe(1);
    await designs.click();
    await expect(drawer).toBeHidden();
    await designs.click();
    await tool("expand").click();
    await tool("pending").click();
    await expect(send).toBeDisabled();
    gate.resolve();
    await expect(tool("pending")).toBeHidden();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ delivery: "steer", attachmentIds: [] });
    expect(posts[0].message).not.toContain("test@example.invalid");
    await tool("expand").click();
    await page.locator("#conversation .prototype-review button").click();
    await expect(layer("icon")).toBeVisible();
    await tool("history").click();
    await expect(layer("icon")).toBeHidden();
    const batch = JSON.parse(posts[0].message.split("\n")[1]);
    expect(batch.comments).toMatchObject([
      { layerId: "icon", boardId: "settings", text: "把图标和开关放在同一行" }
    ]);
  } finally {
    gate.resolve();
    await dashboard.stop();
  }
});

test("正文中的 .formicand 链接保留标题，点开指定设计稿", async ({ page }) => {
  const dashboard = await startConfiguredDashboard();
  const taskId = "design-inline";
  try {
    await fixtureRequest(page, "post", dashboard.base + "/api/tasks", {
      data: { taskId, goal: "按评论改好原型" }
    });
    const task = { taskId, workspaceRoot: dashboard.workspaceRoot, runId: "inline" };
    const saved = await publishDesign(task, drawBoards(overviewBoards(), "时长工作台"));
    await publishDesign(task, drawBoards(overviewBoards(), "另一份设计稿"), "new");
    await seedAssistantMessage(
      page,
      dashboard,
      taskId,
      `已按评论改好：[打开更新后的原型](${saved.artifactPath})\n\n[时长工作台](<${saved.absolutePath}>)`
    );
    await page.goto(dashboard.base + "/?task=" + taskId);
    const reply = page.locator("#conversation");
    const link = reply.locator("p .file-chip");
    await expect(link).toHaveText("打开更新后的原型");
    await expect(link.locator(".file-icon")).toBeVisible();
    await expect(link.locator(".file-chip-name")).toHaveCSS("text-decoration-line", "none");
    await expect(reply).not.toContainText(saved.artifactPath);
    await expect(reply.locator(".prototype-card")).toHaveCount(1);
    await link.click();
    await expect(page.locator(".prototype-head strong")).toHaveText("时长工作台");
    await expect(reply.locator(".prototype-card .prototype-open")).toBeVisible();
    await expect(page.locator("#artifact-drawer")).toBeHidden();
  } finally {
    await dashboard.stop();
  }
});

test("文件列表按设计稿筛选，下载使用标题和 .formicand 后缀，打开仍进入画布", async ({ page }) => {
  const dashboard = await startConfiguredDashboard();
  const taskId = "design-file";
  try {
    await fixtureRequest(page, "post", dashboard.base + "/api/tasks", {
      data: { taskId, goal: "设计稿收发" }
    });
    const task = { taskId, workspaceRoot: dashboard.workspaceRoot, runId: "save-design" };
    const saved = await publishDesign(task, drawBoards(overviewBoards(), "知遥 首页"));
    expect(saved.artifactPath).toBe(`prototypes/${saved.doc}.formicand`);
    await page.goto(dashboard.base + "/?task=" + taskId);
    await page.locator("#files-pane-toggle").click();
    const catalog = page.locator(".artifact-catalog");
    await catalog.locator("details summary").click();
    await catalog.locator('[data-category="design"]').click();
    await catalog.locator('[data-enter="prototypes"]').click();
    const row = catalog.locator(`[data-artifact="${saved.artifactPath}"]`);
    await expect(row).toContainText("知遥 首页.formicand");
    await expect(row.locator('use[href="#i-type-formicand-small"]')).toBeVisible();
    const pending = page.waitForEvent("download");
    await catalog.locator('a[download="知遥 首页.formicand"]').click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe("知遥 首页.formicand");
    expect(await readFile(await download.path())).toEqual(await readFile(saved.absolutePath));
    await row.click();
    await expect(page.locator(".prototype-canvas")).toBeVisible();
    await expect(page.locator(".prototype-head strong")).toHaveText("知遥 首页");
  } finally {
    await dashboard.stop();
  }
});

test("大画板绘制期间可以关闭，重开后图层完整且输入框能切换到实时内容", async ({ page }) => {
  const dashboard = await startConfiguredDashboard();
  const taskId = "design-during-open";
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await fixtureRequest(page, "post", dashboard.base + "/api/tasks", {
      data: { taskId, goal: "浏览长列表" }
    });
    await publishDesign(
      { taskId, workspaceRoot: dashboard.workspaceRoot, runId: "long-list" },
      `Title("唱片目录")
       WriteAsset("fx/keep.glsl","uniform sampler2D u_image; uniform vec2 u_resolution; void main(){gl_FragColor=texture2D(u_image,gl_FragCoord.xy/u_resolution);}")
       const b=Insert(page,{name:"目录",width:640,height:14500,layout:"none"})
       const search=Insert(b,{id:"search",type:"frame",width:300,height:44,layout:"none",effect:{type:"shader",url:"fx/keep.glsl"}})
       Insert(search,{type:"input",text:"搜索",width:300,height:44})
       for(let i=0;i<600;i++){
         const row=Insert(b,{type:"frame",width:600,height:24,y:60+i*24,layout:"none"})
         Insert(row,{type:"text",content:"唱片与咖啡 "+i,fontSize:14})
       }`
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(dashboard.base + "/?task=" + taskId);
    const toggle = page.locator("#designs-pane-toggle");
    const pane = page.locator("#design-pane");
    await page.locator("#composer-input").fill("保留草稿");
    // Check that a render opportunity actually occurs inside a single board.
    const closed = page.waitForFunction(() => {
      const panel = document.querySelector("#design-pane");
      if (!panel.querySelector(".prototype-world input")) return false;
      if (panel.querySelectorAll(".prototype-world [data-shape=text]").length === 600) return "finished";
      panel.querySelector('[data-studio="close"]').click();
      return "closed";
    });
    await toggle.click();
    expect(await (await closed).jsonValue()).toBe("closed");
    await expect(pane).toBeHidden();
    await toggle.click();
    const world = pane.locator(".prototype-world");
    const rows = world.locator("[data-shape=text]");
    await expect(rows).toHaveCount(600);
    await expect(rows.last()).toHaveText("唱片与咖啡 599");
    const search = world.locator("[data-layer=search]");
    const image = search.locator(":scope > img[data-shader-output]");
    const input = search.locator("input");
    await expect(image).toHaveCSS("display", "block");
    await expect(input.locator("..")).toHaveCSS("opacity", "0");
    await input.fill("白茶尾韵");
    await expect(image).toHaveCSS("display", "none");
    await expect(input.locator("..")).toHaveCSS("opacity", "1");
    await expect(input).toHaveValue("白茶尾韵");
    await expect(page.locator("#composer-input")).toHaveValue("保留草稿");
    expect(errors).toEqual([]);
  } finally {
    await dashboard.stop();
  }
});

test("右上角直接打开当前会话的设计页，按文件切换并保留各自视口", async ({ page }, testInfo) => {
  const dashboard = await startConfiguredDashboard();
  const taskId = "design-library";
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    for (const id of [taskId, "empty-designs", "other-designs"]) {
      await fixtureRequest(page, "post", dashboard.base + "/api/tasks", {
        data: { taskId: id, goal: "观测首页改版 " + id }
      });
    }
    const task = { taskId, workspaceRoot: dashboard.workspaceRoot, runId: "library-seed" };
    await publishDesign({ ...task, taskId: "other-designs" }, drawBoards(overviewBoards(), "另一会话"));
    await publishDesign(task, drawBoards());
    await publishDesign(task, "Update('heading',{content:'新版工作概览'})");
    await publishDesign(task, drawBoards(overviewBoards(), "独立方案"), "new");
    await seedAssistantMessage(page, dashboard, taskId, "两份原型已经完成。");
    await page.addInitScript(() => localStorage.setItem("formicand.appearance", "light"));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(dashboard.base + "/?task=" + taskId);
    const toggle = page.locator("#designs-pane-toggle");
    const sidebar = page.locator("#conversation-sidebar");
    const select = (id) => sidebar.locator(`.conversation-item[data-task="${id}"]`).click();
    const canvas = page.locator(".prototype-canvas");
    const transform = () => page.locator(".prototype-world").evaluate((el) => el.style.transform);
    const layout = page.locator(".app-layout");
    const title = page.locator(".prototype-head strong");
    const entries = page.locator(".design-list [data-design-path]");
    const show = page.locator('[data-studio="designs"]');
    await expect(toggle).toHaveAccessibleName("设计稿");
    await expect(toggle).toHaveText("");
    const titlebarTarget = await toggle.boundingBox();
    await expect(toggle).toBeEnabled();
    await expect(toggle).toHaveAttribute("title", "打开设计稿");
    await expect(toggle).not.toHaveAttribute("data-unread");
    const bounds = await sidebar.boundingBox();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    // Hover can start the renderer. The file and styles wait for the panel
    // to finish moving, including a resize that interrupts its entrance.
    await expect(page.locator("#conversation")).toContainText("两份原型已经完成。");
    const previews = [];
    page.on("request", (request) => {
      if (/\/(artifact|prototype-canvas\.css)$/.test(new URL(request.url()).pathname))
        previews.push(request.url());
    });
    const prepared = page.waitForResponse("**/shell/space-*.js");
    await toggle.hover();
    expect((await prepared).ok()).toBe(true);
    await expect(page.locator("#design-pane")).toBeHidden();
    expect(previews).toEqual([]);
    const reveal = await pauseDesignMotion(toggle);
    expect(reveal[0]).toContain("100%");
    expect(reveal.at(-1)).not.toContain("100%");
    await expect(layout).toHaveAttribute("data-reader", "design");
    await expect(page.locator("#composer-input")).toBeVisible();
    await pauseDesignMotion(page.locator('[data-studio="expand"]'));
    await expect(layout).toHaveAttribute("data-reader", "full");
    await expect(title).toHaveText("独立方案");
    await expect(canvas).toHaveCount(0);
    expect(previews).toEqual([]);
    await page.locator("#design-pane").evaluate((node) => node.getAnimations().forEach((a) => a.finish()));
    await expect(canvas).toBeVisible();
    expect(previews).toHaveLength(2);
    expect(await toggle.boundingBox()).toEqual(titlebarTarget);
    await expect(title).toHaveText("独立方案");
    await expect(sidebar).toBeVisible();
    expect(await sidebar.boundingBox()).toEqual(bounds);
    await expect(page.locator('#design-pane [data-studio="close"]')).toBeVisible();
    await expect(page.getByRole("button", { name: "缩小画布" })).toBeVisible();
    await expect(entries).toHaveCount(0);
    const before = await canvas.boundingBox();
    await show.click();
    expect(await canvas.boundingBox()).toEqual(before);
    await expect(entries).toHaveCount(2);
    await expect(entries.first()).toHaveAttribute("aria-current", "true");
    await expect(entries.last()).toContainText("4 个画板");
    await expect(entries.locator(".design-cover [data-shape=board]")).toHaveCount(2);
    await entries.last().click();
    await expect(title).toHaveText("观测首页");
    await expect(page.locator('[data-studio="versions"]')).toHaveCount(0);
    await expect(page.locator('.prototype-world [data-layer="heading"]')).toHaveText("新版工作概览");
    const start = await transform();
    await page.locator('[data-studio="plus"]').click();
    await expect.poll(transform).not.toBe(start);
    const zoomed = await transform();
    await canvas.hover({ position: { x: 8, y: 8 } });
    await page.mouse.wheel(45, 28);
    await expect.poll(transform).not.toBe(zoomed);
    const camera = await transform();
    expect(camera).toContain("scale");
    await select("other-designs");
    await expect(title).toHaveText("另一会话");
    await expect(layout).toHaveAttribute("data-reader", "full");
    await select("empty-designs");
    await expect(page.locator(".design-empty")).toBeVisible();
    await expect(layout).toHaveAttribute("data-reader", "full");
    await select(taskId);
    await expect(title).toHaveText("观测首页");
    await expect.poll(transform).toBe(camera);
    await show.click();
    await expect(entries.last()).toHaveAttribute("aria-current", "true");
    await expect(entries.locator(".design-cover [data-shape=board]")).toHaveCount(2);
    await page.screenshot({ path: testInfo.outputPath("designs.png"), animations: "disabled" });
    await page.locator('[data-studio="expand"]').click();
    await expect(show).toBeVisible();
    await expect(page.locator("#conversation-sidebar")).toBeVisible();
    await expect(page.locator("#conversation")).toBeVisible();
    await expect(entries.first()).toBeHidden();
    await select("empty-designs");
    await expect(page.locator(".design-empty")).toBeVisible();
    await expect(layout).toHaveAttribute("data-reader", "design");
    await select(taskId);
    await expect(title).toHaveText("观测首页");
    await expect(layout).toHaveAttribute("data-reader", "design");
    await page.screenshot({ path: testInfo.outputPath("split.png"), animations: "disabled" });
    await expect(toggle).toHaveAttribute("title", "关闭设计稿");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.click();
    await expect(page.locator("#design-pane")).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(layout).toHaveAttribute("data-reader", "design");
    await expect(title).toHaveText("观测首页");
    await page.locator("#files-pane-toggle").click();
    await expect(page.locator(".catalog-search")).toBeVisible();
    await expect(title).toBeVisible();
    await expect(title).toHaveText("观测首页");
    await expect(entries).toHaveCount(0);
    await toggle.click();
    await expect(page.locator("#design-pane")).toBeHidden();
    await expect(page.locator(".catalog-search")).toBeVisible();
    await page.locator("#files-pane-toggle").click();
    await page.setViewportSize({ width: 752, height: 700 });
    await toggle.click();
    await expect(show).toBeVisible();
    await show.click();
    await expect(entries.first()).toBeVisible();
    await expect(entries.locator(".design-cover [data-shape=board]")).toHaveCount(2);
    await expect(page.locator("#composer-input")).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath("narrow.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(entries).toHaveCount(0);
    await expect(show).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#design-pane")).toBeHidden();
    await page.goto(dashboard.base + "/?task=empty-designs");
    await toggle.click();
    await expect(page.locator(".design-empty")).toContainText("当前会话还没有设计稿");
    await expect(page.locator('[data-studio="expand"]')).toBeVisible();
    await expect(entries).toHaveCount(0);
    await toggle.click();
    await expect(page.locator("#design-pane")).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await dashboard.stop();
  }
});
