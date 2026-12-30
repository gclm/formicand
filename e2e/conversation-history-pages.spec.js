import { fixtureRequest, test, expect } from "./renderer-test.js";
import { mkdir, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { startConfiguredDashboard } from "../test/dashboard-fixture.mjs";

function turn(index) {
  const timestamp = 1700000000000 + index * 2000;
  const user = { role: "user", id: "u" + index, content: "Question " + index, timestamp };
  const answer = {
    role: "assistant",
    id: "a" + index,
    content: "Answer " + index + "\n\n" + "Paragraph. ".repeat(100),
    timestamp: timestamp + 100,
    stopReason: "stop"
  };
  return (
    [user, answer]
      .flatMap((message) => ["message_start", "message_end"].map((type) => JSON.stringify({ type, message })))
      .join("\n") + "\n"
  );
}

const known = (p, limit = p.limit) =>
  [
    limit,
    p.limit,
    p.stamp || "-",
    p.messageCount,
    p.eventCount,
    p.digest,
    p.oldestTime || 0,
    p.oldestRun || "-"
  ].join(";");

for (const layout of ["separate Runs", "one resident Run"]) {
  test("paging preserves every turn and the scroll anchor in " + layout, async ({ page }) => {
    const dashboard = await startConfiguredDashboard();
    try {
      const url = dashboard.base + "/api/tasks/paging";
      const created = await fixtureRequest(page, "post", dashboard.base + "/api/tasks", {
        data: { taskId: "paging", goal: "History paging", projectId: dashboard.projectId }
      });
      expect(created.ok()).toBe(true);
      const base = join(dashboard.workspaceRoot, "paging", "runs");
      const file = (i) =>
        join(
          base,
          layout === "one resident Run" ? "resident" : "r" + String(i).padStart(3, "0"),
          "runtime-output.log"
        );
      for (let i = 0; i < 32; i++) {
        const root = join(file(i), "..");
        await mkdir(root, { recursive: true });
        if (layout === "separate Runs" || i === 0)
          await writeFile(
            join(root, "run.json"),
            JSON.stringify({ createdAt: new Date(1700000000000 + i * 2000).toISOString() })
          );
        await appendFile(
          file(i),
          turn(i) + (layout === "one resident Run" ? "diagnostic".padEnd(36000, " ") + "\r\n" : "")
        );
      }
      if (layout === "separate Runs") {
        for (let i = 32; i < 47; i++) {
          const dir = join(base, "maintenance-" + i);
          await mkdir(dir);
          await writeFile(
            join(dir, "run.json"),
            JSON.stringify({ createdAt: new Date(1700000000000 + i * 2000).toISOString() })
          );
        }
      }
      const get = async (header) =>
        (
          await fixtureRequest(page, "get", url, { headers: header ? { "x-formicand-history": header } : {} })
        ).json();
      const full = await get(),
        first = await get("12");
      const users = (d) => d.messages.filter((m) => m.role === "user").map((m) => m.content);
      expect(users(first)).toEqual(users(full).slice(-12));
      expect(first.historyPage.hasMore).toBe(true);
      const idle = await get(known(first.historyPage));
      expect(idle.historyPage.mode).toBe("unchanged");
      expect(idle).not.toHaveProperty("runtimeEvents");
      const delta = await (
        await fixtureRequest(page, "get", url, {
          headers: {
            "x-formicand-history": known(first.historyPage),
            "x-formicand-detail-revision": first.metadataPatch.revision
          }
        })
      ).json();
      expect(delta.metadataPatch.base).toBe(first.metadataPatch.revision);
      expect(delta).not.toHaveProperty("task");
      expect(delta).not.toHaveProperty("messages");
      expect(delta).not.toHaveProperty("events");
      const earlier = await get(known(first.historyPage, 24));
      expect(earlier.historyPage.mode).toBe("prepend");
      expect([...users(earlier), ...users(first)]).toEqual(users(full).slice(-24));
      const last = await get(known(earlier.historyPage, 36));
      expect(last.historyPage.hasMore).toBe(false);
      expect([...last.runtimeEvents, ...earlier.runtimeEvents, ...first.runtimeEvents]).toEqual(
        full.runtimeEvents
      );
      expect([...last.messages, ...earlier.messages, ...first.messages]).toEqual(full.messages);

      await page.goto(dashboard.base);
      const scroll = page.locator("#conversation");
      await expect(scroll.locator(".chat-message.user")).toHaveCount(12);
      await expect(scroll).toContainText("Question 31");
      const incoming = page.waitForResponse(
        (r) => r.url() === url && r.request().headers()["x-formicand-history"]?.startsWith("24;")
      );
      const before = await scroll.evaluate((node) => {
        node.scrollTop = 0;
        const user = node.querySelector(".chat-message.user");
        return { key: user.dataset.historyMessage, top: user.getBoundingClientRect().top };
      });
      await incoming;
      await expect(scroll.locator(".chat-message.user")).toHaveCount(24);
      const after = await scroll.locator('[data-history-message="' + before.key + '"]').boundingBox();
      expect(Math.abs(after.y - before.top)).toBeLessThan(3);
      const secondAnchor = await scroll.evaluate((node) => {
        node.scrollTop = 0;
        const user = node.querySelector(".chat-message.user");
        return { key: user.dataset.historyMessage, top: user.getBoundingClientRect().top };
      });
      await expect(scroll.locator(".chat-message.user")).toHaveCount(32);
      // Let the virtual list finish hydrating the new viewport before measuring it.
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      );
      const restored = scroll.locator('[data-history-message="' + secondAnchor.key + '"]');
      await expect
        .poll(async () => Math.abs((await restored.boundingBox())?.y - secondAnchor.top))
        .toBeLessThan(3);
      await expect(page.locator("#earlier-conversation")).toBeHidden();
      await appendFile(file(31), turn(32));
      const changed = await get(known(first.historyPage));
      expect(changed.historyPage.mode).not.toBe("unchanged");
      const afterAppend =
        changed.historyPage.mode === "append" ? [...users(first), ...users(changed)] : users(changed);
      expect(afterAppend).toEqual([...users(first), "Question 32"]);
    } finally {
      await dashboard.stop();
    }
  });
}

