import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { listenOnFixtureHttpPort } from "./fixtures/http-server.mjs";
import { BrowserUse } from "../dist/src/kit/browser/browser-use.js";
import { PNG } from "pngjs";
import { chromium } from "playwright-core";
import { pathToFileURL } from "node:url";
import { browserTestOptions } from "./browser-fixture.mjs";
import { executeDesign, designContext } from "../dist/src/workspace/design.js";
import { publishTaskArtifact } from "../dist/src/workspace/artifact-store.js";
import { readScene } from "../dist/src/workspace/prototype.js";
import { PrototypeBrowser } from "../dist/src/workspace/prototype-browser.js";

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "design-creative-"));
  const task = { workspaceRoot, taskId: "test", runId: "first" };
  const browser = new PrototypeBrowser(workspaceRoot);
  t.after(async () => {
    await browser.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  const images = [];
  const run = (input, extra = {}) =>
    executeDesign(task, typeof input === "string" ? { input } : input, {
      browser,
      onImage: (bytes) => images.push(PNG.sync.read(bytes)),
      ...extra
    });
  const file = (ref) => join(workspaceRoot, "test", "artifacts", ref.artifactPath);
  const inspect = async (ref) => (await readScene(task, ref.artifactPath)).doc;
  return { task, run, file, inspect, images };
}

test("script-backed diagrams resize and reuse a stored recipe across turns, then detach", async (t) => {
  const { run, task, inspect } = await fixture(t);
  const body =
    "return Array.from({length:formicand.input.n},(_,i)=>({name:'Tick '+i,type:'rectangle',x:i*formicand.width/formicand.input.n,y:0,width:2,height:formicand.height,fill:formicand.input.ink}))";
  const first = await run(`
 WriteAsset('scripts/ticks.js',${JSON.stringify(body)})
 board=Insert(page,{name:'Clock',width:500,height:80,layout:'none'})
 ruler=Insert(board,{type:'script',scriptUri:'scripts/ticks.js',name:'Ruler',width:240,height:22,inputs:{n:4,ink:'#eeba22'}})
 other=Copy(ruler,board,{name:'Alternate',y:40,width:180,inputs:{n:3,ink:'#448822'}})
 Print(Get(ruler).type,Children(ruler).length,Children(other).length)`);
  assert.equal(first.status, "saved", JSON.stringify(first));
  assert.deepEqual(first.output, [["script", 4, 3]]);
  task.runId = "next";
  assert.deepEqual((await designContext(task)).assets, ["scripts/ticks.js"]);
  const edit = await run(
    "Update(ruler,{width:400,inputs:{n:8,ink:'#112233'}});Print(ReadAsset('scripts/ticks.js'),Get(Children(ruler).at(-1)).bounds.x,Children(other).length)"
  );
  assert.deepEqual(edit.output, [[body, 350, 3]], JSON.stringify(edit));
  const fail = await run("WriteAsset('scripts/ticks.js','while(true){}')");
  assert.equal(fail.status, "rolled_back");
  assert.match(fail.errors[0].message, /script|interrupt/i);
  const detached = await run(
    "ConvertToLayers(other); WriteAsset('scripts/ticks.js', 'return [{type:\"text\",content:typeof Insert+\" \"+typeof require}]'); Print(Get(other).type,Children(other).length,Get(Children(ruler)[0]).content)"
  );
  assert.deepEqual(detached.output, [["frame", 3, "undefined undefined"]], JSON.stringify(detached));
  const doc = await inspect(detached);
  assert.equal(doc.boards[0].layers.length, 6);
  const undo = await run({ undo: true });
  assert.equal(undo.status, "saved");
  assert.equal((await inspect(undo)).boards[0].layers.length, 13);
});
test(
  "offline design faces and measured advances agree with the actual exported fonts",
  browserTestOptions,
  async (t) => {
    const { run, file, inspect } = await fixture(t);
    const result = await run(`b=Insert(page,{width:500,height:240,layout:"vertical"})
 for(const family of ['Chakra Petch','IBM Plex Mono','Inter','Space Grotesk'])Insert(b,{type:'text',name:family,content:'AF-208 / 320',fontFamily:family,fontSize:32,fontWeight:600})
 Export(b,'html-css','./fonts.html')`);
    assert.ok(result.exports, JSON.stringify(result));
    const html = await readFile(file(result.exports[0]), "utf8");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ offline: true });
      await page.goto(pathToFileURL(file(result.exports[0])).href);
      const layers = (await inspect(result)).boards[0].layers;
      const metrics = await page.evaluate(
        async (families) => {
          const c = document.createElement("canvas").getContext("2d");
          c.fontKerning = "none";
          return Promise.all(
            families.map(async (family) => {
              c.font = '600 32px "' + family + '"';
              const font = c.font;
              const faces = await document.fonts.load(font, "AF-208 / 320");
              c.font = font;
              return [faces.length, c.measureText("AF-208 / 320").width];
            })
          );
        },
        layers.map((l) => l.name)
      );
      for (const [i, l] of layers.entries()) {
        assert.equal(l.face, l.name);
        assert.ok(html.includes(l.name));
        assert.ok(metrics[i][0] > 0, l.name);
        assert.ok(Math.abs(l.width - metrics[i][1]) < 2, JSON.stringify([l.name, l.width, metrics[i]]));
      }
    } finally {
      await browser.close();
    }
  }
);
test(
  "trace produces editable paths with transparent holes and leaves the bitmap intact",
  browserTestOptions,
  async (t) => {
    const { task, run, images, inspect } = await fixture(t);
    const png = new PNG({ width: 80, height: 80 });
    for (let y = 0; y < 80; y++)
      for (let x = 0; x < 80; x++) {
        const d = Math.hypot(x - 40, y - 40);
        png.data.set(
          d < 7 ? [30, 170, 40, 255] : d < 20 || d > 36 ? [0, 0, 0, 0] : [220, 30, 22, 255],
          (y * 80 + x) * 4
        );
      }
    await publishTaskArtifact({
      ...task,
      producerAgentId: "main",
      relativePath: "art.png",
      content: PNG.sync.write(png)
    });
    const r = await run(
      "b=Insert(page,{width:80,height:80,layout:'none',fill:'#ffffff'});Generate('vectorize-image',b,'./art.png',{colors:2});TakeScreenshot(b,'detail')"
    );
    assert.equal(r.status, "saved", JSON.stringify(r));
    const doc = await inspect(r);
    assert.equal(doc.media, undefined);
    const layers = doc.boards[0].layers;
    assert.deepEqual(
      layers.map((l) => l.type),
      ["path", "path"]
    );
    const sample = (image, x) => Array.from(image.data.slice((40 * 80 + x) * 4, (40 * 80 + x) * 4 + 3));
    assert.deepEqual(
      [0, 12, 24, 40].map((x) => sample(images[0], x)),
      [
        [255, 255, 255],
        [220, 30, 22],
        [255, 255, 255],
        [30, 170, 40]
      ]
    );
    await run(
      "Update('" +
        layers.find((l) => l.paints?.[0]?.color?.startsWith("#dc") || l.fill?.startsWith("#dc")).id +
        "',{fill:'#0000ff'}); TakeScreenshot(b,'detail')"
    );
    assert.deepEqual(sample(images.at(-1), 12), [0, 0, 255]);
    const fail = await run("Generate('vectorize-image',b,'../outside.png')");
    assert.equal(fail.status, "rolled_back");
  }
);
test(
  "Bezier mesh and GLSL render the same reference frame in captures and standalone exports",
  browserTestOptions,
  async (t) => {
    const { run, images, file } = await fixture(t);
    const code =
      "/* @resolution */ uniform vec2 dims; uniform float u_time; uniform vec3 tint; void main(){ gl_FragColor=vec4(tint.r,gl_FragCoord.y/dims.y,abs(sin(u_time)),1.0); }";
    const r = await run(`
 WriteAsset("shaders/dial.glsl",${JSON.stringify(code)})
 b=Insert(page,{width:200,height:100,layout:"none"})
 m=Insert(b,{type:'rectangle',width:100,height:100,fill:{type:"mesh_gradient",rows:2,columns:2,points:[{position:[0,0],rightHandle:[0.25,0]},[1,0],[0,1],[1,1]],colors:["#f00","#0f0","#00f","#fff"]}})
 s=Insert(b,{type:"ellipse",x:100,width:100,height:100,fill:{type:"shader",url:"shaders/dial.glsl",uniforms:{tint:"#ff0000"}}})
 TakeScreenshot(b,'detail');Export(b,'svg','./surfaces')`);
    assert.ok(r.exports?.length, JSON.stringify(r));
    const sample = (x, y) => Array.from(images[0].data.subarray((y * 200 + x) * 4, (y * 200 + x) * 4 + 3));
    assert.equal(images[0].width, 200);
    assert.ok(sample(3, 3)[0] > 245 && sample(3, 96)[2] > 245, JSON.stringify(sample(3, 3)));
    assert.ok(
      sample(150, 50)[0] > 245 && Math.abs(sample(150, 50)[1] - 127) < 4 && sample(150, 50)[2] < 3,
      JSON.stringify(sample(150, 50))
    );
    const svg = await readFile(file(r.exports[0]), "utf8");
    assert.match(svg, /data:image\/png/);
    assert.doesNotMatch(svg, /gl_FragColor/);
    const bad = await run(
      "WriteAsset('shaders/dial.glsl','void main(){while(true){}gl_FragColor=vec4(1.0);}')"
    );
    assert.equal(bad.status, "rolled_back", JSON.stringify(bad));
    const typo = await run(
      "WriteAsset('shaders/dial.glsl','uniform vec3 tint; void main(){gl_FragColor=vec4(typo,1.0);}')"
    );
    assert.equal(typo.status, "rolled_back", JSON.stringify(typo));
    const stored = await run("WriteAsset('shaders/unused.glsl','void main(){gl_FragColor=vec4(typo);}')");
    assert.equal(stored.status, "saved", JSON.stringify(stored));
    const activate = await run("Update(s,{fill:{type:'shader',url:'shaders/unused.glsl'}})");
    assert.equal(activate.status, "rolled_back", JSON.stringify(activate));
    const count = await run(
      "Update(m,{fill:{type:'mesh_gradient',columns:3,rows:2,colors:['#fff','#fff','#fff','#fff']}})"
    );
    assert.equal(count.status, "rolled_back");
  }
);

