import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, symlink, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { prepareToolResult } from "../dist/src/kit/session/tool-results.js";
import { summarizeToolResult } from "../dist/src/runtime/tool-event-summary.js";
import { executeDesign, designContext } from "../dist/src/workspace/design.js";
import { designHelp, designStyle } from "../dist/src/workspace/design-help.js";
import { readScene, designFiles } from "../dist/src/workspace/prototype.js";
import { resolveTaskArtifact } from "../dist/src/workspace/artifact-store.js";
import { parsePrototype, maxPrototypeBytes } from "../dist/src/kit/prototype/scene.js";
import { designFileName, prototypeReference } from "../dist/src/kit/prototype/reference.js";
import { TEXT_PREVIEW_BYTES, readFilePreview } from "../dist/src/workspace/file-preview.js";
import {
  reviewPrompt,
  readReview,
  reviewBubble,
  prototypeCard,
  savedPrototypes
} from "../web/assets/prototype/messages.js";
import { envelope, selectionBox, localBox } from "../web/assets/prototype/viewport.js";

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "formicand-prototype-"));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const task = { workspaceRoot, taskId: "design-task", runId: "design-1" };

  const run = (input, opts) => executeDesign(task, { input }, opts);
  return { task, run };
}
test("design downloads keep a single suffix and use the ID if an indexed title cannot be a filename", () => {
  const id = "0123456789abcdef0123";
  const file = { relativePath: `prototypes/${id}.formicand`, boardCount: 1 };
  const name = (displayName) => designFileName({ ...file, displayName });
  assert.equal(name("知遥 首页"), "知遥 首页.formicand");
  assert.equal(name("知遥.formicand"), "知遥.formicand");
  assert.equal(name("旅程🌄"), "旅程🌄.formicand");
  for (const title of [
    "CON",
    "nul.png",
    "  ",
    ".formicand",
    "🌄".repeat(64),
    "\ud800",
    "x\u202e.pdf",
    "../other"
  ])
    assert.equal(name(title), id + ".formicand", title);
  assert.equal(designFileName({ ...file, displayName: "Notes", boardCount: undefined }), undefined);
  assert.equal(designFileName({ ...file, displayName: "Notes", relativePath: "notes.json" }), undefined);
});

test("OpenPencil hit testing, negative world offsets and clipped selections use board-local coordinates", async (t) => {
  const { task, run } = await fixture(t);
  const input = `Title('订单 详情')
 mainBoard=Insert(page,{type:'frame',layout:'none',name:'Main',x:-420,y:100,width:300,height:260})
 group=Insert(mainBoard,{type:'frame',layout:'none',id:'group',x:24,y:26,width:280,height:200})
 Insert(group,{id:'title',type:'text',x:10,y:12,width:150,height:46,content:'总计',fontSize:16,color:'#00449980'})
 Insert(group,{id:'cover',type:'rectangle',x:10,y:12,width:150,height:46,fill:'#222',hidden:true})
 Insert(page,{type:'frame',x:84,y:0,width:300,height:260,name:'Receipt'})`;
  const result = await run(input);
  assert.equal(result.status, "saved", JSON.stringify(result));
  const ref = result;
  const scene = await readScene(task, ref.artifactPath);
  const { graph, boards, page } = scene;
  assert.deepEqual(
    boards.map((b) => b.type),
    ["FRAME", "FRAME"]
  );
  assert.equal(graph.hitTestDeep(-375, 155, page.id).id, "title");
  assert.deepEqual(localBox(graph.getAbsoluteBounds("title"), boards[0]), {
    x: 34,
    y: 38,
    width: 150,
    height: 46
  });
  graph.updateNode("cover", { visible: true });
  assert.equal(graph.hitTestDeep(-375, 155, page.id).id, "cover");
  const boxOnBoard = selectionBox({ x: -320, y: 128 }, { x: -520, y: 412 }, boards[0]);
  assert.deepEqual(localBox(boxOnBoard, boards[0]), { x: 0, y: 28, width: 100, height: 232 });
  assert.deepEqual(envelope(boards), { x: -420, y: 0, width: 804, height: 360 });
  const [meta] = await designFiles(task);
  assert.equal(meta.id, prototypeReference(ref.artifactPath).id);
  assert.equal(meta.title, "订单 详情");
  assert.equal(meta.path, `prototypes/${meta.id}.formicand`);
  for (const path of [
    "订单 详情.formicand",
    meta.path + ".json",
    "../" + meta.path,
    "prototypes/bad.formicand"
  ])
    assert.equal(prototypeReference(path), undefined, path);
  assert.equal(meta.count, 2);
  const bytes = Buffer.alloc(TEXT_PREVIEW_BYTES + 128, 65);
  const read = (name) => readFilePreview({ absolutePath: "unused", name, bytes, size: bytes.length });
  const preview = await read(ref.artifactPath);
  assert.equal(preview.mimeType, "application/json");
  assert.equal(preview.content.length, bytes.length);
  assert.equal((await read("notes.formicand")).truncated, true);
  assert.equal((await read("notes.json")).content.length, TEXT_PREVIEW_BYTES);
  assert.ok(maxPrototypeBytes > bytes.length);
});

