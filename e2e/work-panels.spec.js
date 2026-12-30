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
    await expect(page.locator("#work-entry")).not.toHaveAttribute("data-design-reveal");
    // The right column has an independent entrance. All measurements of
    // the initial three-column layout start once both panels have docked.
    await expect(page.locator("#work-entry > [data-side-reveal]")).toHaveCount(0);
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

for (const theme of ["ecosia", "yuna"]) {
  test(`${theme} 的交付视图和文件沿用文档底色，画布上的后层标题留在前层之下`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript((value) => localStorage.setItem("formicand.appearance", value), theme);
    await withPanels(page, async () => {
      const surface = await page
        .locator("#work-entry > .chat-body")
        .evaluate((el) => getComputedStyle(el).backgroundColor);
      const task = page.locator("#agent-pane");
      const files = page.locator("#artifact-drawer");
      const checkFront = async (panel) => {
        await expect(panel).toBeVisible();
        // The rounded tab extends under the first few pixels of the active header.
        const ownsTopEdge = await panel.evaluate((node) => {
          const { x, y, width } = node.getBoundingClientRect();
          return node.contains(document.elementFromPoint(x + width / 2, y + 5));
        });
        expect.soft(ownsTopEdge).toBe(true);
        expect.soft(await panel.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(surface);
      };
      await page.locator("[data-studio=expand]").click();
      await checkFront(files);
      await page.locator("[data-raise-panel=task]").click();
      await checkFront(task);
      await page.locator("[data-raise-panel=files]").click();
      await checkFront(files);
      await files.locator("[data-close]").click();
      await checkFront(task);
      await page.locator("#designs-pane-toggle").click();
      await expect(task).toHaveCSS("background-color", surface);
      await page.setViewportSize({ width: 1100, height: 800 });
      await expect(task).toHaveCSS("background-color", surface);
    });
  });
}

test("文件收起后交付视图保留右栏宽度，独立拖宽后重新打开文件也保留宽度", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1512, height: 860 });
  await withPanels(page, async () => {
    await page.locator("#designs-pane-toggle").click();
    const grip = page.locator("[data-divider=side]");
    const task = page.locator("#agent-pane");
    const files = page.locator("#artifact-drawer");
    const width = async (node) => Math.round((await node.boundingBox()).width);
    const widen = async (delta) => {
      const box = await grip.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 - delta, box.y + box.height / 2, { steps: 4 });
      await page.mouse.up();
    };
    const initial = await width(files);
    await widen(164);
    await expect.poll(() => width(files)).toBe(initial + 164);
    await files.locator("[data-close]").click();
    await expect(task).toBeVisible();
    expect(await width(task)).toBe(initial + 164);
    await expect(grip).toBeVisible();
    const cueCenter = await grip.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const transform = getComputedStyle(node, "::before").transform;
      return box.x + box.width / 2 + new DOMMatrixReadOnly(transform).m41;
    });
    expect(cueCenter).toBe((await task.boundingBox()).x);
    await widen(80);
    await expect.poll(() => width(task)).toBe(initial + 244);
    await grip.press("ArrowRight");
    expect(await width(task)).toBe(initial + 228);
    await page.locator("#files-pane-toggle").click();
    await expect(files.getByRole("searchbox")).toBeVisible();
    expect(await width(files)).toBe(initial + 228);
    await files.locator("[data-close]").click();
    await grip.dblclick();
    expect(await width(task)).toBe(364);
    await expect(page.locator("#composer-input")).toHaveValue("接着改首页");
  });
});

test("调整交付宽度后切换侧栏，始终给会话留出空间并在放宽后恢复", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 880 });
  await withPanels(page, async () => {
    await page.locator("#designs-pane-toggle").click();
    await expect(page.locator("#design-pane")).toBeHidden();
    await page.locator("#artifact-drawer [data-close]").click();
    const grip = page.locator("[data-divider=side]");
    const toggle = page.locator("#sidebar-toggle");
    const width = (selector) => page.locator(selector).evaluate((node) => node.offsetWidth);
    const settled = () => expect(page.locator("body")).not.toHaveAttribute("data-layout-animating");
    await settled();
    await grip.press("End");
    const open = await width("#agent-pane");
    await toggle.click();
    await settled();
    await grip.press("End");
    const folded = await width("#agent-pane");
    expect(folded).toBeGreaterThan(open);
    expect(await width("#work-entry > .chat-body")).toBeGreaterThanOrEqual(274);
    await toggle.click();
    await settled();
    expect(await width("#agent-pane")).toBe(open);
    expect(await width("#work-entry > .chat-body")).toBeGreaterThanOrEqual(274);
    await expect(grip).toHaveAttribute("aria-valuemax", String(open));
    await toggle.click();
    await settled();
    expect(await width("#agent-pane")).toBe(folded);
  });
});

test("缩窄窗口后关文件的第一帧沿用实际栏宽，跨抽屉断点仍可调宽", async ({ page }) => {
  const viewport = (width) => page.setViewportSize({ width, height: 880 });
  await viewport(1860);
  await withPanels(page, async () => {
    await page.locator("#designs-pane-toggle").click();
    await expect(page.locator("#design-pane")).toBeHidden();
    const grip = page.locator("[data-divider=side]");
    await grip.press("End");
    await viewport(1280);
    const files = page.locator("#artifact-drawer");
    await expect.poll(() => files.evaluate((node) => node.offsetWidth)).toBeLessThan(800);
    const widths = await files.evaluate(async (node) => {
      const samples = [node.offsetWidth];
      node.querySelector("[data-close]").click();
      const task = document.querySelector("#agent-pane");
      for (let i = 0; i < 3; i++) {
        await new Promise(requestAnimationFrame);
        samples.push(task.offsetWidth);
      }
      return samples;
    });
    expect(new Set(widths).size).toBe(1);
    const toggle = page.locator("#output-pane-toggle");
    const settled = () => expect(page.locator("body")).not.toHaveAttribute("data-layout-animating");
    await toggle.click();
    await settled();
    await viewport(1860);
    await toggle.click();
    await settled();
    const task = page.locator("#agent-pane");
    expect(await task.evaluate((node) => node.offsetWidth)).toBeGreaterThan(1000);
    await viewport(1279);
    await grip.dblclick();
    await grip.press("ArrowLeft");
    await expect(task).toHaveCSS("width", "376px");
    await viewport(1280);
    await expect(task).toHaveCSS("width", "376px");
    await viewport(639);
    await expect(grip).toBeHidden();
  });
});

