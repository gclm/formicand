import { test, expect } from "@playwright/test";
import { join, resolve } from "node:path";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { withFileLock } from "../dist/src/storage/file-lock.js";
import { desktopSmokeEnvironment } from "../scripts/desktop-smoke-env.mjs";
import { stopNativeBackend } from "../test/native-backend-fixture.mjs";
import {
  developmentExecutable,
  launchDesktop,
  dashboardWindow,
  quitDesktop
} from "../e2e/desktop-runtime-helper.js";
import { dismissModelSetup } from "../e2e/model-provider-ui.js";

function turn(index) {
  const timestamp = 1700000000000 + index * 2000;
  const user = { role: "user", id: "u" + index, content: "Question " + index, timestamp };
  const answer = {
    role: "assistant",
    id: "a" + index,
    content: "Answer " + index,
    timestamp: timestamp + 100,
    stopReason: "stop"
  };
  return (
    [user, answer]
      .flatMap((message) => ["message_start", "message_end"].map((type) => JSON.stringify({ type, message })))
      .join("\n") + "\n"
  );
}

test("history survives an app and backend restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "formicand-nav-"));
  let native;
  test.setTimeout(120_000);
  const launch = async () =>
    launchDesktop({
      executablePath: await developmentExecutable(),
      args: ["--use-mock-keychain", resolve(".")],
      env: {
        ...desktopSmokeEnvironment({ data: root }),
        XDG_CACHE_HOME: root,
        LOCALAPPDATA: root,
        FORMICAND_DESKTOP_DEV: "1",
        FORMICAND_DISABLE_SESSION_TITLES: "1",
        PI_OFFLINE: "1"
      }
    });
  const instance = async () =>
    JSON.parse(await readFile(join(root, "runtime/backend-instance.json"), "utf8"));
  try {
    native = await launch();
    const page = await dashboardWindow(native);

    await dismissModelSetup(page, { wait: 3000 });
    const { url, backendId, token } = await instance();
    const headers = { "content-type": "application/json", "x-formicand-token": token };
    const post = async (route, data) => {
      const r = await fetch(url + route, { method: "POST", headers, body: JSON.stringify(data) });
      expect(r.status).toBe(201);
      return r.json();
    };
    const projectDirectory = join(root, "test-project");
    await mkdir(projectDirectory);
    const { project } = await post("/api/projects", { projectName: "Local test", projectDirectory });
    for (const id of ["empty", "reading"])
      await post("/api/tasks", { projectId: project.projectId, taskId: id, goal: id });
    const { storageRoot } = await (await fetch(url + "/api/tasks/reading", { headers })).json();
    const run = join(storageRoot, "reading", "runs", "resident");
    await mkdir(run, { recursive: true });
    await writeFile(
      join(run, "run.json"),
      JSON.stringify({ createdAt: new Date(1700000000000).toISOString() })
    );
    await writeFile(join(run, "runtime-output.log"), Array.from({ length: 13 }, (_, i) => turn(i)).join(""));
    const select = (id) => page.locator(`.conversation-item[data-task="${id}"]`).click();
    await select("empty");
    await expect(page.locator("#conversation .welcome-empty")).toBeVisible();
    await select("reading");
    await expect(page.locator("#conversation")).toContainText("Answer 12");
    const cachedLength = () =>
      page.evaluate(
        async (backendId) =>
          (
            await window.formicandDesktop.backend.conversationCache({
              action: "get",
              backendId,
              taskId: "reading"
            })
          )?.length || 0,
        backendId
      );
    await expect.poll(cachedLength).toBeGreaterThan(0);

    await quitDesktop(native);
    await stopNativeBackend(root);
    // Hold the detail, but let the fresh catalog establish access first.
    await withFileLock(join(root, "runtime", "backend-lifecycle"), async () => {
      native = await launch();
      await native.evaluate(({ session }) => {
        const gate = Promise.withResolvers();
        globalThis.releaseData = gate.resolve;
        session.defaultSession.webRequest.onBeforeRequest(
          { urls: ["http://127.0.0.1/api/tasks/reading"] },
          (_, proceed) => {
            globalThis.held = true;
            void gate.promise.then(() => proceed({}));
          }
        );
      });
    });
    const reopened = await dashboardWindow(native);

    expect(new URL(reopened.url()).port).not.toBe(new URL(url).port);
    await expect.poll(() => native.evaluate(() => globalThis.held)).toBe(true);
    await expect(reopened.locator("#conversation")).toContainText("Answer 12");
    await expect(reopened.locator("#conversation .chat-message.user")).toHaveCount(12);
    await expect
      .poll(() =>
        native.evaluate(
          ({ webContents }) =>
            webContents.getAllWebContents().filter((c) => c.getURL().startsWith("data:text/html")).length
        )
      )
      .toBe(0);

    const checked = reopened.waitForResponse("**/api/tasks/reading");
    await native.evaluate(() => globalThis.releaseData());
    expect((await checked).ok()).toBe(true);
    await expect(reopened.locator("#conversation .chat-message.user")).toHaveCount(12);
  } finally {
    if (native?.process().exitCode === null) await native.evaluate(() => globalThis.releaseData?.());
    await quitDesktop(native);
    await stopNativeBackend(root);
    await rm(root, { recursive: true, force: true });
  }
});