async function site(t) {
  const server = createServer((_req, res) => {
    res.setHeader("content-type", "text/html;charset=utf-8");
    res.end(
      `<!doctype html><style>*{margin:0;border:0;padding:0}#box{width:100px;height:80px;background:#234567}button{display:block;background:#ee8899;color:black;font:600 16px/22px Arial}#tile{width:160px;border:2px solid blue;border-radius:5px}</style><div id="box"></div><section id="tile"><button onclick="document.querySelector('#box').style.background='#e24955'">Change</button><svg width="20" height="20"><circle fill="blue" cx="10" cy="10" r="10"/></svg><input type=password value="test-do-not-copy"><aside data-private><span id="secret">private-fixture</span></aside><div contenteditable>edit-fixture</div><p style="-webkit-text-security:disc">secret-fixture</p><div id="first"></div><script>document.querySelector("#first").textContent="initial-"+window.innerWidth</script></section><div style="height:900px"></div>`
    );
  });
  const port = await listenOnFixtureHttpPort(server);
  t.after(() => server.close());
  return "http://127.0.0.1:" + port + "/demo?token=do-not-store";
}
test(
  "Task browser, editable DOM selection, offline viewport and exact visual comparison",
  browserTestOptions,
  async (t) => {
    const { run, inspect, task, images } = await fixture(t);
    const url = await site(t);
    const webBrowser = new BrowserUse({ taskDirectory: task.workspaceRoot });
    t.after(() => webBrowser.dispose());
    const design = (input) => run(input, { webBrowser });
    const r = await design(`web=Insert(page,{type:'browser',width:360,height:240,url:${JSON.stringify(url)}})
 b=Insert(page,{width:100,height:80,fill:'#234567',layout:'none'})`);
    assert.equal(r.status, "saved", JSON.stringify(r));
    assert.deepEqual((await webBrowser.execute("browser_observe", { list: true })).pages, []);
    const opened = await webBrowser.openDesign(url, { width: 360, height: 240 });
    const id = JSON.stringify(opened.pageId);
    const doc = await inspect(r);
    assert.ok(!JSON.stringify(doc).includes("do-not-store"));
    assert.equal(doc.boards[0].browserUrl, url.split("?")[0]);
    assert.equal(doc.boards[0].width, 360);
    const equal = await design(`CompareWeb(b,{pageId:${id},selector:'#box',maxDifference:0,tolerance:0})`);
    assert.equal(equal.comparisons?.[0].status, "passed", JSON.stringify(equal));
    assert.equal(equal.comparisons[0].mismatches, 0);
    assert.equal(images.at(-1).width, 100);
    const edit = await design(`copy=ImportWeb(page,{pageId:${id},selector:'#tile',name:'Editable'})`);
    assert.equal(edit.status, "saved", JSON.stringify(edit));
    const tile = (await inspect(edit)).boards.at(-1);
    assert.equal(tile.width, 164);
    const label = tile.layers.find((l) => l.text === "Change");
    assert.equal(label?.fontSize, 16, JSON.stringify(tile).slice(0, 1300));
    assert.doesNotMatch(JSON.stringify(tile), /test-do-not-copy|private-fixture|secret-fixture|edit-fixture/);
    assert.ok(tile.layers.some((l) => l.text === "initial-360"));
    const restricted = await design(`inner=ImportWeb(page,{pageId:${id},selector:"#secret"})`);
    assert.equal(restricted.web?.[0].layers, 0, JSON.stringify(restricted));
    assert.equal(edit.web[0].bitmaps, 1);
    const changed = await design(`Update('${label.id}',{content:'Next'})`);
    assert.equal(
      (await inspect(changed)).boards.find((b) => b.id === tile.id).layers.find((l) => l.id === label.id)
        .text,
      "Next"
    );
    await webBrowser.execute("browser_act", {
      pageId: opened.pageId,
      action: { type: "click", target: { kind: "role", role: "button", name: "Change" } },
      observation: "none"
    });
    const diff = await design(
      `RefreshBrowser(web,${id});CompareWeb(b,{pageId:${id},selector:'#box'});CompareWeb(b,{pageId:${id},selector:'#tile'})`
    );
    assert.equal(diff.comparisons?.[0].status, "failed", JSON.stringify(diff));
    assert.equal(diff.comparisons[0].mismatches, 8000);
    assert.equal(diff.comparisons[1].status, "size_mismatch");
    assert.notDeepEqual((await inspect(diff)).boards[0].paints, doc.boards[0].paints);
    const resized = await design("RefreshBrowser(web,{pageId:" + id + ",width:500,height:300})");
    assert.deepEqual(
      resized.web.map(({ width, height }) => [width, height]),
      [[500, 300]]
    );
    const edited = await design(
      "RefreshBrowser(web,{pageId:" + id + ",width:540,height:340});Update(web,{width:512})"
    );
    assert.deepEqual(
      edited.web.map(({ width, height }) => [width, height]),
      [[512, 340]]
    );
    await webBrowser.reset();
    const fail = await design(`RefreshBrowser(web,${id})`);
    assert.equal(fail.status, "rolled_back");
    const offline = await run("TakeScreenshot(web,'detail')");
    assert.equal(offline.visualCheck, "rendered", JSON.stringify(offline));
    assert.deepEqual([...images.at(-1).data.slice(0, 3)], [226, 73, 85]);
  }
);
test(
  "a task font is decoded offline and carried into a later edit and export",
  browserTestOptions,
  async (t) => {
    const { run, task, inspect, file } = await fixture(t);
    const bytes = await readFile("web/assets/fonts/FormicandDesignIBMPlexMono-Regular.woff2");
    await publishTaskArtifact({
      ...task,
      producerAgentId: "main",
      relativePath: "brand.woff2",
      content: bytes
    });
    const r = await run(`LoadFont("Studio","./brand.woff2")
 b=Insert(page,{width:500,height:90,layout:"vertical"})
 l=Insert(b,{type:"text",fontFamily:"Studio",content:"0000000000",fontSize:40})`);
    assert.equal(r.status, "saved", JSON.stringify(r));
    const doc = await inspect(r);
    assert.equal(doc.fonts[0].family, "Studio");
    assert.equal(doc.boards[0].layers[0].face, doc.fonts[0].face);
    assert.ok(Math.abs(doc.boards[0].layers[0].width - 240) < 2);
    task.runId = "later";
    const next = await run(
      "Update(l,{content:'iiiiiiiiii'}); TakeScreenshot(b,'detail'); Export(b,'html-css','./brand.html')"
    );
    assert.equal(next.visualCheck, "rendered", JSON.stringify(next));
    assert.equal((await inspect(next)).boards[0].layers[0].width, doc.boards[0].layers[0].width);
    const html = await readFile(file(next.exports[0]), "utf8");
    assert.ok(html.includes(bytes.toString("base64")));
    const bad = await run("LoadFont('Broken','../brand.woff2')");
    assert.equal(bad.status, "rolled_back");
  }
);
test(
  "new design help recipes and copied scripts keep their editable contents",
  browserTestOptions,
  async (t) => {
    const { run } = await fixture(t);
    const { designHelp } = await import("../dist/src/workspace/design-help.js");
    const { answers } = await designHelp({
      topic: "script,mesh_gradient,shader,browser,ImportWeb,CompareWeb,LoadFont,vectorize"
    });
    assert.equal(answers.length, 8);
    for (const answer of answers) assert.ok(answer.example && answer.usage, answer.topic);
    for (const answer of answers.slice(0, 3)) {
      const r = await run(answer.example);
      assert.equal(r.status, "saved", JSON.stringify(r));
    }
    const copy = await run("copied=Copy(page,document);Print(Children(Children(copied)[0]).length)");
    assert.deepEqual(copy.output, [[24]], JSON.stringify(copy));
  }
);
test(
  "copying a Browser retains its frame offline, replaced targets perform no navigation",
  browserTestOptions,
  async (t) => {
    const { run, inspect, task } = await fixture(t);
    const url = JSON.stringify(await site(t));
    const browser = new BrowserUse({ taskDirectory: task.workspaceRoot });
    t.after(() => browser.dispose());
    const r = await run(
      `web=Insert(page,{type:'browser',width:360,height:240,url:${url}}); copy=Copy(web,page); Update(web,{width:420})`,
      { webBrowser: browser }
    );
    assert.equal(r.status, "saved", JSON.stringify(r));
    const doc = await inspect(r);
    assert.deepEqual(
      doc.boards.map((b) => b.width),
      [420, 360]
    );
    for (const board of doc.boards) assert.ok(doc.media[board.paints[0].url]);
    const offline = await run(
      "Copy(page,document); Copy(web,page); inert=Insert(page,{type:'browser',url:'https://example.invalid'}); Replace(inert,{type:'frame',width:160,height:90})"
    );
    assert.equal(offline.status, "saved", JSON.stringify(offline));
    const next = await run(`Copy(web,page,{url:${url}.replace('/demo','/other')})`, { webBrowser: browser });
    assert.ok((await inspect(next)).boards.some((b) => b.browserUrl?.endsWith("/other")));
    const bad = await run(
      "Insert(page,{width:360,height:240,browserUrl:'https://example.invalid/?secret=token'})"
    );
    assert.equal(bad.status, "rolled_back");
  }
);