test("放大画布时文件与交付视图共用浮层宽度，收回画布保留分栏宽度", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await withPanels(page, async () => {
    const expand = page.locator("[data-studio=expand]");
    const grip = page.locator("[data-divider=side]");
    const files = page.locator("#artifact-drawer");
    const task = page.locator("#agent-pane");
    const split = (await files.boundingBox()).width;
    await expand.click();
    const initial = await files.boundingBox();
    await expect(grip).toBeVisible();
    const edge = await grip.boundingBox();
    expect(edge.x + edge.width / 2).toBe(initial.x);
    await page.mouse.move(initial.x, edge.y + edge.height / 2);
    await page.mouse.down();
    await page.mouse.move(initial.x - 16, edge.y + edge.height / 2);
    await page.mouse.up();
    const wider = await files.boundingBox();
    expect(wider.width).toBe(initial.width + 16);
    expect(wider.x).toBe(initial.x - 16);
    await files.locator("[data-close]").click();
    expect((await task.boundingBox()).width).toBe(wider.width);
    await grip.press("ArrowLeft");
    expect((await task.boundingBox()).width).toBe(wider.width + 16);
    await expand.click();
    expect((await task.boundingBox()).width).toBe(split);
  });
});

test("右上角只显示三个图标，交付视图在分栏、独立和叠放时同名", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await withPanels(page, async () => {
    await page.mouse.move(100, 400);
    const controls = page.locator("#designs-pane-toggle, #files-pane-toggle, #output-pane-toggle");
    await expect(controls).toHaveCount(3);
    for (const control of await controls.all()) {
      await expect(control).toHaveText("");
      await expect(control).toHaveAttribute("aria-expanded", "true");
      await expect(control).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(control).toHaveCSS("box-shadow", "none");
    }
    await expect(page.locator("[data-raise-panel=task]")).toHaveText("交付视图");
    await page.locator("#artifact-drawer [data-close]").click();
    const view = page.getByRole("complementary", { name: "交付视图" });
    const heading = view.getByRole("heading", { name: "交付视图" });
    await expect(heading).toBeVisible();
    await page.locator("#designs-pane-toggle").click();
    await expect(heading).toBeVisible();
    await expect(page.locator("#output-pane-toggle")).toHaveAccessibleName("切换交付视图");
  });
});

test("开合设计稿或右栏时，交付视图、文件和会话沿分隔线连续伸缩", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1512, height: 892 });
  await withPanels(page, async () => {
    await page.locator("[data-dismiss-panel=task]").click();
    const sample = async (toggle, side) => {
      const steps = await page.evaluate(
        async ({ toggle, side }) => {
          const root = document.querySelector("#work-entry");
          const box = (s) => document.querySelector(s).getBoundingClientRect();
          const read = () => {
            const chat = box("#conversation-pane");
            const design = box("#design-pane");
            const pane = box(side);
            return {
              chat: chat.width,
              design: design.width,
              side: pane.width,
              right: pane.right,
              gap: pane.left - design.right
            };
          };
          const before = read();
          document.querySelector(toggle).click();
          const grid = root.getAnimations().find((a) => a.effect.getKeyframes()[0].gridTemplateColumns);
          if (!grid) return [];
          const effects = root
            .getAnimations({ subtree: true })
            .filter(
              (a) =>
                a.timeline === document.timeline &&
                a.effect.getTiming().duration === grid.effect.getTiming().duration
            );
          const frames = [0, 0.12, 0.35, 0.99].map((t) => {
            for (const a of effects) {
              a.pause();
              a.currentTime = t * grid.effect.getTiming().duration;
            }
            return read();
          });
          for (const a of effects) a.finish();
          await new Promise(requestAnimationFrame);
          return [before, ...frames, read()];
        },
        { toggle, side }
      );
      expect(steps, toggle).toHaveLength(6);
      return steps;
    };
    for (const [toggle, side] of [
      ["#files-pane-toggle", "#artifact-drawer"],
      ["#output-pane-toggle", "#agent-pane"]
    ]) {
      if (side === "#agent-pane") {
        await page.locator("#output-pane-toggle").click();
        await page.locator("[data-dismiss-panel=files]").click();
      }
      for (const steps of [await sample(toggle, side), (await sample(toggle, side)).reverse()]) {
        for (const key of ["chat", "design"]) {
          expect(Math.abs(steps[0][key] - steps[1][key])).toBeLessThan(1);
          expect(Math.abs(steps[4][key] - steps[5][key])).toBeLessThan(1);
          for (let i = 2; i <= 4; i++) expect(steps[i][key]).toBeGreaterThan(steps[i - 1][key]);
        }
        for (const step of steps.slice(1, 4)) expect(step.gap).toBeCloseTo(6, 0);
      }
      const reversal = await page.evaluate(
        ({ toggle, side }) => {
          const click = () => document.querySelector(toggle).click();
          const read = () => {
            const card = document.querySelector(side).getBoundingClientRect();
            return [card.left, card.width, document.querySelector("#conversation-pane").clientWidth];
          };
          const turn = () => {
            const grid = document
              .querySelector("#work-entry")
              .getAnimations()
              .find((a) => a.effect.getKeyframes()[0].gridTemplateColumns);
            grid.currentTime = grid.effect.getTiming().duration / 4;
            const before = read();
            click();
            return [before, read()];
          };
          click();
          return [turn(), turn(), turn()];
        },
        { toggle, side }
      );
      for (const [before, after] of reversal)
        before.forEach((value, index) => expect(Math.abs(after[index] - value)).toBeLessThan(1));
      await expect(page.locator("[data-side-reveal]")).toHaveCount(0);
    }
    for (const steps of [
      await sample("#designs-pane-toggle", "#agent-pane"),
      (await sample("#designs-pane-toggle", "#agent-pane")).reverse()
    ]) {
      expect(Math.abs(steps[0].side - steps[1].side)).toBeLessThan(1);
      expect(Math.abs(steps[4].side - steps[5].side)).toBeLessThan(1);
      for (const step of steps) expect(step.right).toBe(steps[0].right);
      for (let i = 2; i <= 4; i++) expect(steps[i].side).toBeGreaterThan(steps[i - 1].side);
    }
  });
});

