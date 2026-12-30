import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startConfiguredDashboard } from "../test/dashboard-fixture.mjs";
import { isolatedOmniEnv, seed } from "../test/fixtures/session-import.mjs";
import { expect, fixtureRequest, test } from "./renderer-test.js";
import { openSettings, expectNoHorizontalOverflow } from "./settings-helper.js";

const prepared = existsSync(
  new URL("../dist/src/omnisession-bin/omni" + (process.platform === "win32" ? ".exe" : ""), import.meta.url)
);

test("Tools imports a whole new project and selected sessions in an existing one", async ({ page }) => {
  test.skip(!prepared, "npm run prepare:omnisession");
  const home = await realpath(await mkdtemp(join(tmpdir(), "formicand-import-ui-")));
  const d = await startConfiguredDashboard({ defaultProject: false, env: isolatedOmniEnv(home) });
  try {
    const first = join(home, "Atlas"),
      second = join(home, "Tide");
    await mkdir(first);
    await mkdir(second);
    seed(home, first, { provider: "claude", messages: ["分享链接", "分享完成"] });
    seed(home, first, { provider: "codex", zstd: true, messages: ["离线地图", "已完成缓存"] });
    seed(home, second, { provider: "antigravity", messages: ["月报", "月报已生成"] });
    seed(home, second, { provider: "claude", messages: ["周报", "周报已生成"] });
    await fixtureRequest(page, "post", d.base + "/api/projects", {
      data: { projectName: "Atlas", projectDirectory: first }
    });
    await page.goto(d.base);
    const settings = await openSettings(page, "tools");
    const trigger = settings.getByRole("button", { name: "导入会话" });
    await expect(page.locator("[data-import-open]")).toHaveCount(1);
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "导入会话" });
    const firstGroup = dialog.locator(".import-project").filter({ hasText: "Atlas" });
    const secondGroup = dialog.locator(".import-project").filter({ hasText: "Tide" });
    await expect(secondGroup).toContainText("将新建");
    await secondGroup.locator("[data-group]").check();
    if (!(await firstGroup.locator("[data-preview]").count()))
      await firstGroup.locator("[data-toggle]").first().click();
    await firstGroup.getByRole("checkbox", { name: "离线地图" }).check();
    await expect(firstGroup.locator("[data-group]")).toHaveJSProperty("indeterminate", true);
    await expect(dialog.locator("[data-total]")).toContainText("已选 3 个会话");
    await dialog.getByRole("button", { name: "Codex", exact: true }).click();
    await expect(secondGroup).toHaveCount(0);
    await expect(dialog.locator("[data-total]")).toContainText("将新建 1 个项目");
    await page.setViewportSize({ width: 390, height: 760 });
    await firstGroup.locator("[data-preview]").click();
    await expect(dialog.locator(".import-transcript")).toContainText("已完成缓存");
    await expectNoHorizontalOverflow(page, dialog);
    await dialog.locator("[data-back]").click();
    await dialog.getByRole("button", { name: "全部", exact: true }).click();
    await dialog.locator("[data-import]").click();
    await expect(dialog).toHaveCount(0, { timeout: 20000 });
    const result = await (await fixtureRequest(page, "get", d.base + "/api/tasks")).json();
    expect(result.projects.map((p) => [p.projectName, p.tasks.length])).toEqual([
      ["Atlas", 1],
      ["Tide", 2]
    ]);
    await trigger.click();
    await expect(secondGroup.locator("[data-group]")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  } finally {
    await d.stop();
    await rm(home, { recursive: true, force: true });
  }
});