test("an archived save appears once, bound to the matching task and indexed artifact", async (t) => {
  const { task, run } = await fixture(t);
  const ref = await run(
    "for(let i=0;i<50;i++)Insert(page,{type:'frame',name:'Page '+i,width:300,height:260})"
  );
  const details = { ...ref, output: ["archived".repeat(2000)] };
  const { replacement } = prepareToolResult(
    {
      toolName: "design_execute",
      toolCallId: "make",
      isError: false,
      content: [{ type: "text", text: JSON.stringify(details) }],
      details
    },
    0
  );
  assert.ok(replacement.content[0].text.length < JSON.stringify(details).length);
  const { result } = summarizeToolResult(replacement, false);
  const event = { type: "tool_execution_end", toolName: "design_execute", result, isError: false };
  const item = {
    taskId: "design-task",
    relativePath: ref.artifactPath,
    artifactId: ref.artifactId,
    sha256: ref.sha256,
    producerAgentId: "main",
    boardCount: 50,
    displayName: ref.displayName
  };
  const cards = (events, artifacts = [item]) => savedPrototypes(events, item.taskId, artifacts);
  const links = cards([event, { type: "runtime_event", payload: event }]);
  assert.equal(links.size, 1);
  assert.equal(links.get(ref.artifactPath).taskId, item.taskId);
  assert.equal(cards([event], []).size, 0);
  assert.equal(cards([event], [{ ...item, taskId: "elsewhere" }]).size, 0);
  assert.equal(cards([event], [{ ...item, artifactId: "unrelated" }]).size, 0);
  assert.equal(cards([event], [{ ...item, sha256: "changed" }]).size, 1);
  assert.equal(cards([{ ...event, isError: true }]).size, 1);
  assert.equal(cards([{ ...event, toolName: "another_tool" }]).size, 0);
  assert.equal(cards([{ ...event, result: { details: { artifactPath: ref.artifactPath } } }]).size, 0);
});

