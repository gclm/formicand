import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import {
  handleDesignCommentsRequest,
  saveAcceptedReview
} from "../dist/src/dashboard/design-comments-routes.js";
import { reviewIntro } from "../dist/src/kit/prototype/review.js";
import { designDocument } from "../dist/src/workspace/design-documents.js";
import { executeDesign } from "../dist/src/workspace/design.js";
import { designComments, clientDesignComments } from "../dist/src/workspace/design-comments.js";
import { designFiles } from "../dist/src/workspace/prototype.js";

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "formicand-comments-"));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const task = { workspaceRoot, taskId: "portfolio", runId: "first" };
  const run = async (input) => {
    const r = await executeDesign(task, { input });
    assert.equal(r.status, "saved", JSON.stringify(r));
    return r;
  };
  const saved = await run(`
    home=Insert(page,{type:"frame",name:"Home",x:100,y:70,width:300,height:240,layout:"none"})
    badge=Insert(home,{type:"rectangle",name:"Badge",x:20,y:60,width:70,height:40,fill:"#AA492B"})
    about=Insert(page,{type:"frame",name:"About",x:480,y:50,width:300,height:280})
  `);
  const {
    doc,
    refs: { home, badge, about }
  } = saved;
  return {
    task,
    run,
    saved,
    doc,
    home,
    badge,
    about,
    ai: (input, options) => designComments(task, input, options),
    user: (input) => clientDesignComments(task, { doc, ...input })
  };
}

test("design comments follow nodes, regions and canvas positions, retaining deleted targets", async (t) => {
  const { ai, user, run, home, badge, task, saved } = await fixture(t);
  const {
    threads: [first]
  } = await ai({ action: "create", nodeId: badge, body: "Resize" });
  assert.deepEqual([first.x, first.y], [155, 150]);
  const {
    threads: [second]
  } = await ai({ action: "create", x: 134, y: 142, body: "Here" });
  assert.deepEqual([second.nodeId, second.x, second.y], [badge, 134, 142]);
  const {
    threads: [third]
  } = await user({
    action: "create",
    nodeId: home,
    digest: saved.sha256,
    bounds: { x: 6, y: 4, width: 20, height: 12 },
    body: "Region"
  });
  assert.deepEqual([third.x, third.y], [116, 80]);
  const {
    threads: [blank]
  } = await ai({ action: "create", x: -120, y: -220, body: "Canvas" });
  assert.deepEqual([blank.boardId, blank.x, blank.y], [undefined, -120, -220]);
  assert.equal((await ai({ action: "list", nodeId: home })).threads.length, 3);
  assert.equal((await designFiles(task))[0].sha256, saved.sha256);
  await run("Update(badge,{x:24}); Update(home,{x:200})");
  assert.deepEqual(
    (await ai({ action: "list", nodeId: badge })).threads.map((t) => t.x),
    [259, 238]
  );
  assert.equal((await ai({ action: "list", threadId: third.threadId })).threads[0].x, 216);
  await assert.rejects(
    user({ action: "create", nodeId: badge, digest: saved.sha256, body: "Stale" }),
    /更新/
  );
  await run("Delete(badge)");
  const removed = (await ai({ action: "list", threadId: first.threadId })).threads[0];
  assert.equal(removed.deleted, true);
  assert.equal(removed.messages[0].body, "Resize");
});

test("concurrent replies persist once per operation and statuses survive a later run", async (t) => {
  const { task, ai, user, home } = await fixture(t);
  const create = { action: "create", nodeId: home, body: "Check", requestId: randomUUID() };
  const {
    threads: [{ threadId }]
  } = await user(create);
  assert.equal((await user(create)).threads[0].threadId, threadId);
  await assert.rejects(user({ ...create, body: "Different" }), /编号/);
  await Promise.all(
    ["One", "Two", "One"].map((body) => ai({ action: "reply", threadId, body }, { callId: body }))
  );
  const {
    threads: [resolved]
  } = await ai({ action: "resolve", threadId });
  assert.equal(resolved.status, "resolved");
  task.runId = "second";
  assert.equal((await ai({ action: "list" })).threads.length, 0);
  const [later] = (await user({ action: "list", status: "resolved" })).threads;
  assert.equal(later.threadId, threadId);
  assert.deepEqual(
    later.messages.map((m) => m.author),
    ["user", "assistant", "assistant"]
  );
  assert.deepEqual(later.messages.map((m) => m.body).sort(), ["Check", "One", "Two"]);
  assert.equal((await ai({ action: "list", threadId })).threads.length, 1);
  assert.equal((await user({ action: "reopen", threadId })).threads[0].status, "open");
});