test(
  "only the viewer of a saved Browser layer can advance its current frame",
  browserTestOptions,
  async (t) => {
    const { DesignBrowsers, browserViewInput } = await import("../dist/src/dashboard/design-browser.js");
    const { handleDesignBrowserRequest } = await import("../dist/src/dashboard/design-browser-routes.js");
    await assert.rejects(
      handleDesignBrowserRequest(
        { method: "POST" },
        {},
        new URL("http://localhost/api/tasks/test/design-browser"),
        { access: { isRunRequest: () => true } },
        "me"
      ),
      { status: 403 }
    );
    const { task, run } = await fixture(t);
    const url = await site(t);
    const browser = new BrowserUse({ taskDirectory: task.workspaceRoot });
    const viewers = new DesignBrowsers();
    t.after(async () => {
      await viewers.dispose();
      await browser.dispose();
    });
    const saved = await run(
      "Insert(page,{id:'web',type:'browser',width:320,height:220,url:" + JSON.stringify(url) + "})",
      { webBrowser: browser }
    );
    assert.equal(saved.status, "saved", JSON.stringify(saved));
    const open = { action: "open", nodeId: "web", path: saved.artifactPath, digest: saved.sha256 };
    assert.equal(browserViewInput.safeParse({ ...open, url }).success, false);
    const view = (body, owner = "me", taskId = task.taskId) =>
      viewers.request(
        task.workspaceRoot,
        taskId,
        owner,
        browserViewInput.parse(body),
        AbortSignal.timeout(15000)
      );
    await assert.rejects(view({ ...open, digest: "0".repeat(64) }), { status: 409 });
    const { session, sequence } = await view(open);
    const refresh = { action: "input", session, sequence: sequence + 1, input: { action: "refresh" } };
    await assert.rejects(view(refresh, "other"), { status: 404 });
    await assert.rejects(view(refresh, "me", "other"), { status: 404 });
    await assert.rejects(view({ ...refresh, input: { action: "click", x: 320, y: 0 } }), { status: 400 });
    assert.equal((await view(refresh)).sequence, sequence + 1);
    await assert.rejects(view(refresh), { status: 409 });
    assert.equal((await view({ action: "close", session })).closed, true);
    await assert.rejects(view(refresh), { status: 404 });
  }
);
test("browser destinations can only be created through a captured Browser node", async (t) => {
  const { run } = await fixture(t);
  const url = "'https://example.invalid/demo'";
  for (const input of [
    "Insert(page,{width:320,height:100,browserUrl:" + url + "})",
    "b=Insert(page,{width:320,height:100}); Update(b,{browserUrl:" + url + "})",
    "WriteAsset('scripts/site.js'," +
      JSON.stringify("return [{type:'frame',width:80,height:60,browserUrl:" + url + "}]") +
      "); Insert(page,{type:'script',width:320,height:100,scriptUri:'scripts/site.js'})",
    "b=Insert(page,{width:320,height:100}); m=Insert(b,{reusable:true,width:100,height:80}); f=Insert(m,{width:80,height:60}); Copy(m,b,{descendants:{[f]:{browserUrl:" +
      url +
      "}}})"
  ]) {
    const result = await run(input);
    assert.equal(result.status, "rolled_back", JSON.stringify(result));
    assert.match(result.errors[0].message, /browser|drawing layers/i);
  }
});

