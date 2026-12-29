import { test, expect } from "./renderer-test.js";
import { startDashboard } from "../test/dashboard-fixture.mjs";
import { drawBoards, prototypeProvider, overviewBoards } from "./prototype-fixture.js";

function pauseAtLayer(count, gate, boards = overviewBoards()) {
  const lines = drawBoards(boards);
  return [
    lines.slice(0, count + 2).join("\n"),
    async () => {
      await gate.promise;
      return lines.slice(count + 2).join("\n");
    }
  ];
}
async function send(page, text) {
  await page.locator("#composer-input").fill(text);
  await page.locator("#send-button").click();
}
test("每批保存即显示会话卡，停止后保留最后的修改且不重画旁边的画板", async ({ page }) => {
  test.setTimeout(60000);
  const first = Promise.withResolvers(),
    second = Promise.withResolvers();
  const provider = await prototypeProvider({
    batches: pauseAtLayer(1, first),
    afterRevision: () => second.promise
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
    await expect(cards).toHaveCount(1);
    await expect(page.locator("#composer-input")).toBeFocused();
    await expect(world.locator("[data-layer]")).toHaveCount(2);
    await expect(layer("home")).toHaveAttribute("data-designing", "");
    await page.locator('[data-studio="plus"]').click();
    await expect(page.locator("[data-studio-zoom]")).not.toHaveText("100%");
    const heading = await layer("heading").elementHandle();
    first.resolve();
    await expect(cards.first()).toContainText("4 个画板", { timeout: 15000 });
    await expect(cards).toHaveCount(1);
    await expect(cards.first().locator(".prototype-open")).toBeVisible();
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
    await expect(versions).toHaveCount(0);
    expect(await other.evaluate((c) => c.isConnected)).toBe(true);
    await page.locator("#stop-button").click();
    await expect(cards).toHaveCount(2);
    await expect(layer("inbox")).toHaveCSS("top", "125px");
    await expect(versions).toHaveCount(0);
    await expect(world.locator("[data-designing]")).toHaveCount(0);
    expect(await world.evaluate((w) => w.style.transform)).toBe(camera);
    expect(await other.evaluate((c) => c.isConnected)).toBe(true);
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 12000 });
    second.resolve();
    await page.reload();
    await expect(cards.first()).toContainText("个画板");
    await expect(cards).toHaveCount(2);
    await cards.first().click();
    await expect(layer("inbox")).toHaveCSS("top", "125px");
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
      const world = this.closest(".prototype-world");
      if (world)
        globalThis.drawn.push({
          layer: this.dataset.layer,
          cursors: world.querySelectorAll(".prototype-cursor").length,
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

test("首批保存前停止，画布退出准备状态，会话不产生空的原型卡片", async ({ page }) => {
  const gate = Promise.withResolvers();
  const provider = await prototypeProvider({ beforeFirst: () => gate.promise });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  try {
    await page.goto(dashboard.base);
    await send(page, "准备一个原型");
    await expect(page.locator(".design-preparing")).toBeVisible({ timeout: 22000 });
    await page.locator("#stop-button").click();
    await expect(page.locator("#design-pane")).toContainText("当前会话还没有设计稿");
    await expect(page.locator(".design-preparing, #conversation .prototype-card")).toHaveCount(0);
    await expect(page.locator("#designs-pane-toggle")).not.toHaveAttribute("data-designing");
  } finally {
    gate.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("另一份设计在首批保存前停止，自动打开的画布收起，旧稿仍能手动打开", async ({ page }) => {
  const gate = Promise.withResolvers();
  const provider = await prototypeProvider({ newDesign: true, beforeRevision: () => gate.promise });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const pane = page.locator("#design-pane");
  const cards = page.locator("#conversation .prototype-card");
  try {
    await page.goto(dashboard.base);
    await send(page, "设计一个观测首页");
    await expect(cards).toHaveCount(1, { timeout: 22000 });
    await expect(page.locator("#stop-button")).toBeHidden();
    await pane.locator("[data-studio=close]").click();
    await expect(pane).toBeHidden();
    await send(page, "再做一份不同的设计");
    await expect(pane.locator(".design-preparing")).toBeVisible({ timeout: 18000 });
    await page.locator("#stop-button").click();
    await expect(page.locator("#stop-button")).toBeHidden();
    await expect(pane).toBeHidden();
    await expect(cards).toHaveCount(1);
    await cards.click();
    await expect(pane.locator(".prototype-head strong")).toHaveText("观测首页");
  } finally {
    gate.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("手动打开的空画布在启用工具时立即切换到准备状态", async ({ page }) => {
  const start = Promise.withResolvers(),
    enable = Promise.withResolvers(),
    save = Promise.withResolvers();
  const provider = await prototypeProvider({
    beforeEnable: () => {
      start.resolve();
      return enable.promise;
    },
    beforeFirst: () => save.promise
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const pane = page.locator("#design-pane");
  const toggle = page.locator("#designs-pane-toggle");
  try {
    await page.goto(dashboard.base);
    await send(page, "准备一个原型");
    await start.promise;
    await toggle.click();
    await expect(pane).toContainText("当前会话还没有设计稿");
    await pane.evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)));
    enable.resolve();
    await expect(toggle).toHaveAttribute("data-designing", "");
    await expect(pane.locator(".design-preparing")).toBeVisible({ timeout: 900 });
    await page.locator("#stop-button").click();
    await expect(pane).toContainText("当前会话还没有设计稿");
  } finally {
    enable.resolve();
    save.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

function sixTiles(parent, top) {
  return Array.from(
    { length: 6 },
    (_, i) =>
      `Insert('${parent}',{type:'rectangle',id:'tile${i}',x:${30 + (i % 3) * 200},y:${top + Math.floor(i / 3) * 190},width:175,height:155,fill:'#E1EAF2',radius:14})`
  );
}

test("启用后先展开画布，一批嵌套图层由不同颜色的光标分区绘制", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const gate = Promise.withResolvers(),
    done = Promise.withResolvers();
  const provider = await prototypeProvider({
    beforeFirst: () => gate.promise,
    batches: [
      [
        ...drawBoards().slice(0, 2),
        "Insert('home',{type:'frame',id:'grid',x:16,y:16,width:640,height:412,fill:'#FFFFFF'})",
        ...sixTiles("grid", 30)
      ].join("\n")
    ],
    afterFirst: () => done.promise
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const pane = page.locator("#design-pane");
  const world = pane.locator(".prototype-world");
  try {
    await page.goto(dashboard.base);
    await send(page, "画出六张卡片");
    await expect(pane.locator(".design-preparing")).toBeVisible({ timeout: 22000 });
    await expect(page.locator("#conversation .prototype-card")).toHaveCount(0);
    await expect(page.locator("#composer-input")).toBeFocused();
    await pane.evaluate((el) => {
      const observer = new MutationObserver(() => {
        const pointers = [...el.querySelectorAll(".prototype-world .prototype-cursor")];
        if (pointers.length < 4 || !el.querySelector(".prototype-draft")) return;
        window.pointers = pointers.map((p) => ({ color: getComputedStyle(p).color, to: p.style.translate }));
        observer.disconnect();
      });
      observer.observe(el, { childList: true, subtree: true });
    });
    gate.resolve();
    await expect(world.locator('[data-layer^="tile"]')).toHaveCount(6);
    await expect.poll(() => page.evaluate(() => window.pointers?.length ?? 0)).toBeGreaterThanOrEqual(4);
    const pointers = await page.evaluate(() => window.pointers);
    expect(pointers.length).toBeLessThanOrEqual(6);
    expect(new Set(pointers.map((p) => p.color)).size).toBe(pointers.length);
    expect(new Set(pointers.map((p) => p.to)).size).toBe(pointers.length);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(world.locator(traces)).toHaveCount(0);
    await expect(world.locator('[data-layer="tile5"]')).toHaveCSS("opacity", "1");
    done.resolve();
    await expect(page.locator("#stop-button")).toBeHidden();
  } finally {
    gate.resolve();
    done.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("连续保存替换了光标正飞向的图层，点击与下一张卡片的起点对齐", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const revise = Promise.withResolvers();
  const tiles = Array.from({ length: 16 }, (_, i) => ({
    id: "tile" + i,
    type: "rect",
    x: 22 + (i % 4) * 172,
    y: 20 + Math.floor(i / 4) * 125,
    width: i ? 142 : 152,
    height: 80,
    fill: "#E1EAF2"
  }));
  const provider = await prototypeProvider({
    batches: [
      drawBoards([{ id: "home", name: "卡片", width: 720, height: 550, layers: tiles }]).join("\n"),
      async () => {
        await revise.promise;
        return "Update('tile0',{fill:'#FF9933'})";
      }
    ]
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const pane = page.locator("#design-pane");
  try {
    await page.goto(dashboard.base);
    // Hold one flight until the real second save has replaced its destination.
    await pane.evaluate((el) => {
      const observer = new MutationObserver(() => {
        const hands = el.querySelectorAll(".prototype-cursor");
        if (!window.flight && hands.length >= 4) {
          const hand = hands[0];
          const motion = hand.getAnimations().find((a) => a.effect.getKeyframes()[0].translate);
          if (!motion) return;
          motion.pause();
          window.flight = { motion, color: hand.style.color };
        }
        if (!window.flight) return;
        const sameTip = (node) => node.style.color === window.flight.color;
        const frame = [...el.querySelectorAll(".prototype-draft")].find(sameTip);
        if (!frame) return;
        const tap = [...el.querySelectorAll(".prototype-ripple")].find(sameTip);
        window.stroke = { tap: tap.style.translate, start: frame.style.left + " " + frame.style.top };
        observer.disconnect();
      });
      observer.observe(el, { childList: true, subtree: true });
    });
    await send(page, "画好卡片，再换第一张的颜色");
    await page.waitForFunction(() => !!window.flight, null, { timeout: 22000 });
    revise.resolve();
    await expect(pane.locator('[data-layer="tile0"]')).toHaveCSS("background-color", "rgb(255, 153, 51)");
    await page.evaluate(() => window.flight.motion.play());
    await page.waitForFunction(() => !!window.stroke, null, { timeout: 6000 });
    const stroke = await page.evaluate(() => window.stroke);
    expect(stroke.tap).toBe(stroke.start);
    await expect(pane.locator(traces)).toHaveCount(0);
  } finally {
    revise.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("从旧回复打开并试用原型，下一轮延长画板时多光标原位绘制新内容，保留表单", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const gate = Promise.withResolvers();
  const provider = await prototypeProvider({
    batches: [
      `Title('时长工作台')
      home=Insert(page,{id:'home',type:'frame',name:'工作台',width:640,height:540,layout:'none'})
      Insert(home,{id:'duration',type:'input',text:'时长',x:30,y:50,width:250,height:44})
      Insert(home,{id:'auto',type:'checkbox',text:'自动换算',x:30,y:130,width:250,height:44})
      Insert(home,{id:'footer',type:'text',content:'关于工具',x:30,y:480,width:300,height:36})`
    ],
    revision: `Update('home',{height:1540})
      Update('footer',{y:1480})
      ${sixTiles("home", 1010).join("\n")}
      Insert('home',{id:'history',type:'text',content:'最近转换记录',x:30,y:1410,width:300,height:54})
      Move('history','home',2)`,
    afterRevision: () => gate.promise
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const drawn = await recordMotion(page);
  const cards = page.locator("#conversation .prototype-card");
  const world = page.locator("#design-pane .prototype-world");
  const input = world.locator("input");
  const choice = world.locator('[data-layer="auto"]');
  const added = world.locator('[data-layer="history"]');
  try {
    await page.goto(dashboard.base);
    await send(page, "做一个时长转换工作台");
    await expect(input).toBeVisible({ timeout: 22000 });
    await expect(page.locator("#stop-button")).toBeHidden();
    await page.locator("[data-studio=close]").click();
    await expect(world).toHaveCount(0);
    await cards.first().click();
    await input.fill("1h30m");
    await choice.click();
    await expect(choice).toHaveAttribute("aria-checked", "true");
    const original = await input.elementHandle();
    await send(page, "在原画板底部追加最近转换记录");
    await expect(cards).toHaveCount(2, { timeout: 18000 });
    await expect(added).toHaveText("最近转换记录");
    await expect(world.locator('[data-layer="history"] + [data-layer="footer"]')).toHaveText("关于工具");
    await expect.poll(async () => (await drawn({ layer: "history" })).length).toBeGreaterThan(0);
    const [stroke] = await drawn({ layer: "history" });
    expect(stroke.cursors).toBeGreaterThanOrEqual(4);
    expect(stroke.cursors).toBeLessThanOrEqual(6);
    await expect(added).toBeInViewport({ ratio: 0.95 });
    expect(await original.evaluate((node) => node.isConnected)).toBe(true);
    await expect(input).toHaveValue("1h30m");
    await expect(choice).toHaveAttribute("aria-checked", "true");
    gate.resolve();
    await expect(page.locator("#stop-button")).toBeHidden();
    await expect(world.locator(traces)).toHaveCount(0);
    await expect(cards.locator(".prototype-open")).toHaveText(["打开原型", "打开原型"]);
    await expect(cards.locator(".prototype-open .ui-icon:visible")).toHaveCount(2);
    await expect(cards.getByText("预览中")).toHaveCount(0);
    for (const card of [cards.first(), cards.last()]) {
      await card.click();
      await expect(added).toBeInViewport();
      await expect(input).toHaveValue("1h30m");
    }
  } finally {
    gate.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("平移工具下画布全览跟随远处新增的画板，两轮回复都指向最新内容", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // The ninth board starts outside the previous viewport and its render margin.
  const boards = Array.from({ length: 8 }, (_, index) => ({
    id: "sheet" + index,
    name: "概览 " + (index + 1),
    x: index * 740,
    y: 0,
    width: 640,
    height: 540,
    layers: []
  }));
  const provider = await prototypeProvider({
    batches: [drawBoards(boards).join("\n")],
    revision: `details=Insert(page,{id:'details',type:'frame',name:'明细',x:12000,y:0,width:640,height:540})
      Insert(details,{id:'summary',type:'text',content:'本月明细'})
      Move(details,page,0)`
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const drawn = await recordMotion(page);
  const cards = page.locator("#conversation .prototype-card");
  const world = page.locator("#design-pane .prototype-world");
  const details = world.locator('[data-layer="details"]');
  try {
    await page.goto(dashboard.base);
    await send(page, "设计八块概览画板");
    await expect(world.locator('[data-layer="sheet7"]')).toBeVisible({ timeout: 22000 });
    await expect(page.locator("#stop-button")).toBeHidden();
    await page.locator("[data-studio=pan]").click();
    await send(page, "在旁边增加明细画板");
    await expect(cards).toHaveCount(2, { timeout: 18000 });
    await expect(cards.locator("small")).toHaveText(["交互原型 · 9 个画板", "交互原型 · 9 个画板"]);
    await expect(details).toBeInViewport({ ratio: 0.95 });
    await expect(world.locator(".prototype-caption").first()).toHaveText("01明细");
    await expect(world.locator(".prototype-caption").nth(1)).toHaveText("02概览 1");
    await expect.poll(async () => (await drawn({ layer: "details" })).length).toBe(1);
    await expect(page.locator("#stop-button")).toBeHidden();
    await page.locator("[data-studio=close]").click();
    await expect(world).toHaveCount(0);
    await cards.first().click();
    await expect(details).toContainText("本月明细");
    await expect(details).toBeInViewport({ ratio: 0.95 });
    await expect(world.locator(traces)).toHaveCount(0);
    expect(await drawn({ layer: "details" })).toHaveLength(1);
  } finally {
    await dashboard.stop();
    await provider.close();
  }
});

test("整批保存的画板和图层都有绘制过程，正常收尾后打开成品不重播", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const styles = Promise.withResolvers();
  // The final answer can arrive before the lazy canvas module has mounted.
  await page.context().route(
    "**/prototype-canvas.css",
    async (route) => {
      await styles.promise;
      await route.fallback();
    },
    { times: 1 }
  );
  const provider = await prototypeProvider();
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const drawn = await recordMotion(page);
  const world = page.locator(".prototype-world");
  try {
    await page.goto(dashboard.base);
    await send(page, "一次画出观测首页和三个关联画板。");
    await expect(page.locator('link[href$="prototype-canvas.css"]')).toBeAttached({ timeout: 22000 });
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 12000 });
    styles.resolve();
    await expect(world.locator("[data-shape=board]")).toHaveCount(4, { timeout: 22000 });
    await expect.poll(async () => (await drawn({ name: "prototype-sheen" })).length).toBe(1);
    for (const [board, layer] of [
      ["home", "heading"],
      ["replyBoard", "task"],
      ["done", "status"],
      ["device", "deviceName"]
    ]) {
      const [start] = await drawn({ layer: board });
      expect(start.keys).toContain("clipPath");
      const [stroke] = await drawn({ layer });
      expect(stroke.index).toBeGreaterThan(start.index);
    }
    await expect(world.locator(traces)).toHaveCount(0);
    await page.locator("[data-studio=close]").click();
    await expect(world).toHaveCount(0);
    await page.locator("#designs-pane-toggle").click();
    await expect(world.locator("[data-shape=board]")).toHaveCount(4);
    await expect(world.locator(traces)).toHaveCount(0);
    expect(await drawn({ layer: "home" })).toHaveLength(1);
  } finally {
    styles.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("光标只标记已通过的批次，改稿可回放，停止时立刻收起", async ({ page }) => {
  test.setTimeout(60000);
  const gate = Promise.withResolvers(),
    ready = Promise.withResolvers(),
    edit = Promise.withResolvers();
  const provider = await prototypeProvider({
    batches: [
      drawBoards().slice(0, 3).join("\n"),
      async () => {
        await gate.promise;
        return `Insert('home',{type:'rectangle',id:'panel',x:20,y:130,width:450,height:266,fill:'#D9E4FD'}); Insert('home',{type:'text',id:'label',x:42,y:160,content:'新增的区域'})`;
      }
    ],
    afterFirst: () => ready.promise,
    revision: "Update('panel',{fill:'#304166'}); Update('label',{content:'改稿'}); Update('heading',{x:56})",
    afterRevision: () => edit.promise
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const drawn = await recordMotion(page);
  const world = page.locator(".prototype-world");
  const cursor = world.locator(".prototype-cursor");
  try {
    await page.goto(dashboard.base);
    await send(page, "绘制首页并添加新区域");
    await expect(cursor.first().locator("svg")).toBeVisible({ timeout: 22000 });
    gate.resolve();
    await expect(world.locator('[data-layer="label"]')).toHaveText("新增的区域");
    await expect.poll(async () => (await drawn({ layer: "label" })).length).toBeGreaterThan(0);
    ready.resolve();
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 12000 });
    await expect(world.locator(traces)).toHaveCount(0);
    await send(page, "改一下刚才的区域");
    await expect(world.locator('[data-layer="label"]')).toHaveText("改稿", { timeout: 17000 });
    expect((await drawn({ layer: "heading" })).some((step) => step.keys.includes("translate"))).toBe(true);
    await page.locator("#stop-button").click();
    await expect(world.locator('[data-layer="label"]')).toHaveText("改稿");
    await expect(world.locator(traces)).toHaveCount(0);
  } finally {
    gate.resolve();
    ready.resolve();
    edit.resolve();
    await dashboard.stop();
    await provider.close();
  }
});
test("减少动态效果时图层直接出现，用描边标出正在设计的画板", async ({ page }) => {
  const middle = Promise.withResolvers();
  const provider = await prototypeProvider({ batches: pauseAtLayer(4, middle) });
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
    batches: [
      `home=Insert(page,{id:'home',type:'frame',name:'图标',width:480,height:96,layout:'none'});
 for(const [i,[library,icon,weight]] of ${JSON.stringify(icons)}.entries())Insert(home,{type:'icon',id:'icon'+i,library,icon,weight,fill:'#3562C8',x:24+i*64,y:28,width:40,height:40})`
    ],
    revision: "Update('icon0',{weight:700}); Update('icon4',{library:'phosphor',icon:'heart-fill'})",
    afterRevision: () => wait.promise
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
    await expect(page.locator("#conversation .prototype-card").first()).toContainText("个画板", {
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
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 15000 });
    await expect(vector(4)).toHaveAttribute("data-library", "phosphor");
    await expect.poll(drawn).toBe(icons.length);
  } finally {
    wait.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("画布打开有过渡，分隔线可拖动，图标在保存前后保持一致", async ({ page }) => {
  const gate = Promise.withResolvers();
  const boards = overviewBoards();
  const sample = { type: "icon", width: 20, height: 20, y: 10 };
  boards[0].layers.unshift(
    { ...sample, id: "brand", x: 10, icon: "box", library: "Material Symbols Rounded" },
    { ...sample, id: "overview", x: 40, icon: "layout-dashboard" },
    { ...sample, id: "custom", x: 70, icon: "not-in-catalog" }
  );
  const provider = await prototypeProvider({ batches: pauseAtLayer(3, gate, boards) });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const drawer = page.locator("#design-pane");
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
    ["lucide", "square"]
  ];
  try {
    await page.setViewportSize({ width: 1280, height: 810 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(dashboard.base);
    // Sample as soon as the lazy stage mounts, before the test driver sees the card.
    await page.evaluate(() => {
      const drawer = document.querySelector("#design-pane");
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
    await expect(card).toHaveCount(1);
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
    await expect(card).toContainText("4 个画板", { timeout: 15000 });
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
    const provider = await prototypeProvider(
      scenario === "关闭画布"
        ? { batches: pauseAtLayer(1, gate) }
        : {
            [scenario === "首块画板出现前关闭画布" ? "beforeFirst" : "beforeEnable"]: () => {
              waiting.resolve();
              return gate.promise;
            }
          }
    );
    const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
    const drawer = page.locator("#design-pane");
    const world = drawer.locator(".prototype-world");
    const card = page.locator("#conversation .prototype-card");
    try {
      if (scenario === "在窄窗口打字") await page.setViewportSize({ width: 860, height: 760 });
      await page.goto(dashboard.base);
      await send(page, "设计首页原型");
      if (scenario === "关闭画布")
        await expect(drawer.locator(".prototype-canvas")).toBeVisible({ timeout: 22000 });
      else await waiting.promise;
      if (scenario === "在窄窗口打字") await page.keyboard.type("再加一页设置");
      else if (scenario === "首块画板出现前关闭画布") {
        const toggle = page.locator("#designs-pane-toggle");
        await expect(drawer.locator(".design-preparing")).toBeVisible();
        await expect(toggle).toHaveAttribute("title", "关闭设计稿 · 正在设计");
        await expect(drawer).not.toContainText("当前会话还没有设计稿");
        await expect(page.locator("#composer-input")).toBeFocused();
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
        await expect(page.locator("#artifact-drawer .catalog-search")).toBeVisible();
      }
      await expect(world).toHaveCount(0);
      await expect(card).toHaveCount(scenario === "关闭画布" ? 1 : 0);
      gate.resolve();
      await expect(card).toContainText("个画板", { timeout: 14000 });
      await expect(world).toHaveCount(0);
      if (scenario === "浏览文件")
        await expect(page.locator("#artifact-drawer .catalog-search")).toBeVisible();
      if (scenario === "在窄窗口打字") {
        await expect(page.locator("#composer-input")).toBeFocused();
        await expect(page.locator("#composer-input")).toHaveValue("再加一页设置");
      }
      const toggle = page.locator("#designs-pane-toggle");
      await expect(toggle).toHaveAttribute("title", "打开设计稿 · 有新的设计稿");
      await expect(toggle).toHaveAttribute("data-unread", "");
      if (scenario === "浏览文件") {
        await toggle.click();
        await expect(page.locator(".app-layout")).toHaveAttribute("data-reader", "design");
        await expect(page.locator(".prototype-canvas")).toBeVisible();
        await expect(toggle).not.toHaveAttribute("data-unread");
        await toggle.click();
        await expect(drawer).toBeHidden();
      }
      await card.click();
      await expect(page.locator(".prototype-canvas")).toBeVisible();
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

test("新稿不替换正在查看的设计，从带橙点的入口打开新稿后清除提示", async ({ page }) => {
  const gate = Promise.withResolvers();
  const provider = await prototypeProvider({
    newDesign: true,
    revision: drawBoards(overviewBoards(), "第二方案").join("\n"),
    afterRevision: () => gate.promise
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
    // The first card arrives on save, before the provider finishes its turn.
    // Wait for the reply or the next prompt can interject in that same turn.
    await expect(page.locator("#stop-button")).toBeHidden();
    await send(page, "另做一个新方案");
    await expect(toggle).toHaveAttribute("data-designing", "", { timeout: 18000 });
    await expect(title).toHaveText("观测首页");
    gate.resolve();
    await expect(cards).toHaveCount(2, { timeout: 18000 });
    await expect(title).toHaveText("观测首页");
    await expect(toggle).toHaveAttribute("data-unread", "");
    await toggle.click();
    await expect(page.locator("#design-pane")).toBeHidden();
    await toggle.click();
    await expect(title).toHaveText("第二方案");
    await expect(page.locator(".app-layout")).toHaveAttribute("data-reader", "design");
    await expect(toggle).not.toHaveAttribute("data-unread");
  } finally {
    gate.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("新建会话关闭画布，回到原会话可继续预览和接收后续绘制", async ({ page }) => {
  const gate = Promise.withResolvers();
  const provider = await prototypeProvider({ batches: pauseAtLayer(1, gate) });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  try {
    await page.goto(dashboard.base);
    await send(page, "设计首页原型");
    const card = page.locator("#conversation .prototype-card");
    await expect(page.locator('.prototype-world [data-layer="heading"]')).toBeVisible({ timeout: 22000 });
    await expect(card).toHaveCount(1);
    const task = await page.locator(".conversation-item.active").getAttribute("data-task");
    await page.locator("#new-conversation").click();
    await expect(page.locator(".prototype-world")).toHaveCount(0);
    await expect(card).toHaveCount(0);
    await page.locator(`.conversation-item[data-task="${task}"]`).click();
    await expect(card).toHaveCount(1);
    await expect(page.locator(".prototype-world")).toHaveCount(0);
    await page.locator("#designs-pane-toggle").click();
    await expect(page.locator('.prototype-world [data-layer="heading"]')).toBeVisible();
    // What was drawn while away is there at once; the cursor picks up from here.
    await expect(page.locator(".prototype-world [data-arrival]")).toHaveCount(0);
    gate.resolve();
    await expect(card).toContainText("4 个画板", { timeout: 14000 });
    await expect(card).toHaveCount(1);
    await expect(page.locator(".prototype-canvas")).toBeVisible();
  } finally {
    gate.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("混排、换行、填充和绝对定位在生成与结束间保持原位", async ({ page }) => {
  const gate = Promise.withResolvers();

  const layers = ["row", "pay", "note", "pin", "tags", "a", "b", "c", "search", "notify", "available"];
  const provider = await prototypeProvider({
    batches: [
      `Title("预约")
 home=Insert(page,{type:"frame",id:"home",name:"预约",width:440,height:310,layout:"vertical",padding:20,gap:12})
 row=Insert(home,{type:'frame',id:'row',width:'fill_container',gap:10,alignItems:"center",padding:8})
 Insert(row,{id:"pay",type:"button",text:"预约 Studio B · ¥360",padding:10,fontSize:16,lineHeightPx:22,letterSpacing:0.3,shadow:{x:0,y:2,blur:6,color:"#00000033"}})
 Insert(row,{id:"note",type:"text",content:"西岸园区 Floor 3，每场 2 小时。请于开场前 10 分钟到达。",width:"fill_container",fontSize:14,lineHeightPx:20})
 Insert(row,{id:'pin',type:'rectangle',position:'absolute',x:1,y:1,width:3,height:3,fill:'#AAA'})
 tags=Insert(home,{id:'tags',type:'frame',width:'fill_container',wrap:true,gap:8,justifyContent:'center'})
 for(const id of ['a','b','c'])Insert(tags,{id,type:'rectangle',width:165,height:20,fill:'#EEE'})
 Insert(home,{id:'search',type:'input',text:'搜索 Studio',lineHeightPx:22})
 Insert(home,{id:'notify',type:'checkbox',text:'开始前提醒我'})
 Insert(home,{id:'available',type:'switch'})`
    ],
    afterFirst: () => gate.promise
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
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 14000 });
    const after = await measure();
    for (const id of layers) {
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