test("开关设计稿时会话、标题和输入框连续伸缩，画布保持分栏宽度", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1512, height: 892 });
  await withPanels(page, async () => {
    await page.locator("[data-dismiss-panel=task]").click();
    await page.locator("#artifact-drawer [data-close]").click();
    const desk = page.locator("#work-entry");
    const sample = () =>
      desk.evaluate(async (root) => {
        document.querySelector("#designs-pane-toggle").click();
        const motion = root.getAnimations().find((a) => a.effect.getKeyframes()[0].gridTemplateColumns);
        if (!motion) return [];
        const all = [
          motion,
          ...root.querySelector(".work-chat-head").getAnimations(),
          ...root.querySelector("#design-pane").getAnimations()
        ];
        const box = (selector) => root.querySelector(selector).getBoundingClientRect();
        const frames = [0, 0.12, 0.35, 0.99].map((part) => {
          for (const a of all) {
            a.pause();
            a.currentTime = motion.effect.getTiming().duration * part;
          }
          return {
            chat: box(".chat-body").width,
            input: box(".composer").width,
            top: box("#conversation-pane").top,
            design: box("#design-pane").width
          };
        });
        for (const a of all) a.finish();
        await motion.finished;
        return frames;
      });
    const closing = await sample();
    await expect(page.locator("#design-pane")).toBeHidden();
    const opening = await sample();
    for (const steps of [closing, opening.reverse()]) {
      expect(steps).toHaveLength(4);
      expect(new Set(steps.map((s) => s.design)).size).toBe(1);
      expect(new Set(steps.map((s) => s.input)).size).toBeGreaterThan(2);
      for (let i = 1; i < steps.length; i++) {
        expect(steps[i].chat).toBeGreaterThan(steps[i - 1].chat);
        expect(steps[i].top).toBeLessThan(steps[i - 1].top);
      }
    }
    await expect(page.locator("#composer-input")).toHaveValue("接着改首页");
  });
});

test("设计稿从当前分栏展开再收回，收起半途可以原地重开", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 810 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await withPanels(page, async () => {
    const pane = page.locator("#design-pane");
    const world = await pane.locator(".prototype-world").elementHandle();
    // The split used at both ends of the zoom excludes the side card's entrance.
    await expect(page.locator("[data-side-reveal]")).toHaveCount(0);
    const split = await pane.boundingBox();
    const zoom = async () =>
      pane.evaluate(async (node) => {
        const bounds = () => {
          const { left, right } = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          const inset =
            style.clipPath
              .split(" round ")[0]
              .match(/[-.\d]+px/g)
              ?.map(parseFloat) || [];
          return [Math.round(left + (inset[3] ?? inset[1] ?? 0)), Math.round(right - (inset[1] ?? 0))];
        };
        node.querySelector("[data-studio=expand]").click();
        const chat = document.querySelector("#conversation-pane");
        if (!chat.getAnimations().some((a) => a.effect.getKeyframes().some((f) => f.opacity === "0")))
          return [];
        const motion = node.getAnimations().find((a) => a.effect.getKeyframes().some((f) => f.clipPath));
        if (!motion) return [];
        const frames = [];
        motion.pause();
        for (const fraction of [0, 0.5, 0.99]) {
          motion.currentTime = motion.effect.getTiming().duration * fraction;
          frames.push(bounds());
        }
        motion.finish();
        await motion.finished;
        return frames;
      });
    const opening = await zoom();
    expect(opening).toHaveLength(3);
    const full = await page.locator("#work-entry").boundingBox();
    const edges = (box) => [Math.round(box.x), Math.round(box.x + box.width)];
    expect(opening[0]).toEqual(edges(split));
    expect(opening[1][0]).toBeLessThan(opening[0][0]);
    expect(opening[1][1]).toBeGreaterThan(opening[0][1]);
    const field = await page.locator(".work-field").boundingBox();
    const drawing = [Math.round(field.x), Math.round(full.x + full.width)];
    expect(opening[2]).toEqual(drawing);
    const closing = await zoom();
    expect(closing[0]).toEqual(drawing);
    expect(closing[2]).toEqual(edges(split));
    await expect.poll(() => pane.boundingBox()).toEqual(split);
    const reverse = await pane.evaluate((node) => {
      const toggle = document.querySelector("#designs-pane-toggle");
      toggle.click();
      const exit = node.getAnimations().find((a) => a.effect.getKeyframes().some((f) => f.clipPath));
      if (!exit) return false;
      exit.currentTime = exit.effect.getTiming().duration / 2;
      const before = getComputedStyle(node).clipPath;
      toggle.click();
      return before !== "none" && getComputedStyle(node).clipPath === before;
    });
    expect(reverse).toBe(true);
    await expect(pane).toHaveCSS("clip-path", "none");
    await expect(pane).toBeVisible();
    expect(await world.evaluate((el) => el.isConnected)).toBe(true);
    await expect(page.locator("#composer-input")).toHaveValue("接着改首页");

    // In a stack the heading moves vertically over the board. The close and
    // resize controls must stay on the exposed heading throughout a reversal.
    await page.setViewportSize({ width: 752, height: 700 });
    await expect(page.locator("[data-raise-panel=chat]")).toBeVisible();
    const showDesign = page.locator("[data-raise-panel=design]");
    if (await showDesign.isVisible()) await showDesign.click();
    await expect(pane).not.toHaveAttribute("data-raising-panel");
    const stack = await pane.boundingBox();
    const onTop = await pane.evaluate((node) => {
      const button = node.querySelector("[data-studio=expand]");
      button.click();
      for (const a of node.getAnimations({ subtree: true })) {
        if (!Number.isFinite(a.effect.getComputedTiming().endTime)) continue;
        a.currentTime = a.effect.getTiming().duration * 0.2;
      }
      const rect = button.getBoundingClientRect();
      const hit = document
        .elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        ?.closest("button");
      button.click();
      return hit === button;
    });
    expect(onTop).toBe(true);
    await expect.poll(() => pane.boundingBox()).toEqual(stack);
    await expect(pane).toHaveCSS("clip-path", "none");
  });
});