test("pre-board scripts persist, copied descendants regenerate and inherit their new theme", async (t) => {
  const { run, inspect } = await fixture(t);
  const recipe =
    "return Array.from({length:formicand.input.count},(_,i)=>({type:'rectangle',x:i*10,width:6,height:formicand.height,fill:formicand.input.ink}))";
  const setup = await run(
    "WriteAsset('scripts/scale.js'," +
      JSON.stringify(recipe) +
      "); WriteAsset('shaders/red.glsl','void main(){gl_FragColor=vec4(1.,0.,0.,1.);}')"
  );
  assert.equal(setup.status, "read", JSON.stringify(setup));
  const result = await run(`
   SetVariables({ink:{type:"color",value:[{theme:{mode:"light"},value:"#123456"},{theme:{mode:"dark"},value:"#fedcba"}]}})
   board=Insert(page,{width:240,height:80,layout:"none",theme:{mode:"dark"}})
   ruler=Insert(board,{type:"script",scriptUri:"scripts/scale.js",inputs:{count:2,ink:"$ink"},width:100,height:16})
   copy=Copy(board,page,{theme:{mode:"light"},descendants:{[ruler]:{inputs:{count:5,ink:"$ink"},height:28}}})
   Print(Children(Children(copy)[0]).length,ReadAsset("shaders/red.glsl").includes("gl_FragColor"))
 `);
  assert.deepEqual(result.output, [[5, true]], JSON.stringify(result));
  const { boards } = await inspect(result);
  assert.equal(boards[0].layers.at(-1).fill, "#fedcba");
  assert.equal(boards[1].layers.at(-1).fill, "#123456");
  assert.equal(boards[1].layers.at(-1).height, 28);
  const changed = await run("Update(board,{theme:{mode:'light'}}); Print(Get(Children(ruler)[0]).fill)");
  assert.deepEqual(changed.output, [["#123456"]]);
});

