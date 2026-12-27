import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { withFileLock } from "../dist/src/storage/file-lock.js";
import { PrototypeBrowser } from "../dist/src/workspace/prototype-browser.js";
import { browserTestOptions } from "./browser-fixture.mjs";

const size = { width: 160, height: 60 };

async function fixture(t, idleMs) {
  const root = await mkdtemp(join(tmpdir(), "prototype-capture-"));
  const owner = new PrototypeBrowser(root, idleMs);
  t.after(async () => {
    await owner.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, owner };
}

test(
  "a turn reuses Chromium, isolates every page, and releases idle processes",
  browserTestOptions,
  async (t) => {
    const { owner } = await fixture(t, 600);
    let browser;
    await owner.capture(size, undefined, async (page) => {
      browser = page.context().browser();
      assert.equal(await page.evaluate(() => navigator.onLine), false);
      await page
        .context()
        .addCookies([{ name: "example", value: "private", url: "https://prototype.invalid" }]);
      return [];
    });
    assert.equal(browser.contexts().length, 0);
    const closed = once(browser, "disconnected");
    await owner.capture(size, undefined, async (page) => {
      assert.equal(page.context().browser(), browser);
      assert.deepEqual(await page.context().cookies(), []);
      return [];
    });
    assert.equal(browser.contexts().length, 0);
    await closed;
    assert.equal(browser.isConnected(), false);
  }
);

test(
  "cancelling before Chromium starts returns immediately and closes the late browser",
  { timeout: 10000 },
  async (t) => {
    const { root, owner } = await fixture(t);
    const started = Promise.withResolvers();
    const launched = Promise.withResolvers();
    const closing = Promise.withResolvers();
    const allowClose = Promise.withResolvers();
    t.mock.method(chromium, "launch", () => {
      started.resolve();
      return launched.promise;
    });
    const controller = new AbortController();
    const capture = owner.capture(size, controller.signal, () =>
      assert.fail("cancelled preview drew a page")
    );
    await started.promise;
    controller.abort();
    await assert.rejects(capture, { name: "AbortError" });
    // The stop button returns before launch. Both shutdown hooks must still
    // await the same process, including a close that has already begun.
    const order = [];
    const shutdown = owner.close().then(() => order.push("settled"));
    launched.resolve({
      async close() {
        closing.resolve();
        await allowClose.promise;
        order.push("closed");
      }
    });
    await closing.promise;
    const concurrent = owner.close().then(() => order.push("shutdown"));
    await new Promise((resolve) => setImmediate(resolve));
    allowClose.resolve();
    await Promise.all([shutdown, concurrent]);
    // The process handle was closed. Wait for the lock to be released too.
    await withFileLock(join(root, ".prototype-preview"), async () => {});
    assert.equal(order[0], "closed");
    assert.equal(order.length, 3);
  }
);

test(
  "a failed launch belongs to capture and does not fail concurrent shutdown",
  { timeout: 10000 },
  async (t) => {
    const { owner } = await fixture(t);
    const started = Promise.withResolvers();
    const pending = Promise.withResolvers();
    const failure = new Error("preview could not start");
    t.mock.method(chromium, "launch", () => {
      started.resolve();
      return pending.promise;
    });
    const capture = owner.capture(size, undefined, () => assert.fail("no page available"));
    await started.promise;
    const cancelled = assert.rejects(capture, { name: "AbortError" });
    const closing = owner.close();
    pending.reject(failure);
    await Promise.all([cancelled, closing]);

    // The same launch failure still reaches callers when the turn stays open.
    await assert.rejects(
      owner.capture(size, undefined, () => assert.fail("no page available")),
      failure
    );
  }
);

test(
  "a cancelled wait cannot start a browser after another Maestro finishes drawing",
  browserTestOptions,
  async (t) => {
    const { root, owner } = await fixture(t);
    const other = new PrototypeBrowser(root);
    t.after(() => other.close());
    let drawn = false;
    let browser;
    await owner.capture(size, undefined, async (page) => {
      browser = page.context().browser();
      const controller = new AbortController();
      const queued = other.capture(size, controller.signal, async () => {
        drawn = true;
        return [];
      });
      await delay(120);
      controller.abort();
      await assert.rejects(queued, { name: "AbortError" });
      assert.ok(browser.isConnected());
      return [];
    });
    await owner.close();
    assert.equal(browser.isConnected(), false);
    await other.capture(size, undefined, async (page) => {
      assert.equal(page.context().browser().isConnected(), true);
      return [];
    });
    assert.equal(drawn, false);
  }
);

test(
  "turn shutdown interrupts a running capture and the next turn can render",
  browserTestOptions,
  async (t) => {
    const { owner } = await fixture(t);
    const started = Promise.withResolvers();
    const capture = owner.capture(size, undefined, async (page) => {
      started.resolve(page.context().browser());
      await once(page, "close");
      return [];
    });
    const browser = await started.promise;
    const stopped = assert.rejects(capture, { name: "AbortError" });
    await owner.close();
    await stopped;
    assert.equal(browser.isConnected(), false);
    await owner.capture(size, undefined, async (page) => {
      assert.notEqual(page.context().browser(), browser);
      return [];
    });
  }
);