test("分栏开合与画布缩放途中，目录右侧保持连续底色", async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 892 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => localStorage.setItem("formicand.appearance", "ecosia"));
  await withPanels(page, async () => {
    await page.locator("[data-dismiss-panel=task]").click();
    await page.locator("#artifact-drawer [data-close]").click();
    await expect(page.locator("[data-side-reveal]")).toHaveCount(0);
    const edge = Math.round((await page.locator("#work-entry").boundingBox()).x);
    const clip = { x: edge - 12, y: 530, width: 22, height: 90 };
    const sample = async (button, fractions) => {
      const flights = await page
        .locator(button)
        .first()
        .evaluateHandle((el) => {
          el.click();
          const nodes = document.querySelectorAll(
            "#work-entry, #design-pane, .work-field-cover, .work-chat-head, #conversation-pane"
          );
          const motions = Array.from(nodes).flatMap((node) => node.getAnimations());
          for (const motion of motions) motion.pause();
          return motions;
        });
      expect(await flights.evaluate((motions) => motions.length)).toBeGreaterThan(0);
      for (const fraction of fractions) {
        await flights.evaluate((motions, part) => {
          for (const motion of motions) motion.currentTime = motion.effect.getTiming().duration * part;
        }, fraction);
        const { data, width, height } = PNG.sync.read(await page.screenshot({ scale: "css", clip }));
        // The grid dots move. The median of each column is the surface behind them.
        for (let c = 0; c < 3; c++) {
          const band = Array.from({ length: width }, (_, x) => {
            const column = Array.from({ length: height }, (_, y) => data[(y * width + x) * 4 + c]);
            return column.sort((a, b) => a - b)[height / 2];
          });
          expect(Math.max(...band) - Math.min(...band), `${button} at ${fraction}`).toBeLessThanOrEqual(1);
        }
      }
      await flights.evaluate((motions) => {
        for (const motion of motions) motion.finish();
      });
      await flights.dispose();
    };
    await sample("[data-studio=expand]", [0.01, 0.25]);
    await sample("[data-studio=expand]", [0.5]);
    await sample("#designs-pane-toggle", [0.5]);
    await sample("#designs-pane-toggle", [0.5]);
    await expect(page.locator("#composer-input")).toHaveValue("接着改首页");
  });
});

test("放大和还原时，目录下的画板与画布同步出现和收回", async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 892 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => localStorage.setItem("formicand.appearance", "dark"));
  await withPanels(page, async () => {
    const desk = page.locator("#work-entry");
    const edge = Math.round((await desk.boundingBox()).x);
    const cover = page.locator(".work-field-cover");
    const sample = async () => {
      const clip = { x: edge - 120, y: 530, width: 112, height: 8 };
      const { data } = PNG.sync.read(await page.screenshot({ scale: "css", clip }));
      return [data[0], data[(clip.width - 1) * 4]];
    };
    await page.locator("[data-studio=expand]").click();
    await expect(desk).not.toHaveAttribute("data-design-zoom");
    await page.locator("[data-studio-zoom]").click();
    await expect(page.locator("[data-studio-zoom]")).toHaveText("100%");
    // Position a blank white area across the list edge, away from its controls.
    const board = page.locator('.prototype-world [data-layer="home"]');
    const box = await board.boundingBox();
    await page.mouse.move(900, 400);
    await page.mouse.wheel(Math.round(box.x - edge + 570), Math.round(box.y - 500));
    await expect.poll(async () => Math.abs((await board.boundingBox()).x - edge + 570)).toBeLessThan(1);
    const full = await sample();
    expect(full[0]).toBeGreaterThan(60);
    expect(full[0]).toBeLessThan(120);
    // Freeze the actual reveal. The old solid sheet hid the board even in
    // the last frame, and replaced it immediately on the way back.
    const freeze = (fraction) =>
      cover.evaluate((cover, fraction) => {
        document.querySelector("[data-studio=expand]").click();
        const pane = document.querySelector("#design-pane");
        for (const motion of [...pane.getAnimations({ subtree: true }), ...cover.getAnimations()]) {
          if (motion.timeline !== document.timeline) continue;
          motion.pause();
          motion.currentTime = motion.effect.getTiming().duration * fraction;
        }
      }, fraction);
    const finish = async () => {
      await desk.evaluate((desk) => desk.querySelector("#design-pane").getAnimations()[0].finish());
      await expect(desk).not.toHaveAttribute("data-design-zoom");
    };
    await freeze(0);
    expect(await sample()).toEqual(full);
    await finish();
    const split = await sample();
    await freeze(0.35);
    const middle = await sample();
    expect(middle[0]).toBeGreaterThan(split[0] + 20);
    expect(middle[0]).toBeLessThan(full[0]);
    expect(middle[1]).toBe(middle[0]);
    // A reversal should preserve the exposed region and its opacity.
    const reversal = await cover.evaluate((cover) => {
      const panel = document.querySelector("#design-pane");
      const button = panel.querySelector("[data-studio=expand]");
      const read = () => [getComputedStyle(panel).clipPath, getComputedStyle(cover).opacity];
      const before = read();
      button.click();
      const reversed = read();
      button.click();
      const resumed = read();
      panel.getAnimations()[0].pause();
      return [before, reversed, resumed];
    });
    expect(reversal[1]).toEqual(reversal[0]);
    expect(reversal[2]).toEqual(reversal[0]);
    await finish();
    expect(await sample()).toEqual(full);
    await page.addStyleTag({ content: ":root { --motion-fold: 1000000ms !important; }" });
    await page.locator("#sidebar-toggle").click();
    await expect(page.locator(".sidebar-fold")).toBeAttached();
    expect(await sample()).toEqual(full);
    await page.evaluate(() => window.dispatchEvent(new Event("resize")));
    await expect(page.locator(".sidebar-fold")).toHaveCount(0);
  });
});