test(
  "custom faces measure new text, variables and overrides without a stale layout",
  browserTestOptions,
  async (t) => {
    const { run, inspect, task } = await fixture(t);
    for (const [weight, style] of [
      [400, "Regular"],
      [600, "SemiBold"],
      [700, null]
    ]) {
      await publishTaskArtifact({
        ...task,
        producerAgentId: "main",
        relativePath: "face" + weight + ".woff2",
        content: style
          ? await readFile("web/assets/fonts/FormicandDesignSpaceGrotesk-" + style + ".woff2")
          : Buffer.from([1, 2])
      });
    }
    const invalid = await run("LoadFont('Studio','./face700.woff2')");
    assert.match(invalid.errors[0].message, /WOFF2/);
    const setup = await run(
      "LoadFont('Studio','./face400.woff2',400);LoadFont('Studio','./face600.woff2',600)"
    );
    assert.equal(setup.status, "read", JSON.stringify(setup));
    const first = await run(`
    b=Insert(page,{width:660,height:400,layout:"vertical"})
    a=Insert(b,{type:"text",content:"first",fontFamily:"Studio",fontSize:32})
    title=Insert(b,{type:"text",content:"Title",fontFamily:"Studio",fontSize:32,fontWeight:"semibold"})
    m=Insert(b,{reusable:true,layout:"vertical"})
    l=Insert(m,{type:"text",content:"master",fontFamily:"Studio"})
    Copy(m,b,{descendants:{[l]:{content:"Þ"}}})`);
    assert.equal(first.status, "saved", JSON.stringify(first));
    const doc = await inspect(first);
    const regular = doc.fonts.find((f) => f.weight === 400);
    assert.equal(doc.boards[0].layers[1].face, doc.fonts.find((f) => f.weight === 600).face);
    assert.ok(regular.advances[222] > 0);
    const next = await run("Update(a,{content:'éééééééééé'}); Print(Bounds(a).width)");
    const updated = await inspect(next);
    const width = updated.boards[0].layers[0].width;
    assert.equal(next.output[0][0], width);
    assert.ok(Math.abs(width - updated.fonts[0].advances[233] * 320) < 0.01);
    const reflow = await run("Update(b,{height:420});Print(Bounds(a).width)");
    assert.deepEqual(reflow.output, next.output);
    const variable = await run("SetVariables({label:'ÖÖÖ'}); Update(a,{content:'$label'})");
    assert.ok((await inspect(variable)).fonts[0].advances[214] > 0);
  }
);

test(
  "cancelling temporary design URLs preserves other Task tabs and the original failure",
  browserTestOptions,
  async (t) => {
    const { readWeb } = await import("../dist/src/workspace/design-web.js");
    const { task } = await fixture(t);
    const web = new BrowserUse({ taskDirectory: task.workspaceRoot });
    t.after(() => web.dispose());
    const abort = new AbortController();
    const server = createServer((req, res) => {
      if (req.url === "/slow") {
        abort.abort();
        return;
      }
      res.end("<body>Ready</body>");
    });
    const port = await listenOnFixtureHttpPort(server);
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const url = "http://127.0.0.1:" + port;
    const existing = await web.execute("browser_open", { url, observation: "none" });
    await assert.rejects(
      readWeb(web, { kind: "browser", input: { url: url + "/slow" } }, abort.signal),
      /cancel/i
    );
    assert.ok((await web.captureDesign(existing.pageId, {})).png.length);
    const signal = new AbortController();
    const reason = new Error("cancel capture");
    const capture = web.captureDesign.bind(web);
    web.captureDesign = (...args) => {
      const taking = capture(...args);
      queueMicrotask(() => signal.abort(reason));
      return taking;
    };
    await assert.rejects(
      readWeb(web, { kind: "browser", input: { url } }, signal.signal),
      (e) => e === reason
    );
    assert.deepEqual(
      (await web.execute("browser_observe", { list: true })).pages.map((p) => p.pageId),
      [existing.pageId]
    );
  }
);