test("comment access enforces document, board and author boundaries", async (t) => {
  const { ai, user, task, doc, about, home } = await fixture(t);
  const review = { id: doc, boards: new Set([home]) };
  const {
    threads: [{ threadId }]
  } = await user({ action: "create", nodeId: about, body: "Private" });
  assert.equal((await ai({ action: "list", threadId }, { review })).threads.length, 0);
  await assert.rejects(ai({ action: "reply", threadId, body: "Leak" }, { review }), /找不到/);
  await assert.rejects(ai({ action: "create", nodeId: about, body: "Leak" }, { review }), /找不到/);
  await assert.rejects(ai({ action: "list", doc: "0".repeat(20) }, { review }), /设计稿/);
  await assert.rejects(designComments({ ...task, taskId: "different" }, { doc, action: "list" }), /设计稿/);
  assert.throws(() => user({ action: "reply", threadId, body: "Fake", author: "assistant" }), /参数/);
  assert.throws(() => ai({ action: "reply", threadId, body: "Fake", image: "file:///bad" }), /参数/);
  await assert.rejects(
    handleDesignCommentsRequest(
      { method: "POST" },
      {},
      new URL("http://localhost/api/tasks/portfolio/design-comments"),
      { access: { isRunRequest: () => true } }
    ),
    { status: 403 }
  );
});

test("accepted user reviews reopen in the right thread, including reviews without a thread id", async (t) => {
  const { task, ai, saved, doc, home, badge } = await fixture(t);
  const note = {
    board: "Home",
    boardId: home,
    bounds: { x: 6, y: 8, width: 10, height: 14 },
    target: "Region",
    text: "Revisit"
  };
  const key = "c" + randomUUID().replaceAll("-", "");
  const raw =
    reviewIntro.en +
    "\n" +
    JSON.stringify({
      docId: doc,
      artifactPath: saved.artifactPath,
      comments: [note, { ...note, threadId: key, layerId: badge, target: "Badge", text: "Move" }]
    });
  const ports = { access: { isRunRequest: (req) => !!req.run }, locateTask: async () => task };
  await saveAcceptedReview({ run: true }, ports, task.taskId, raw);
  assert.equal((await ai({ action: "list" })).threads.length, 0);
  await Promise.all([1, 2].map(() => saveAcceptedReview({}, ports, task.taskId, raw)));
  const { threads } = await ai({ action: "list" });
  assert.equal(threads.length, 2);
  assert.deepEqual(threads[0].region, note.bounds);
  assert.equal(threads[1].threadId, key);
  assert.equal(threads[1].nodeId, badge);
  assert.equal(threads[1].messages[0].author, "user");
});

test("comment images are decoded separately from text and omitted from the human menu", async (t) => {
  const { ai, user, home } = await fixture(t);
  const image =
    "data:image/png;base64," + PNG.sync.write(new PNG({ width: 2, height: 2 })).toString("base64");
  const {
    threads: [{ threadId }]
  } = await user({ action: "create", nodeId: home, body: "Look", image });
  const menu = await user({ action: "list" });
  assert.equal(menu.images.length, 0);
  assert.equal(menu.threads[0].messages[0].hasImage, true);
  for (const read of [user, ai]) {
    const response = await read({ action: "list", threadId });
    assert.equal(response.images[0].type, "image");
    assert.equal(response.threads[0].messages[0].image, 1);
    assert.equal(JSON.stringify(response.threads).includes("base64"), false);
  }
  await assert.rejects(
    user({ action: "reply", threadId, body: "Bad", image: "data:image/svg+xml;base64,PHN2Zz4=" }),
    /PNG/
  );
});

test("comment pagination stays on the chosen document and closing it clears the implicit selection", async (t) => {
  const { task, saved, ai, doc, home } = await fixture(t);
  const comments = Array.from({ length: 33 }, (_, i) => ({
    boardId: home,
    board: "Home",
    target: "Region",
    bounds: { x: i, y: 10, width: 12, height: 16 },
    text: String(i)
  }));
  const ports = { access: { isRunRequest: () => false }, locateTask: async () => task };
  const raw =
    reviewIntro.en + "\n" + JSON.stringify({ docId: doc, artifactPath: saved.artifactPath, comments });
  await saveAcceptedReview({}, ports, task.taskId, raw);
  const first = await ai({ action: "list" });
  assert.equal(first.threads.length, 32);
  const next = await ai({ action: "list", offset: first.nextOffset });
  assert.equal(next.threads.length, 1);
  assert.equal(next.nextOffset, undefined);
  assert.equal(new Set(first.threads.concat(next.threads).map((t) => t.threadId)).size, 33);
  await designDocument(task, { action: "close", doc });
  await assert.rejects(ai({ action: "list" }), /设计稿/);
  await designDocument(task, { action: "open", doc });
  assert.deepEqual((await ai({ action: "list", offset: first.nextOffset })).threads, next.threads);
});
