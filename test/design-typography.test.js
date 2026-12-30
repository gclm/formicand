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
import { envelope, mount, snapshotModule } from "../dist/src/workspace/prototype-snapshot.js";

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
    inspect: async (ref, evaluate) => {
      const scene = await readScene(task, ref.artifactPath);
      return browser.capture({ width: 1440, height: 900 }, undefined, async (page) => {
        await mount(page, scene, scene.doc.boards, envelope(scene.doc.boards));
        return [await evaluate(page, scene)];
      });
    },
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

test(
  "bundled default line heights use font metrics without changing explicit or system font semantics",
  browserTestOptions,
  async (t) => {
    const { run, read } = await fixture(t);
    const r = await run(`
    board=Insert(page,{layout:'none',width:800,height:520})
    inter36=Insert(board,{type:'text',name:'inter36',fontFamily:'Inter',fontSize:36,content:'1h 30m'})
    inter48=Insert(board,{type:'text',name:'inter48',fontFamily:'Inter',fontSize:48,y:60,content:'13h 30m'})
    mono13=Insert(board,{type:'text',name:'mono13',fontFamily:'IBM Plex Mono',fontSize:13,y:130,content:'00:00'})
    mono12=Insert(board,{type:'text',name:'mono12',fontFamily:'IBM Plex Mono',fontSize:12,y:160,content:'00:00'})
    explicit=Insert(board,{type:'text',name:'explicit',fontFamily:'IBM Plex Mono',fontSize:13,lineHeight:1.3,y:190,content:'00:00'})
    menlo=Insert(board,{type:'text',name:'menlo',fontFamily:'Menlo',fontSize:13,y:220,content:'00:00'})
    chinese=Insert(board,{type:'text',name:'chinese',fontFamily:'PingFang SC',fontSize:13,y:250,content:'中文'})
    mono15=Insert(board,{type:'text',name:'mono15',fontFamily:'IBM Plex Mono',fontSize:15,y:280,content:'00:00'})
    space125=Insert(board,{type:'text',name:'space125',fontFamily:'Space Grotesk',fontSize:125,y:310,content:'00:00'})
    chakra15=Insert(board,{type:'text',name:'chakra15',fontFamily:'Chakra Petch',fontSize:15,y:480,content:'00:00'})
  `);
    assert.equal(r.status, "saved", JSON.stringify(r));
    const layers = Object.fromEntries((await read(r)).layers.map((layer) => [layer.name, layer]));
    assert.equal(layers.inter36.height, 44);
    assert.equal(layers.inter48.height, 58);
    assert.equal(layers.mono13.height, 17);
    assert.equal(layers.mono12.height, 16);
    assert.equal(layers.explicit.lineHeight, 13 * 1.3);
    assert.ok(Math.abs(layers.explicit.height - 13 * 1.3) < 0.000001);
    assert.equal(layers.menlo.height, 16);
    assert.equal(layers.chinese.height, 16);
    assert.equal(layers.mono15.height, 20);
    assert.equal(layers.space125.height, 160);
    assert.equal(layers.chakra15.height, 20);
  }
);

test(
  "bundled text uses the same rounded font baseline in layout, canvas and snapshots",
  browserTestOptions,
  async (t) => {
    const { run, read, inspect } = await fixture(t);
    const r = await run(`
    board=Insert(page,{layout:'none',width:800,height:180})
    inter36=Insert(board,{type:'text',name:'inter36',fontFamily:'Inter',fontSize:36,content:'1h 30m'})
    inter48=Insert(board,{type:'text',name:'inter48',fontFamily:'Inter',fontSize:48,y:60,content:'13h 30m'})
    mono13=Insert(board,{type:'text',name:'mono13',fontFamily:'IBM Plex Mono',fontSize:13,y:130,content:'00:00'})
  `);
    assert.equal(r.status, "saved", JSON.stringify(r));
    const board = await read(r);
    const ids = Object.fromEntries(board.layers.map((layer) => [layer.name, layer.id]));
    const [baselines] = await inspect(r, (page) =>
      page.evaluate(
        (ids) =>
          Object.fromEntries(
            Object.entries(ids).map(([name, id]) => {
              const el = document.querySelector(`[data-layer="${id}"]`);
              const rect = el.getBoundingClientRect();
              const marker = document.createElement("span");
              marker.style.cssText =
                "display:inline-block;width:0;height:0;padding:0;margin:0;border:0;overflow:hidden;vertical-align:baseline";
              el.querySelector("span").append(marker);
              const baseline = marker.getBoundingClientRect().y - rect.y;
              marker.remove();
              return [name, baseline];
            })
          ),
        ids
      )
    );
    assert.deepEqual(baselines, { inter36: 35, inter48: 47, mono13: 13 });
  }
);