test(
  "editable web imports retain container imagery, limit nesting and keep stored inputs masked",
  browserTestOptions,
  async (t) => {
    const { run, inspect, task } = await fixture(t);
    const webBrowser = new BrowserUse({ taskDirectory: task.workspaceRoot });
    t.after(() => webBrowser.dispose());
    const server = createServer((req, res) => {
      res.setHeader("content-type", "text/html;charset=utf-8");
      res.end(
        `<!doctype html><body style="margin:0">
      <div id="card" style="width:240px;height:80px;background:linear-gradient(to right,lime,blue)"> <span style="font-family:' ';line-height:.5px">Edit me</span></div>
      <div contenteditable style="height:40px;background:lime">Editor</div><div role="textbox" style="height:40px;background:lime">Search</div>
      <div data-private contenteditable style="height:40px;background:red">Private</div>
      <div id="fat" style="border:250px solid orange;width:10px;height:10px"></div>
      <section id="deep">` +
          "<div>".repeat(20) +
          "hello" +
          "</div>".repeat(20) +
          "</section>"
      );
    });
    const port = await listenOnFixtureHttpPort(server);
    t.after(() => server.close());
    const opened = await webBrowser.openDesign("http://127.0.0.1:" + port, { width: 320, height: 240 });
    const pixel = (image, x, y) => [
      ...image.data.subarray((image.width * y + x) * 4, (image.width * y + x) * 4 + 3)
    ];
    for (const live of [true, false]) {
      const image = PNG.sync.read((await webBrowser.captureDesign(opened.pageId, { live })).png);
      const grey = [119, 119, 119];
      for (const y of [100, 140]) assert.deepEqual(pixel(image, 170, y), live ? [0, 255, 0] : grey);
      assert.deepEqual(pixel(image, 170, 180), grey);
    }
    const ref = JSON.stringify(opened.pageId);
    const result = await run(
      `
    card=ImportWeb(page,{pageId:${ref},selector:"#card"})
    fat=ImportWeb(page,{pageId:${ref},selector:"#fat"})
    board=Insert(page,{width:500,height:400,layout:"none"})
    inner=Insert(board,{width:400,height:240,layout:"none"})
    more=Insert(inner,{width:320,height:100,layout:"none"})
    ImportWeb(more,{pageId:${ref},selector:"#deep"})`,
      { webBrowser }
    );
    assert.equal(result.status, "saved", JSON.stringify(result));
    assert.ok(result.web[2].truncated);
    const doc = await inspect(result);
    const card = doc.boards[0].layers;
    assert.ok(card.some((n) => n.text === "Edit me" && n.lineHeight >= 1));
    const image = PNG.sync.read(Buffer.from(doc.media[card[0].paints[0].url].split(",")[1], "base64"));
    assert.ok(pixel(image, 3, 55)[1] > 240 && pixel(image, 235, 55)[2] > 240);
    assert.equal(doc.boards[1].layers[0].strokeWidth, 200);
  }
);

test(
  "viewBox and fitted path fills sample the full material in captures and SVG",
  browserTestOptions,
  async (t) => {
    const { run, file, images } = await fixture(t);
    const result = await run(`
    WriteAsset('shaders/x.glsl','uniform vec2 u_resolution;void main(){gl_FragColor=vec4(gl_FragCoord.x/u_resolution.x,0.,0.,1.);}')
    board=Insert(page,{width:400,height:200,layout:"none"})
    const paints=[{type:"mesh_gradient",rows:2,columns:2,colors:["#f00","#00f","#f00","#00f"]},{type:"shader",url:"shaders/x.glsl"}];
    paints.forEach((fill,i)=>{
      Insert(board,{type:"path",width:200,height:100,y:i*100,geometry:"M2 3H12V13H2Z",...(i?{}:{viewBox:[2,3,10,10]}),fill})
      Insert(board,{type:"rectangle",width:200,height:100,x:200,y:i*100,fill})
    })
    TakeScreenshot(board,'detail'); Export(board,'svg','./paths')`);
    assert.equal(result.status, "saved", JSON.stringify(result));
    const source = await readFile(file(result.exports[0]), "utf8");
    assert.match(source, /patternTransform=/);
    for (const y of [45, 145])
      for (const x of [5, 100, 194]) {
        const pos = (400 * y + x) * 4;
        assert.ok(Math.abs(images[0].data[pos] - images[0].data[pos + 800]) <= 2);
      }
  }
);

test("linked scripts release unreferenced resources without changing a detached import", async (t) => {
  const { run, task } = await fixture(t);
  const lib = await run(`
    WriteAsset("scripts/one.js","return [{type:'rectangle',width:20,height:10}]")
    b=Insert(page,{width:260,height:200,layout:"none"})
    m=Insert(b,{name:"Gauge",layout:"none",reusable:true,width:220,height:100})
    d=Insert(m,{type:"script",width:180,height:60,scriptUri:"scripts/one.js"})`);
  assert.ok(lib.saved, JSON.stringify(lib));
  const app = await run({
    doc: "new",
    input: `Title("App");linked=Link("${lib.doc}","Gauge");local=Import("${lib.doc}","Gauge")`
  });
  assert.ok(app.saved, JSON.stringify(app));
  const initial = (await designContext(task, { doc: app.doc })).assets;
  assert.equal(initial.length, 2);
  const changed = await run({
    doc: lib.doc,
    input: `WriteAsset("scripts/two.js","return [{type:'rectangle',width:30,height:10}]");Update(d,{scriptUri:"scripts/two.js"})`
  });
  assert.ok(changed.saved, JSON.stringify(changed));
  const synced = await designContext(task, { doc: app.doc });
  assert.equal(synced.links[0].status, "current", JSON.stringify(synced.links));
  assert.equal(synced.assets.length, 2);
  assert.equal(initial.filter((name) => synced.assets.includes(name)).length, 1);
});

