import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "./renderer-test.js";
import { startDashboard } from "../test/dashboard-fixture.mjs";
import { maestroPrograms, lines } from "../test/fixtures/local-agent.mjs";

test("a conversation with no API Key switches Maestro between Codex, Claude Code and agy", async ({
  page
}) => {
  test.setTimeout(120000);
  const home = await mkdtemp(join(tmpdir(), "maestro-composer-"));
  const programs = await maestroPrograms(home);
  const dashboard = await startDashboard({
    ...programs,
    config: {
      ...programs.config,
      roleModels: { version: 1, host: { main: { profileId: "local:codex#mini" } } }
    }
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(dashboard.base);
    const trigger = page.locator("#model-select");
    const menu = page.locator("#model-menu");
    await expect(trigger.locator(".model-name")).toHaveText("Mini", { timeout: 20000 });
    const tasks = new Set();
    for (const [program, model] of [
      ["codex", "mini"],
      ["claude", "sonnet"],
      ["antigravity", "pro"]
    ]) {
      const profileId = "local:" + program + "#" + model;
      await trigger.click();
      await menu.locator('[data-source="local:' + program + '"]').click();
      await menu.locator('[data-profile="' + profileId + '"]').click();
      await menu.locator('[data-thinking-level="high"]').click();
      await page.keyboard.press("Escape");
      await expect(trigger.locator(".reasoning-name")).toHaveText("高");
      await page.locator("#composer-input").fill("MAESTRO_CHECK " + program);
      const sent = page.waitForRequest(
        (request) => request.method() === "POST" && /\/api\/tasks\/[^/]+\/run$/.test(request.url())
      );
      await page.locator("#send-button").click();
      const request = await sent;
      tasks.add(request.url());
      expect(request.postDataJSON()).toMatchObject({ model, profileId, thinkingLevel: "high" });
      await expect(page.locator("#conversation")).toContainText("Maestro reply from " + program, {
        timeout: 30000
      });
      // A streamed answer is visible while the current program can still receive interjections.
      await expect(page.locator("#send-button")).toHaveAccessibleName("发送");
      await expect(page.locator("#composer-input")).toBeEditable();
    }
    expect(tasks.size).toBe(1);
    const calls = await lines(join(home, "calls.jsonl"));
    const prompts = calls.filter((row) => row.kind === "prompt");
    expect(prompts).toHaveLength(3);
    expect(prompts[0].effectiveEffort).toBe("high");
    expect(prompts[1].text).toContain("Maestro reply from codex");
    expect(prompts[2].text).toContain("Maestro reply from claude");
    expect(prompts[2].effort).toBe("high");
    expect(errors).toEqual([]);
  } finally {
    await dashboard.stop();
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
});
