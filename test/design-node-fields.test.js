import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { PNG } from "pngjs";
import { chromium } from "playwright-core";
import { browserTestOptions } from "./browser-fixture.mjs";
import { executeDesign } from "../dist/src/workspace/design.js";
import { buildScene } from "../dist/src/kit/prototype/scene.js";
import { readScene } from "../dist/src/workspace/prototype.js";
import { PrototypeBrowser } from "../dist/src/workspace/prototype-browser.js";

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "design-fields-"));
  const task = { workspaceRoot, taskId: "test", runId: "first" };
  const browser = new PrototypeBrowser(workspaceRoot);
  const images = [];
  t.after(async () => {
    await browser.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  const run = (input, services = {}) =>
    executeDesign(
      task,
      { input },
      { browser, onImage: (bytes) => images.push(PNG.sync.read(bytes)), services }
    );
  const inspect = async (result) => (await readScene(task, result.artifactPath)).doc;
  const file = (result) => join(workspaceRoot, task.taskId, "artifacts", result.artifactPath);
  return { task, images, run, inspect, file };
}

test("annotations survive reopening and copying without becoming executable media or variable references", async (t) => {
  const { task, run, inspect } = await fixture(t);
  let calls = 0;
  const services = {
    download: async () => {
      calls++;
      throw new Error("Unexpected download");
    }
  };
  const initial = await run(
    `
    SetVariables({shown:false,mirror:true})
    b=Insert(page,{width:180,height:120,layout:'none',context:'$unchanged',enabled:'$shown'})
    tag=Insert(b,{type:"rectangle",width:20,height:30,flipX:"$mirror",enabled:false,
      metadata:{type:'image',url:'https://example.test/private.png',details:['$literal',42]}})
    Print(Get(b,{resolveVariables:true}).enabled,Get(tag,{resolveVariables:true}).flipX)
  `,
    services
  );
  assert.equal(initial.status, "saved", JSON.stringify(initial));
  assert.deepEqual(initial.output, [[false, true]]);
  const scene = buildScene(await inspect(initial));
  assert.equal(scene.graph.getNode(initial.refs.b).visible, false);
  assert.equal(scene.graph.getNode(initial.refs.tag).visible, false);
  assert.equal(scene.graph.getNode(initial.refs.tag).flipX, true);
  assert.equal(scene.doc.media, undefined);
  task.runId = "next";
  const copy = await run(
    `
    Update(b,{enabled:true}); duplicate=Copy(tag,b,{x:30,enabled:true})
    Update(tag,{metadata:null})
    Print(Get(b).context,Get(duplicate,{resolveVariables:true}).metadata,Get(tag).metadata===undefined)
  `,
    services
  );
  assert.deepEqual(
    copy.output,
    [
      [
        "$unchanged",
        { type: "image", url: "https://example.test/private.png", details: ["$literal", 42] },
        true
      ]
    ],
    JSON.stringify(copy)
  );
  assert.equal(calls, 0);
  const current = buildScene(await inspect(copy));
  assert.equal(current.graph.getNode(initial.refs.b).visible, true);
  assert.equal(current.graph.getNode(copy.refs.duplicate).visible, true);
  assert.doesNotMatch(JSON.stringify(current.doc.boards), /private\.png|unchanged/);
  for (const patch of ["context:2", "metadata:[]", "enabled:1", "flipX:'bad'", "flipY:{}"]) {
    const failed = await run("Update(duplicate,{" + patch + "})");
    assert.equal(failed.status, "rolled_back", JSON.stringify(failed));
  }
});

const pixel = (image, x, y) => [
  ...image.data.subarray(4 * (image.width * y + x), 4 * (image.width * y + x) + 3)
];
test(
  "disabled boards are left out of page captures and exports but remain editable",
  browserTestOptions,
  async (t) => {
    const { run, inspect, images } = await fixture(t);
    const result = await run(`
    SetVariables({inactive:false});
    live=Insert(page,{width:100,height:70,fill:'#208040'})
    draft=Insert(page,{width:600,height:300,fill:'#ff0000',enabled:'$inactive',x:2000})
    TakeScreenshot(); TakeScreenshot(page); Export(page,'png','./visible',{scale:1})
  `);
    assert.equal(result.status, "saved", JSON.stringify(result));
    assert.equal(result.exports?.length, 1, JSON.stringify(result));
    assert.equal(images.length, 2);
    for (const image of images) {
      assert.deepEqual([image.width, image.height], [100, 70]);
      assert.deepEqual(pixel(image, 50, 35), [32, 128, 64]);
    }
    const next = await run("Update(draft,{enabled:true});TakeScreenshot(draft,'detail')");
    assert.equal((await inspect(next)).boards.length, 2);
    assert.deepEqual(pixel(images.at(-1), 100, 100), [255, 0, 0]);
  }
);
test(
  "board and nested flips preserve hit targets, crops, standalone exports and rotation order",
  browserTestOptions,
  async (t) => {
    const { run, inspect, file, images } = await fixture(t);
    const made = await run(`
    b=Insert(page,{width:180,height:120,layout:'none',fill:'#fff',flipX:true})
    f=Insert(b,{x:20,y:16,width:60,height:40,layout:'none',flipY:true,fill:'#88bbcc',context:'private annotation'})
    red=Insert(f,{type:'rectangle',x:4,y:5,width:10,height:8,fill:'#d02030',metadata:{type:'custom',value:'private annotation'}})
    action=Insert(f,{type:'button',x:25,y:4,width:28,height:24,toggle:'@target'})
    target=Insert(b,{type:'rectangle',x:5,y:90,width:20,height:20,enabled:false})
    rotated=Insert(b,{x:100,y:20,width:40,height:40,layout:'none',rotation:90,flipX:true})
    green=Insert(rotated,{type:'rectangle',x:3,y:5,width:10,height:6,fill:'#00ff00'})
    Print(Bounds(red),Bounds(red,'board'),Bounds(green,'board'))
    TakeScreenshot(b,'detail'); TakeScreenshot(red,'detail')
    Export(f,'png','./cropped',{scale:1});Export(f,'svg','./cropped');Export(f,'html-css','./crop.html')
    Play(b,[{click:action,expect:{visible:target}}])
  `);
    assert.equal(made.status, "saved", JSON.stringify(made));
    const [local, board, green] = made.output[0];
    assert.deepEqual([local.x, local.y, board.x, board.y], [4, 5, 146, 43]);
    assert.deepEqual(pixel(images[0], 151, 47), [208, 32, 48]);
    assert.deepEqual(pixel(images[0], Math.floor(green.centerX), Math.floor(green.centerY)), [0, 255, 0]);
    assert.deepEqual([images[1].width, images[1].height], [10, 8]);
    assert.deepEqual(pixel(images[1], 5, 4), [208, 32, 48]);
    const scene = buildScene(await inspect(made));
    const root = scene.graph.getNode(made.refs.b);
    assert.equal(scene.graph.hitTestDeep(root.x + 151, root.y + 47, scene.page.id)?.id, made.refs.red);
    assert.equal(made.play?.[0].status, "passed", JSON.stringify(made.play));
    assert.equal(made.exports?.length, 3, JSON.stringify(made));
    const cropped = PNG.sync.read(await readFile(file(made.exports[0])));
    assert.deepEqual(pixel(cropped, 51, 31), [208, 32, 48]);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ offline: true, viewport: { width: 400, height: 300 } });
    for (const [index, selector] of [
      [1, "svg"],
      [2, "[data-view]"]
    ]) {
      const path = file(made.exports[index]);
      assert.doesNotMatch(await readFile(path, "utf8"), /private annotation/);
      await page.goto(pathToFileURL(path).href);
      const raster = PNG.sync.read(await page.locator(selector).first().screenshot({ timeout: 4000 }));
      assert.deepEqual(pixel(raster, 51, 31), [208, 32, 48], selector);
    }
  }
);