for (const [label, names] of [
  ["文件", ["files"]],
  ["交付视图", ["task"]],
  ["文件和交付视图", ["files", "task"]]
]) {
  test(`放大后打开${label}，缩放和关闭设计稿都保留已打开的面板`, async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 800 });
    await page.emulateMedia({ reducedMotion: names.length === 1 ? "reduce" : "no-preference" });
    await withPanels(page, async () => {
      const desk = page.locator("#work-entry");
      const design = page.locator("#design-pane");
      const toggle = page.locator("#designs-pane-toggle");
      const buttons = {
        files: page.locator("#files-pane-toggle"),
        task: page.locator("#output-pane-toggle")
      };
      const panels = { files: page.locator("#artifact-drawer"), task: page.locator("#agent-pane") };
      const zoom = async () => {
        await design.locator("[data-studio=expand]").click();
        await expect(desk).not.toHaveAttribute("data-design-zoom");
      };
      const check = async () => {
        for (const name of ["files", "task"]) {
          await expect(buttons[name]).toHaveAttribute("aria-expanded", String(names.includes(name)));
          await expect(panels[name]).toBeVisible({ visible: name === names.at(-1) });
          await expect(page.locator(`[data-raise-panel=${name}]`)).toBeVisible({
            visible: names.includes(name) && name !== names.at(-1)
          });
        }
      };
      await page.locator("[data-dismiss-panel=task]").click();
      await panels.files.locator("[data-close]").click();
      await zoom();
      for (const name of names) await buttons[name].click();
      await check();
      for (const mode of ["split", "full", "split", "full"]) {
        await zoom();
        await expect(page.locator(".app-layout")).toHaveAttribute("data-design-page", mode);
        await check();
      }
      await toggle.click();
      await expect(design).toBeHidden();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await check();
    });
  });
}

test("放大后点莫比乌斯环收起，画布退场时就能看到会话和目录底色", async ({ page }) => {
  await page.setViewportSize({ width: 1502, height: 892 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => localStorage.setItem("formicand.appearance", "yuna"));
  await withPanels(page, async () => {
    const desk = page.locator("#work-entry");
    const pane = page.locator("#design-pane");
    const logo = page.locator("#designs-pane-toggle");
    await page.locator("[data-dismiss-panel=task]").click();
    await page.locator("#artifact-drawer [data-close]").click();
    await expect(page.locator("[data-side-reveal]")).toHaveCount(0);
    await pane.locator("[data-studio=expand]").click();
    await expect(desk).not.toHaveAttribute("data-design-zoom");
    const edge = Math.round((await desk.boundingBox()).x);
    const background = async () => {
      // Both sides of the list edge should switch from drawing to paper together.
      const clip = { x: edge - 60, y: 530, width: 120, height: 1 };
      const { data } = PNG.sync.read(await page.screenshot({ scale: "css", clip }));
      return [data.readUInt32BE(0), data.readUInt32BE((clip.width - 1) * 4)];
    };
    const drawing = await background();
    await logo.evaluate((button) => {
      button.click();
      const [exit] = document.querySelector("#design-pane").getAnimations();
      exit.pause();
      exit.currentTime = exit.effect.getTiming().duration * 0.1;
    });
    expect(await background()).toEqual(drawing);
    await pane.evaluate((node) => {
      const [exit] = node.getAnimations();
      exit.currentTime = exit.effect.getTiming().duration * 0.7;
    });
    const during = await background();
    const input = page.locator("#composer-input");
    await expect(input).toBeVisible();
    const position = await input.boundingBox();
    await logo.click();
    await expect(pane).toHaveCSS("clip-path", "none");
    await expect(desk).toHaveAttribute("data-panel-focus", "design");
    await logo.click();
    await expect(pane).toBeHidden();
    expect(during).not.toEqual(drawing);
    expect(during).toEqual(await background());
    expect(await input.boundingBox()).toEqual(position);
    await expect(input).toHaveValue("接着改首页");
  });
});

test("画布内的关闭按钮只关闭设计稿，保留文件的阅读位置和面板顺序", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 800 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await withPanels(page, async () => {
    const files = page.locator("#artifact-drawer");
    await page.locator("[data-dismiss-panel=task]").click();
    await files.locator("[data-close]").click();
    await page.locator("[data-studio=expand]").click();
    await page.locator("#output-pane-toggle").click();
    await page.locator("#files-pane-toggle").click();
    await files.locator('[data-artifact="路线简报.md"]').click();
    const content = files.locator(".drawer-content");
    await expect(content).toContainText("行程安排");
    await content.evaluate((node) => (node.scrollTop = 220));
    await page.locator("[data-studio=close]").click();
    await expect(page.locator("#design-pane")).toBeHidden();
    await expect(page.locator("[data-raise-panel=task]")).toBeVisible();
    await expect(content).toBeVisible();
    expect(await content.evaluate((node) => node.scrollTop)).toBe(220);
  });
});