test("a multi-board review preserves text, document, target and region across a saved user turn", () => {
  const path = "prototypes/aaaa0000aaaa0000aaaa.formicand";
  const ref = { ...prototypeReference(path), title: "Inbox" };
  const comment = {
    boardId: "one",
    board: "首页",
    layerId: "box",
    target: "按钮",
    bounds: { x: 0, y: 5, width: 32, height: 22 },
    text: '删除「确认」\\n<img src=x onerror="bad()">\n@other'
  };
  const comments = [
    comment,
    { ...comment, board: "二", boardId: "two", target: "框选区域", layerId: undefined }
  ];
  const prompt = reviewPrompt(ref, comments);
  const review = readReview(prompt);
  assert.deepEqual(review.comments, JSON.parse(JSON.stringify(comments)));
  const markup = reviewBubble(review, "task-id");
  assert.doesNotMatch(markup, /<img src=x/);
  assert.match(markup, /&lt;img/);
  assert.match(markup, /首页 \/ 按钮/);
  assert.match(markup, /data-review-index="1"/);
  assert.equal(readReview(prompt.replace('"docId":"aaaa', '"docId":"bbbb')), undefined);
  assert.equal(readReview(prompt + " extra"), undefined);
  assert.equal(readReview("一般消息"), undefined);
  assert.equal(prototypeCard({ artifactPath: "file.formicand" }), undefined);
  assert.match(
    prototypeCard({
      artifactPath: path,
      taskId: "task-id",
      displayName: "Inbox",
      boardCount: 2,
      href: "/files/test"
    }),
    /2 个画板</
  );
});

test("task boundaries, oversized documents, changing identity and symlinks fail closed", async (t) => {
  const { task, run } = await fixture(t);
  const first = await run("Insert(page,{type:'frame',name:'Current',width:720,height:360})");
  assert.equal((await designFiles(task)).length, 1);
  const relativePath = first.artifactPath;
  const { absolutePath } = await resolveTaskArtifact({ ...task, relativePath });
  const content = await readFile(absolutePath, "utf8");
  const wide = "文".repeat(Math.floor(maxPrototypeBytes / 3) + 1);
  assert.throws(() => parsePrototype(wide, relativePath), /Prototype exceeds 40 MiB/);
  assert.throws(() => parsePrototype(content, relativePath.replace(first.doc, "12340123401234012340")));
  assert.throws(() => parsePrototype(content, `prototypes/unrelated/${first.doc}.formicand`));
  await assert.rejects(readScene({ ...task, taskId: "another" }, relativePath));
  const attacker = join(task.workspaceRoot, "outside.json");
  await writeFile(attacker, content);
  await unlink(absolutePath);
  await symlink(attacker, absolutePath);
  await assert.rejects(readScene(task, relativePath));
  await unlink(absolutePath);
  await writeFile(absolutePath, "a".repeat(maxPrototypeBytes + 1));
  await assert.rejects(readScene(task, relativePath));
});
test("styles, guides and icon discovery are bounded and usable through the script vocabulary", async () => {
  const index = designStyle({});
  for (const name of index.styles) {
    const chosen = designStyle({ name });
    assert.ok(index.palettes.includes(chosen.colors.name));
    assert.match(chosen.colors.ink, /^#[a-f0-9]{6}$/i);
    assert.ok(chosen.composition && chosen.execution && chosen.treatment);
    assert.ok(chosen.typography.heading.fontSize > chosen.typography.body.fontSize);
  }
  const selected = designStyle({
    name: "Technical Console 1",
    palette: "Electric Cobalt",
    topics: ["charts", "web-app"]
  });
  assert.equal(selected.colors.accent, "#0062FF");
  assert.ok(selected.guides.charts.length);
  assert.ok((await designHelp({ topic: "icons", query: "dashboard" })).icons.length <= 16);
});
test("a missing browser or image capability leaves a readable file and no false screenshot receipt", async (t) => {
  const { task, run } = await fixture(t);
  const create = await run("home=Insert(page,{type:'frame',width:400,height:420});TakeScreenshot([home])");
  assert.equal(create.visualCheck, "unavailable");
  const fail = await run("TakeScreenshot()", {
    onImage: () => assert.fail(),
    browser: {
      capture() {
        throw Error("unavailable");
      }
    }
  });
  assert.equal(fail.visualCheck, "unavailable");
  const ref = create;
  assert.equal((await readScene(task, ref.artifactPath)).doc.boards.length, 1);
  assert.equal((await designContext(task)).saved, true);
});
