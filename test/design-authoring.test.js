import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { emptySource, encodeSource, restoreSource } from "../dist/src/workspace/design-document.js";
import { editAsset } from "../dist/src/workspace/design-patch.js";
import { designDocument } from "../dist/src/workspace/design-documents.js";
import { designContext, executeDesign } from "../dist/src/workspace/design.js";
import { readScene } from "../dist/src/workspace/prototype.js";

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "design-writing-"));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const task = { workspaceRoot, taskId: "layout", runId: "draft" };
  const run = (input, options) => executeDesign(task, typeof input === "string" ? { input } : input, options);
  const documents = (action, params = {}) => designDocument(task, { action, ...params });
  return { task, run, documents };
}

test("a named design can be opened, saved and closed without falling through to another draft", async (t) => {
  const { task, run, documents } = await fixture(t);
  const open = await documents("new", { name: "Display study" });
  await assert.rejects(documents("close"), /unsaved/);
  await assert.rejects(documents("save"), /board/);
  const first = await run("screen=Insert(page,{name:'Intro',width:400,height:240})");
  assert.equal(first.doc, open.doc);
  const saved = await documents("save");
  assert.equal(saved.title, "Display study");
  assert.equal(saved.artifactPath, first.artifactPath);
  const other = await documents("new", { name: "Closing shot" });
  assert.equal((await documents("list")).active, other.doc);
  await run("Insert(page,{name:'End',width:200,height:200})");
  const closeAgain = () => designDocument(task, { action: "close" }, undefined, "close-1");
  assert.equal((await closeAgain()).active, first.doc);
  assert.equal((await closeAgain()).active, first.doc);
  assert.equal((await documents("list")).active, first.doc);
  assert.equal((await documents("close")).active, undefined);
  const list = await documents("list");
  assert.equal(list.documents.length, 2);
  assert.ok(list.documents.every((item) => item.saved && !item.open));
  assert.equal((await run("Delete(screen)")).status, "rolled_back");
  await documents("open", { doc: first.doc });
  assert.equal((await designContext(task)).doc, first.doc);
  await assert.rejects(
    designDocument(task, { action: "open", doc: other.doc }, { id: first.doc, boards: new Set() }),
    /review/
  );
  await assert.rejects(
    designDocument({ ...task, taskId: "different" }, { action: "open", doc: first.doc }),
    /missing/
  );
});

test("signed gaps overlap adjacent layers and share the remaining row with a flexible layer", async (t) => {
  const { task, run } = await fixture(t);
  const r = await run(`
   const board=Insert(page,{name:"Row",width:320,height:80,gap:-12})
   Insert(board,{type:"rectangle",name:"A",width:108,height:40})
   Insert(board,{type:"rectangle",name:"B",width:60,height:40})
   Insert(board,{type:"rectangle",name:"Tail",width:"fill_container",height:40})
   Print(Get(board,(n,c)=>c.depth===1?[c.bounds.x,c.bounds.width]:undefined))
 `);
  assert.equal(r.status, "saved", JSON.stringify(r));
  assert.deepEqual(r.output[0][0], [
    [0, 108],
    [96, 60],
    [144, 176]
  ]);
  const scene = await readScene(task, r.artifactPath);
  assert.equal(scene.doc.boards[0].layout.gap, -12);
});

test("asset edits are sequential, update script instances and roll back as one change", async (t) => {
  const { run } = await fixture(t);
  const first = await run(`
   WriteAsset("scripts/labels.js","return [{type:'text',content:'A'},{type:'text',content:'A'}]")
   board=Insert(page,{name:"Specimen",width:400,height:240})
   leaf=Insert(board,{type:"script",scriptUri:"scripts/labels.js",width:120,height:64})`);
  assert.equal(first.status, "saved", JSON.stringify(first));
  const edit = async (ops) =>
    run("EditAsset('scripts/labels.js'," + JSON.stringify(ops) + ");Print(Get(Children(leaf)[0]).content)");
  assert.equal((await edit([{ find: "'A'", replace: "'B'" }])).status, "rolled_back");
  const good = await edit([
    { find: "'A'", replace: "'B'", all: true },
    { find: "'B'", replace: "'C'", all: true }
  ]);
  assert.deepEqual(good.output, [["C"]], JSON.stringify(good));
  assert.equal(
    (
      await edit([
        { find: "'C'", replace: "'D'", all: true },
        { find: "missing", replace: "Z" }
      ])
    ).status,
    "rolled_back"
  );
  const failed = await run(`WriteAsset("scripts/labels.js","throw new Error('Need a numeric value')")`);
  assert.equal(failed.status, "rolled_back");
  assert.match(failed.errors[0].message, /labels\.js: Need a numeric value/);
  assert.deepEqual((await run("Print(Get(Children(leaf)[1]).content)")).output, [["C"]]);
});

