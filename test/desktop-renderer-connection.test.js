import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const { connectRenderer } = createRequire(import.meta.url)("../desktop/renderer-connection.cjs");
const backend = { url: "http://127.0.0.1:12345" };

test("a successful connection drops the previous execution host from browser history", async () => {
  const history = ["http://127.0.0.1:10000"];
  const webContents = {
    isDestroyed: () => false,
    loadURL: async (url) => {
      await Promise.resolve();
      history.push(url);
    },
    navigationHistory: { clear: () => history.splice(0, history.length - 1) }
  };
  await connectRenderer(backend, () => ({ isDestroyed: () => false, webContents }));
  assert.deepEqual(history, [backend.url]);
});

test("closing the main window during load does not touch a destroyed webContents", async () => {
  let closed = false;
  await connectRenderer(backend, () => ({
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => closed,
      loadURL: async () => {
        closed = true;
      },
      navigationHistory: { clear: () => assert.fail("window closed during load") }
    }
  }));
});

test("a closed renderer is not navigated and a failed navigation is reported", async () => {
  await connectRenderer(backend, () => undefined);
  await connectRenderer(backend, () => ({ isDestroyed: () => true }));
  await assert.rejects(
    connectRenderer(backend, () => ({
      isDestroyed: () => false,
      webContents: {
        loadURL: async () => {
          throw new Error("navigation failed");
        },
        navigationHistory: { clear: () => assert.fail("failed load") }
      }
    })),
    /navigation failed/
  );
});
