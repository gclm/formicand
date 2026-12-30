import { test, expect } from "./renderer-test.js";
import { startDashboard } from "../test/dashboard-fixture.mjs";
import { startLocalProvider } from "../test/fixtures/pi-process-fixture.mjs";

async function send(page, text) {
  await page.locator("#composer-input").fill(text);
  await page.locator("#send-button").click();
}

test("分批执行只展示成功的画布，失败批次回滚，同轮只显示一个随时可重开的入口", async ({ page }) => {
  test.setTimeout(80000);
  const first = Promise.withResolvers(),
    failed = Promise.withResolvers(),
    ready = Promise.withResolvers();
  let step = 0;
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const provider = await startLocalProvider({
    model: "browser-fixture",
    async handle(body, requests) {
      const has = (name) => body.tools?.some((t) => t.function.name === name);
      if (has("formicand_connection_check"))
        return {
          name: "formicand_connection_check",
          arguments: { status: "connected", color: "none", code: "none" }
        };
      if (!has("design_execute")) return { name: "enable_tools", arguments: { groups: ["design"] } };
      const run = (input) => ({
        name: "design_execute",
        arguments: { input, description: "制作作品集" },
        callId: "draft_" + requests.length
      });
      switch (step++) {
        case 0:
          return run(`Title('知遥'); home=Insert(page,{id:'home',type:'frame',name:'首页',layout:'vertical',width:540,height:450,gap:14,padding:32});
        hero=Insert(home,{id:'hero',type:'text',content:'精选作品',fontSize:32});
        Insert(home,{type:'rect',id:'stamp',name:'旋转图章',position:'absolute',x:305,y:120,width:100,height:40,rotation:90,fill:'#A54C32'});
        contact=Insert(home,{id:'contact',type:'button',text:'联系我',icon:'mail',activeIcon:'x',activeFill:'#245599',activeColor:'#FFFFCC',toggle:'@pop'})`);
        case 1:
          await first.promise;
          return run("Update(hero,{content:'错误的内容'}); Update('missing',{width:200})");
        case 2:
          await failed.promise;
          return run(`pop=Insert(home,{id:'pop',type:'frame',name:'联系弹层',hidden:true,padding:12,fill:'#AA492B',anchorTo:contact})
        Insert(pop,{id:'email',type:'text',content:'hello@example.org',fill:'#fff'})
        for(const name of ['Atlas','Forma','Tide']){const b=Insert(page,{type:'frame',name,width:540,height:450,padding:32});Insert(b,{type:'text',content:name})}`);
        case 3:
          await ready.promise;
          return { text: "四个画板已经完成。" };
        case 4:
          // A large Print is archived for the model. The live and reloaded
          // conversation still need the exact receipt to open the updated file.
          return run("Update(hero,{content:'最近的作品'});Print('x'.repeat(21000))");
        default:
          return { text: "已更新首页标题。" };
      }
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const cards = page.locator("#conversation .prototype-card");
  const layer = (id) => page.locator('.prototype-world [data-layer="' + id + '"]');
  const versions = page.locator('[data-studio="versions"]');
  try {
    await page.goto(dashboard.base);
    await send(page, "画一份知遥作品集。");
    await expect(layer("hero")).toHaveText("精选作品", { timeout: 22000 });
    await expect(cards).toHaveCount(1);
    const original = await layer("hero").elementHandle();
    first.resolve();
    await expect.poll(() => step).toBeGreaterThan(2);
    await expect(layer("hero")).toHaveText("精选作品");
    await expect(cards).toHaveCount(1);
    failed.resolve();
    await expect(page.locator('.prototype-world [data-shape="board"]')).toHaveCount(4, { timeout: 16000 });
    await expect(cards).toHaveCount(1);
    expect(await original.evaluate((el) => el.isConnected)).toBe(true);
    await expect(layer("contact").locator("svg[data-icon=mail]")).toBeVisible();
    ready.resolve();
    await expect(cards.first()).toContainText("个画板", { timeout: 18000 });
    await expect(versions).toHaveCount(0);
    await expect(cards).toHaveCount(1);
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 12000 });
    await expect(layer("email")).toBeHidden();
    await layer("contact").click();
    await expect(layer("email")).toBeVisible();
    await expect(layer("contact")).toHaveCSS("background-color", "rgb(36, 85, 153)");
    await expect(layer("contact")).toHaveCSS("color", "rgb(255, 255, 204)");
    await expect(layer("contact").locator("svg[data-icon=mail]")).toBeHidden();
    await expect(layer("contact").locator("svg[data-icon=x]")).toBeVisible();
    await page.locator('[data-studio="restart"]').click();
    await expect(layer("email")).toBeHidden();
    await expect(layer("contact").locator("svg[data-icon=mail]")).toBeVisible();
    await expect(layer("contact").locator("svg[data-icon=x]")).toBeHidden();
    await send(page, "把首页标题改为最近的作品。");
    await expect(cards).toHaveCount(2, { timeout: 22000 });
    expect(await cards.last().getAttribute("data-message-artifact")).toBe(
      await cards.first().getAttribute("data-message-artifact")
    );
    await expect(cards).toHaveCount(2);
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 12000 });
    await page.reload();
    await expect(cards).toHaveCount(2);
    await cards.first().click();
    await expect(layer("hero")).toHaveText("最近的作品");
    await cards.last().click();
    await expect(layer("hero")).toHaveText("最近的作品");
    const stamp = layer("stamp");
    await expect(stamp).toBeVisible();
    await page.locator('[data-studio="comment"]').click();
    const box = await stamp.boundingBox();
    expect(box.height / box.width).toBeCloseTo(2.5, 1);
    // The upper end of the rotated stamp falls outside its old layout box.
    const x = box.x + box.width / 2,
      y = box.y + box.height * 0.14;
    await page.mouse.move(x, y);
    const halo = page.locator(".prototype-hover");
    await expect(halo).toBeVisible();
    await expect.poll(async () => Math.abs((await halo.boundingBox()).height - box.height)).toBeLessThan(3);
    await page.mouse.click(x, y);
    await expect(page.locator(".prototype-editor strong")).toHaveText("旋转图章");
    await page.locator('[data-note="cancel"]').click();
    expect(errors).toEqual([]);
  } finally {
    first.resolve();
    failed.resolve();
    ready.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("分批设计中途刷新能看到最新画板，停止后可打开并续画同一文件", async ({ page }) => {
  test.setTimeout(80000);
  const waiting = Promise.withResolvers(),
    resume = Promise.withResolvers();
  let stage = 0,
    context;
  const provider = await startLocalProvider({
    model: "browser-fixture",
    async handle(body, requests) {
      const has = (name) => body.tools?.some((t) => t.function.name === name);
      const call = (name, args) => ({ name, arguments: args, callId: "checkpoint_" + requests.length });
      if (has("formicand_connection_check"))
        return call("formicand_connection_check", { status: "connected", color: "none", code: "none" });
      if (!has("design_execute")) return call("enable_tools", { groups: ["design"] });
      const run = (input) => call("design_execute", { input });
      switch (stage++) {
        case 0:
          return run(`home=Insert(page,{id:'home',name:'Home',type:'frame',width:500,height:240});
      heading=Insert(home,{type:'text',id:'status',content:'保存第一批'});
      other=Insert(page,{id:'other',name:'Detail',type:'frame',width:500,height:240});
      Insert(other,{type:'text',id:'sibling',content:'另一个画板'})`);
        case 1:
          return run("Update(heading,{content:'保存第二批'})");
        case 2:
          waiting.resolve();
          await resume.promise;
          return { text: "暂停。" };
        case 3:
          return call("design_context", {});
        case 4: {
          const last = body.messages.findLast((m) => m.role === "tool");
          context = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
          return run("Update(heading,{content:'从文件继续'})");
        }
        default:
          return { text: "已交付。" };
      }
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const cards = page.locator("#conversation .prototype-card");
  const layer = (id) => page.locator('.prototype-world [data-layer="' + id + '"]');
  try {
    await page.goto(dashboard.base);
    await send(page, "做两张画板，分批设计。");
    await expect(layer("status")).toHaveText("保存第二批", { timeout: 24000 });
    await waiting.promise;
    await page.reload();
    await expect(page.locator(".prototype-canvas")).toBeVisible({ timeout: 12000 });
    await expect(cards).toHaveCount(1);
    await expect(layer("status")).toHaveText("保存第二批", { timeout: 6000 });
    await expect(layer("sibling")).toHaveText("另一个画板");
    await page.locator("#stop-button").click();
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 16000 });
    resume.resolve();
    await expect(cards).toHaveCount(1);
    await send(page, "继续这份设计。");
    await expect(cards).toHaveCount(2, { timeout: 24000 });
    expect(context).toMatch(/"saved":true/);
    expect(await cards.last().getAttribute("data-message-artifact")).toBe(
      await cards.first().getAttribute("data-message-artifact")
    );
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 12000 });
    await cards.last().click();
    await expect(layer("status")).toHaveText("从文件继续");
    await expect(layer("sibling")).toHaveText("另一个画板");
  } finally {
    resume.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("较大的图片填充随批次、运行中刷新和重新打开保持一致", async ({ page }) => {
  test.setTimeout(80000);
  const { readdir, mkdir, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { PNG } = await import("pngjs");
  const resume = Promise.withResolvers();
  let stage = 0;
  const provider = await startLocalProvider({
    model: "browser-fixture",
    async handle(body, requests) {
      const call = (name, args) => ({ name, arguments: args, callId: "media_" + requests.length });
      const has = (name) => body.tools?.some((t) => t.function.name === name);
      if (has("formicand_connection_check"))
        return call("formicand_connection_check", { status: "connected", color: "none", code: "none" });
      if (!has("design_execute")) return call("enable_tools", { groups: ["design"] });
      if (stage++ === 0) {
        const task = (await readdir(dashboard.workspaceRoot)).find((name) => name.startsWith("task-"));
        const directory = join(dashboard.workspaceRoot, task, "artifacts");
        await mkdir(directory, { recursive: true });
        const png = new PNG({ width: 720, height: 540 });
        let seed = 123;
        for (let i = 0; i < png.data.length; i += 4) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          const x = (i / 4) % 720,
            y = Math.floor(i / 2880);
          const pixel = x > 240 && x < 480 && y > 180 && y < 360 ? 0x245a47 : seed;
          png.data.writeUInt32BE(((pixel << 8) | 255) >>> 0, i);
        }
        const bytes = PNG.sync.write(png);
        expect(bytes.length).toBeGreaterThan(1024 * 1024);
        await writeFile(join(directory, "sample.png"), bytes);
        return call("design_execute", {
          input: `Title("Gallery")
       home=Insert(page,{width:440,height:400,layout:'vertical',padding:24,gap:8})
       head=Insert(home,{id:'caption',type:'text',content:'Initial'})
       photo=Insert(home,{id:'photo',type:'rectangle',width:392,height:294,fill:{type:'image',url:'./sample.png',mode:'cover'}})`
        });
      }
      if (stage === 2) return call("design_execute", { input: "Update(head,{content:'Gallery 2'})" });
      await resume.promise;
      return { text: "完成。" };
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const cards = page.locator("#conversation .prototype-card");
  const photo = page.locator('.prototype-world [data-layer="photo"]');
  const check = async () => {
    await expect(page.locator('.prototype-world [data-layer="caption"]')).toHaveText("Gallery 2", {
      timeout: 22000
    });
    await expect(photo.locator("image")).toHaveCount(1);
    await expect
      .poll(
        async () => {
          const png = PNG.sync.read(await photo.screenshot());
          return png.data
            .readUInt32BE((Math.floor(png.height / 2) * png.width + Math.floor(png.width / 2)) * 4)
            .toString(16);
        },
        { timeout: 6500 }
      )
      .toBe("245a47ff");
  };
  try {
    await page.addInitScript(() => {
      const state = { created: [], revoked: [] };
      Object.defineProperty(window, "__blobUrls", { value: state });
      const create = URL.createObjectURL.bind(URL);
      const revoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (value) => {
        if (state.failImage && value.type?.startsWith("image/")) throw new Error("Preview URL unavailable");
        const url = create(value);
        state.created.push(url);
        return url;
      };
      URL.revokeObjectURL = (url) => {
        state.revoked.push(url);
        return revoke(url);
      };
    });
    await page.goto(dashboard.base);
    await send(page, "制作图片陈列的交互原型。");
    await check();
    await page.reload();
    await expect(page.locator(".prototype-canvas")).toBeVisible({ timeout: 12000 });
    await expect(cards).toHaveCount(1);
    await check();
    resume.resolve();
    await expect(cards.first()).toContainText("个画板", { timeout: 24000 });
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 12000 });
    await page.reload();
    const reader = page.waitForEvent("worker", (worker) => worker.url().endsWith("/design-reader-worker.js"));
    await cards.first().click();
    const worker = await reader;
    await check();
    await expect.poll(() => page.workers().includes(worker)).toBe(false);
    const href = await photo.locator("image").getAttribute("href");
    expect(href).toMatch(/^blob:/);
    expect(await page.evaluate((url) => window.__blobUrls.created.includes(url), href)).toBe(true);
    await page.locator('#design-pane [data-studio="close"]').click();
    await expect(page.locator("#design-pane")).toBeHidden();
    await expect.poll(() => page.evaluate((url) => window.__blobUrls.revoked.includes(url), href)).toBe(true);
    // Reopening the same revision reuses the validated data. The new view
    // still owns its own image URLs and must release them on exit.
    const readers = [];
    page.on("worker", (worker) => {
      if (worker.url().endsWith("/design-reader-worker.js")) readers.push(worker);
    });
    await page.locator("#designs-pane-toggle").click();
    await check();
    const reopened = await photo.locator("image").getAttribute("href");
    expect(reopened).toMatch(/^blob:/);
    expect(reopened).not.toBe(href);
    expect(readers).toHaveLength(0);
    await page.locator("#designs-pane-toggle").click();
    await expect(page.locator("#design-pane")).toBeHidden();
    expect(await page.evaluate((url) => window.__blobUrls.revoked.includes(url), reopened)).toBe(true);
    await page.evaluate(() => {
      window.__blobUrls.failImage = true;
    });
    await page.locator("#designs-pane-toggle").click();
    await check();
    expect(
      await photo
        .locator("image")
        .evaluate((node) => node.getAttribute("href").startsWith("data:image/png;base64,"))
    ).toBe(true);
  } finally {
    resume.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("组件页的变体和深色插槽在实时画布、成稿和离线导出中一致", async ({ page, context }) => {
  test.setTimeout(80000);
  const release = Promise.withResolvers();
  let stage = 0;
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const provider = await startLocalProvider({
    model: "browser-fixture",
    async handle(body, requests) {
      const call = (name, args) => ({ name, arguments: args, callId: "kit_" + requests.length });
      const has = (name) => body.tools?.some((t) => t.function.name === name);
      if (has("formicand_connection_check"))
        return call("formicand_connection_check", { status: "connected", color: "none", code: "none" });
      if (!has("design_execute")) return call("enable_tools", { groups: ["design"] });
      if (stage++ === 0)
        return call("design_execute", {
          input: `Title('Kit review')
   SetVariables({ink:{type:'color',value:[{theme:{mode:'light'},value:'#222222'},{theme:{mode:'dark'},value:'#FAEECB'}]}})
   kit=Insert(document,{type:'page',name:'Kit'})
   group=Insert(kit,{type:'variants',name:'Choice',layout:'vertical',gap:14,reusable:{size:['sm','lg']}})
   for (const size of ['sm','lg']){
     const btn=Insert(group,{type:'frame',name:size,reusable:{size},padding:size==='sm'?4:20,fill:'#AA4128'})
     Insert(btn,{type:'text',name:'Label',content:'Item',fontSize:18,fill:'$ink'})
   }
   card=Insert(kit,{type:'frame',name:'Panel',width:300,height:136,fill:'#1A2726',layout:'vertical',padding:10,reusable:true})
   slot=Insert(card,{type:'frame',slot:[],name:'Actions',width:260,height:100})
   home=Insert(page,{name:'Overview',id:'overview',width:360,height:210,padding:20})
   inst=Copy(card,home,{theme:{mode:'dark'}})
   item=Insert(inst+'/'+slot,{type:'ref',ref:group,descendants:{Label:{content:'Choose'}}})`
        });
      if (stage === 2)
        return call("design_execute", {
          input: `Update(item,{variant:{size:'lg'}})
   Update(item+'/Label',{content:'Pick a color'})
   Export(home,'html-css','./panel.html')`
        });
      await release.promise;
      return { text: "已交付。" };
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const cards = page.locator("#conversation .prototype-card");
  async function check(p) {
    const label = p.locator('[data-shape="board"]').getByText("Pick a color", { exact: true });
    await expect(label).toBeVisible({ timeout: 22000 });
    await expect(label).toHaveCSS("color", "rgb(250, 238, 203)");
    const layer = label.locator('xpath=ancestor-or-self::*[@data-shape="text"][1]');
    expect(await layer.evaluate((el) => el.style.left)).toBe("20px");
    expect(await layer.evaluate((el) => el.style.top)).toBe("20px");
  }
  try {
    await page.goto(dashboard.base);
    await send(page, "制作带组件页的深色面板，并导出网页。");
    await check(page);
    release.resolve();
    await expect(cards.first()).toContainText("个画板", { timeout: 22000 });
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 16000 });
    await page.reload();
    await cards.first().click();
    await check(page);
    const inspect = page.locator('[data-studio="inspect"]');
    const panel = page.locator(".prototype-inspector");
    await inspect.click({ timeout: 3000 });
    const choose = page
      .locator('.prototype-world [data-shape="board"]')
      .getByText("Pick a color", { exact: true });
    const box = await choose.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("18 px");
    await expect(panel).toContainText("#FAEECB");
    await expect(panel).toContainText("$ink");
    await expect(panel).toContainText("mode=dark");
    await expect(panel).toContainText("Choice");
    await expect(panel).toContainText("size=lg");
    await expect(panel.locator("[data-node-path]")).toHaveText(/^n\w+\/n\w+$/);
    await panel.locator("[data-inspect-parent]").click();
    await expect(panel).toContainText("#AA4128");
    await expect(panel.locator("[data-node-path]")).toHaveText(/^n\w+$/);
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(page.locator('[data-studio="play"]')).toHaveAttribute("aria-pressed", "true");
    const { readdir } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { pathToFileURL } = await import("node:url");
    const task = (await readdir(dashboard.workspaceRoot)).find((f) => f.startsWith("task-"));
    const offline = await context.newPage();
    await offline.goto(pathToFileURL(join(dashboard.workspaceRoot, task, "artifacts", "panel.html")).href);
    await check(offline);
    await offline.close();
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    await dashboard.stop();
    await provider.close();
  }
});

test("采样材质随玻璃位置和背景显隐更新，降低动效时显示最新首帧", async ({ page }) => {
  test.setTimeout(75000);
  const move = Promise.withResolvers();
  let step = 0;
  const provider = await startLocalProvider({
    model: "browser-fixture",
    async handle(body, requests) {
      const has = (name) => body.tools?.some((t) => t.function.name === name);
      if (has("formicand_connection_check"))
        return {
          name: "formicand_connection_check",
          arguments: { status: "connected", color: "none", code: "none" }
        };
      if (!has("design_execute")) return { name: "enable_tools", arguments: { groups: ["design"] } };
      const run = (input) => ({
        name: "design_execute",
        arguments: { input, description: "制作玻璃效果" },
        callId: "glass_" + requests.length
      });
      switch (step++) {
        case 0:
          return run(`
          WriteAsset("fx/live.glsl","uniform sampler2D photo; uniform vec2 u_resolution; uniform float u_time; void main(){vec4 c=texture2D(photo,gl_FragCoord.xy/u_resolution);gl_FragColor=vec4(c.rg,abs(sin(u_time*4.)),1.);}")
          board=Insert(page,{width:360,height:200,layout:"none",fill:"#000"})
          const shape={type:"rectangle",width:160,height:100}
          Insert(board,{...shape,fill:"#f00"})
          Insert(board,{...shape,x:180,id:"green",fill:"#0f0"})
          glass=Insert(board,{...shape,id:"glass",fill:{type:"shader",url:"fx/live.glsl",uniforms:{photo:"formicand:background"}}})
          Insert(board,{id:"toggle",type:"button",text:"切换底色",width:150,height:50,y:120,toggle:"@green"})
        `);
        case 1:
          await move.promise;
          return run("Update(glass,{x:180})");
        default:
          return { text: "已完成。" };
      }
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(dashboard.base);
    await send(page, "移动玻璃观察背景。");
    const layer = page.locator(".prototype-world [data-layer=glass]");
    const canvas = layer.locator("canvas");
    const pixel = () => canvas.evaluate((el) => [...el.getContext("2d").getImageData(40, 40, 1, 1).data]);
    const rg = async () => (await pixel()).slice(0, 2);
    await expect(canvas).toBeVisible({ timeout: 24000 });
    await expect.poll(rg).toEqual([255, 0]);
    const original = await canvas.elementHandle();
    const blue = (await pixel())[2];
    await expect.poll(async () => (await pixel())[2]).not.toBe(blue);
    move.resolve();
    await expect.poll(rg, { timeout: 18000 }).toEqual([0, 255]);
    expect(await original.evaluate((el) => el.isConnected)).toBe(true);
    await expect(page.locator("#stop-button")).toBeHidden({ timeout: 15000 });
    const toggle = page.locator(".prototype-world [data-layer=toggle]");
    await toggle.click();
    await expect.poll(rg).toEqual([0, 0]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(canvas).toHaveCSS("visibility", "hidden");
    await toggle.click();
    await expect
      .poll(() =>
        layer.locator("pattern image").evaluate(async (el) => {
          const img = new Image();
          img.src = el.getAttribute("href");
          await img.decode();
          const ctx = document.createElement("canvas").getContext("2d");
          ctx.drawImage(img, 0, 0);
          return [...ctx.getImageData(40, 40, 1, 1).data];
        })
      )
      .toEqual([0, 255, 0, 255]);
    expect(errors).toEqual([]);
  } finally {
    move.resolve();
    await dashboard.stop();
    await provider.close();
  }
});