test(
  "live shaders keep a bounded working set and leave other layers usable when WebGL fails",
  browserTestOptions,
  async (t) => {
    const { build } = await import("esbuild");
    const bundle = await build({
      entryPoints: ["web/assets/prototype/surfaces.js"],
      bundle: true,
      format: "iife",
      globalName: "surfaces",
      write: false
    });
    const host = await chromium.launch();
    t.after(() => host.close());
    const page = await host.newPage({ reducedMotion: "no-preference" });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(() => {
      const control = new AbortController();
      const live = globalThis.surfaces.liveSurfaces(document.body, control.signal);
      const proto = WebGLRenderingContext.prototype;
      const link = proto.linkProgram,
        draw = proto.drawArrays;
      const counts = { links: 0, draws: 0 };
      globalThis.stats = counts;
      proto.linkProgram = function (...args) {
        counts.links++;
        return link.apply(this, args);
      };
      proto.drawArrays = function (...args) {
        counts.draws++;
        return draw.apply(this, args);
      };
      for (let i = 0; i < 13; i++) {
        const container = document.createElement("div");
        const still = document.createElement("div"),
          overlay = document.createElement("div");
        const canvas = document.createElement("canvas");
        container.style.height = "16px";
        canvas.style.cssText = "width:16px;height:16px";
        overlay.append(canvas);
        container.append(still, overlay);
        document.body.append(container);
        live.add(
          container,
          {
            type: "shader",
            fragment:
              "uniform float u_time; void main(){gl_FragColor=vec4(sin(u_time+" + i + ".0),0.,0.,1.);}"
          },
          16,
          16,
          canvas
        );
      }
    });
    await page.waitForFunction(() => globalThis.stats.draws >= 24, null, { timeout: 5000 });
    const counts = await page.evaluate(() => ({ ...globalThis.stats }));
    await page.waitForFunction((n) => globalThis.stats.draws >= n + 36, counts.draws, { timeout: 5000 });
    assert.equal(await page.evaluate(() => globalThis.stats.links), counts.links);
    assert.equal(
      await page.locator("canvas").evaluateAll((items) => items.filter((el) => el.width).length),
      12
    );
    await page.reload();
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const result = await page.evaluate(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
        return kind === "webgl" ? null : getContext.call(this, kind, ...args);
      };
      return globalThis.surfaces.surfaceImage(
        { type: "shader", fragment: "void main(){gl_FragColor=vec4(1.);}" },
        16,
        16
      );
    });
    assert.match(result, /^data:image\/png/);
    assert.deepEqual(errors, []);
  }
);
test(
  "shader inputs sample originals, preceding fills, children and only lower siblings",
  browserTestOptions,
  async (t) => {
    const { task, run, images, file } = await fixture(t);
    for (const [relativePath, top, bottom] of [
      ["first.png", [255, 0, 0], [0, 0, 255]],
      ["second.png", [0, 255, 0], [255, 255, 0]]
    ]) {
      const png = new PNG({ width: 16, height: 16 });
      for (let i = 0; i < 256; i++) png.data.set([...(i < 128 ? top : bottom), 255], 4 * i);
      await publishTaskArtifact({
        ...task,
        producerAgentId: "main",
        relativePath,
        content: PNG.sync.write(png)
      });
    }
    const result = await run(`
    WriteAsset("fx/invert.glsl","uniform sampler2D u_image; uniform vec2 u_resolution; void main(){vec4 c=texture2D(u_image,gl_FragCoord.xy/u_resolution);gl_FragColor=vec4(1.-c.rgb,c.a);}")
    const fx={type:"shader",url:"fx/invert.glsl"}
    const invert=(u_image)=>({...fx,uniforms:{u_image}})
    b=Insert(page,{width:240,height:120,layout:"none",fill:"#fff"})
    const rect={type:"rectangle",width:60,height:60}
    pic=Insert(b,{...rect,fill:invert("./first.png")})
    under=Insert(b,{...rect,x:60,fill:[{type:"image",url:"./first.png",mode:"stretch"},invert("formicand:object")]})
    group=Insert(b,{type:"frame",layout:"none",x:120,width:60,height:60,fill:"#0f0",effect:fx})
    child=Insert(group,{...rect,width:30,fill:"#f00"})
    chain=Insert(b,{...rect,x:180,fill:"#f00",effect:[fx,fx]})
    floor1=Insert(b,{...rect,y:60,fill:"#f00"})
    floor2=Insert(b,{...rect,type:"button",x:60,y:60,fill:"#0f0",toggle:"@hiddenFx"})
    glass=Insert(b,{...rect,y:60,fill:invert("formicand:background")})
    front=Insert(b,{...rect,y:60,fill:"#00f",opacity:0.2})
    const tile={...rect,width:30,fill:{type:"image",url:"./first.png",mode:"stretch"}}
    const pair=Insert(b,{type:"frame",layout:"none",width:60,height:60,x:120,y:60,flipX:true})
    Insert(pair,tile)
    Insert(pair,{...tile,x:30})
    Insert(pair,{...rect,rotation:90,fill:invert("formicand:background")})
    Insert(b,{...rect,type:"ellipse",x:180,y:60,effect:invert("./first.png")})
    Insert(b,{...rect,id:"hiddenFx",fill:"#0f0",effect:fx,hidden:true})
    TakeScreenshot(b,"detail")
    Export(b,"svg","./inputs")
    Export(b,"html-css","./inputs.html")
    Export(b,"png","./images")
  `);
    assert.equal(result.status, "saved", JSON.stringify(result));
    assert.equal(images.length, 1, JSON.stringify(result));
    const check = (png, x, y, expected) => {
      const k = png.width / 240;
      const i = (y * png.width + x) * 4 * k;
      const pixel = [...png.data.subarray(i, i + 3)];
      assert.ok(
        pixel.every((c, index) => Math.abs(c - expected[index]) <= 2),
        JSON.stringify({ x, y, pixel, expected })
      );
    };
    function verify(png) {
      assert.ok([240, 480].includes(png.width));
      for (const x of [30, 90]) {
        check(png, x, 12, [0, 255, 255]);
        check(png, x, 45, [255, 255, 0]);
      }
      check(png, 135, 30, [0, 255, 255]);
      check(png, 165, 30, [255, 0, 255]);
      check(png, 210, 30, [255, 0, 0]);
      check(png, 30, 90, [0, 204, 255]);
      check(png, 90, 90, [0, 255, 0]);
      for (const x of [135, 165, 210]) {
        check(png, x, 72, [0, 255, 255]);
        check(png, x, 105, [255, 255, 0]);
      }
      check(png, 182, 62, [255, 255, 255]);
    }
    verify(images[0]);
    assert.equal(result.exports?.length, 3, JSON.stringify(result));
    const host = await chromium.launch();
    t.after(() => host.close());
    const preview = await host.newPage({ offline: true });
    for (const item of result.exports) {
      const bytes = await readFile(file(item));
      if (item.artifactPath.endsWith(".png")) verify(PNG.sync.read(bytes));
      else {
        const text = bytes.toString();
        assert.match(text, /data:image\/png/);
        assert.doesNotMatch(text, /gl_FragColor|sampler2D/);
        await preview.goto(pathToFileURL(file(item)).href);
        const view = preview.locator(item.artifactPath.endsWith(".svg") ? "svg:root" : "[data-view]");
        verify(PNG.sync.read(await view.screenshot()));
        if (item.artifactPath.endsWith(".html")) {
          for (const expected of [
            [255, 0, 255],
            [0, 255, 255],
            [255, 0, 255]
          ]) {
            await view.locator("[data-shape=button]").click();
            check(PNG.sync.read(await view.screenshot()), 30, 12, expected);
          }
        }
      }
    }
    const updated = await run(`
    Update(pic,{fill:{type:"shader",url:"fx/invert.glsl",uniforms:{u_image:"./second.png"}}})
    Update(glass,{x:60})
    Update(child,{fill:"#00f"})
    TakeScreenshot(b,"detail")`);
    assert.equal(images.length, 2, JSON.stringify(updated));
    check(images[1], 30, 12, [255, 0, 255]);
    check(images[1], 30, 45, [0, 0, 255]);
    check(images[1], 90, 90, [255, 0, 255]);
    check(images[1], 135, 30, [255, 255, 0]);
  }
);

