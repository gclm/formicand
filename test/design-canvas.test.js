import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { handleDesignCanvasRequest } from "../dist/src/dashboard/design-canvas-routes.js";
import { changeCanvas, canvasRequest } from "../dist/src/workspace/design-canvas.js";
import { executeDesign, designContext } from "../dist/src/workspace/design.js";
import { readScene } from "../dist/src/workspace/prototype.js";

test("human canvas edits share an atomic document, isolate undo and never run text as script", async (t) => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "formicand-canvas-"));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const task = { workspaceRoot, taskId: "portfolio", runId: "drawing" };
  const first = await executeDesign(task, {
    input:
      "hero=Insert(page,{name:'Home',layout:'none',width:480,height:300}); label=Insert(hero,{type:'text',content:'Hello'})"
  });
  const {
    doc,
    refs: { hero, label }
  } = first;
  const edit = (digest, edit, user = "one") =>
    changeCanvas(task, user, canvasRequest.parse({ doc, digest, edit }));
  const content = async () => (await readScene(task, first.artifactPath)).doc.boards[0].layers;
  const update = { action: "update", id: label, patch: { content: "');Delete(hero);Print('", x: 20, y: 10 } };
  await edit(first.sha256, { select: [label] });
  await changeCanvas(task, "two", canvasRequest.parse({ doc, digest: first.sha256, edit: { select: [] } }));
  assert.equal((await designContext(task)).selectedDoc, doc);
  const selected = await executeDesign(task, { input: "Print(Selection())" });
  assert.equal(selected.output[0][0][0].id, label);
  const added = await edit(first.sha256, [
    update,
    { action: "insert", type: "rectangle", parent: hero, patch: { fill: "#123456", width: 60, height: 40 } }
  ]);
  assert.equal(added.saved, true, JSON.stringify(added));
  assert.equal((await content())[0].text, update.patch.content);
  assert.equal((await content()).length, 2);
  assert.equal((await edit(first.sha256, [update])).error, "file_changed");
  assert.equal((await edit(added.file.sha256, "undo", "two")).error, "undo_unavailable");
  const undo = await edit(added.file.sha256, "undo");
  assert.equal((await content())[0].text, "Hello");
  const redo = await edit(undo.file.sha256, "redo");
  assert.equal((await content())[0].x, 20);
  const failed = await edit(redo.file.sha256, [
    { action: "delete", id: label },
    { action: "delete", id: "unknown" }
  ]);
  assert.ok(failed.error);
  assert.equal((await content()).length, 2);
  assert.equal((await executeDesign(task, { input: "Delete(label)" })).errors[0].code, "file_changed");
  for (const edit of [
    [{ ...update, patch: { fill: "https://example.org" } }],
    [{ ...update, patch: { scriptUri: "bad.js" } }],
    "Delete(hero)",
    [{ action: "delete", id: "../other" }]
  ]) {
    assert.equal(canvasRequest.safeParse({ doc, digest: first.sha256, edit }).success, false);
  }
  await assert.rejects(
    handleDesignCanvasRequest(
      { method: "POST" },
      {},
      new URL("http://localhost/api/tasks/portfolio/design-edit"),
      { access: { isRunRequest: () => true } },
      "one"
    ),
    (e) => e.code === "human_session_required"
  );
});