test("放大画布时浮层可切换，收回后保留当前前后顺序和分栏宽度", async ({ page }) => {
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
    await expect(page.locator("#artifact-drawer input[type=search]")).toBeVisible();
    await page.locator("[data-raise-panel=task]").click();
    await expect(page.locator("#agent-pane")).toBeVisible();
    expect(await field.boundingBox()).toEqual(full);
    await expand.click();
    await expect(page.locator("#work-entry")).not.toHaveAttribute("data-design-zoom");
    await expect(page.locator("[data-raise-panel=files]")).toBeVisible();
    await expect(page.locator("#agent-pane")).toBeVisible();
    await page.locator("[data-raise-panel=files]").click();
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

test("设计稿分栏时收放目录，会话从原宽度连续伸缩，分隔线始终贴合画布", async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 892 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await withPanels(page, async () => {
    await page.locator("[data-dismiss-panel=task]").click();
    await page.locator("#artifact-drawer [data-close]").click();
    await expect(page.locator("#artifact-drawer")).toBeHidden();
    const fold = () =>
      page.evaluate(async () => {
        const box = (s) => document.querySelector(s).getBoundingClientRect();
        const read = () => {
          const chat = box("#conversation-pane");
          const design = box("#design-pane");
          return {
            left: chat.left,
            width: chat.width,
            input: box(".composer").width,
            gap: design.left - chat.right,
            design: design.width
          };
        };
        const before = read();
        document.querySelector("#sidebar-toggle").click();
        const frames = [before, read()];
        while (document.body.hasAttribute("data-layout-animating")) {
          await new Promise(requestAnimationFrame);
          frames.push(read());
        }
        await new Promise(requestAnimationFrame);
        frames.push(read());
        return frames;
      });
    const closing = await fold();
    const opening = await fold();
    for (const steps of [closing, opening.reverse()]) {
      expect(steps.length).toBeGreaterThan(4);
      for (const key of ["left", "width", "design", "input"]) {
        expect(Math.abs(steps[0][key] - steps[1][key])).toBeLessThan(1);
        expect(Math.abs(steps.at(-1)[key] - steps.at(-2)[key])).toBeLessThan(1);
        expect(Math.abs(steps[0][key] - closing[0][key])).toBeLessThan(1);
      }
      expect(steps.at(-1).width).toBeGreaterThan(steps[0].width);
      expect(
        steps.filter((s) => s.width > steps[0].width + 1 && s.width < steps.at(-1).width - 1).length
      ).toBeGreaterThan(1);
      for (let i = 1; i < steps.length; i++) {
        expect(steps[i].gap).toBeCloseTo(7, 0);
        expect(steps[i].width).toBeGreaterThanOrEqual(steps[i - 1].width - 1);
      }
    }
  });
});

test("放大设计稿时侧栏仍能连续收放和反向，画板、工具栏和目录一起移动", async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 892 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await withPanels(page, async () => {
    await page.locator("[data-studio=expand]").click();
    await expect(page.locator("#work-entry")).not.toHaveAttribute("data-design-zoom");
    await page.addStyleTag({ content: ":root { --motion-fold: 1600ms !important; }" });
    const sample = (action) =>
      page.evaluate(async (action) => {
        const read = () =>
          [
            "#new-conversation .ui-icon",
            ".prototype-head .prototype-mark",
            ".prototype-dock",
            ".prototype-world [data-shape=board]"
          ].map((sel) => document.querySelector(sel).getBoundingClientRect().left);
        const before = read();
        if (action === "press") document.querySelector("#sidebar-toggle").click();
        else window.dispatchEvent(new Event("resize"));
        const after = read();
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        return {
          before,
          after: action === "press" ? after : read(),
          state: document.body.dataset.layoutAnimating
        };
      }, action);
    const expectContinuous = ({ before, after }) => {
      after.forEach((x, i) => expect(Math.abs(x - before[i])).toBeLessThan(2));
    };
    const collapse = await sample("press");
    expect(collapse.state).toBe("fold-in");
    expectContinuous(collapse);
    const rail = (await sample("finish")).after;
    const expand = await sample("press");
    expect(expand.state).toBe("fold-out");
    expectContinuous(expand);
    await expect
      .poll(async () => (await page.locator(".prototype-dock").boundingBox()).x)
      .toBeGreaterThan(rail[2] + 8);
    const reverse = await sample("press");
    expect(reverse.state).toBe("fold-in");
    expectContinuous(reverse);
    for (const [i, x] of reverse.before.entries()) {
      expect(x).toBeGreaterThan(Math.min(rail[i], collapse.before[i]));
      expect(x).toBeLessThan(Math.max(rail[i], collapse.before[i]));
    }
    await sample("finish");
    await sample("press");
    const restored = await sample("finish");
    expectContinuous({ before: collapse.before, after: restored.after });
    await expect(page.locator("#work-entry")).toHaveAttribute("data-panel-focus", "design");
    await expect(page.locator(".prototype-world [data-shape=board]")).toHaveCount(4);
    await expect(page.locator(".sidebar-fold")).toHaveCount(0);
  });
});

async function checkDirectoryCorner(page) {
  // Put the blank area between the heading and the project picker under the corner.
  await page.locator("[data-studio-zoom]").click();
  await expect(page.locator("[data-studio-zoom]")).toHaveText("100%");
  const board = page.locator('.prototype-world [data-layer="home"]');
  const box = await board.boundingBox();
  const field = await page.locator(".work-field").boundingBox();
  const x = Math.round(field.x + field.width);
  const y = Math.round(field.y);
  await page.mouse.move(800, 400);
  await page.mouse.wheel(Math.round(box.x - x + 580), Math.round(box.y - y + 24));
  await expect.poll(async () => Math.abs((await board.boundingBox()).x - x + 580)).toBeLessThan(1);
  const { data, width } = PNG.sync.read(
    await page.screenshot({ scale: "css", clip: { x: x - 28, y: y - 14, width: 40, height: 46 } })
  );
  const pixel = (dx, dy) => data.readUInt32BE(((dy + 14) * width + dx + 28) * 4);
  const tint = pixel(-20, 4);
  expect(tint).not.toBe(pixel(8, 4));
  expect(pixel(-3, -3)).toBe(tint);
  expect(pixel(-12, -12)).not.toBe(tint);
  const colors = new Set();
  for (let row = 0; row < 32; row++) for (let col = -28; col < 0; col++) colors.add(pixel(col, row));
  expect([...colors]).toEqual([tint]);
}

test("画板移入会话列表时底色均匀，点阵和顶部圆角底色不盖住画板", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("formicand.appearance", "ecosia"));
  await withPanels(page, async () => {
    await page.locator("[data-studio=expand]").click();
    await checkDirectoryCorner(page);
  });
});