test(
  "object sampling retains the bundled typeface and transparent glyph edges",
  browserTestOptions,
  async (t) => {
    const { run, images } = await fixture(t);
    const result = await run(`
    WriteAsset("fx/keep.glsl","uniform sampler2D u_image;uniform vec2 u_resolution;void main(){gl_FragColor=texture2D(u_image,gl_FragCoord.xy/u_resolution);}")
    b=Insert(page,{width:440,height:160,layout:"none",fill:"#fff"})
    const label={type:"text",content:"AFFI 123.7",fontFamily:"Chakra Petch",fontWeight:600,fontSize:56,width:440,height:80,fill:"#000"}
    Insert(b,label)
    Insert(b,{...label,y:80,effect:{type:"shader",url:"fx/keep.glsl"}})
    TakeScreenshot(b,"detail")
  `);
    assert.equal(images.length, 1, JSON.stringify(result));
    const { width, height, data } = images[0];
    let diff = 0,
      ink = 0;
    for (let i = 0; i < width * height * 2; i += 4) {
      ink += 255 - data[i];
      diff += Math.abs(data[i] - data[i + width * height * 2]);
    }
    assert.ok(ink > 255 * 500);
    assert.ok(diff / ink < 0.08, "Relative ink difference " + diff / ink);
  }
);

test(
  "one fragment combines photo, object and changing background inputs in playback",
  browserTestOptions,
  async (t) => {
    const { task, run, images } = await fixture(t);
    const png = new PNG({ width: 1, height: 1 });
    png.data.set([203, 12, 51, 255]);
    await publishTaskArtifact({
      ...task,
      producerAgentId: "main",
      relativePath: "sample.png",
      content: PNG.sync.write(png)
    });
    const result = await run(`
    WriteAsset("trio.frag","uniform sampler2D photo; uniform sampler2D content; uniform sampler2D behind; void main(){vec2 uv=vec2(.5);gl_FragColor=vec4(texture2D(photo,uv).r,texture2D(content,uv).g,texture2D(behind,uv).b,1.);}")
    WriteAsset("source.frag","uniform sampler2D ink; void main(){gl_FragColor=texture2D(ink,vec2(.5));}")
    b=Insert(page,{layout:"none",width:320,height:100,fill:"#fff"})
    const rect={type:"rectangle",width:80,height:100}
    ground=Insert(b,{...rect,fill:"#000073"})
    const trio={type:"shader",url:"trio.frag",uniforms:{photo:"./sample.png",content:"formicand:object",behind:"formicand:background"}}
    const source={type:"shader",url:"source.frag",uniforms:{ink:"./sample.png"}}
    Insert(b,{...rect,fill:["#005400",trio]})
    Insert(b,{...rect,x:80,stroke:source,strokeWidth:10})
    Insert(b,{type:"icon",icon:"check",x:160,width:80,height:80,fill:source})
    toggle=Insert(b,{type:"button",x:240,y:10,width:75,height:50,text:"Toggle",toggle:ground})
    Play(b,[{click:toggle,shot:b},{click:toggle,shot:b}])
  `);
    assert.equal(result.play?.[0]?.status, "passed", JSON.stringify(result));
    assert.equal(images.length, 2, JSON.stringify(result));
    const rgb = (image, x, y) => [
      ...image.data.subarray((image.width * y + x) * 4, (image.width * y + x) * 4 + 3)
    ];
    assert.deepEqual(
      images.map((image) => rgb(image, 40, 50)),
      [
        [203, 84, 255],
        [203, 84, 115]
      ]
    );
    for (const image of images) {
      assert.deepEqual(rgb(image, 85, 30), [203, 12, 51]);
      assert.deepEqual(rgb(image, 110, 30), [255, 255, 255]);
      let ink = 0;
      for (let y = 0; y < 80; y++)
        for (let x = 160; x < 240; x++) if (rgb(image, x, y)[1] < 30 && rgb(image, x, y)[0] > 180) ink++;
      assert.ok(ink > 80 && ink < 2000, "Expected a red check, got " + ink + " pixels");
    }
  }
);