async function switchingFixture(page, count) {
  const dashboard = await startConfiguredDashboard();
  try {
    for (const taskId of ["empty", "reading"]) {
      const created = await fixtureRequest(page, "post", dashboard.base + "/api/tasks", {
        data: { taskId, goal: taskId, projectId: dashboard.projectId }
      });
      expect(created.ok()).toBe(true);
    }
    const run = join(dashboard.workspaceRoot, "reading", "runs", "resident");
    await mkdir(run, { recursive: true });
    await writeFile(
      join(run, "run.json"),
      JSON.stringify({ createdAt: new Date(1700000000000).toISOString() })
    );
    const log = join(run, "runtime-output.log");
    await writeFile(log, Array.from({ length: count }, (_, i) => turn(i)).join(""));
    await page.goto(dashboard.base + "/?task=empty");
    const select = (id) => page.locator(`.conversation-item[data-task="${id}"]`).click();
    await expect(page.locator("#conversation .welcome-empty")).toBeVisible();
    return { dashboard, log, select };
  } catch (error) {
    await dashboard.stop();
    throw error;
  }
}

test("switching back restores the loaded page and reading position while checking for new replies", async ({
  page
}) => {
  const { dashboard, log, select } = await switchingFixture(page, 32);
  const scroll = page.locator("#conversation");
  const users = scroll.locator(".chat-message.user");
  const gate = Promise.withResolvers();
  try {
    await select("reading");
    await expect(users).toHaveCount(12);
    await scroll.evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect(users).toHaveCount(24);
    const marker = users.filter({ hasText: "Question 15" });
    await marker.evaluate((node) => node.scrollIntoView({ block: "center" }));
    await expect(marker).toBeInViewport();
    const before = (await marker.boundingBox()).y;
    await select("empty");
    await expect(scroll.locator(".welcome-empty")).toBeVisible();
    await appendFile(log, turn(32));
    const requested = Promise.withResolvers();
    await page.route("**/api/tasks/reading", async (route) => {
      requested.resolve(route.request().headers());
      await gate.promise;
      await route.continue();
    });
    await select("reading");
    const headers = await requested.promise;
    await expect(marker).toBeInViewport({ timeout: 2000 });
    await expect(scroll.locator("[data-history-loading]")).toHaveCount(0);
    await expect(users).toHaveCount(24);
    expect(Math.abs((await marker.boundingBox()).y - before)).toBeLessThan(3);
    expect(headers["x-formicand-history"]).toMatch(/^24;24;/);
    expect(headers["x-formicand-detail-revision"]).toBeTruthy();
    gate.resolve();
    await expect(users.last()).toContainText("Question 32");
    await expect(users).toHaveCount(25);
    await expect.poll(async () => Math.abs((await marker.boundingBox()).y - before)).toBeLessThan(3);
  } finally {
    gate.resolve();
    await dashboard.stop();
  }
});