test(
  "auto text width discards floating-point accumulation noise without clipping the rendered glyphs",
  browserTestOptions,
  async (t) => {
    const { run, read, inspect } = await fixture(t);
    const r = await run(`
    board=Insert(page,{layout:'none',width:800,height:160})
    mono12x5=Insert(board,{type:'text',fontFamily:'IBM Plex Mono',fontSize:12,content:'00:00'})
    mono12x10=Insert(board,{type:'text',fontFamily:'IBM Plex Mono',fontSize:12,y:40,content:'00:0000:00'})
    mono14x10=Insert(board,{type:'text',fontFamily:'IBM Plex Mono',fontSize:14,y:80,content:'00:0000:00'})
  `);
    assert.equal(r.status, "saved", JSON.stringify(r));
    const board = await read(r);
    assert.deepEqual(
      board.layers.map((layer) => layer.width),
      [36, 72, 84]
    );
    const [measurements] = await inspect(r, (page) =>
      page.evaluate(() =>
        [...document.querySelectorAll('[data-shape="text"]')].map((el) => {
          const style = getComputedStyle(el);
          const ctx = document.createElement("canvas").getContext("2d");
          ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          ctx.fontKerning = style.fontKerning;
          return { measured: ctx.measureText(el.textContent).width, width: el.getBoundingClientRect().width };
        })
      )
    );
    for (const { measured, width } of measurements)
      assert.ok(measured <= width + 0.000001, `${measured} > ${width}`);
  }
);

test(
  "SVG text keeps the DOM baseline and the same kerning, ligature and raster settings",
  browserTestOptions,
  async (t) => {
    const { run, read, inspect } = await fixture(t);
    const r = await run(`
    board=Insert(page,{layout:'none',width:800,height:100})
    heading=Insert(board,{type:'text',name:'heading',fontFamily:'Inter',fontSize:48,content:'13h 30m'})
  `);
    assert.equal(r.status, "saved", JSON.stringify(r));
    const board = await read(r);
    const [result] = await inspect(r, async (page) => {
      const source = await page.evaluate(
        async ({ board, snapshotModule }) => {
          const renderer = await import(snapshotModule);
          const markup = await renderer.serialize("svg", { id: board.id, box: board });
          const label = document.querySelector(`[data-layer="${board.layers[0].id}"] span`);
          const range = document.createRange();
          range.selectNodeContents(label);
          const line = range.getBoundingClientRect();
          const rect = label.getBoundingClientRect();
          return { markup, centerY: line.top - rect.top + line.height / 2 };
        },
        { board, snapshotModule }
      );
      const isolated = await page.context().browser().newContext({ offline: true });
      const blank = await isolated.newPage();
      try {
        await blank.setContent(source.markup);
        return await blank.locator("text").evaluate((text, centerY) => {
          const style = getComputedStyle(text);
          return {
            centerY,
            y: Number(text.getAttribute("y")),
            dominant: text.getAttribute("dominant-baseline"),
            kerning: style.fontKerning,
            ligatures: style.fontVariantLigatures,
            rendering: style.textRendering
          };
        }, source.centerY);
      } finally {
        await isolated.close();
      }
    });
    assert.equal(result.y, result.centerY);
    assert.equal(result.dominant, "central");
    assert.equal(result.kerning, "normal", JSON.stringify(result));
    assert.equal(result.ligatures, "none");
    assert.equal(result.rendering, "geometricprecision");
  }
);

