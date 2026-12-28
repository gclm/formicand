import { test, expect } from "./renderer-test.js";
import { startDashboard } from "../test/dashboard-fixture.mjs";
import { startLocalProvider } from "../test/fixtures/pi-process-fixture.mjs";
import { withoutMainState } from "../test/fixtures/main-state.mjs";
import { completionChunk } from "../test/model-protocol-fixture.mjs";
import { prototypeProvider } from "./prototype-fixture.js";

async function* pauseAfter(source, id, at, resume) {
  yield completionChunk({ role: "assistant" });
  yield completionChunk({
    tool_calls: [
      {
        index: 0,
        id,
        type: "function",
        function: { name: "design_prototype", arguments: source.slice(0, at) }
      }
    ]
  });
  await resume;
  yield completionChunk({ tool_calls: [{ index: 0, function: { arguments: source.slice(at) } }] });
  yield completionChunk({}, "tool_calls") + "data: [DONE]\n\n";
}
async function send(page, text) {
  await page.locator("#composer-input").fill(text);
  await page.locator("#send-button").click();
}
test("逐层生成不显示会话卡，停止改稿恢复旧版且不重画旁边的画板", async ({ page }) => {
  test.setTimeout(60000);
  const first = Promise.withResolvers(),
    second = Promise.withResolvers();
  const provider = await prototypeProvider({
    stream(args, id) {
      const text = JSON.stringify(args);
      const creating = args.action === "create";
      const part = creating ? args.boards[0].layers[0] : args.changes[1];
      const end = text.indexOf(JSON.stringify(part)) + JSON.stringify(part).length;
      return pauseAfter(text, id, end, (creating ? first : second).promise);
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const cards = page.locator("#conversation .prototype-card");
  const world = page.locator(".prototype-world");
  const layer = (id) => world.locator(`[data-layer="${id}"]`);
  const versions = page.locator('[data-studio="versions"]');
  try {
    await page.goto(dashboard.base);
    await send(page, "帮我做一个观测首页的原型。");
    await expect(layer("heading")).toBeVisible({ timeout: 22000 });
    await expect(cards).toHaveCount(0);
    await expect(page.locator("#composer-input")).toBeFocused();
    await expect(world.locator("[data-layer]")).toHaveCount(2);
    await expect(layer("home")).toHaveAttribute("data-designing", "");
    await page.locator('[data-studio="plus"]').click();
    await expect(page.locator("[data-studio-zoom]")).not.toHaveText("100%");
    const heading = await layer("heading").elementHandle();
    first.resolve();
    await expect(versions).toHaveText("V1", { timeout: 15000 });
    await expect(cards).toHaveCount(1);
    await expect(cards.first().locator(".prototype-current")).toBeVisible();
    expect(await heading.evaluate((c) => c.isConnected)).toBe(true);
    await expect(world.locator("[data-designing]")).toHaveCount(0);
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 12000 });
    await expect(
      page.locator(
        '.chat-message[data-answer-kind="final"] .markdown-body:has(.prototype-card) ~ .reply-actions [data-reply-copy]'
      )
    ).toHaveCount(1);
    const other = await layer("replyBoard").elementHandle();
    const camera = await world.evaluate((w) => w.style.transform);
    await send(page, "把待我回复放到电脑状态上面");
    await expect(layer("inbox")).toHaveCSS("top", "125px", { timeout: 18000 });
    await expect(versions).toHaveText("V1");
    expect(await other.evaluate((c) => c.isConnected)).toBe(true);
    await page.locator("#stop-button").click();
    await expect(cards).toHaveCount(1);
    await expect(layer("inbox")).toHaveCSS("top", "364px");
    await expect(versions).toHaveText("V1");
    await expect(world.locator("[data-designing]")).toHaveCount(0);
    expect(await world.evaluate((w) => w.style.transform)).toBe(camera);
    expect(await other.evaluate((c) => c.isConnected)).toBe(true);
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 12000 });
    second.resolve();
    await page.reload();
    await expect(cards.first()).toContainText("V1");
    await expect(cards).toHaveCount(1);
    await cards.first().click();
    await expect(layer("inbox")).toHaveCSS("top", "364px");
  } finally {
    first.resolve();
    second.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

// Record what each layer plays, in order, without depending on when a frame is sampled.
async function recordMotion(page) {
  await page.addInitScript(() => {
    globalThis.drawn = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if (this.closest(".prototype-world"))
        globalThis.drawn.push({
          layer: this.dataset.layer,
          name: this.className,
          keys: Object.keys(frames[0] ?? {}),
          // The previous look of a layer, kept until the cursor paints over it.
          covers: this.dataset.designEffect === "" ? this.parentElement?.dataset.layer : undefined,
          color: this.style.backgroundColor
        });
      return animate.call(this, frames, options);
    };
  });
  return (match) =>
    page.evaluate(
      ({ layer, name }) =>
        globalThis.drawn
          .map((entry, index) => ({ ...entry, index }))
          .filter((entry) => (layer ? entry.layer === layer : entry.name === name)),
      match
    );
}
const traces = ".prototype-cursor, [data-arrival], [data-design-effect]";

test("光标点出小图层、涂出大图层，画完扫光收尾，停止时立刻收起", async ({ page }) => {
  test.setTimeout(60000);
  const middle = Promise.withResolvers(),
    revision = Promise.withResolvers();
  const provider = await prototypeProvider({
    stream(args, id) {
      const text = JSON.stringify(args);
      const creating = args.action === "create";
      const part = JSON.stringify(creating ? args.boards[1].layers[1] : args.changes[1]);
      const end = text.indexOf(part) + part.length;
      return pauseAfter(text, id, end, (creating ? middle : revision).promise);
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const drawn = await recordMotion(page);
  const world = page.locator(".prototype-world");
  const layer = (id) => world.locator(`[data-layer="${id}"]`);
  const cursor = world.locator(".prototype-cursor");
  try {
    await page.goto(dashboard.base);
    await send(page, "帮我做一个观测首页的原型。");
    await expect(cursor).toContainText("Maestro", { timeout: 22000 });
    await expect(layer("folder")).toBeVisible();
    // The first board is done. Waiting inside the second, the cursor stays
    // where it drew last and nothing is left hidden.
    await expect(world.locator(`[data-arrival], [data-design-effect]`)).toHaveCount(0);
    await expect
      .poll(() =>
        cursor.evaluate((node) => {
          const at = node.getBoundingClientRect();
          const board = document.querySelector("[data-designing][data-layer]");
          if (!board) return;
          const box = board.getBoundingClientRect();
          const moving = node.getAnimations().length;
          const inside = at.x >= box.x && at.x <= box.right && at.y >= box.y && at.y <= box.bottom;
          return { board: board.dataset.layer, moving, inside };
        })
      )
      .toEqual({ board: "replyBoard", moving: 0, inside: true });
    middle.resolve();
    await expect(page.locator('[data-studio="versions"]')).toHaveText("V1", { timeout: 15000 });
    await expect(world.locator(traces)).toHaveCount(0, { timeout: 12000 });
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 12000 });
    const sweeps = await drawn({ name: "prototype-sheen" });
    expect(sweeps.length).toBeGreaterThan(0);

    await page.evaluate(() => (globalThis.drawn.length = 0));
    await send(page, "把待我回复放到电脑状态上面");
    await expect(cursor).toHaveCount(1, { timeout: 18000 });
    // The board's border changes in the same frame. The group has no fill of
    // its own and still slides to its new place.
    await expect
      .poll(async () => (await drawn({ layer: "inbox" })).map((entry) => entry.keys.join()))
      .toContain("translate");
    await page.locator("#stop-button").click();
    await expect(page.locator("#conversation .prototype-card")).toHaveText([/V1/]);
    await expect(world.locator(traces)).toHaveCount(0);
    expect(await drawn({ name: "prototype-sheen" })).toEqual([]);
    await expect(layer("inbox")).toHaveCSS("translate", "none");
  } finally {
    middle.resolve();
    revision.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("改稿保留旧样子直到光标画上新的，同一批到达的最后一层先画完再收尾", async ({ page }) => {
  test.setTimeout(60000);
  const box = (id, x, y, width, height, props) => ({ id, type: "rect", x, y, width, height, ...props });
  const boards = [
    {
      id: "home",
      name: "首页",
      width: 390,
      height: 500,
      layers: [
        box("hero", 20, 20, 350, 200, { type: "frame", fill: "#D9683A", radius: 20 }),
        box("badge", 20, 20, 80, 30, { type: "button", parent: "hero", text: "新", fill: "#1F1310" }),
        box("last", 20, 260, 90, 40, { type: "button", text: "播放", fill: "#1F1310" })
      ]
    }
  ];
  const provider = await prototypeProvider({
    async *stream(args, id) {
      const revised = {
        ...args,
        changes: [
          { id: "hero", fill: "#2F6B5E" },
          { id: "last", text: "暂停" }
        ]
      };
      const text = JSON.stringify(args.action === "create" ? { ...args, boards } : revised);
      yield completionChunk({ role: "assistant" });
      const fn = { name: "design_prototype", arguments: "" };
      yield completionChunk({ tool_calls: [{ index: 0, id, type: "function", function: fn }] });
      const parts = text.split(/(?<=[}[])(?=,?\{)/);
      for (const part of parts) {
        yield completionChunk({ tool_calls: [{ index: 0, function: { arguments: part } }] });
        await new Promise((resolve) => setTimeout(resolve, 900));
      }
      yield completionChunk({}, "tool_calls") + "data: [DONE]\n\n";
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const drawn = await recordMotion(page);
  const world = page.locator(".prototype-world");
  const versions = page.locator('[data-studio="versions"]');
  try {
    await page.goto(dashboard.base);
    await send(page, "设计首页");
    await expect(versions).toHaveText("V1", { timeout: 22000 });
    await expect(world.locator(traces)).toHaveCount(0, { timeout: 12000 });
    const [hero] = await drawn({ layer: "hero" });
    const [last] = await drawn({ layer: "last" });
    const [sweep] = await drawn({ name: "prototype-sheen" });
    expect(hero.keys).toContain("clipPath");
    expect(last.keys).toContain("transform");
    expect(sweep.index).toBeGreaterThan(last.index);

    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 12000 });
    const badge = await world.locator('[data-layer="badge"]').elementHandle();
    await send(page, "换个颜色");
    // The card's own children stay in place while its old surface is painted over.
    const hold = async () =>
      (await drawn({ name: "prototype-layer" })).find((entry) => entry.covers === "hero");
    await expect.poll(hold, { timeout: 18000 }).toMatchObject({ color: "rgb(217, 104, 58)" });
    await expect(world.locator('[data-layer="hero"]')).toHaveCSS("background-color", "rgb(47, 107, 94)");
    expect(await badge.evaluate((node) => node.isConnected)).toBe(true);
    await expect(versions).toHaveText("V2", { timeout: 15000 });
    await expect(world.locator(traces)).toHaveCount(0, { timeout: 12000 });
    await expect(world.locator('[data-layer="last"]')).toHaveText("暂停");
  } finally {
    await dashboard.stop();
    await provider.close();
  }
});

test("新版一发布就能操作，点控件时光标和残留的旧样子立刻收起", async ({ page }) => {
  const gate = Promise.withResolvers();
  const provider = await prototypeProvider({
    stream(args, id) {
      const text = JSON.stringify(args);
      if (args.action === "create") return pauseAfter(text, id, text.length, Promise.resolve());
      return pauseAfter(text, id, text.indexOf('{"id":"reply"'), gate.promise);
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const versions = page.locator('[data-studio="versions"]');
  try {
    await page.goto(dashboard.base);
    await send(page, "帮我做一个观测首页的原型。");
    await page.locator("#conversation .prototype-card").first().click({ timeout: 22000 });
    await expect(versions).toHaveText("V1", { timeout: 15000 });
    await expect(page.locator(".prototype-world").locator(traces)).toHaveCount(0, { timeout: 12000 });
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 12000 });
    // Act inside the page: a round trip could miss the stroke.
    const left = page.evaluate(async (selector) => {
      const world = document.querySelector(".prototype-world");
      const version = document.querySelector('[data-studio="versions"]');
      const playing = () =>
        [...world.querySelectorAll("[data-design-effect]")].some((node) => node.getAnimations().length);
      while (!version.textContent.includes("V2") || !playing()) await new Promise(requestAnimationFrame);
      const target = world.querySelector('[role]:not([aria-disabled="true"])');
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve));
      return [...world.querySelectorAll(selector)].map((node) => node.className);
    }, traces);
    await send(page, "把待我回复放到电脑状态上面");
    await expect(page.locator(".prototype-cursor")).toHaveCount(1, { timeout: 18000 });
    gate.resolve();
    expect(await left).toEqual([]);
  } finally {
    gate.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("几块画板同时到达时直接显示，光标只画最新一块，不逐块重演", async ({ page }) => {
  const gate = Promise.withResolvers();
  const provider = await prototypeProvider({
    stream(args, id) {
      const text = JSON.stringify(args);
      const part = JSON.stringify(args.boards.at(-1).layers[1]);
      return pauseAfter(text, id, text.indexOf(part) + part.length, gate.promise);
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  await page.addInitScript(() => {
    globalThis.waited = new Set();
    new MutationObserver((records) => {
      for (const { target } of records)
        if (target.dataset.shape === "board" && target.dataset.arrival)
          globalThis.waited.add(target.dataset.layer);
    }).observe(document, { subtree: true, attributeFilter: ["data-arrival"] });
  });
  const world = page.locator(".prototype-world");
  try {
    await page.goto(dashboard.base);
    await send(page, "帮我做一个观测首页的原型。");
    await expect(world.locator('[data-layer="deviceName"]')).toBeVisible({ timeout: 22000 });
    await expect(world.locator("[data-arrival], [data-design-effect]")).toHaveCount(0);
    await expect(world.locator('[data-shape="board"]')).toHaveCount(4);
    const waited = await page.evaluate(() => [...globalThis.waited]);
    expect(waited).toContain("device");
    expect(waited.length).toBeLessThanOrEqual(2);
  } finally {
    gate.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("减少动态效果时图层直接出现，用描边标出正在设计的画板", async ({ page }) => {
  const middle = Promise.withResolvers();
  const provider = await prototypeProvider({
    stream(args, id) {
      const text = JSON.stringify(args);
      const part = JSON.stringify(args.boards[0].layers[3]);
      return pauseAfter(text, id, text.indexOf(part) + part.length, middle.promise);
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const world = page.locator(".prototype-world");
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(dashboard.base);
    await send(page, "帮我做一个观测首页的原型。");
    await expect(world.locator('[data-layer="folder"]')).toBeVisible({ timeout: 22000 });
    await expect(world.locator(traces)).toHaveCount(0);
    await expect(page.locator("#designs-pane-toggle .prototype-mark")).toHaveCSS("animation-name", "none");
    await expect(world.locator('[data-layer="home"]')).toHaveCSS("box-shadow", /0px 0px 0px 2px/);
  } finally {
    middle.resolve();
    await dashboard.stop();
    await provider.close();
  }
});
test("原型六种图标样式离线按需绘制，改稿时可以切换图库和字重", async ({ page }, testInfo) => {
  const icons = [
    ["Material Symbols Rounded", "home", 100],
    ["Material Symbols Rounded", "home", 700],
    ["Material Symbols Outlined", "home"],
    ["Material Symbols Sharp", "home"],
    ["lucide", "layout-dashboard"],
    ["feather", "box"],
    ["phosphor", "house-duotone"]
  ];
  const wait = Promise.withResolvers();
  const provider = await prototypeProvider({
    stream(args, id) {
      if (args.action === "create") {
        args.boards = [
          {
            id: "home",
            name: "图标",
            width: 480,
            height: 96,
            layers: icons.map(([library, icon, weight], i) => ({
              id: "icon" + i,
              type: "icon",
              library,
              icon,
              weight,
              fill: "#3562C8",
              x: 24 + i * 64,
              y: 28,
              width: 40,
              height: 40
            }))
          }
        ];
      } else {
        args.changes = [
          { id: "icon0", weight: 700 },
          { id: "icon4", library: "phosphor", icon: "heart-fill" }
        ];
      }
      const text = JSON.stringify(args);
      return pauseAfter(
        text,
        id,
        text.length - 2,
        args.action === "create" ? Promise.resolve() : wait.promise
      );
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const assets = [];
  page.on("request", (req) => {
    if (req.url().includes("/prototype-icons/")) assets.push(req.url());
  });
  const world = page.locator(".prototype-world");
  const vector = (i) => world.locator(`[data-layer="icon${i}"] > svg`);
  const drawn = () =>
    world
      .locator("[data-shape=icon] > svg")
      .evaluateAll((nodes) => nodes.filter((el) => el.getBBox().width > 0 && el.getBBox().height > 0).length);
  try {
    await page.goto(dashboard.base);
    expect(assets).toHaveLength(0);
    await send(page, "把常用界面图标并排画出来");
    await expect(page.locator("#conversation .prototype-card").first()).toContainText("V1", {
      timeout: 22000
    });
    if (!(await world.isVisible())) await page.locator("#conversation .prototype-card").first().click();
    await expect.poll(drawn).toBe(icons.length);
    for (const [i, [library, name]] of icons.entries()) {
      await expect(vector(i)).toHaveAttribute("data-library", library);
      await expect(vector(i)).toHaveAttribute("data-icon", name);
      await expect(vector(i)).toHaveCSS("color", "rgb(53, 98, 200)");
    }
    expect(new Set(assets).size).toBe(6);
    expect(assets.every((url) => new URL(url).origin === new URL(dashboard.base).origin)).toBe(true);
    const path = (i) => vector(i).locator("path").getAttribute("d");
    const bold = await path(1);
    expect(await path(0)).not.toBe(bold);
    await page.locator('[data-studio="boards"]').click();
    await page.locator('[data-board="home"]').click();
    await world
      .locator('[data-layer="home"]')
      .screenshot({ path: testInfo.outputPath("icons.png"), animations: "disabled" });
    await expect(page.locator("#stop-button")).toBeHidden();
    await send(page, "第一个加粗，第五个换成实心爱心");
    await expect(vector(4)).toHaveAttribute("data-icon", "heart-fill", { timeout: 17000 });
    await expect.poll(() => path(0)).toBe(bold);
    wait.resolve();
    await expect(page.locator('[data-studio="versions"]')).toHaveText("V2", { timeout: 15000 });
    await expect(vector(4)).toHaveAttribute("data-library", "phosphor");
    await expect.poll(drawn).toBe(icons.length);
  } finally {
    wait.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("画布打开有过渡，分隔线可拖动，图标从草稿沿用到发布", async ({ page }) => {
  const gate = Promise.withResolvers();
  const provider = await prototypeProvider({
    stream(args, id) {
      const sample = { type: "icon", width: 20, height: 20, y: 10 };
      args.boards[0].layers.unshift(
        { ...sample, id: "brand", x: 10, icon: "box" },
        { ...sample, id: "overview", x: 40, icon: "layout-dashboard" },
        { ...sample, id: "custom", x: 70, icon: "not-in-catalog" }
      );
      const text = JSON.stringify(args);
      return pauseAfter(text, id, text.indexOf('{"id":"heading"'), gate.promise);
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const drawer = page.locator("#artifact-drawer");
  const stage = drawer.locator(".prototype-stage");
  const width = async () => Math.round((await drawer.boundingBox()).width);
  const card = page.locator("#conversation .prototype-card");
  const symbols = () =>
    drawer
      .locator(".prototype-world [data-shape=icon] > svg")
      .evaluateAll((nodes) =>
        nodes
          .slice(0, 3)
          .map((node) => (node.getBBox().width ? [node.dataset.library, node.dataset.icon] : null))
      );
  const expected = [
    ["Material Symbols Rounded", "box"],
    ["lucide", "layout-dashboard"],
    ["Material Symbols Rounded", "square"]
  ];
  try {
    await page.setViewportSize({ width: 1280, height: 810 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(dashboard.base);
    // Sample as soon as the lazy stage mounts, before the test driver sees the card.
    await page.evaluate(() => {
      const drawer = document.querySelector("#artifact-drawer");
      const observer = new MutationObserver(() => {
        const stage = drawer.querySelector(".prototype-stage");
        if (!stage) return;
        observer.disconnect();
        window.canvasEntrance = stage
          .getAnimations()
          .some((animation) => animation.effect.getKeyframes().some((frame) => Number(frame.opacity) < 1));
      });
      observer.observe(drawer, { childList: true, subtree: true });
    });
    await send(page, "画一个节点控制台");
    await expect(stage).toBeVisible({ timeout: 22000 });
    await expect(card).toHaveCount(0);
    expect(await page.evaluate(() => window.canvasEntrance)).toBe(true);
    await expect(page.locator("#designs-pane-toggle .prototype-mark")).not.toHaveCSS(
      "animation-name",
      "none"
    );
    await expect(stage).toHaveCSS("transform", "none");
    await expect.poll(symbols).toEqual(expected);
    const chat = page.locator("#work-entry > .chat-body");
    const bounds = await drawer.boundingBox();
    const left = await chat.boundingBox();
    const x = (left.x + left.width + bounds.x) / 2,
      y = bounds.y + bounds.height / 2;
    const initial = await width();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 56, y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(width).toBe(initial + 56);
    gate.resolve();
    await expect(card).toContainText("V1", { timeout: 15000 });
    expect(await symbols()).toEqual(expected);
    expect(await width()).toBe(initial + 56);
    await page.locator("#designs-pane-toggle").click();
    await expect(drawer).toBeHidden();
    await expect(page.locator("#designs-pane-toggle")).toHaveAttribute("title", "打开设计稿");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await card.click();
    await expect(stage).toBeVisible();
    expect(await stage.evaluate((el) => el.getAnimations().length)).toBe(0);
    expect(await width()).toBe(initial + 56);
    await page.mouse.dblclick((await drawer.boundingBox()).x, y);
    await expect.poll(width).toBe(initial);
  } finally {
    gate.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

for (const scenario of ["关闭画布", "首块画板出现前关闭画布", "浏览文件", "在窄窗口打字"]) {
  test(`设计期间${scenario}后不再自动打开，仍可从卡片查看`, async ({ page }) => {
    const gate = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    const provider = await prototypeProvider({
      stream(args, id) {
        waiting.resolve();
        const text = JSON.stringify(args);
        const at =
          scenario === "关闭画布"
            ? text.indexOf('{"id":"date"')
            : text.indexOf(scenario === "首块画板出现前关闭画布" ? '"action"' : '"boards"');
        return pauseAfter(text, id, at, gate.promise);
      }
    });
    const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
    const drawer = page.locator("#artifact-drawer");
    const world = drawer.locator(".prototype-world");
    const card = page.locator("#conversation .prototype-card");
    try {
      if (scenario === "在窄窗口打字") await page.setViewportSize({ width: 860, height: 760 });
      await page.goto(dashboard.base);
      await send(page, "设计首页原型");
      await waiting.promise;
      await expect(page.locator("#composer-input")).toHaveValue("");
      if (scenario === "在窄窗口打字") await page.keyboard.type("再加一页设置");
      else if (scenario === "首块画板出现前关闭画布") {
        const toggle = page.locator("#designs-pane-toggle");
        await toggle.click();
        await expect(drawer.locator(".design-empty")).toBeVisible();
        await toggle.click();
        await expect(drawer).toBeHidden();
      } else if (scenario === "关闭画布") {
        await expect(world.locator('[data-layer="heading"]')).toBeVisible();
        const toggle = page.locator("#designs-pane-toggle");
        await expect(toggle).toHaveAttribute("title", "关闭设计稿 · 正在设计");
        await expect(page.locator(".app-layout")).toHaveAttribute("data-reader", "design");
        await toggle.click();
        await expect(toggle).toHaveAttribute("title", "打开设计稿 · 正在设计");
      } else {
        await page.locator("#files-pane-toggle").click();
        await expect(drawer.locator(".catalog-search")).toBeVisible();
      }
      await expect(world).toHaveCount(0);
      await expect(card).toHaveCount(0);
      gate.resolve();
      await expect(card).toContainText("V1", { timeout: 14000 });
      await expect(world).toHaveCount(0);
      if (scenario === "浏览文件") await expect(drawer.locator(".catalog-search")).toBeVisible();
      if (scenario === "在窄窗口打字") {
        await expect(page.locator("#composer-input")).toBeFocused();
        await expect(page.locator("#composer-input")).toHaveValue("再加一页设置");
      }
      const toggle = page.locator("#designs-pane-toggle");
      await expect(toggle).toHaveAttribute("title", "打开设计稿 · 有新的设计稿");
      await expect(toggle).toHaveAttribute("data-unread", "");
      if (scenario === "浏览文件") {
        await toggle.click();
        await expect(page.locator(".app-layout")).toHaveAttribute("data-reader", "full");
        await expect(page.locator('[data-studio="versions"]')).toHaveText("V1");
        await expect(toggle).not.toHaveAttribute("data-unread");
        await toggle.click();
        await expect(drawer).toBeHidden();
      }
      await card.click();
      await expect(page.locator('[data-studio="versions"]')).toHaveText("V1");
      await expect(page.locator(".app-layout")).toHaveAttribute("data-reader", "design");
      await expect(toggle).toHaveAttribute("title", "关闭设计稿");
      await expect(toggle).not.toHaveAttribute("data-unread");
    } finally {
      gate.resolve();
      await dashboard.stop();
      await provider.close();
    }
  });
}

test("回复逐段写出原型链接时不显示卡片，结束后只显示一张", async ({ page }) => {
  const link = Promise.withResolvers(),
    rest = Promise.withResolvers();
  const provider = await prototypeProvider({
    async *reply(text) {
      const at = text.indexOf("[");
      yield completionChunk({ role: "assistant", content: text.slice(0, at) });
      await link.promise;
      yield completionChunk({ content: text.slice(at) + "\n\n可以开始" });
      await rest.promise;
      yield completionChunk({ content: "试用了。" });
      yield completionChunk({}, "stop") + "data: [DONE]\n\n";
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const cards = page.locator("#conversation .prototype-card");
  const answer = page.locator("[data-streaming-answer]");
  try {
    await page.goto(dashboard.base);
    await send(page, "设计首页原型");
    await expect(answer).toContainText("上方是两台电脑", { timeout: 22000 });
    link.resolve();
    await expect(answer).toContainText("可以开始");
    await expect(cards).toHaveCount(0);
    rest.resolve();
    await expect(page.locator('[data-answer-kind="final"]')).toContainText("可以开始试用了。");
    await expect(cards).toHaveText([/V1/]);
  } finally {
    link.resolve();
    rest.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("新稿不替换正在查看的设计，从带橙点的入口打开新稿后清除提示", async ({ page }) => {
  const gate = Promise.withResolvers();
  const provider = await prototypeProvider({
    newDesign: true,
    stream(args, id) {
      const text = JSON.stringify(args);
      return pauseAfter(
        text,
        id,
        text.indexOf('{"id":"date"'),
        args.title === "第二方案" ? gate.promise : Promise.resolve()
      );
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const toggle = page.locator("#designs-pane-toggle");
  const title = page.locator(".prototype-head strong");
  const cards = page.locator("#conversation .prototype-card");
  try {
    await page.goto(dashboard.base);
    await send(page, "设计首页原型");
    await expect(cards).toHaveCount(1, { timeout: 22000 });
    await expect(title).toHaveText("观测首页");
    await send(page, "另做一个新方案");
    await expect(toggle).toHaveAttribute("data-designing", "", { timeout: 18000 });
    await expect(title).toHaveText("观测首页");
    gate.resolve();
    await expect(cards).toHaveCount(2, { timeout: 18000 });
    await expect(title).toHaveText("观测首页");
    await expect(toggle).toHaveAttribute("data-unread", "");
    await toggle.click();
    await expect(page.locator("#artifact-drawer")).toBeHidden();
    await toggle.click();
    await expect(title).toHaveText("第二方案");
    await expect(page.locator(".app-layout")).toHaveAttribute("data-reader", "full");
    await expect(toggle).not.toHaveAttribute("data-unread");
  } finally {
    gate.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("新建会话关闭画布，回到原会话可继续预览和接收交付", async ({ page }) => {
  const gate = Promise.withResolvers();
  const provider = await prototypeProvider({
    stream(args, id) {
      const text = JSON.stringify(args);
      return pauseAfter(text, id, text.indexOf('{"id":"date"'), gate.promise);
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  try {
    await page.goto(dashboard.base);
    await send(page, "设计首页原型");
    const card = page.locator("#conversation .prototype-card");
    await expect(page.locator('.prototype-world [data-layer="heading"]')).toBeVisible({ timeout: 22000 });
    const task = await page.locator(".conversation-item.active").getAttribute("data-task");
    await expect(card).toHaveCount(0);
    await page.locator("#new-conversation").click();
    await expect(page.locator(".prototype-world")).toHaveCount(0);
    await expect(card).toHaveCount(0);
    await page.locator(`.conversation-item[data-task="${task}"]`).click();
    await expect(card).toHaveCount(0);
    await expect(page.locator(".prototype-world")).toHaveCount(0);
    await page.locator("#designs-pane-toggle").click();
    await expect(page.locator('.prototype-world [data-layer="heading"]')).toBeVisible();
    // What was drawn while away is there at once; the cursor picks up from here.
    await expect(page.locator(".prototype-world [data-arrival]")).toHaveCount(0);
    gate.resolve();
    await expect(card).toContainText("V1", { timeout: 14000 });
    await expect(card).toHaveCount(1);
    await expect(page.locator('[data-studio="versions"]')).toHaveText("V1");
  } finally {
    gate.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("混排、换行、填充和绝对定位在生成与发布间保持原位", async ({ page }) => {
  const gate = Promise.withResolvers();
  const layers = [
    {
      id: "row",
      type: "frame",
      widthMode: "fill",
      heightMode: "hug",
      layout: { direction: "row", gap: 10, align: "center", padding: 8 }
    },
    {
      id: "pay",
      parent: "row",
      type: "button",
      text: "预约 Studio B · ¥360",
      widthMode: "hug",
      heightMode: "hug",
      padding: 10,
      fontSize: 16,
      lineHeight: 22,
      letterSpacing: 0.3,
      shadow: { x: 0, y: 2, blur: 6, color: "#00000033" }
    },
    {
      id: "note",
      parent: "row",
      type: "text",
      text: "西岸园区 Floor 3，每场 2 小时。请于开场前 10 分钟到达。",
      widthMode: "fill",
      heightMode: "hug",
      fontSize: 14,
      lineHeight: 20
    },
    {
      id: "pin",
      type: "rect",
      parent: "row",
      position: "absolute",
      x: 1,
      y: 1,
      width: 3,
      height: 3,
      fill: "#AAA"
    },
    {
      id: "tags",
      type: "frame",
      widthMode: "fill",
      heightMode: "hug",
      layout: { direction: "row", wrap: true, gap: 8, justify: "center" }
    },
    ...["a", "b", "c"].map((id) => ({
      id,
      type: "rect",
      parent: "tags",
      width: 165,
      height: 20,
      fill: "#EEE"
    })),
    { id: "search", type: "input", text: "搜索 Studio", widthMode: "hug", heightMode: "hug", lineHeight: 22 },
    { id: "notify", type: "checkbox", text: "开始前提醒我", widthMode: "hug", heightMode: "hug" },
    { id: "available", type: "switch", widthMode: "hug", heightMode: "hug" }
  ];
  const source = JSON.stringify({
    action: "create",
    title: "预约",
    boards: [
      {
        id: "home",
        name: "预约",
        width: 440,
        height: 310,
        layout: { direction: "column", padding: 20, gap: 12 },
        layers
      }
    ]
  });
  const provider = await prototypeProvider({
    stream: (_, id) => pauseAfter(source, id, source.length - 2, gate.promise)
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const world = page.locator(".prototype-world");
  const measure = async () => {
    // A layer still landing is scaled; compare where it comes to rest.
    await page.waitForFunction(() => {
      const w = document.querySelector(".prototype-world");
      const moving = w.getAnimations({ subtree: true }).some((a) => a.effect.getTiming().iterations === 1);
      return !moving && !w.querySelector("[data-arrival]");
    });
    return world.evaluate((w) => {
      const b = w.querySelector('[data-layer="home"]').getBoundingClientRect(),
        scale = b.width / 440;
      return Object.fromEntries(
        [...w.querySelectorAll("[data-layer]")].map((el) => {
          const r = el.getBoundingClientRect();
          return [
            el.dataset.layer,
            [(r.x - b.x) / scale, (r.y - b.y) / scale, r.width / scale, r.height / scale]
          ];
        })
      );
    });
  };
  try {
    await page.goto(dashboard.base);
    await send(page, "设计预约表单");
    await expect(page.locator(".prototype-canvas")).toBeVisible({ timeout: 22000 });
    await expect(world.locator('[data-layer="c"]')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const label = await world.locator('[data-layer="pay"]').elementHandle();
    const before = await measure();
    expect(before.pay[3]).toBeCloseTo(42, 0);
    expect(before.note[3]).toBeGreaterThan(20);
    expect(before.c[1]).toBeGreaterThan(before.b[1]);
    gate.resolve();
    await expect(page.locator('[data-studio="versions"]')).toHaveText("V1", { timeout: 14000 });
    const after = await measure();
    for (const { id } of layers) {
      for (const [i, n] of before[id].entries())
        expect(Math.abs(after[id][i] - n), id + " axis " + i).toBeLessThanOrEqual(1);
    }
    expect(
      await label.evaluate(
        (el) =>
          el.isConnected && el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1
      )
    ).toBe(true);
  } finally {
    gate.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("未闭合和无效图层不显示，发布失败移除草稿", async ({ page }) => {
  const gate = Promise.withResolvers();
  const layer = { id: "label", type: "text", text: "只显示这一层", x: 8, y: 4, width: 142, height: 32 };
  const text = JSON.stringify({
    action: "create",
    title: "样稿",
    boards: [
      {
        id: "b",
        name: "主页",
        width: 200,
        height: 120,
        layers: [
          layer,
          { ...layer, id: "bad", width: -1 },
          { ...layer, id: "orphan", parent: "missing" },
          { ...layer, id: "partial" }
        ]
      }
    ]
  });
  let called = false;
  const provider = await startLocalProvider({
    model: "browser-fixture",
    handle(body) {
      const has = (name) => body.tools?.some((t) => t.function.name === name);
      if (has("formicand_connection_check"))
        return {
          name: "formicand_connection_check",
          arguments: { status: "connected", color: "none", code: "none" }
        };
      if (!has("design_prototype")) return { name: "enable_tools", arguments: { groups: ["design"] } };
      if (called) return { text: "这次未发布。" };
      called = true;
      return { chunks: pauseAfter(text, "invalid", text.length - 5, gate.promise) };
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(dashboard.base);
    await send(page, "帮我做一个单页原型");
    const card = page.locator(".prototype-card");
    await expect(page.locator(".prototype-canvas")).toBeVisible({ timeout: 22000 });
    await expect(card).toHaveCount(0);
    const layers = page.locator(".prototype-world [data-layer]");
    await expect(layers).toHaveCount(2);
    await expect(layers.last()).toHaveText(layer.text);
    await expect(layers.last()).toHaveCSS("animation-name", "none");
    gate.resolve();
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 15000 });
    await expect(card).toHaveCount(0);
    await expect(page.locator(".prototype-space")).not.toBeVisible();
    await expect(page.locator("[data-message-artifact]")).toHaveCount(0);
  } finally {
    gate.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("评论只改标注的画板，回看旧卡不跟稿，下一句聊天可以改另一画板", async ({ page }) => {
  const release = Promise.withResolvers();
  const requested = Promise.withResolvers(),
    draw = Promise.withResolvers();
  const board = (id, text) => ({
    id,
    name: id,
    width: 320,
    height: 200,
    layers: [{ id: id + "Title", type: "text", x: 35, y: 60, width: 240, height: 48, fontSize: 20, text }]
  });
  let first,
    second,
    step = 0;
  const provider = await startLocalProvider({
    model: "browser-fixture",
    async handle(body, requests) {
      const has = (name) => body.tools?.some((t) => t.function.name === name);
      if (has("formicand_connection_check"))
        return {
          name: "formicand_connection_check",
          arguments: { status: "connected", color: "none", code: "none" }
        };
      if (!has("design_prototype")) return { name: "load_skill", arguments: { name: "prototype-design" } };
      const callId = "edit_" + requests.length;
      const call = (args) => ({ name: "design_prototype", arguments: args, callId });
      const last = () =>
        JSON.parse(withoutMainState(body.messages.findLast((m) => m.role === "tool").content));
      switch (step++) {
        case 0:
          return call({
            action: "create",
            title: "陶器",
            boards: [board("home", "陶器首页"), board("info", "器物介绍")]
          });
        case 1:
          first = last();
          return { text: "初稿完成" };
        case 2: {
          requested.resolve();
          await draw.promise;
          const json = JSON.stringify({
            action: "revise",
            artifactPath: first.artifactPath,
            boards: [board("info", "改错的页面")],
            changes: [
              { id: "infoTitle", text: "越界修改" },
              { id: "homeTitle", text: "青花瓷" }
            ]
          });
          return { chunks: pauseAfter(json, callId, json.length - 1, release.promise) };
        }
        case 3:
          second = last();
          return { text: "批注改稿完成" };
        case 4:
          return call({
            action: "revise",
            artifactPath: second.artifactPath,
            changes: [{ id: "infoTitle", text: "青花器物介绍" }]
          });
        default:
          return { text: "聊天改稿完成" };
      }
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const cards = page.locator("#conversation .prototype-card");
  const version = page.locator(".prototype-version");
  const layer = (id) => page.locator(`.prototype-world [data-layer="${id}Title"]`);
  const final = page.locator('#conversation [data-answer-kind="final"]').last();
  try {
    await page.goto(dashboard.base);
    await send(page, "设计陶器首页和介绍页");
    await expect(final).toContainText("初稿完成", { timeout: 24000 });
    await page.locator('.prototype-dock [data-studio="comment"]').click();
    const box = await layer("home").boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator(".prototype-editor textarea").fill("换成青花瓷");
    await page.locator('[data-note="save"]').click();
    await page.locator('[data-studio="pending"]').click();
    await page.locator('[data-note="send"]').click();
    await requested.promise;
    await expect(page.locator("#conversation .prototype-review")).toBeVisible();
    await cards.first().click();
    draw.resolve();
    await expect(cards).toHaveCount(1);
    await expect(cards.first().locator(".prototype-current")).toBeVisible();
    await expect(page.locator(".prototype-space")).not.toHaveAttribute("data-designing", "");
    const reopen = async () => {
      await page.locator("#designs-pane-toggle").click();
      await page.locator("#designs-pane-toggle").click();
      await page.locator('[data-studio="expand"]').click();
    };
    await reopen();
    await expect(layer("home")).toHaveText("青花瓷");
    await expect(layer("info")).toHaveText("器物介绍");
    const current = cards.locator(".prototype-current:visible");
    await expect(current).toHaveCount(0);
    await cards.first().click();
    await expect(layer("home")).toHaveText("陶器首页");
    await expect(cards.first().locator(".prototype-current")).toBeVisible();
    await expect(current).toHaveCount(1);
    await reopen();
    await expect(layer("home")).toHaveText("青花瓷");
    await expect(current).toHaveCount(0);
    await page.reload();
    await expect(cards).toHaveCount(1);
    await page.locator("#designs-pane-toggle").click();
    await expect(layer("home")).toHaveText("青花瓷");
    await expect(layer("info")).toHaveText("器物介绍");
    await page.locator("#designs-pane-toggle").click();
    await cards.first().click();
    await expect(layer("home")).toHaveText("陶器首页");
    release.resolve();
    await expect(final).toContainText("批注改稿完成");
    await expect(page.locator('[data-studio="latest"]')).toContainText("V2");
    await expect(version).toContainText("V1");
    await expect(layer("home")).toHaveText("陶器首页");
    await cards.nth(1).click();
    await expect(version).toContainText("V2");
    await expect(layer("home")).toHaveText("青花瓷");
    await expect(layer("info")).toHaveText("器物介绍");
    await send(page, "再把介绍页标题也改为青花器物介绍");
    await expect(final).toContainText("聊天改稿完成");
    await expect(version).toContainText("V3");
    await expect(cards.last().locator(".prototype-current")).toBeVisible();
    await expect(current).toHaveCount(1);
    await expect(layer("info")).toHaveText("青花器物介绍");
    await page.reload();
    for (const i of [2, 0, 1]) {
      await cards.nth(i).click();
      await expect(version).toContainText("V" + (i + 1));
      await expect(layer("home")).toHaveText(i === 0 ? "陶器首页" : "青花瓷");
      await expect(layer("info")).toHaveText(i === 2 ? "青花器物介绍" : "器物介绍");
    }
  } finally {
    draw.resolve();
    release.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("风格查询与截图不会生成卡片，自检和会话重载沿用已发布的原型", async ({ page }) => {
  test.setTimeout(70000);
  const release = Promise.withResolvers();
  let stage = 0;
  const renders = [];
  const provider = await startLocalProvider({
    model: "browser-fixture",
    async handle(body, requests) {
      const has = (name) => body.tools?.some((t) => t.function.name === name);
      if (has("formicand_connection_check"))
        return {
          name: "formicand_connection_check",
          arguments: { status: "connected", color: "none", code: "none" }
        };
      if (!has("design_prototype")) return { name: "load_skill", arguments: { name: "prototype-design" } };
      const call = (args) => ({
        name: "design_prototype",
        arguments: args,
        callId: "review_" + requests.length
      });
      if (stage++ === 0) return call({ action: "style", style: "Technical Console 1", topics: ["web-app"] });
      const last = body.messages.findLastIndex((m) => m.role === "tool");
      const result = JSON.parse(withoutMainState(body.messages[last].content));
      if (stage === 2) {
        return call({
          action: "create",
          title: "状态",
          boards: [
            {
              id: "host",
              name: "列表",
              width: 640,
              height: 240,
              layout: { direction: "column", gap: 12, padding: 24 },
              layers: [
                {
                  id: "name",
                  type: "text",
                  text: "节点详情",
                  ...result.typography.heading,
                  widthMode: "hug",
                  heightMode: "hug"
                },
                {
                  id: "address",
                  type: "text",
                  text: "edge-hz-02  10.0.0.16",
                  ...result.typography.data,
                  widthMode: "hug",
                  heightMode: "hug"
                }
              ]
            }
          ]
        });
      }
      renders.push(
        body.messages
          .slice(last)
          .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
          .filter((p) => p.type === "image_url").length
      );
      if (stage === 3)
        return call({
          action: "screenshot",
          artifactPath: result.artifactPath,
          nodeIds: ["address"],
          detail: true
        });
      await release.promise;
      return { text: "已检查节点和地址。" };
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl, supportsImages: true });
  const cards = page.locator("#conversation .prototype-card");
  try {
    await page.addInitScript(() => localStorage.setItem("formicand.appearance", "system"));
    await page.goto(dashboard.base);
    await send(page, "为一个节点设计原型，检查截图");
    await expect(page.locator(".prototype-version")).toContainText("V1", { timeout: 30000 });
    await expect(cards).toHaveCount(0);
    await expect(page.locator('.prototype-world [data-layer="address"]')).toHaveCSS(
      "font-family",
      /Formicand Mono/
    );
    await expect.poll(() => renders.length, { timeout: 25000 }).toBe(2);
    expect(renders).toEqual([2, 1]);
    const active = page.locator('.prototype-dock [aria-pressed="true"]');
    const checkHighlight = async () => {
      await expect(active).toHaveCSS("background-color", "rgb(54, 95, 224)");
      await expect(active).toHaveCSS("color", "rgb(255, 255, 255)");
    };
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      for (const mode of ["play", "comment", "pan", "play"]) {
        await page.locator(`.prototype-dock [data-studio="${mode}"]`).click();
        await expect(active).toHaveAttribute("data-studio", mode);
        await checkHighlight();
        await page.mouse.move(0, 0);
        await checkHighlight();
      }
    }
    await expect(cards).toHaveCount(0);
    release.resolve();
    await expect(page.locator('[data-answer-kind="final"]')).toContainText("已检查节点和地址。");
    await expect(cards).toHaveText([/V1/]);
    await page.reload();
    await expect(cards).toHaveText([/V1/]);
  } finally {
    release.resolve();
    await dashboard.stop();
    await provider.close();
  }
});
