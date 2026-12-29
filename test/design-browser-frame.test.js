import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import { BrowserUse } from "../dist/src/kit/browser/browser-use.js";
import { readWeb, webJob } from "../dist/src/workspace/design-web.js";
import { executeDesign } from "../dist/src/workspace/design.js";
import { readScene } from "../dist/src/workspace/prototype.js";
import { browserTestOptions } from "./browser-fixture.mjs";
import { listenOnFixtureHttpPort } from "./fixtures/http-server.mjs";

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "design-viewport-"));
  const task = { workspaceRoot, taskId: "web", runId: "first" };
  const webBrowser = new BrowserUse({ taskDirectory: workspaceRoot });
  const server = createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end(`<!doctype html><style>
      body{margin:0;width:2600px;height:3000px;background:#227744}
      #marker{position:absolute;left:460px;top:920px;width:30px;height:30px;background:#5599aa}
      #original{position:absolute;left:70px;top:100px;width:12px;height:12px;background:#884499}
      #size{position:fixed;left:20px;top:0;width:20px;height:20px;background:#aa0033}
      @media(max-width:600px){#size{background:#ff8800}}
      button{position:fixed;left:55px;top:0;width:50px;height:30px}
    </style>
    <div id="marker"></div><div id="original"></div><div id="size"></div>
    <button onclick="document.body.style.background='#991133';window.scrollTo(70,100)">Go</button>
`);
  });
  const port = await listenOnFixtureHttpPort(server);
  t.after(async () => {
    await webBrowser.dispose();
    server.closeAllConnections();
    server.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  const url = "http://127.0.0.1:" + port + "/";
  const run = (input) => executeDesign(task, { input }, { webBrowser });
  async function saved(input) {
    const r = await run(input);
    assert.equal(r.status, "saved", JSON.stringify(r));
    const { doc } = await readScene(task, r.artifactPath);
    const board = doc.boards[0];
    const image = PNG.sync.read(Buffer.from(doc.media[board.paints[0].url].split(",")[1], "base64"));
    return { board, image };
  }
  return { task, webBrowser, url, run, saved };
}
const pixel = (png, x, y) =>
  png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 3).toString("hex");

test(
  "browser devices, CSS zoom and two-axis scrolling persist on refresh without resizing the outer frame",
  browserTestOptions,
  async (t) => {
    const { url, saved, run } = await fixture(t);
    const first = await saved(
      `web=Insert(page,{type:"browser",url:${JSON.stringify(url)},deviceId:"phone",scrollX:460,scrollY:920})`
    );
    assert.deepEqual([first.board.width, first.board.height], [390, 844]);
    assert.equal(pixel(first.image, 2, 2), "5599aa");
    assert.equal(pixel(first.image, 22, 2), "ff8800");
    const tablet = await saved('RefreshBrowser(web,{deviceId:"tablet-landscape",scrollX:0,scrollY:0})');
    assert.deepEqual([tablet.board.width, tablet.board.height], [1024, 768]);
    assert.equal(pixel(tablet.image, 2, 2), "227744");
    assert.equal(pixel(tablet.image, 22, 2), "aa0033");
    const zoom = await saved("RefreshBrowser(web,{zoom:2,scrollX:460,scrollY:920})");
    assert.deepEqual([zoom.board.width, zoom.board.height], [1024, 768]);
    assert.deepEqual([zoom.image.width, zoom.image.height], [512, 384]);
    assert.equal(pixel(zoom.image, 2, 2), "5599aa");
    assert.equal(pixel(zoom.image, 22, 2), "ff8800");
    const updated = await saved("Update(web,{scrollX:0})");
    assert.equal(pixel(updated.image, 2, 2), "227744");
    assert.equal(pixel(updated.image, 462, 2), "5599aa");
    for (const bad of ['deviceId:"unknown"', "zoom:0", "scrollY:-2", "zoom:0.001"]) {
      assert.equal((await run("RefreshBrowser(web,{" + bad + "})")).status, "rolled_back");
    }
  }
);