test(
  "kerning crosses punctuation tokens and resets at authored line breaks",
  browserTestOptions,
  async (t) => {
    const { run, read, inspect } = await fixture(t);
    const r = await run(`
    board=Insert(page,{layout:'none',width:800,height:220})
    parens=Insert(board,{type:'text',name:'parens',fontFamily:'Space Grotesk',fontWeight:600,fontSize:13,content:'(job)'})
    brackets=Insert(board,{type:'text',name:'brackets',fontFamily:'Space Grotesk',fontWeight:600,fontSize:13,y:40,content:'[j]'})
    multiline=Insert(board,{type:'text',name:'multiline',fontFamily:'Space Grotesk',fontWeight:600,fontSize:13,y:80,content:'(j\\n[j)'})
    quotes=Insert(board,{type:'text',name:'quotes',fontFamily:'Space Grotesk',fontWeight:400,fontSize:24,y:120,content:'f”'})
    arrows=Insert(board,{type:'text',name:'arrows',fontFamily:'Inter',fontSize:20,y:160,content:'x=>y'})
  `);
    assert.equal(r.status, "saved", JSON.stringify(r));
    const board = await read(r);
    const [metrics] = await inspect(r, (page) =>
      page.evaluate(() =>
        [...document.querySelectorAll('[data-shape="text"]')].map((el) => {
          const style = getComputedStyle(el);
          const measure = (text) => {
            const probe = document.createElement("span");
            probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font-weight:${style.fontWeight};font-size:${style.fontSize};font-family:${style.fontFamily};font-kerning:normal;font-variant-ligatures:none`;
            probe.textContent = text;
            document.body.append(probe);
            const range = document.createRange();
            range.selectNodeContents(probe);
            const width = range.getBoundingClientRect().width;
            probe.remove();
            return width;
          };
          return {
            expected: Math.max(
              ...el.textContent.split(/\r\n?|\n/).map((line) => Math.ceil(measure(line) - 0.000000001))
            ),
            width: el.getBoundingClientRect().width
          };
        })
      )
    );
    assert.deepEqual(
      board.layers.map((layer) => layer.width),
      metrics.map((metric) => metric.expected)
    );
    assert.deepEqual(
      metrics.map((metric) => metric.expected),
      [31, 14, 14, 22, 48]
    );
  }
);

test(
  "verified bundled kerning agrees with auto layout while ligatures and system font metrics stay compatible",
  browserTestOptions,
  async (t) => {
    const { run, read, inspect } = await fixture(t);
    const cases = [
      { name: "av", content: "AV", fontFamily: "Inter" },
      { name: "to", content: "To", fontFamily: "Inter" },
      { name: "focus", content: "Focus time", fontFamily: "Inter" },
      { name: "mixed", content: "中文AV", fontFamily: "Inter" },
      { name: "ligature", content: "fi", fontFamily: "Inter" },
      { name: "menlo", content: "AV", fontFamily: "Menlo" },
      { name: "chinese", content: "AV中文", fontFamily: "PingFang SC" }
    ];
    const r = await run(`
    board=Insert(page,{layout:'none',width:800,height:280})
    for (const [i,item] of ${JSON.stringify(cases)}.entries())
      Insert(board,{type:'text',name:item.name,fontFamily:item.fontFamily,fontSize:20,y:i*40,content:item.content})
  `);
    assert.equal(r.status, "saved", JSON.stringify(r));
    const board = await read(r);
    const [metrics] = await inspect(r, (page) =>
      page.evaluate(() =>
        [...document.querySelectorAll('[data-shape="text"]')].map((el) => {
          const style = getComputedStyle(el);
          const ctx = document.createElement("canvas").getContext("2d");
          ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          ctx.fontKerning = style.fontKerning;
          ctx.fontVariantLigatures = style.fontVariantLigatures;
          return {
            name: el.dataset.name,
            kerning: style.fontKerning,
            ligatures: style.fontVariantLigatures,
            expected: Math.ceil(ctx.measureText(el.textContent).width - 0.000000001),
            width: el.getBoundingClientRect().width
          };
        })
      )
    );
    for (const [index, metric] of metrics.entries()) {
      assert.equal(metric.kerning, index < 5 ? "normal" : "none", metric.name);
      assert.equal(metric.ligatures, "none", metric.name);
      assert.equal(metric.width, metric.expected, metric.name);
      assert.equal(board.layers[index].width, metric.expected, metric.name);
    }
  }
);