test("多栏会话与目录无竖线，全屏点阵跨过目录边缘并跟随平移和缩放", async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 892 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    localStorage.setItem("formicand.appearance", "dark");
    localStorage.setItem("formicand.sidebar-share", String(273 / 1512));
  });
  const other = await startConfiguredDashboard();
  const queen = await pairComputers(page, {
    others: [{ id: OFFICE, name: "公司电脑", dashboard: other, system: "windows" }]
  });
  try {
    await withPanels(page, async () => {
      const pane = page.locator("#work-entry");
      const edge = Math.round((await pane.boundingBox()).x);
      const band = async () =>
        PNG.sync.read(
          await page.screenshot({ scale: "css", clip: { x: edge - 90, y: 530, width: 124, height: 115 } })
        );
      const checkSeam = async () => {
        const { data } = await band();
        const values = new Set();
        for (let x = 84; x < 98; x++) values.add(data.readUInt32BE(x * 4));
        expect(values.size).toBe(1);
      };
      const toggle = () =>
        page.locator(".work-field-cover").evaluate((cover) => {
          document.querySelector("[data-studio=expand]").click();
          const [fade] = cover.getAnimations();
          if (!fade) return [];
          const { duration } = fade.effect.getTiming();
          fade.pause();
          const samples = [0, 0.1, 0.25, 0.5, 0.75, 1].map((part) => {
            fade.currentTime = duration * part;
            return 1 - Number(getComputedStyle(cover).opacity);
          });
          fade.finish();
          return samples;
        });
      await checkSeam();
      const enter = await toggle();
      expect(enter[0]).toBe(0);
      expect(enter.some((value) => value > 0 && value < 1)).toBe(true);
      expect(enter).toEqual(enter.toSorted((a, b) => a - b));
      expect(enter.at(-1)).toBe(1);
      const grid = async () => {
        const { data, width, height } = await band();
        const lit = (x, y) => data[(y * width + x) * 4] > 46;
        const rows = (start, end) =>
          Array.from({ length: height }, (_, y) => y).filter((y) => {
            for (let x = start; x < end; x++) if (lit(x, y)) return true;
            return false;
          });
        const left = rows(0, 90);
        const right = rows(92, width);
        expect(left.length).toBeGreaterThan(3);
        expect(left).toEqual(right);
        // A grid with the right pitch but the wrong origin will have a
        // short or long interval precisely where the two surfaces meet.
        const columns = [];
        for (let x = 0; x < width; x++)
          if (left.some((y) => lit(x, y)) && x - (columns.at(-1) ?? -3) > 2) columns.push(x);
        const gaps = columns.slice(1).map((x, i) => x - columns[i]);
        expect(columns.length).toBeGreaterThan(4);
        expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(2);
        return left;
      };
      await expect.poll(() => pane.getAttribute("data-design-zoom")).toBeNull();
      const before = await grid();
      await page.locator("[data-studio=minus]").click();
      const zoomed = await grid();
      expect(zoomed).not.toEqual(before);
      await page.mouse.move(900, 400);
      await page.mouse.wheel(17, 53);
      await expect.poll(grid).not.toEqual(zoomed);
      // Pan the actual artboard below the directory. Its pixels must remain
      // visible but attenuated, and the list must still receive the click.
      const board = page.locator('.prototype-world [data-layer="home"]');
      const box = await board.boundingBox();
      await page.mouse.wheel(Math.round(box.x - edge + 156), Math.round(box.y - 500));
      await expect.poll(async () => (await board.boundingBox()).x).toBeLessThan(edge - 145);
      const under = await band();
      const channel = (x) => under.data[(under.width * 14 + x) * 4];
      expect(channel(30)).toBeGreaterThan(46);
      expect(channel(30)).toBeLessThan(130);
      expect(channel(110)).toBeGreaterThan(170);
      expect(
        await page.evaluate(
          (x) => Boolean(document.elementFromPoint(x, 544).closest(".sidebar-scroll")),
          edge - 60
        )
      ).toBe(true);
      await checkDirectoryCorner(page);
      const exit = await toggle();
      expect(exit[0]).toBe(1);
      expect(exit.some((value) => value > 0 && value < 1)).toBe(true);
      expect(exit).toEqual(exit.toSorted((a, b) => b - a));
      expect(exit.at(-1)).toBe(0);
      await expect.poll(() => pane.getAttribute("data-design-zoom")).toBeNull();
      await checkSeam();
    });
  } finally {
    queen.close();
    await other.stop();
  }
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
      expect(
        await page.locator(".work-field").evaluate((el) => el.getAnimations({ subtree: true }).length)
      ).toBe(0);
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

test("会话在并排与堆叠之间切换时保持跟底，主动上滚后不再跟随", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const resize = (width) => page.setViewportSize({ width, height: 810 });
  await resize(1512);
  await withPanels(
    page,
    async () => {
      const scroll = page.locator("#conversation");
      const desk = page.locator("#work-entry");
      const gap = () => scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
      await page.evaluate(() => document.fonts.ready);
      await scroll.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await resize(752);
      await expect(desk).toHaveAttribute("data-stacked");
      await expect.poll(gap).toBeLessThanOrEqual(1);
      await resize(1180);
      await expect(desk).not.toHaveAttribute("data-stacked");
      await expect.poll(gap).toBeLessThanOrEqual(1);
      await resize(1360);
      await expect.poll(gap).toBeLessThanOrEqual(1);
      await scroll.evaluate((el) => (el.scrollTop = 180));
      await expect.poll(gap).toBeGreaterThan(500);
      await resize(752);
      await expect(desk).toHaveAttribute("data-stacked");
      await expect.poll(gap).toBeGreaterThan(500);
    },
    "沿途逐一核对天气、接驳和路况。".repeat(450)
  );
});