test(
  "switching to the live website keeps the configured zoom and scroll, then honors user input",
  browserTestOptions,
  async (t) => {
    const { DesignBrowsers } = await import("../dist/src/dashboard/design-browser.js");
    const { task, url, run } = await fixture(t);
    const live = new DesignBrowsers();
    t.after(() => live.dispose());
    const saved = await run(
      `Insert(page,{id:"web",type:"browser",width:780,height:520,url:${JSON.stringify(url)},zoom:2,scrollX:460,scrollY:920})`
    );
    assert.equal(saved.status, "saved", JSON.stringify(saved));
    const view = (body) =>
      live.request(task.workspaceRoot, task.taskId, "viewer", body, AbortSignal.timeout(15000));
    const opened = await view({
      action: "open",
      nodeId: "web",
      path: saved.artifactPath,
      digest: saved.sha256
    });
    assert.deepEqual([opened.width, opened.height], [390, 260]);
    const image = (response) => PNG.sync.read(Buffer.from(response.image, "base64"));
    assert.equal(pixel(image(opened), 2, 2), "5599aa");
    const click = {
      action: "input",
      session: opened.session,
      sequence: 2,
      input: { action: "click", x: 65, y: 5 }
    };
    await assert.rejects(view({ ...click, input: { action: "click", x: 390, y: 4 } }), { status: 400 });
    const changed = await view(click);
    assert.equal(pixel(image(changed), 2, 2), "884499");
    const again = await view({ ...click, sequence: 3, input: { action: "refresh" } });
    assert.equal(pixel(image(again), 2, 2), "884499");
  }
);

test(
  "framing an existing task page restores its viewport, scroll and interaction state",
  browserTestOptions,
  async (t) => {
    const { url, webBrowser, saved } = await fixture(t);
    const { pageId } = await webBrowser.execute("browser_open", { url, observation: "none" });
    await webBrowser.execute("browser_act", {
      pageId,
      action: { type: "click", target: { kind: "role", role: "button", name: "Go" } },
      observation: "none"
    });
    const before = await webBrowser.captureDesign(pageId, {});
    assert.equal(pixel(PNG.sync.read(before.png), 2, 2), "884499");
    const first = await saved(
      `web=Insert(page,{type:"browser",pageId:${JSON.stringify(pageId)},deviceId:"phone",scrollX:460,scrollY:920}); RefreshBrowser(web,{zoom:2})`
    );
    assert.deepEqual([first.board.width, first.board.height], [390, 844]);
    assert.deepEqual([first.image.width, first.image.height], [195, 422]);
    assert.equal(pixel(first.image, 2, 2), "5599aa");
    assert.equal(pixel(first.image, 40, 40), "991133");
    assert.deepEqual((await webBrowser.captureDesign(pageId, {})).png, before.png);
    const second = await saved(
      `RefreshBrowser(web,{pageId:${JSON.stringify(pageId)},width:500,height:400,zoom:1})`
    );
    assert.deepEqual([second.image.width, second.image.height], [500, 400]);
    assert.equal(pixel(second.image, 2, 2), "5599aa");
    for (const kind of ["screenshot", "import", "compare"]) {
      const job = webJob(kind, "web", { pageId, selector: "#size", width: 390, height: 844 }, 1);
      const capture = await readWeb(webBrowser, job);
      assert.deepEqual([capture.width, capture.height], [20, 20]);
      assert.equal(pixel(PNG.sync.read(capture.png), 2, 2), "ff8800");
      assert.deepEqual((await webBrowser.captureDesign(pageId, {})).png, before.png);
    }
    await assert.rejects(
      readWeb(
        webBrowser,
        webJob("screenshot", "web", { pageId, selector: "#missing", width: 360, height: 640 }, 1)
      )
    );
    assert.deepEqual((await webBrowser.captureDesign(pageId, {})).png, before.png);
  }
);
