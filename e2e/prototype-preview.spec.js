import { test, expect, fixtureRequest } from "./renderer-test.js";
import { startConfiguredDashboard } from "../test/dashboard-fixture.mjs";
import { publishDesign } from "./prototype-fixture.js";

const rows = 64;
const bigDesign = `Title("大稿件预览")
Insert(page,{type:'frame',id:'probeBoard',width:220,height:100,layout:'none',fill:'#ffffff'})
Insert('probeBoard',{type:'input',id:'probe',x:10,y:10,width:120,height:24,text:'搜索'})
for(let i=0;i<4;i++){
  const b=Insert(page,{id:'board'+i,type:'frame',layout:'none',name:'画板'+i,width:1440,height:${rows * 122 + 120},x:(i%3)*1540,y:Math.floor(i/3)*${rows * 122 + 196},fill:'#f8f7ef'})
  Insert(b,{type:'text',content:'标题 '+(i+1),x:72,y:38,width:1230,fontSize:33,fontWeight:600,fill:'#254b36'})
  for(let r=0;r<${rows};r++)for(let c=0;c<3;c++){
    const el=Insert(b,{type:'frame',layout:'none',width:406,height:108,x:72+436*c,y:109+122*r,fill:r%2?'#e6eade':'#ffffff',cornerRadius:16})
    Insert(el,{type:'rectangle',width:68,height:68,x:18,y:20,fill:'#d87e5c',cornerRadius:12})
    Insert(el,{type:'text',content:'卡片 '+(r*3+c+1),x:108,y:22,width:288,fontSize:18,fontWeight:600,fill:'#153e29'})
    Insert(el,{type:'text',content:'详情 '+(r*3+c+1),x:108,y:56,width:288,fontSize:14,fill:'#506a50'})
  }
}`;

test("复杂已保存稿先显示轻量预览，准备可取消，切换后保留相机与交互", async ({ page }) => {
  test.setTimeout(120000);
  const dashboard = await startConfiguredDashboard();
  const taskId = "design-preview";
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await fixtureRequest(page, "post", dashboard.base + "/api/tasks", {
      data: { taskId, goal: "大稿件预览验证" }
    });
    await publishDesign({ taskId, workspaceRoot: dashboard.workspaceRoot, runId: "preview" }, bigDesign);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(dashboard.base + "/?task=" + taskId);
    const toggle = page.locator("#designs-pane-toggle");
    const pane = page.locator("#design-pane");
    const world = pane.locator(".prototype-world");
    const preview = pane.locator(".prototype-preview");
    // Preparing can be cancelled as soon as the preview is shown.
    await toggle.click();
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          const check = () => {
            if (!document.querySelector(".prototype-preview")) return requestAnimationFrame(check);
            document.querySelector('#design-pane [data-studio="close"]')?.click();
            resolve();
          };
          requestAnimationFrame(check);
        })
    );
    await expect(pane).toBeHidden();
    await expect(preview).toHaveCount(0);
    await toggle.click();
    await expect(preview).toBeAttached({ timeout: 15000 });
    const hiddenFromTabs = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const check = () => {
            const world = document.querySelector(".prototype-world");
            const input = world?.querySelector("input");
            if (input && world.hasAttribute("data-preparing"))
              return resolve(getComputedStyle(input).visibility);
            if (world && !world.hasAttribute("data-preparing")) return resolve("switched");
            requestAnimationFrame(check);
          };
          check();
        })
    );
    expect(hiddenFromTabs).toBe("hidden");
    await expect(world).not.toHaveAttribute("data-preparing", { timeout: 30000 });
    await expect(preview).toHaveCount(0);
    await expect(world.locator('[data-shape="board"]')).toHaveCount(5);
    await expect(world.locator('[data-shape="text"]')).toHaveCount(rows * 3 * 2 * 4 + 4);
    const transform = () => world.evaluate((el) => el.style.transform);
    const before = await transform();
    await pane.locator('[data-studio="plus"]').click();
    await expect.poll(transform).not.toBe(before);
    const zoomed = await transform();
    await pane.locator('[data-studio="close"]').click();
    await expect(pane).toBeHidden();
    await toggle.click();
    await expect(world).not.toHaveAttribute("data-preparing", { timeout: 30000 });
    await expect.poll(transform).toBe(zoomed);
    await expect(world.locator('[data-shape="board"]').first()).toBeVisible();
    // Reversing during the close motion keeps the live canvas in place.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await pane.locator('[data-studio="close"]').click();
    await toggle.click();
    await expect(pane).toBeVisible();
    await expect(pane).not.toHaveAttribute("data-closing");
    await expect(world.locator('[data-shape="board"]')).toHaveCount(5);
    await expect.poll(transform).toBe(zoomed);
    expect(errors).toEqual([]);
  } finally {
    await dashboard.stop();
  }
});