test("收起文件时跳到长回复中的段落，下一帧换行后仍对准段首", async ({ page }) => {
  await page.setViewportSize({ width: 1490, height: 810 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const paragraphs = "沿途逐一核对天气、接驳和路况。".repeat(96);
  await withPanels(
    page,
    async () => {
      const marker = page.locator("#conversation").getByText("第二天的安排。", { exact: true });
      await page.locator("[data-dismiss-panel=task]").click();
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.evaluate(() => document.fonts.ready);
      const y = await marker.evaluate((node) => {
        const desk = document.querySelector("#work-entry");
        desk.querySelector("#artifact-drawer [data-close]").click();
        const grid = desk.getAnimations().find((a) => a.effect.getKeyframes()[0].gridTemplateColumns);
        node.scrollIntoView({ block: "start" });
        const top = node.getBoundingClientRect().top;
        // Advance the split before Chromium delivers the queued scroll event.
        grid.currentTime = grid.effect.getTiming().duration / 4;
        return top;
      });
      await expect(page.locator("[data-side-reveal]")).toHaveCount(0);
      expect(Math.abs((await marker.boundingBox()).y - y)).toBeLessThan(2);
    },
    paragraphs + "\n\n第二天的安排。\n\n" + paragraphs
  );
});

async function jumpDuringSplit(marker, button) {
  await marker.evaluate(async (node, selector) => {
    await document.fonts.ready;
    node.closest("#conversation").scrollTop = 0;
    await new Promise(requestAnimationFrame);
    document.querySelector(selector).click();
    const desk = node.closest("#work-entry");
    const grid = desk.getAnimations().find((a) => a.effect.getKeyframes()[0].gridTemplateColumns);
    node.scrollIntoView({ block: "start" });
    grid.currentTime = grid.effect.getTiming().duration / 4;
  }, button);
}

for (const width of [1490, 1120, 980]) {
  test(`打开设计稿时长回复只按目标栏宽换行一次，首行沿原来的左边缘开始移动（${width}px）`, async ({
    page
  }) => {
    await page.addInitScript(() => localStorage.setItem("formicand.sidebar-share", String(273 / 1512)));
    await page.setViewportSize({ width: 1490, height: 810 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await withPanels(
      page,
      async () => {
        await page.locator("[data-dismiss-panel=task]").click();
        if (width === 1490) await page.locator("#artifact-drawer [data-close]").click();
        await page.locator("#designs-pane-toggle").click();
        await expect(page.locator("#design-pane")).toBeHidden();
        if (width !== 1490) {
          await page.setViewportSize({ width, height: 810 });
          await expect(page.locator("#conversation-sidebar")).toBeHidden();
        }
        await page.emulateMedia({ reducedMotion: "no-preference" });
        const paragraph = page.locator("#conversation .markdown-body p").first();
        const samples = await paragraph.evaluate(async (node) => {
          await document.fonts.ready;
          const measure = () => {
            const { left, width, height } = node.getBoundingClientRect();
            return { left, width, height };
          };
          const before = measure();
          const toggle = document.querySelector("#designs-pane-toggle");
          toggle.click();
          const desk = node.closest("#work-entry");
          const pane = desk.querySelector("#design-pane");
          const motion = pane.getAnimations()[0];
          const targets = [
            desk,
            pane,
            node.closest(".chat-body"),
            node.closest("#conversation"),
            desk.querySelector(".work-chat-head"),
            document.querySelector("#conversation-sidebar")
          ];
          const animations = () =>
            targets
              .flatMap((element) => element.getAnimations())
              .filter((animation) => animation.timeline === document.timeline);
          const duration = motion.effect.getTiming().duration;
          const seek = (part) => {
            for (const a of animations()) {
              a.pause();
              a.currentTime = duration * part;
            }
            return measure();
          };
          const frames = [0, 0.15, 0.45, 0.99].map(seek);
          for (const a of animations()) a.play();
          await motion.finished;
          const after = measure();
          toggle.click();
          seek(0.5);
          const edge = () => node.closest("#conversation-pane").getBoundingClientRect().left;
          const halfway = edge();
          toggle.click();
          seek(0);
          const jump = Math.abs(edge() - halfway);
          for (const a of animations()) a.finish();
          return { before, frames, after, jump };
        });
        const { before, frames, after } = samples;
        expect(samples.jump).toBeLessThan(1);
        expect(Math.abs(before.left - frames[0].left)).toBeLessThan(1);
        expect(before.width).toBeGreaterThan(after.width);
        expect(frames[1].left).toBeLessThan(Math.max(before.left, after.left));
        expect(frames[1].left).toBeGreaterThan(Math.min(before.left, after.left));
        for (const frame of frames) {
          expect(Math.abs(frame.width - after.width)).toBeLessThan(1);
          expect(frame.height).toBe(after.height);
        }
      },
      "沿途逐一核对天气、接驳和路况。".repeat(380)
    );
  });
}

test("点莫比乌斯环打开设计稿时，跳转的段落随标题移到阅读区顶部", async ({ page }) => {
  await page.setViewportSize({ width: 1490, height: 810 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const text = "沿途逐一核对天气、接驳和路况。".repeat(96);
  await withPanels(
    page,
    async () => {
      await page.locator("[data-dismiss-panel=task]").click();
      await page.locator("#artifact-drawer [data-close]").click();
      await page.locator("#designs-pane-toggle").click();
      await expect(page.locator("#design-pane")).toBeHidden();
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const scroll = page.locator("#conversation");
      const marker = scroll.getByText("下半段安排。", { exact: true });
      await jumpDuringSplit(marker, "#designs-pane-toggle");
      await expect(page.locator("#work-entry")).not.toHaveAttribute("data-design-reveal");
      expect(Math.abs((await marker.boundingBox()).y - (await scroll.boundingBox()).y)).toBeLessThan(2);
    },
    text + "\n\n下半段安排。\n\n" + text.repeat(2)
  );
});

test("收起文件时跳向下方段落，即便中途触底也不弹回原来的开头", async ({ page }) => {
  await page.setViewportSize({ width: 1490, height: 810 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const text = "沿途逐一核对天气、接驳和路况。".repeat(96);
  await withPanels(
    page,
    async () => {
      await page.locator("[data-dismiss-panel=task]").click();
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const marker = page.locator("#conversation").getByText("下半段安排。", { exact: true });
      await jumpDuringSplit(marker, "#artifact-drawer [data-close]");
      await expect(page.locator("[data-side-reveal]")).toHaveCount(0);
      await expect(marker).toBeInViewport({ ratio: 1 });
    },
    text + "\n\n下半段安排。\n\n" + text.slice(0, 700)
  );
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
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const roundTrip = async () => {
        const toggle = page.locator("#designs-pane-toggle");
        await toggle.click();
        await expect(page.locator("#design-pane")).toBeHidden();
        await toggle.click();
        await expect(page.locator("#work-entry")).not.toHaveAttribute("data-design-reveal");
      };
      await roundTrip();
      await expect.poll(gap).toBeLessThanOrEqual(1);
      await page.locator("[data-dismiss-panel=task]").click();
      await file.locator("[data-close]").click();
      await marker.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await roundTrip();
      await check();
    },
    paragraphs + "\n\n正在阅读第二天的安排。\n\n" + paragraphs
  );
});
