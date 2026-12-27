import { test, expect } from "./renderer-test.js";
import { startConfiguredDashboard } from "../test/dashboard-fixture.mjs";
import { readTaskRecord, writeTaskRecord } from "../test/task-record-fixture.mjs";
import { HERE, pairComputers } from "./computers-fixture.js";
import { createTask, markTaskRunning } from "./p45-work-helpers.js";
import { openSettings, closeSettings } from "./settings-helper.js";

test.beforeEach(async ({ page }) => {
  // Exercise the actual decoder and media policy without sending sound to the test machine.
  await page.addInitScript(() => {
    window.clips = [];
    window.started = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      window.started.push(new URL(this.src).pathname);
      this.muted = true;
      this.addEventListener("ended", () => window.clips.push(new URL(this.currentSrc).pathname));
      return play.call(this);
    };
  });
});

test("a workspace result stays quiet while its delegated work is open in Queen", async ({ page }) => {
  const dashboard = await startConfiguredDashboard();
  const queen = await pairComputers(page, { others: [] });
  try {
    const taskId = "delegated";
    await createTask(page, dashboard, { taskId, goal: "委派任务", projectId: dashboard.projectId });
    await markTaskRunning(dashboard, { taskId, runId: "run-away" });
    await page.goto(dashboard.base);
    await page.locator("[data-pa-open]").click();
    const panel = page.locator("#queen-pane");
    await expect(panel.getByRole("tab", { name: "动态" })).toBeVisible();
    const at = new Date().toISOString();
    const work = {
      kind: "maestro",
      id: "mirror",
      taskId,
      origin: "another",
      runId: "work-run",
      computer: HERE,
      computerName: "本机",
      online: true,
      title: "委派任务",
      state: "working",
      createdAt: at,
      updatedAt: at,
      steps: [],
      versions: [],
      questions: []
    };
    queen.say({ type: "works", works: [work] });
    await panel.locator('[data-queen-job="mirror"]').click();
    await expect(panel.locator("[data-queen-back]")).toBeVisible();
    const task = await readTaskRecord(dashboard.workspaceRoot, taskId);
    await writeTaskRecord(dashboard.workspaceRoot, taskId, { ...task, status: "failed", updatedAt: at });
    await expect
      .poll(() => page.evaluate(() => window.notices.map((n) => n.taskId)), { timeout: 15000 })
      .toEqual([taskId]);
    expect(await page.evaluate(() => window.started)).toEqual([]);
    queen.say({ type: "works", delta: true, works: [{ ...work, state: "failed" }] });
    queen.say({ type: "topic-notice", conversationId: "elsewhere", reason: "reply" });
    await expect.poll(() => page.evaluate(() => window.clips)).toEqual(["/assets/sounds/dew.mp3"]);
  } finally {
    queen.close();
    await dashboard.stop();
  }
});

test("background notifications play the six bundled cues once, respect focus and remember mute", async ({
  page
}) => {
  const at = new Date().toISOString();
  let seq = 0;
  function turn(id, text) {
    const message = { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" };
    return [
      { type: "message", id, seq: ++seq, source: { from: "owner", via: "client" }, text: "进度如何？", at },
      { type: "activity", id, seq: ++seq, record: { type: "message_end", message, occurredAt: at } },
      { type: "settled", id, seq: ++seq, at }
    ];
  }
  const dashboard = await startConfiguredDashboard();
  const queen = await pairComputers(page, { others: [], history: turn("old", "旧消息") });
  const expected = [];
  async function heard(name) {
    expected.push(`/assets/sounds/${name}.mp3`);
    await expect.poll(() => page.evaluate(() => window.clips)).toEqual(expected);
    expect(await page.evaluate(() => window.started)).toEqual(expected);
  }
  try {
    const taskId = "work-away";
    await createTask(page, dashboard, { taskId, goal: "后台任务", projectId: dashboard.projectId });
    await markTaskRunning(dashboard, { taskId, runId: "run-away" });
    const ready = page.waitForResponse("**/personal-agent/profile");
    await page.goto(dashboard.base);
    await ready;
    await openSettings(page);
    const toggle = page.getByRole("switch", { name: "消息提示音" });
    await expect(toggle).toBeChecked();
    const task = await readTaskRecord(dashboard.workspaceRoot, taskId);
    const now = new Date().toISOString();
    await writeTaskRecord(dashboard.workspaceRoot, taskId, {
      ...task,
      status: "completed",
      completedAt: now,
      updatedAt: now
    });
    await heard("skip");
    expect(await page.evaluate(() => window.notices.map((item) => item.taskId))).toEqual([taskId]);
    // The same computer's polled result reaches Queen after the workspace cue finished.
    queen.say({
      type: "job",
      job: { id: "mirror", state: "done", computer: HERE, taskId, steps: [], updatedAt: now }
    });

    const reply = turn("new", "已经办妥");
    reply.forEach(queen.say);
    await heard("dew");
    reply.forEach(queen.say);
    queen.say({
      type: "external-notice",
      id: "external",
      seq: ++seq,
      at,
      text: "有新评论",
      source: { from: "external", platform: "GitHub", author: "reader", location: "team/repo" }
    });
    await heard("maple");
    const proposal = {
      type: "proposal",
      proposal: { id: "p", kind: "remove_skill", name: "notes", description: "笔记" }
    };
    queen.say(proposal);
    await heard("mist");
    queen.say(proposal);
    const work = {
      compact: true,
      kind: "queen",
      id: "work",
      origin: "main",
      runId: "run",
      title: "整理文件",
      state: "working",
      createdAt: at,
      updatedAt: at,
      steps: [],
      versions: [],
      questions: []
    };
    queen.say({ type: "works", works: [{ ...work, state: "done", runId: "previous" }] });
    const update = (values) => queen.say({ type: "works", delta: true, works: [{ ...work, ...values }] });
    update({});
    const question = { state: "asking", questions: [{ id: "q", parts: [{ question: "归入哪一月？" }] }] };
    update(question);
    await heard("glint");
    update(question);
    update({ state: "failed" });
    await heard("dusk");
    update({ state: "failed" });

    await closeSettings(page);
    await page.locator("[data-pa-open]").click();
    const conversation = page.locator("#personal-agent-conversation");
    await expect(conversation).toBeVisible();
    turn("foreground", "当前话题回复").forEach(queen.say);
    await expect(conversation).toContainText("当前话题回复");
    expect(await page.evaluate(() => window.started)).toEqual(expected);
    queen.say({ type: "topic-notice", conversationId: "another", reason: "approval" });
    await heard("mist");
    await openSettings(page);
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    const reconnected = page.waitForResponse("**/personal-agent/profile");
    await page.reload();
    await reconnected;
    await openSettings(page);
    await expect(toggle).not.toBeChecked();
    turn("muted", "已静音").forEach(queen.say);
    await closeSettings(page);
    if (!(await conversation.isVisible())) await page.locator("[data-pa-open]").click();
    await expect(conversation).toContainText("已静音");
    expect(await page.evaluate(() => window.started)).toEqual([]);
  } finally {
    queen.close();
    await dashboard.stop();
  }
});