test("rapid navigation shares a pending read and shows the target without fading its history", async ({
  page
}) => {
  const { dashboard, select } = await switchingFixture(page, 4);
  const gate = Promise.withResolvers();
  try {
    let count = 0;
    await page.route("**/api/tasks/reading", async (route) => {
      count++;
      await gate.promise;
      await route.continue();
    });
    await page.evaluate(() => {
      const scroll = document.querySelector("#conversation");
      const animate = scroll.animate.bind(scroll);
      window.historyFades = 0;
      scroll.animate = (frames, options) => {
        if (frames[0]?.opacity === 0) window.historyFades++;
        return animate(frames, options);
      };
    });
    await select("reading");
    await expect.poll(() => count).toBe(1);
    await select("empty");
    await expect(page.locator("#conversation .welcome-empty")).toBeVisible();
    await select("reading");
    await expect(page.locator("#conversation [data-history-loading]")).toBeAttached();
    gate.resolve();
    await expect(page.locator("#conversation")).toContainText("Answer 3");
    expect(count).toBe(1);
    expect(await page.evaluate(() => window.historyFades)).toBe(0);
  } finally {
    gate.resolve();
    await dashboard.stop();
  }
});

test("a rewritten reply replaces the cached transcript once without moving a reader who scrolled during validation", async ({
  page
}) => {
  const { dashboard, log, select } = await switchingFixture(page, 10);
  const scroll = page.locator("#conversation");
  const gate = Promise.withResolvers();
  try {
    await select("reading");
    await expect(scroll).toContainText("Answer 9");
    await select("empty");
    await expect(scroll.locator(".welcome-empty")).toBeVisible();
    await writeFile(
      log,
      Array.from({ length: 10 }, (_, i) => turn(i))
        .join("")
        .replaceAll("Answer 9", "Revised reply")
    );
    await page.route("**/api/tasks/reading", async (route) => {
      await gate.promise;
      await route.continue();
    });
    await select("reading");
    await expect(scroll).toContainText("Answer 9");
    const marker = scroll.locator(".chat-message.user").filter({ hasText: "Question 4" });
    await marker.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const before = (await marker.boundingBox()).y;
    gate.resolve();
    await expect(scroll).toContainText("Revised reply");
    await expect(scroll).not.toContainText("Answer 9");
    await expect(scroll.locator(".chat-message.user")).toHaveCount(10);
    await expect.poll(async () => Math.abs((await marker.boundingBox()).y - before)).toBeLessThan(3);
  } finally {
    gate.resolve();
    await dashboard.stop();
  }
});

test("renaming a conversation preserves the first frame and checks the existing page", async ({ page }) => {
  const { dashboard, select } = await switchingFixture(page, 4);
  const scroll = page.locator("#conversation");
  try {
    await select("reading");
    await expect(scroll).toContainText("Answer 3");
    await select("empty");
    await expect(scroll.locator(".welcome-empty")).toBeVisible();
    const url = dashboard.base + "/api/tasks/reading";
    const renamed = await fixtureRequest(page, "patch", url, { data: { title: "New title" } });
    expect(renamed.ok()).toBe(true);
    await expect(page.locator('.conversation-item[data-task="reading"]')).toContainText("New title");
    const request = page.waitForRequest(url);
    const firstFrame = await page.evaluate(() => {
      document.querySelector('.conversation-item[data-task="reading"]').click();
      return new Promise((resolve) =>
        requestAnimationFrame(() => {
          const node = document.querySelector("#conversation");
          resolve({ text: node.textContent, loading: !!node.querySelector("[data-history-loading]") });
        })
      );
    });
    expect(firstFrame.loading).toBe(false);
    expect(firstFrame.text).toContain("Answer 3");
    expect((await request).headers()["x-formicand-history"]).toMatch(/^12;12;/);
    await expect(scroll).toContainText("Answer 3");
  } finally {
    await dashboard.stop();
  }
});