test("an unavailable source folder can be previewed before a destination is available", async ({ page }) => {
  test.skip(!prepared, "npm run prepare:omnisession");
  const home = await realpath(await mkdtemp(join(tmpdir(), "formicand-import-missing-")));
  const d = await startConfiguredDashboard({ defaultProject: false, env: isolatedOmniEnv(home) });
  try {
    seed(home, join(home, "old"), { messages: ["旧目录", "原来的对话"] });
    await page.setViewportSize({ width: 390, height: 760 });
    await page.goto(d.base);
    await page.getByRole("button", { name: "打开侧栏" }).click();
    await openSettings(page, "tools");
    const trigger = page.locator("[data-import-open]");
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "导入会话" });
    await expect(dialog).toContainText("请先在侧栏添加目标项目");
    await expect(dialog.locator("[data-group]")).toBeDisabled();
    await expect(dialog.locator("[data-session]")).toBeDisabled();
    await dialog.locator("[data-preview]").click();
    await expect(dialog.locator(".import-answer")).toContainText("原来的对话");
    await expect(dialog.locator("[data-pick]")).toBeDisabled();
    await dialog.locator("[data-close]").click();
    const target = join(home, "new-directory-" + "long".repeat(20));
    await mkdir(target);
    await fixtureRequest(page, "post", d.base + "/api/projects", {
      data: { projectName: "New", projectDirectory: target }
    });
    await trigger.click();
    await dialog.locator("[data-session]").check();
    await expect(dialog.locator("[data-import]")).toBeDisabled();
    await dialog.locator("[data-destination]").selectOption({ index: 1 });
    await expectNoHorizontalOverflow(page, dialog.locator(".import-projects"));
    await dialog.locator("[data-import]").click();
    await expect(dialog).toHaveCount(0);
    const result = await (await fixtureRequest(page, "get", d.base + "/api/tasks")).json();
    expect(result.projects.map((p) => [p.projectName, p.tasks.length])).toEqual([["New", 1]]);
  } finally {
    await d.stop();
    await rm(home, { recursive: true, force: true });
  }
});

test("filtered project selection includes undrawn rows and retries only failures", async ({ page }) => {
  const home = await mkdtemp(join(tmpdir(), "formicand-import-mock-"));
  const d = await startConfiguredDashboard({ env: isolatedOmniEnv(home) });
  try {
    const sessions = Array.from({ length: 66 }, (_, i) => ({
      session: "codex:" + i,
      revision: "rev",
      provider: "codex",
      title: "Test " + i,
      directory: "/project",
      project: { action: "existing", directory: "/project", name: "Project", projectId: "known" }
    }));
    const seen = [];
    await page.route("**/api/session-import/**", async (route) => {
      const request = route.request(),
        input = request.postDataJSON();
      if (request.url().endsWith("/list"))
        return route.fulfill({
          json: { sessions: input.provider === "codex" ? sessions : [], projects: [] }
        });
      if (!request.url().endsWith("/import")) return route.abort();
      seen.push(input.session);
      if (input.session === "codex:12" && seen.length <= sessions.length)
        return route.fulfill({ status: 422, json: { error: "Fixture unavailable" } });
      return route.fulfill({ json: { taskId: "fixture" } });
    });
    await page.goto(d.base);
    await openSettings(page, "tools");
    await page.locator("[data-import-open]").click();
    const dialog = page.getByRole("dialog", { name: "导入会话" });
    await expect(dialog.locator("[data-session]")).toHaveCount(60);
    await dialog.getByRole("searchbox").fill("Test 12");
    await dialog.locator("[data-group]").check();
    await expect(dialog.locator("[data-import]")).toHaveText("导入 (1)");
    await dialog.getByRole("searchbox").clear();
    await dialog.locator("[data-group]").click();
    await expect(dialog.locator("[data-import]")).toHaveText("导入 (66)");
    await dialog.locator("[data-import]").click();
    const summary = page.getByRole("dialog", { name: "已导入 65 个会话" });
    await expect(summary.locator(".import-warning")).toContainText("Fixture unavailable");
    await expect(summary.locator(".import-error-item")).toHaveCount(1);
    await expect(summary.locator(".import-error-item")).toContainText("Test 12");
    await expect(summary.locator("[data-import]")).toHaveText("重试 (1)");
    await summary.locator("[data-import]").click();
    await expect(page.locator(".import-card")).toHaveCount(0);
    expect(seen.length).toBe(67);
    expect(new Set(seen).size).toBe(66);
    expect(seen.at(-1)).toBe("codex:12");
  } finally {
    await d.stop();
    await rm(home, { recursive: true, force: true });
  }
});