test("text assets survive reopen, stay relative and enforce the size limit in bytes", async (t) => {
  const { run, documents } = await fixture(t);
  const paths = [
    "marks.js",
    "lib/scale.mjs",
    "shaders/a.frag",
    "shaders/b.glsl",
    "data/values.json",
    "图形/my icon.svg",
    "notes.txt"
  ];
  const result = await run(`
    Insert(page,{name:"Sandbox",width:240,height:200})
    for (const path of ${JSON.stringify(paths)}) WriteAsset(path,path)
    WriteAsset("notes.txt","x".repeat(320000)+"end")
    EditAsset("notes.txt",[{find:"end",replace:"tail"}])
  `);
  assert.equal(result.status, "saved", JSON.stringify(result));
  await documents("close");
  await documents("open", { doc: result.doc });
  const read = await run(`Print(${JSON.stringify(paths)}.map(path=>ReadAsset(path).slice(-4)))`);
  assert.deepEqual(read.output, [[paths.map((path) => (path === "notes.txt" ? "tail" : path.slice(-4)))]]);
  for (const path of [
    "/x.txt",
    "../x.txt",
    "lib/../x.js",
    "a/.private/b.txt",
    ".secret.txt",
    "notes.html",
    "formicand://scripts/chart.js"
  ]) {
    assert.equal((await run(`WriteAsset(${JSON.stringify(path)},"no")`)).status, "rolled_back", path);
  }
  assert.equal((await run("ReadAsset('formicand://scripts/unknown.js')")).status, "rolled_back");
  const large = await run("WriteAsset('notes.txt','文'.repeat(350000))");
  assert.equal(large.status, "rolled_back", JSON.stringify(large).slice(0, 300));
  assert.match(large.errors[0].message, /1 MiB/);
  assert.deepEqual((await run("Print(ReadAsset('notes.txt').length)")).output, [[320004]]);
  const update = await run(
    "EditAsset('notes.txt',[{find:'tail',replace:'x'.repeat(1048576-320000)}]);Print(ReadAsset('notes.txt').length)"
  );
  assert.deepEqual(update.output, [[1048576]], JSON.stringify(update).slice(0, 400));
  const overflow = await run("EditAsset('notes.txt',[{find:'x',replace:'xx',all:true}])");
  assert.equal(overflow.status, "rolled_back");
});

test("a compound asset edit stops between patches when the batch is cancelled", () => {
  let remaining = 1;
  assert.throws(
    () =>
      editAsset(
        "a",
        [
          { find: "a", replace: "b" },
          { find: "b", replace: "c" }
        ],
        () => remaining-- === 0
      ),
    /cancelled/
  );
});

test("restoring authoring data validates asset paths and UTF-8 sizes", () => {
  for (const assets of [{ "../a.txt": "x" }, { ".hidden.txt": "x" }, { "x.txt": "文".repeat(350000) }]) {
    const authoring = encodeSource({ ...emptySource(), assets });
    assert.throws(() => restoreSource({ authoring }), /Invalid authoring source/);
  }
});

test("recover neighboring lines of a failed section, including a long line, in the original scope", async (t) => {
  const { run, task } = await fixture(t);
  const code = [
    "const x=2",
    "screen=Insert(page,{width:400,height:200})",
    "Insert(screen,{type:'text',content:missing})",
    "/*" + "X".repeat(9000) + "*/",
    "Print(x)"
  ];
  const failed = await run(code.join("\n"));
  assert.equal(failed.status, "rolled_back");
  const { editId } = failed;
  const snippet = await designContext(task, { editId, count: 3 });
  assert.equal(snippet.line, 3);
  assert.equal(snippet.nextLine, 4);
  const rest = await designContext(task, {
    editId,
    line: snippet.nextLine,
    offset: snippet.nextOffset,
    count: 2
  });
  assert.equal(snippet.text + rest.text, code.slice(2).join("\n"));
  assert.equal(
    (await designContext({ ...task, runId: "other" }, { editId, count: 3 })).error,
    "missing_edit"
  );
  assert.equal((await run({ editId, edits: [{ find: "missing", replace: "'Saved'" }] })).status, "saved");
});

test("notes keep their editable content and color and history supports branching", async (t) => {
  const { task, run } = await fixture(t);
  const init = await run(
    "canvas=Insert(page,{width:500,height:360});memo=Insert(canvas,{type:'note',content:'Starting point'})"
  );
  assert.equal(init.status, "saved", JSON.stringify(init));
  const snapshot = async () => (await readScene(task, init.artifactPath)).doc.boards[0].layers;
  assert.equal((await snapshot())[0].fill.toLowerCase(), "#fee484");
  assert.equal((await snapshot())[1].text, "Starting point");
  assert.equal((await run("Update(memo,{content:'Next'})")).status, "saved");
  assert.equal((await run("Update(memo,{content:'Final'})")).status, "saved");
  assert.equal((await run({ undo: true })).status, "saved");
  assert.equal((await snapshot())[1].text, "Next");
  assert.equal((await run({ undo: true })).status, "saved");
  assert.equal((await snapshot())[1].text, "Starting point");
  assert.equal((await designContext(task)).canRedo, true);
  assert.equal((await designContext({ ...task, runId: "other" })).canRedo, false);
  assert.equal((await run({ redo: true })).status, "saved");
  assert.equal((await snapshot())[1].text, "Next");
  assert.equal((await run({ undo: true, redo: true })).errors[0].code, "arguments");
  assert.equal(
    (await run("Update(memo,{content:'Another path'});Print(Get(memo).type)")).output[0][0],
    "note"
  );
  assert.equal((await run({ redo: true })).errors[0].code, "redo_unavailable");
});

test("empty text slots and blank notes stay editable, and an ignored text link cannot become an action", async (t) => {
  const { run, task } = await fixture(t);
  const result = await run(
    "frame=Insert(page,{width:500,height:480}); note=Insert(frame,{type:'note'}); slot=Insert(frame,{type:'text',href:'https://example.org'});Print(Get(slot).href??null)"
  );
  assert.equal(result.status, "saved", JSON.stringify(result));
  assert.deepEqual(result.output, [[null]]);
  assert.equal(
    (await run("Update(note,{content:'Review'});Update(slot,{content:'First draft',textAlign:'justify'})"))
      .status,
    "saved"
  );
  const scene = await readScene(task, result.artifactPath);
  assert.equal(scene.layers.get(result.refs.slot).text, "First draft");
});
