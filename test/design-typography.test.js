import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import { browserTestOptions } from "./browser-fixture.mjs";
import { executeDesign } from "../dist/src/workspace/design.js";
import { readScene } from "../dist/src/workspace/prototype.js";
import { PrototypeBrowser } from "../dist/src/workspace/prototype-browser.js";

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "design-type-"));
  const task = { workspaceRoot, taskId: "type", runId: "first" };
  const browser = new PrototypeBrowser(workspaceRoot);
  const images = [];
  t.after(async () => {
    await browser.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  return {
    task,
    run: (input) =>
      executeDesign(task, { input }, { browser, onImage: (bytes) => images.push(PNG.sync.read(bytes)) }),
    read: async (ref) => (await readScene(task, ref.artifactPath)).doc.boards[0],
    images
  };
}

test(
  "a computed Chinese font name works in the first batch and on reopening",
  browserTestOptions,
  async (t) => {
    const { task, run, read } = await fixture(t);
    const r = await run(`
    const family=["Songti", "SC"].join(" ")
    board=Insert(page,{layout:"vertical"})
    label=Insert(board,{type:"text",fontFamily:family,fontSize:20,content:"设置·文档"})
    Print(Bounds(label).width)
  `);
    assert.equal(r.status, "saved", JSON.stringify(r));
    const board = await read(r);
    assert.equal(board.layers[0].face, "Songti SC");
    assert.equal(r.output[0][0], board.width);
    if (process.platform === "darwin") {
      assert.equal(board.width, 100);
      assert.deepEqual(r.warnings, []);
    }
    // A new host must get identical bounds without first editing the file.
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--input-type=module",
      "-e",
      `
    import {designContext} from "./dist/src/workspace/design.js";
    const {boards,warnings}=await designContext(JSON.parse(process.argv[1]));
    console.log(JSON.stringify({width:boards[0].width,warnings}));
  `,
      JSON.stringify(task)
    ]);
    assert.deepEqual(JSON.parse(stdout), { width: board.width, warnings: r.warnings });
  }
);

test(
  "1440px detail captures keep every glyph of auto-sized Chinese labels and mixed punctuation",
  browserTestOptions,
  async (t) => {
    const { run, read, images } = await fixture(t);
    const labels = [
      "唱片与咖啡",
      "空间与席位",
      "科契",
      "白茶尾韵",
      "全过程",
      "日间自由席",
      "聆听计划",
      "9 分钟",
      "Wi-Fi 已启用",
      "12 月 28 日",
      "设置 · 文档",
      "我的“设计”"
    ];
    const cases = labels.map((content, i) => ({
      content,
      fontFamily: "PingFang SC",
      fontWeight: i % 2 ? 600 : 400,
      fontSize: i > 7 ? 16 : 18,
      ...(i % 2 ? { textGrowth: "auto" } : {})
    }));
    for (const fontFamily of ["Songti SC", "serif", "sans", "Inter", "Menlo"])
      cases.push({ content: "设置·文档 9", fontFamily, fontSize: 20 });
    const r = await run(`
    board=Insert(page,{layout:"none",width:1440,height:${cases.length * 40},fill:"#fff"})
    for (const [i,item] of ${JSON.stringify(cases)}.entries()) {
      const style={type:"text",...item,y:i*40+6,fill:"#000"}
      Insert(board,{...style,x:16})
      Insert(board,{...style,x:736,width:600,textGrowth:"fixed-width"})
    }
    Print(CheckLayout(board,[1440]))
    TakeScreenshot([board],"detail")
  `);
    assert.equal(r.status, "saved", JSON.stringify(r));
    assert.deepEqual(r.layoutIssues, []);
    assert.equal(r.output[0][0][0].issueCount, 0);
    const board = await read(r);
    const [image] = images;
    assert.equal(image?.width, 1440, JSON.stringify(r));
    // Compare the actual ink with an unconstrained copy. The DOM text still
    // contains the last character when the second line is completely clipped.
    for (const [i, { content, fontFamily }] of cases.entries()) {
      const [auto, reference] = board.layers.slice(2 * i, 2 * i + 2);
      assert.equal(auto.height, reference.height, content);
      let ink = 0,
        difference = 0;
      for (let y = i * 40; y < (i + 1) * 40; y++)
        for (let x = 0; x < 640; x++) {
          const at = 4 * (image.width * y + x);
          ink += 255 - image.data[at + 720 * 4];
          difference += Math.abs(image.data[at] - image.data[at + 720 * 4]);
        }
      assert.ok(
        ink > 0 && difference / ink < 0.01,
        fontFamily + " " + content + " missing ink ratio " + difference / ink
      );
    }
  }
);

test(
  "system font selection keeps the requested face, and fixed-height clips surface in both layout checks",
  browserTestOptions,
  async (t) => {
    const { run, read } = await fixture(t);
    const r = await run(`
    board=Insert(page,{layout:"none",width:1440,height:200})
    label=Insert(board,{type:"text",fontFamily:"PingFang SC",fontSize:20,content:"唱片与咖啡"})
    heading=Insert(board,{type:"text",y:50,fontFamily:"Songti SC",fontSize:20,content:"设置·文档"})
    Print(Bounds(label).width,Bounds(heading).width)
  `);
    assert.equal(r.status, "saved", JSON.stringify(r));
    const board = await read(r);
    assert.deepEqual(
      board.layers.map((n) => n.face),
      ["PingFang SC", "Songti SC"]
    );
    const fallback = await run(`
      const sample={type:"text",fontSize:20,content:"唱片与咖啡"}
      a=Insert(board,{...sample,y:100})
      b=Insert(board,{...sample,y:150,fontFamily:"Menlo"})
      Print(Bounds(a).width,Bounds(b).width)
    `);
    assert.deepEqual(fallback.output, [[96, 96]]);
    const local = process.platform === "darwin";
    if (local) {
      assert.deepEqual(r.warnings, []);
      assert.deepEqual(r.output, [[100, 100]]);
    }
    const updated = await run(`
    Update(label,{width:${local ? 96 : 80},height:24,textGrowth:"fixed-width-height"})
    Print(CheckLayout(board,[1440]))
  `);
    assert.match(updated.layoutIssues.join(" "), /文字被截断/);
    assert.match(updated.output[0][0][0].issues.join(" "), /文字被截断/);
    if (local) assert.equal(updated.existingWarnings ?? 0, 0);
    const wrapped = await run("Update(label,{textGrowth:'fixed-width'});Print(Bounds(label).height)");
    assert.equal(wrapped.output[0][0], 48);
    assert.deepEqual(wrapped.layoutIssues, []);
  }
);