test("hover prepares only the intended conversation and a click shares the result", async ({ page }) => {
  const { dashboard, select } = await switchingFixture(page, 4);
  try {
    const row = page.locator('.conversation-item[data-task="reading"]');
    const requests = [];
    const url = dashboard.base + "/api/tasks/reading";
    page.on("request", (request) => {
      if (request.url() === url) requests.push(request);
    });
    await row.dispatchEvent("pointerover", { pointerType: "mouse" });
    await row.dispatchEvent("pointerout", { pointerType: "mouse" });
    await page.waitForTimeout(220);
    expect(requests).toHaveLength(0);
    const loaded = page.waitForResponse(url, { timeout: 3000 });
    await row.hover();
    await loaded;
    await expect(page.locator("#conversation .welcome-empty")).toBeVisible();
    await select("reading");
    await expect(page.locator("#conversation")).toContainText("Answer 3");
    expect(requests).toHaveLength(1);
  } finally {
    await dashboard.stop();
  }
});

for (const status of [401, 403, 404, 410]) {
  test(`rejected history validation (${status}) removes the cached reply and preserves the draft`, async ({
    page
  }) => {
    const { dashboard, select } = await switchingFixture(page, 4);
    const scroll = page.locator("#conversation");
    const input = page.locator("#composer-input");
    const gate = Promise.withResolvers();
    try {
      await select("reading");
      await expect(scroll).toContainText("Answer 3");
      await input.fill("draft for this conversation");
      await select("empty");
      await expect(scroll.locator(".welcome-empty")).toBeVisible();
      const url = dashboard.base + "/api/tasks/reading";
      await page.route(
        url,
        async (route) => {
          await gate.promise;
          await route.fulfill({ status, json: { error: "History refused" } });
        },
        { times: 1 }
      );
      await select("reading");
      await expect(scroll).toContainText("Answer 3");
      gate.resolve();
      if (status === 401) await expect(page.locator("[data-backend-banner-action]")).toHaveText("重新授权");
      else await expect(scroll).toContainText("History refused");
      await expect(scroll.locator(".chat-message")).toHaveCount(0, { timeout: 2500 });
      await expect(scroll).not.toContainText("Answer 3");
      const next = page.waitForRequest(url);
      if (status === 401) await page.locator("[data-backend-banner-action]").click();
      else await scroll.getByRole("button", { name: "重试" }).click();
      expect((await next).headers()["x-formicand-history"]).toBe("12");
      await expect(scroll).toContainText("Answer 3");
      await expect(input).toHaveValue("draft for this conversation");
    } finally {
      gate.resolve();
      await dashboard.stop();
    }
  });
}

test("a catalog outage preserves expanded history, reading position and further paging", async ({ page }) => {
  await page.route("**/api/events/stream*", (route) => route.abort());
  await page.clock.install();
  const { dashboard, select } = await switchingFixture(page, 32);
  const scroll = page.locator("#conversation");
  const users = scroll.locator(".chat-message.user");
  const banner = page.locator("#connection-state");
  const url = dashboard.base + "/api/tasks";
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await select("reading");
    await expect(users).toHaveCount(12);
    await scroll.evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect(users).toHaveCount(24);
    const marker = users.filter({ hasText: "Question 15" });
    await marker.evaluate((node) => node.scrollIntoView({ block: "center" }));
    const before = (await marker.boundingBox()).y;
    await page.route(url, (route) => route.abort(), { times: 1 });
    await page.clock.fastForward(4000);
    await expect(banner).toContainText("连接中断");
    await page.clock.fastForward(4000);
    await expect(banner).toBeHidden();
    const refreshed = page.waitForResponse(url + "/reading");
    await page.clock.fastForward(15000);
    const response = await refreshed;
    await response.finished();
    expect(response.request().headers()["x-formicand-history"]).toMatch(/^24;24;/);
    await expect(users).toHaveCount(24);
    await expect(marker).toBeInViewport();
    expect(Math.abs((await marker.boundingBox()).y - before)).toBeLessThan(3);
    await scroll.evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect(users).toHaveCount(32);
    await scroll.evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect(users.first()).toContainText("Question 0");
    expect(errors).toEqual([]);
  } finally {
    await dashboard.stop();
  }
});
