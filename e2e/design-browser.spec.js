import { createServer } from "node:http";
import { test, expect } from "./renderer-test.js";
import { startDashboard } from "../test/dashboard-fixture.mjs";
import { startLocalProvider } from "../test/fixtures/pi-process-fixture.mjs";
import { listenOnFixtureHttpPort } from "../test/fixtures/http-server.mjs";

test("在设计稿内操作网页，切换模式释放会话且保留离线稿，动态材质可暂停", async ({ page }) => {
  test.setTimeout(100000);
  let opened = 0;
  const server = createServer((req, res) => {
    res.setHeader("content-type", "text/html;charset=utf-8");
    if (req.url === "/next")
      return res.end(
        "<body style=\"margin:0;background:red\"><input style=\"width:30%;height:60px\" oninput=\"document.body.style.background=this.value==='hello'?'green':'orange'\">"
      );
    if (req.url === "/") opened++;
    res.end(
      '<body style="margin:0"><a href="/next" style="display:block;height:100vh;background:blue">Next</a>'
    );
  });
  const port = await listenOnFixtureHttpPort(server);
  let step = 0;
  const provider = await startLocalProvider({
    model: "browser-fixture",
    handle(body, requests) {
      const has = (name) => body.tools?.some((t) => t.function.name === name);
      if (has("formicand_connection_check"))
        return {
          name: "formicand_connection_check",
          arguments: { status: "connected", color: "none", code: "none" }
        };
      if (!has("design_execute")) return { name: "enable_tools", arguments: { groups: ["design"] } };
      if (step++) return { text: "已完成。" };
      return {
        name: "design_execute",
        arguments: {
          description: "制作网页对照",
          input: `
 Title("Website")
 WriteAsset("shaders/live.glsl","uniform float u_time; void main(){gl_FragColor=vec4(0.5+0.45*sin(u_time*4.),0.,0.,1.);}")
 b=Insert(page,{width:400,height:400,layout:"none"})
 Insert(b,{id:"material",type:"rectangle",width:400,height:100,fill:{type:"shader",url:"shaders/live.glsl"}})
 WriteAsset("shaders/keep.glsl","uniform sampler2D u_image; uniform vec2 u_resolution; void main(){gl_FragColor=texture2D(u_image,gl_FragCoord.xy/u_resolution);}")
 const effect={type:"shader",url:"shaders/keep.glsl"}
 web=Insert(b,{id:"webFrame",type:"frame",layout:"none",width:400,height:300,y:100,effect})
 Insert(web,{id:"website",type:"browser",effect,url:"http://127.0.0.1:${port}/",width:400,height:300,flipX:true,zoom:2})`
        },
        callId: "web_" + requests.length
      };
    }
  });
  const dashboard = await startDashboard({ modelEndpoint: provider.baseUrl });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(dashboard.base);
    await page.locator("#composer-input").fill("制作网页对照");
    await page.locator("#send-button").click();
    const play = page.locator(".prototype-world .prototype-open-web");
    await expect(play).toBeVisible({ timeout: 32000 });
    for (const id of ["website", "webFrame"]) {
      const host = page.locator(".prototype-world [data-layer=" + id + "]");
      await expect(host.locator(":scope > img[data-shader-output]")).toHaveCount(1);
      await expect(host.locator(":scope > img[data-shader-output]")).toHaveCSS("display", "none");
      await expect(host).toHaveCSS("opacity", "1");
    }
    await expect(play).toHaveCSS("opacity", "1");
    const shader = page.locator(".prototype-world [data-layer=material] canvas");
    const red = () => shader.evaluate((el) => el.getContext("2d").getImageData(50, 50, 1, 1).data[0]);
    const before = await red();
    await expect.poll(red).not.toBe(before);
    const size = page.viewportSize();
    await page.setViewportSize({ width: 752, height: 740 });
    const showDesign = page.locator("[data-raise-panel=design]");
    if (await showDesign.isVisible()) await showDesign.click();
    await page.locator("[data-raise-panel=chat]").click();
    await expect(shader).toHaveCSS("visibility", "hidden");
    const covered = await red();
    await page.waitForTimeout(180);
    expect(await red()).toBe(covered);
    await showDesign.click();
    await expect.poll(red).not.toBe(covered);
    await page.setViewportSize(size);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForTimeout(120);
    const still = await red();
    await page.waitForTimeout(170);
    expect(await red()).toBe(still);
    expect(opened).toBe(1);
    await play.click();
    const frame = page.locator(".prototype-web-frame");
    await expect(frame).toBeVisible({ timeout: 18000 });
    expect(opened).toBe(2);
    const color = () =>
      frame.evaluate((el) => {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        ctx.drawImage(el, 0, 0);
        return [...ctx.getImageData(100, 120, 1, 1).data].slice(0, 3);
      });
    await expect.poll(color).toEqual([0, 0, 255]);
    await frame.click();
    await expect.poll(color).toEqual([255, 0, 0]);
    const box = await frame.boundingBox();
    // A mirrored frame draws the leftmost input on the right, even at 2x CSS zoom.
    expect(await frame.evaluate((el) => [el.naturalWidth, el.naturalHeight])).toEqual([200, 150]);
    const wheel = page.waitForRequest(
      (r) => r.url().endsWith("/design-browser") && r.postDataJSON()?.input?.action === "scroll"
    );
    await page.mouse.move(box.x + box.width * 0.87, box.y + box.height / 12);
    await page.mouse.wheel(0, 25);
    const scroll = (await wheel).postDataJSON().input;
    expect(Math.abs(scroll.x - 26)).toBeLessThan(3);
    expect(Math.abs(scroll.y - 12)).toBeLessThan(3);
    await page.mouse.click(box.x + box.width * 0.87, box.y + box.height / 12);
    await page.keyboard.type("hello");
    await expect.poll(color).toEqual([0, 128, 0]);
    const closed = page.waitForResponse(
      (r) => r.url().endsWith("/design-browser") && r.request().postDataJSON().action === "close"
    );
    await page.locator('[data-studio="inspect"]').click();
    expect((await closed).ok()).toBeTruthy();
    await expect(frame).toHaveCount(0);
    await page.locator('[data-studio="play"]').click();
    await expect(play).toBeVisible();
    expect(opened).toBe(2);
    await play.click();
    await expect(frame).toBeVisible({ timeout: 18000 });
    await expect(page.locator(".prototype-web-field")).toBeFocused();
    const exit = page.waitForResponse(
      (r) => r.url().endsWith("/design-browser") && r.request().postDataJSON().action === "close"
    );
    await page.keyboard.press("Escape");
    expect((await exit).ok()).toBeTruthy();
    await expect(frame).toHaveCount(0);
    await expect(play).toBeVisible();
    // Delay only the open response, after the server has allocated a viewer.
    const ready = Promise.withResolvers();
    const receive = Promise.withResolvers();
    await page.route("**/design-browser", async (route) => {
      if (route.request().postDataJSON().action !== "open") return route.continue();
      const response = await route.fetch();
      ready.resolve((await response.json()).session);
      await receive.promise;
      await route.fulfill({ response });
    });
    await play.click();
    const pending = await ready.promise;
    const released = page.waitForResponse(
      (r) =>
        r.url().endsWith("/design-browser") &&
        r.request().postDataJSON().action === "close" &&
        r.request().postDataJSON().session === pending
    );
    try {
      await page.locator(".prototype-web-tools button").last().click();
    } finally {
      receive.resolve();
    }
    expect((await released).ok()).toBeTruthy();
    await expect(frame).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await dashboard.stop();
    await provider.close();
    server.close();
  }
});
