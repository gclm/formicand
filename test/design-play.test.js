import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { mkdir, mkdtemp, rm, readFile, writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { browserTestOptions } from "./browser-fixture.mjs";
import { readScene, designFiles } from "../dist/src/workspace/prototype.js";
import { PrototypeBrowser } from "../dist/src/workspace/prototype-browser.js";
import { executeDesign, designContext } from "../dist/src/workspace/design.js";

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "design-play-"));
  const task = { workspaceRoot, taskId: "test", runId: "play" };
  const browser = new PrototypeBrowser(workspaceRoot);
  t.after(async () => {
    await browser.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  const images = [];
  const run = async (input, image = true) => {
    const data = await executeDesign(
      task,
      { input },
      { browser, onImage: image ? (bytes) => images.push(PNG.sync.read(bytes)) : undefined }
    );
    assert.notEqual(data.status, "rolled_back", JSON.stringify(data));
    return data;
  };
  return { task, run, images };
}

test(
  "Play shots and initial screenshots identify the exact frame sent to the model",
  browserTestOptions,
  async (t) => {
    const { run, images } = await fixture(t);
    const result = await run(`
    stage=Insert(page,{width:320,height:200,layout:'none'})
    playing=Insert(stage,{type:'frame',width:320,height:100,layout:'none',fill:'#00CC00'})
    Insert(playing,{type:'text',content:'正在播放'})
    paused=Insert(stage,{type:'frame',width:320,height:100,layout:'none',fill:'#EE0000',hidden:true})
    Insert(paused,{type:'text',content:'已暂停'})
    btn=Insert(stage,{type:'button',x:10,y:120,width:140,height:60,icon:'pause',activeIcon:'play',text:'播放',fill:'#0000FF',activeFill:'#FF6600',toggle:paused,alternate:playing})
    Play(stage,[{click:btn,expect:{visible:paused,hidden:playing},shot:stage},
                {click:btn,expect:{visible:playing,hidden:paused}}])
    TakeScreenshot([stage],'full')
  `);
    assert.equal(result.play[0].status, "passed", JSON.stringify(result));
    const sample = (img) => {
      const i = (Math.floor(img.height / 4) * img.width + Math.floor(img.width / 2)) * 4;
      return [...img.data.subarray(i, i + 3)];
    };
    assert.deepEqual(images.map(sample), [
      [0, 204, 0],
      [238, 0, 0]
    ]);
    assert.deepEqual(
      images.map((img) => {
        const i = (Math.floor(img.height * 0.75) * img.width + Math.floor(img.width * 0.08)) * 4;
        return [...img.data.subarray(i, i + 3)];
      }),
      [
        [0, 0, 255],
        [255, 102, 0]
      ]
    );
    assert.deepEqual(
      result.screenshots.map(({ image, mode, play, step }) => [image, mode, play, step]),
      [
        [1, "initial", undefined, undefined],
        [2, "played", 1, 1]
      ]
    );
    assert.equal(result.play[0].steps[0].image, 2);
    assert.equal(result.play[0].steps[1].image, undefined);
    // Leave a separate Play paused, without requesting any step images.
    const only = await run("Play(stage,[{click:btn,expect:{visible:paused,hidden:playing}}])");
    assert.equal(only.play[0].status, "passed");
    assert.equal(only.screenshots, undefined);
    const initial = await run("TakeScreenshot(stage)");
    assert.deepEqual(
      initial.screenshots.map((s) => [s.image, s.mode]),
      [[1, "initial"]]
    );
    assert.deepEqual(sample(images[2]), [0, 204, 0]);
  }
);

test(
  "linked Unsplash fills render in a network-isolated browser and keep credited links in HTML",
  browserTestOptions,
  async (t) => {
    const { task } = await fixture(t);
    const pixels = new PNG({ width: 12, height: 12 });
    for (let i = 0; i < pixels.data.length; i += 4) pixels.data.set([15, 170, 65, 255], i);
    const url = "https://images.unsplash.com/photo-1001-abcd?ixid=example&fit=crop&w=1080";
    let downloads = 0;
    const services = {
      online: true,
      libraries: {
        unsplash: async () => [
          {
            url,
            credit: "C. Chan · Unsplash",
            href: "https://unsplash.com/@studio?utm_source=formicand&utm_medium=referral"
          }
        ]
      },
      download: async (address) => {
        assert.equal(address, url);
        downloads++;
        return PNG.sync.write(pixels);
      }
    };
    const captures = [];
    const options = { services, onImage: (bytes) => captures.push(PNG.sync.read(bytes)) };
    const created = await executeDesign(
      task,
      {
        input: `const board=Insert(page,{width:320,height:200,layout:"none"})
    const tile=Insert(board,{type:"rectangle",width:200,height:180})
    Generate("stock",tile,"landscape",{provider:"unsplash"})
    TakeScreenshot(board)
    Export(board,"html-css","./photos.html")
    Export(board,"png","./photos",{scale:1})`
      },
      options
    );
    assert.equal(created.visualCheck, "rendered", JSON.stringify(created));
    assert.equal(created.exports?.length, 2, JSON.stringify(created));
    const out = join(task.workspaceRoot, task.taskId, "artifacts");
    const html = await readFile(join(out, "photos.html"), "utf8");
    assert.ok(
      html.includes("https://images.unsplash.com/photo-1001-abcd?ixid=example&amp;fit=crop&amp;w=1080")
    );
    assert.ok(html.includes("https://unsplash.com/@studio?utm_source=formicand&amp;utm_medium=referral"));
    assert.ok(html.includes("C. Chan · Unsplash"));
    assert.equal(downloads, 1);
    const saved = PNG.sync.read(await readFile(join(out, created.exports[1].artifactPath)));
    const reopened = await executeDesign(task, { input: "TakeScreenshot(board)" }, options);
    assert.equal(reopened.visualCheck, "rendered", JSON.stringify(reopened));
    assert.equal(downloads, 2);
    assert.equal(captures.length, 2);
    for (const photo of [...captures, saved]) {
      const center = (photo.width * Math.floor(photo.height / 2) + Math.floor(photo.width / 2)) * 4;
      const rgba = [...photo.data.subarray(center, center + 4)];
      assert.ok(rgba[1] > 140 && rgba[0] < 50 && rgba[2] < 100, String(rgba));
    }
    const offline = await executeDesign(
      task,
      { input: "TakeScreenshot(board)" },
      { ...options, services: { ...services, online: false } }
    );
    assert.match(offline.previewWarning, /online Unsplash/);
    assert.equal(offline.visualCheck, "partial");
    assert.equal(downloads, 2);
  }
);

test(
  "requested boards take priority past twelve photos and Play renders a linked destination even on failure",
  browserTestOptions,
  async (t) => {
    const { task } = await fixture(t);
    const pixels = new PNG({ width: 8, height: 8 });
    for (let i = 0; i < pixels.data.length; i += 4) pixels.data.set([220, 40, 20, 255], i);
    const downloads = [];
    const services = {
      online: true,
      libraries: {
        unsplash: async (q) => [{ url: "https://images.unsplash.com/photo-" + q + "?ixid=sample" }]
      },
      download: async (url) => {
        downloads.push(url);
        return PNG.sync.write(pixels);
      }
    };
    const images = [];
    const run = (input, custom = services) =>
      executeDesign(task, { input }, { services: custom, onImage: (img) => images.push(PNG.sync.read(img)) });
    const initial = await run(`const earlier=Insert(page,{width:600,height:640,layout:'vertical'})
    for(let i=0;i<12;i++)Generate('stock',Insert(earlier,{type:'rectangle',width:120,height:40}),'t'+i,{provider:'unsplash'})`);
    assert.equal(initial.mediaPending, 0, JSON.stringify(initial));
    const added = await run(`const start=Insert(page,{width:320,height:200})
    const last=Insert(page,{width:320,height:200,layout:'none'})
    const action=Insert(start,{type:'button',text:'Go',focusBoard:last})
    const photo=Insert(last,{type:'rectangle',width:320,height:200})
    Generate('stock',photo,'last',{provider:'unsplash'})`);
    assert.equal(added.mediaPending, 0, JSON.stringify(added));
    assert.equal(downloads.length, 13);
    downloads.length = 0;
    const rendered = await run("TakeScreenshot(last);Export(last,'png','./print')");
    assert.equal(rendered.visualCheck, "rendered", JSON.stringify(rendered));
    assert.equal(rendered.exports.length, 1);
    const passed = await run("Play(start,[{click:action,shot:true}])");
    assert.equal(passed.play[0].status, "passed", JSON.stringify(passed));
    const failed = await run("Play(start,[{click:action,expect:{board:start}}])");
    assert.equal(failed.play[0].status, "needs_changes");
    assert.deepEqual(downloads, Array(3).fill("https://images.unsplash.com/photo-last?ixid=sample"));
    assert.equal(images.length, 3);
    for (const img of images) {
      const center = (img.width * Math.floor(img.height / 2) + Math.floor(img.width / 2)) * 4;
      assert.ok(
        img.data[center] > 190 && img.data[center + 1] < 75,
        Array.from(img.data.subarray(center, center + 4)).join()
      );
    }
    const offline = await run("Export(last,'png','./offline')", { ...services, online: false });
    assert.match(offline.exportError, /offline/);
    assert.equal(offline.exports, undefined);
  }
);

test(
  "the real pointer detects a covered footer in a published board, tries exposed edges and resets on replay",
  browserTestOptions,
  async (t) => {
    const { task, run } = await fixture(t);
    const initial = await run(
      `Title('Grid')
    home=Insert(page,{type:'frame',layout:'none',width:640,height:470,id:'home'})
    Insert(home,{id:'mode',type:'switch',x:10,y:12,width:90,height:44,toggle:'grid'})
    Insert(home,{id:'footer',type:'button',x:450,y:401,width:160,height:46,text:'联系我',toggle:'pop'})
    grid=Insert(home,{id:'grid',type:'frame',layout:'none',x:0,y:90,width:640,height:370,hidden:true,fill:'#fff'})
    Insert(grid,{id:'label',type:'text',x:426,y:304,width:200,height:64,content:'Tide'})
    Insert(home,{id:'pop',type:'frame',x:320,y:270,width:310,height:110,hidden:true,fill:'#333'})`,
      false
    );
    assert.ok(initial.saved);
    const steps = `Play('home',[{click:'mode',expect:{checked:'mode',visible:'grid'}},{click:'footer',expect:{visible:'pop'}}])`;
    const covered = await run(steps, false);
    assert.equal(covered.status, "needs_changes", JSON.stringify(covered));
    const miss = covered.play[0].steps[1];
    assert.equal(miss.code, "target_occluded");
    assert.equal(miss.hit, "label");
    assert.equal(miss.coveringAncestor, "grid");
    assert.equal((await designFiles(task)).length, 1);
    const exposed = await run("Update('grid',{height:340});" + steps);
    assert.equal(exposed.play[0].status, "passed");
    assert.equal(exposed.play[0].steps[1].partial, true);
    const repaired = await run(`Update('grid',{height:288});${steps}
    Play('home',[{expect:{hidden:['pop','grid'],unchecked:'mode'}},{click:'footer',expect:{visible:'pop'}},{click:'footer',expect:{hidden:'pop'}}])`);
    assert.deepEqual(
      repaired.play.map((p) => p.status),
      ["passed", "passed"]
    );
    const latest = repaired;
    assert.equal(latest.artifactId, initial.artifactId);
    const inspect = async (ref) => (await readScene(task, ref.artifactPath)).doc;
    assert.equal((await inspect(initial)).boards[0].layers.find((l) => l.id === "grid").height, 288);
    assert.equal((await inspect(latest)).boards[0].layers.find((l) => l.id === "pop").hidden, true);
  }
);

test(
  "checkbox, radio, text input, focusBoard, enablement and back use isolated Chromium events",
  browserTestOptions,
  async (t) => {
    const { run } = await fixture(t);
    const data = await run(
      `
    home=Insert(page,{type:'frame',layout:'vertical',width:600,height:530,gap:12,padding:32})
    other=Insert(page,{type:'frame',width:340,height:200})
    back=Insert(other,{type:'button',text:'Back',focusBoard:home})
    a=Insert(home,{type:'radio',text:'A',group:'choice'})
    b=Insert(home,{type:'radio',text:'B',group:'choice'})
    nameField=Insert(home,{type:'input',text:'Name',width:300,height:42})
    consent=Insert(home,{type:'checkbox',text:'Agree'})
    go=Insert(home,{type:'button',text:'Continue',focusBoard:other,enabledBy:'choice'})
    hidden=Insert(home,{type:'button',text:'Hidden',hidden:true})
    Play(home,[{expect:{disabled:go}},{click:go}])
    Play(home,[{click:hidden}])
    Play(home,[
      {click:a,expect:{enabled:go,checked:a}},{click:b,expect:{unchecked:a,checked:b}},
      {input:nameField,value:'知遥',expect:{focused:nameField,value:{[nameField]:'知遥'}}},
      {click:consent,expect:{checked:consent}},{press:'Enter',expect:{unchecked:consent}},
      {click:go,expect:{board:other,visible:back}},{click:back,expect:{board:home,checked:b}}
    ])
  `,
      false
    );
    assert.equal(data.play[0].steps[1].code, "target_disabled");
    assert.equal(data.play[1].steps[0].code, "target_hidden");
    assert.equal(data.play[2].status, "passed", JSON.stringify(data.play[2]));
  }
);

test(
  "button icons affect real pixels and sizing, and the active switch uses the accent",
  browserTestOptions,
  async (t) => {
    const { run, images } = await fixture(t);
    const start = await run(`SetVariables({accent:{type:'color',value:'#AA492B'}})
    home=Insert(page,{type:'frame',layout:'vertical',width:360,height:200,padding:20,gap:10})
    contact=Insert(home,{type:'button',text:'Contact',icon:'mail',fill:'#AA492B',fontSize:16})
    toggle=Insert(home,{type:'switch',checked:true})
    TakeScreenshot([contact,toggle],'detail')`);
    assert.equal(start.visualCheck, "rendered");
    const change = await run("Update(contact,{icon:null});TakeScreenshot(contact,'detail')");
    assert.deepEqual(change.layoutIssues, []);
    assert.equal(images.length, 3);
    const [icon, track, plain] = images;
    assert.ok(icon.width - plain.width >= 26);
    const colors = (img, x, y) => [...img.data.slice((img.width * y + x) * 4, (img.width * y + x) * 4 + 3)];
    assert.deepEqual(colors(track, 18, 8), [170, 73, 43]);
    let white = 0;
    for (let y = 10; y < 30; y++)
      for (let x = 16; x < 34; x++) if (colors(icon, x, y).every((c) => c > 190)) white++;
    assert.ok(white > 19, "mail outline rendered inside button");
  }
);

test(
  "a list and grid share one slot, the footer moves and the popover follows its anchor",
  browserTestOptions,
  async (t) => {
    const { run, images } = await fixture(t);
    const result = await run(`
    home=Insert(page,{type:'frame',layout:'vertical',width:480,height:600,gap:12,padding:24})
    mode=Insert(home,{type:'switch',text:'Grid',toggle:'@grid',alternate:'@list'})
    list=Insert(home,{type:'frame',width:'fill_container',height:80,fill:'#F1EEE8'})
    grid=Insert(home,{type:'frame',layout:'grid',columns:2,width:'fill_container',height:220,hidden:true})
    for(let i=0;i<4;i++)Insert(grid,{type:'rectangle',height:100,width:'fill_container',fill:'#DDDDEE'})
    footer=Insert(home,{type:'button',text:'Contact',fill:'#248A68',toggle:'@pop'})
    pop=Insert(home,{type:'frame',anchorTo:footer,placement:'bottom',offset:8,width:150,height:60,hidden:true,fill:'#AA492B'})
    close=Insert(pop,{type:'button',text:'Close',toggle:pop})
    Play(home,[{click:footer,expect:{visible:pop},shot:true},{click:close,expect:{hidden:pop}},
      {click:mode,expect:{visible:grid,hidden:list}},{click:footer,expect:{visible:pop},shot:true},
      {click:close,expect:{hidden:pop}},{click:mode,expect:{visible:list,hidden:grid}},{click:footer,expect:{visible:pop},shot:true}])
    Print(Get(grid,(n,c)=>c.depth===1?c.bounds.x:undefined))
  `);
    assert.equal(result.play[0].status, "passed", JSON.stringify(result));
    assert.equal(images.length, 3);
    const firstPixel = (img, r, g, b) => {
      for (let i = 0; i < img.data.length; i += 4)
        if (img.data[i] === r && img.data[i + 1] === g && img.data[i + 2] === b)
          return Math.floor(i / 4 / img.width);
      return -1;
    };
    const buttons = images.map((img) => firstPixel(img, 36, 138, 104));
    const pops = images.map((img) => firstPixel(img, 170, 73, 43));
    assert.ok(buttons[0] > 100 && pops[0] > buttons[0]);
    assert.ok(Math.abs(buttons[1] - buttons[0] - 140) <= 1, JSON.stringify(buttons));
    assert.equal(pops[1] - pops[0], buttons[1] - buttons[0]);
    assert.deepEqual(images[0].data, images[2].data);
    assert.deepEqual(result.output, [[[0, 216, 0, 216]]]);
  }
);

test(
  "a forced screenshot cannot pass a failed interaction and a local edit retries it automatically",
  browserTestOptions,
  async (t) => {
    const { run, task } = await fixture(t);
    const blocked = await run(`home=Insert(page,{type:'frame',layout:'none',width:400,height:280})
    modal=Insert(home,{type:'frame',width:120,height:90,x:10,y:18,hidden:true,fill:'#224466'})
    openButton=Insert(home,{type:'button',text:'Open',toggle:modal,x:20,y:142})
    cover=Insert(home,{type:'rectangle',width:180,height:100,x:4,y:122,fill:'#999999'})
    Play(home,[{click:openButton,expect:{visible:modal}}])`);
    assert.equal(blocked.status, "needs_changes");
    assert.equal(blocked.directChecks.failed[0].hit, blocked.refs.cover);
    assert.equal((await designFiles(task)).length, 1);
    const view = await run("TakeScreenshot([modal],'detail',{show:modal}); Print(Get(modal).hidden)");
    assert.equal(view.screenshots[0].mode, "forced");
    assert.equal(view.play, "not_run");
    assert.deepEqual(view.output, [[true]]);
    assert.equal((await designFiles(task)).length, 1);
    const unrelated = await run("Play(home,[{expect:{hidden:modal}}])");
    assert.equal(unrelated.play[0].status, "passed");
    assert.ok(unrelated.checksPending);
    assert.equal((await designFiles(task)).length, 1);
    const probe = await run("Play(home,[{click:openButton}],{required:false})");
    assert.ok(probe.checksPending, JSON.stringify(probe));
    assert.equal((await designFiles(task)).length, 1);
    const fixed = await run("Move(cover,home,0)");
    assert.equal(fixed.play[0].status, "passed", JSON.stringify(fixed));
    assert.deepEqual(fixed.directChecks.passed, [blocked.refs.openButton]);
    assert.equal((await designFiles(task)).length, 1);
  }
);

test(
  "anchored popover tracks a multiline label at two widths without truncating the text",
  browserTestOptions,
  async (t) => {
    const { run } = await fixture(t);
    const verify = `Print(Get(board,(n,c)=>[n.id,c.boardBounds]));Play(board,[{click:contact,expect:{visible:pop},shot:true}])`;
    const wide = await run(`
    board=Insert(page,{type:'frame',width:640,height:640,padding:24,gap:20,layout:'vertical'})
    text=Insert(board,{type:'text',fontSize:19,width:'fill_container',content:'介绍文字清晰可读。'.repeat(6)})
    contact=Insert(board,{type:'button',text:'Contact',toggle:'@pop'})
    pop=Insert(board,{type:'frame',width:180,height:64,anchorTo:contact,hidden:true,fill:'#654321',offset:8})
    ${verify}
  `);
    const narrow = await run(
      `Update(board,{width:360}); Update(text,{content:Get(text).content.repeat(2)}); ${verify}`
    );
    for (const data of [wide, narrow]) {
      assert.deepEqual(data.layoutIssues, []);
      const boxes = Object.fromEntries(data.output[0][0]);
      const btn = boxes[wide.refs.contact],
        pop = boxes[wide.refs.pop];
      assert.equal(pop.y, btn.y + btn.height + 8);
      assert.ok(pop.x >= 0);
      assert.equal(data.play[0].status, "passed");
    }
    assert.ok(narrow.output[0][0][1][1].height > wide.output[0][0][1][1].height);
  }
);

test(
  "a themed radio uses the accent on its tick, outline and text, and an edge popover aligns to its trigger",
  browserTestOptions,
  async (t) => {
    const { run, images } = await fixture(t);
    const result = await run(`SetVariables({accent:{type:'color',value:'#A74325'}})
 home=Insert(page,{type:'frame',width:440,height:260,layout:'none'})
 choice=Insert(home,{type:'radio',group:'sort',x:16,y:24,width:140,height:40,text:'中文'})
 button=Insert(home,{type:'button',x:332,y:52,width:84,height:42,text:'Info',toggle:'@pop'})
 pop=Insert(home,{type:'frame',width:240,height:90,anchorTo:button,hidden:true,fill:'#F2EBDD'})
 Print(Get(pop,(node,c)=>c.bounds.x))
 Play(home,[{click:choice,expect:{checked:choice},shot:choice},{click:button,expect:{visible:pop}}])`);
    assert.equal(result.play[0].status, "passed");
    assert.deepEqual(result.output, [[[176]]]);
    const png = images[0];
    let ink = 0,
      blue = 0;
    for (let i = 0; i < png.data.length; i += 4) {
      const [r, g, b] = png.data.subarray(i, i + 3);
      if (b > r + 25 && b > g + 25) blue++;
      if (r === 167 && g === 67 && b === 37) ink++;
    }
    assert.equal(blue, 0);
    assert.ok(ink > 290, "selection uses the requested accent along the outline and in the control");
  }
);

test(
  "long boards scroll the real viewport and local shots do not shift the next click",
  browserTestOptions,
  async (t) => {
    const { run, images } = await fixture(t);
    const result = await run(`
 home=Insert(page,{type:'frame',layout:'none',width:480,height:1800})
 topItem=Insert(home,{type:'switch',x:20,y:40,text:'Top'})
 footer=Insert(home,{type:'checkbox',x:40,y:1690,text:'Read'})
 Play(home,[
 {expect:{visible:topItem,hidden:footer}},
 {scroll:1400,expect:{hidden:topItem,visible:footer},shot:true},
 {shot:topItem},
 {click:footer,expect:{checked:footer}},
 {scroll:-1200,expect:{visible:topItem,hidden:footer}},
 {click:topItem,expect:{checked:topItem}}
 ],{viewportHeight:600})
 Play(home,[{click:footer}],{viewportHeight:600,required:false})
 `);
    assert.equal(result.play[0].status, "passed", JSON.stringify(result));
    const steps = result.play[0].steps;
    assert.equal(steps[1].scrollTop, 1200);
    assert.equal(steps[1].delta, 1200);
    assert.equal(steps[2].shot, "outside_viewport");
    assert.equal(steps[4].scrollTop, 0);
    assert.equal(images[0].height, 600);
    assert.equal(result.play[1].steps[0].code, "target_clipped");
    assert.deepEqual(
      result.screenshots.map((s) => [s.image, s.play, s.step, Boolean(s.failed)]),
      [
        [1, 1, 2, false],
        [2, 2, 1, true]
      ]
    );
  }
);
test(
  "fit_content boards leave room for the larger alternative without reserving a second slot",
  browserTestOptions,
  async (t) => {
    const { run, images } = await fixture(t);
    const data = await run(`
 home=Insert(page,{type:'frame',layout:'vertical',width:360,padding:20,gap:10})
 mode=Insert(home,{type:'switch',text:'Show grid',toggle:'@grid',alternate:'@list',height:40})
 list=Insert(home,{type:'frame',width:'fill_container',height:60})
 grid=Insert(home,{type:'frame',width:'fill_container',height:240,hidden:true})
 footer=Insert(home,{type:'checkbox',text:'Contact',height:40})
 Play(home,[{click:mode,expect:{visible:[grid,footer],hidden:list},shot:true},{click:footer,expect:{checked:footer}},
   {click:mode,expect:{hidden:grid,visible:list}},{click:footer,expect:{unchecked:footer}}])
 `);
    assert.equal(data.play[0].status, "passed", JSON.stringify(data));
    assert.deepEqual(data.layoutIssues, []);
    assert.equal(images[0].height, 380);
  }
);

test(
  "stopping during Play keeps the saved design and its outstanding check for the next run",
  browserTestOptions,
  async (t) => {
    const { task, run } = await fixture(t);
    const stop = new AbortController();
    await assert.rejects(
      () =>
        executeDesign(
          task,
          {
            input: `
 home=Insert(page,{type:'frame',width:320,height:320})
 agree=Insert(home,{type:'checkbox',text:'Agree'})
 Play(home,[{click:agree,expect:{checked:agree}}])`
          },
          {
            signal: stop.signal,
            onSaved() {
              stop.abort();
            },
            browser: {
              capture() {
                stop.signal.throwIfAborted();
              }
            }
          }
        ),
      { name: "AbortError" }
    );
    const context = await designContext(task);
    assert.equal(context.saved, true);
    assert.equal(context.failedPaths?.length, 1);
    assert.equal((await designFiles(task)).length, 1);
    task.runId = "resume";
    const response = await run("Update(agree,{text:'同意'})", false);
    assert.equal(response.play[0].status, "passed");
    assert.equal((await designFiles(task)).length, 1);
  }
);

test(
  "a corrected expectation can replace an obsolete path without releasing other failing checks",
  browserTestOptions,
  async (t) => {
    const { task, run } = await fixture(t);
    const start = await run(
      `home=Insert(page,{type:'frame',width:340,height:150})
 toggle=Insert(home,{type:'switch',text:'Grid'})
 next=Insert(home,{type:'button',text:'More'})
 Play(home,[{click:toggle,expect:{unchecked:toggle}}])
 Play(home,[{click:next,expect:{hidden:toggle}}])`,
      false
    );
    const [first, second] = start.failedPaths;
    const corrected = await run(
      `Play(home,[{click:toggle,expect:{checked:toggle}}],{replaces:'${first.pathId}'})`,
      false
    );
    assert.deepEqual(corrected.failedPaths, [second]);
    assert.equal((await designFiles(task)).length, 1);
    const done = await run(`Update(next,{toggle:toggle})`, false);
    assert.equal(done.play[0].status, "passed", JSON.stringify(done));
    assert.equal((await designFiles(task)).length, 1);
  }
);

test(
  "automatic checks try a newly connected action before previously tested branches",
  browserTestOptions,
  async (t) => {
    const { run } = await fixture(t);
    const first = await run(
      `
 home=Insert(page,{type:'frame',width:400,height:680,layout:'vertical',gap:5})
 for(let i=0;i<8;i++){
   const info=Insert(home,{type:'text',content:'Details',hidden:true})
   Insert(home,{type:'button',text:'Show '+i,toggle:info})
 }
 next=Insert(home,{type:'button',text:'Next'})
 detail=Insert(page,{type:'frame',width:400,height:300})
 `,
      false
    );
    assert.equal(first.directChecks.passed.length, 8);
    const result = await run("Update(next,{focusBoard:detail})", false);
    assert.equal(result.directChecks.passed[0], first.refs.next);
    assert.equal(result.directChecks.remaining, 1);
    assert.equal(result.directChecks.unchecked.length, 1);
  }
);

test(
  "Play(board) follows the visible and alternate links, returns, opens a popover and catches a covered trigger",
  browserTestOptions,
  async (t) => {
    const { run, images } = await fixture(t);
    const first = await run(`home=Insert(page,{type:'frame',name:'Home',layout:'none',width:640,height:420})
  item=Insert(page,{type:'frame',name:'Details',width:640,height:420,padding:24})
  back=Insert(item,{type:'button',text:'Return',focusBoard:home})
  rows=Insert(home,{type:'frame',layout:'none',x:20,y:90,width:530,height:160})
  a=Insert(rows,{type:'button',text:'Read',focusBoard:item,x:10,y:10})
  mail=Insert(home,{type:'button',icon:'mail',text:'Write',x:35,y:310,width:105,height:50})
  cards=Insert(home,{type:'frame',layout:'none',hidden:true,x:20,y:90,width:530,height:290,fill:'#FFFFFF'})
  b=Insert(cards,{type:'button',text:'Details',focusBoard:item,x:10,y:10})
  mode=Insert(home,{type:'switch',text:'Cards',x:20,y:20,toggle:cards,alternate:rows})
  pop=Insert(home,{type:'frame',hidden:true,x:200,y:245,width:250,height:100,fill:'#FFFFFF'})
  close=Insert(pop,{type:'button',text:'Close',toggle:pop})
  Update(mail,{toggle:pop})
  Play(home)`);
    const { mail, mode, back, a, b, close } = first.refs;
    assert.equal(first.routes.status, "needs_changes", JSON.stringify(first.routes));
    assert.ok(first.routes.passed.some((row) => row.join() === [a, back].join()));
    assert.ok(first.routes.passed.some((row) => row.join() === [mode, b, back].join()));
    assert.ok(first.routes.passed.some((row) => row.join() === [mail, close].join()));
    assert.deepEqual(first.routes.failed[0].clicks, [mode, mail, close]);
    assert.equal(first.routes.failed[0].at, mail);
    assert.equal(first.routes.failed[0].hit, first.refs.cards);
    assert.equal(images.length, 1);
    assert.equal(first.routes.failed[0].image, 1);
    assert.deepEqual(
      first.screenshots.map((s) => [s.image, s.mode, s.automatic, s.step, s.failed]),
      [[1, "played", true, 2, true]]
    );
    const last = await run("Update(cards,{height:180}); Play(home)");
    assert.equal(last.routes.status, "passed", JSON.stringify(last.routes));
    assert.ok(last.routes.passed.some((row) => row.join() === [mode, mail, close].join()));
    assert.ok(last.routes.passed.some((row) => row.join() === [mode, mode].join()));
    assert.equal(last.routes.steps, 12);
    const oneWay = await run("Update(back,{focusBoard:null});Play(home)");
    assert.deepEqual(oneWay.routes.oneWay, [a, b]);
    assert.equal(oneWay.routes.status, "passed");
  }
);

test(
  "automatic routes exercise gated actions and report the remaining budget",
  browserTestOptions,
  async (t) => {
    const { run } = await fixture(t);
    const start = await run(`home=Insert(page,{type:'frame',width:520,padding:24,gap:6,layout:'vertical'})
  choice=Insert(home,{type:'checkbox',text:'Accept'})
  privatePage=Insert(page,{type:'frame',width:520,height:160,children:[{type:'text',content:'Member area'}]})
  action=Insert(home,{type:'button',text:'Next',enabledBy:choice,focusBoard:privatePage})
  Play(home)`);
    assert.equal(start.routes.status, "passed", JSON.stringify(start.routes));
    assert.deepEqual(start.routes.passed, [[start.refs.choice, start.refs.action]]);
    assert.deepEqual(start.routes.unchecked, []);
    const many = await run(
      "for(let i=0;i<26;i++) Insert(home,{type:'button',text:'Next '+i,focusBoard:privatePage}); Play(home)",
      false
    );
    assert.equal(many.routes.passed.length, 16);
    assert.equal(many.routes.remaining, 11);
    assert.equal(many.routes.uncheckedCount, 11);
    assert.ok(!many.routes.unchecked.includes(start.refs.action));
  }
);

test(
  "a rotated design layer keeps its layout size while board bounds, screenshots and hit targets rotate",
  browserTestOptions,
  async (t) => {
    const { run, images } = await fixture(t);
    const made = await run(`home=Insert(page,{type:'frame',width:640,height:420,layout:'none'})
  stamp=Insert(home,{type:'frame',layout:'none',width:120,height:60,x:50,y:130,rotation:90,fill:'#AA492B'})
  control=Insert(stamp,{type:'button',width:100,height:50,x:10,y:5,text:'Test',toggle:'@panel'})
  panel=Insert(home,{type:'frame',width:90,height:90,x:330,y:100,hidden:true})
  Print(Bounds(stamp),Bounds(stamp,'board'),Bounds(control,'board'))
  TakeScreenshot([stamp],'detail')
  Play(home,[{click:control,expect:{visible:panel}}])`);
    const [local, visual, child] = made.output[0];
    assert.equal(local.width, 120);
    assert.equal(local.height, 60);
    assert.ok(
      Math.abs(visual.width - 60) < 0.01 && Math.abs(visual.height - 120) < 0.01,
      JSON.stringify(visual)
    );
    assert.ok(Math.abs(child.width - 50) < 0.01 && Math.abs(child.height - 100) < 0.01);
    assert.ok(Math.abs(visual.centerX - 110) < 0.01 && Math.abs(visual.centerY - 160) < 0.01);
    assert.ok(Math.abs(images[0].width - 60) <= 1 && Math.abs(images[0].height - 120) <= 1);
    const i = (images[0].width * 3 + Math.floor(images[0].width / 2)) * 4;
    assert.deepEqual([...images[0].data.subarray(i, i + 3)], [170, 73, 43]);
    assert.equal(made.play[0].status, "passed");
  }
);

test(
  "automatic trials keep unfinished links and inaccessible controls separate from passing clicks",
  browserTestOptions,
  async (t) => {
    const { run } = await fixture(t);
    const first = await run(`home=Insert(page,{type:'frame',width:480,height:160,gap:10})
  next=Insert(home,{type:'button',text:'Later',focusBoard:'@later'})
  open=Insert(home,{type:'button',text:'Info',toggle:'@note'})
  note=Insert(home,{type:'text',content:'Info',hidden:true})
  Play(home)`);
    assert.equal(first.routes.status, "incomplete");
    assert.deepEqual(first.routes.pending, [first.refs.next]);
    assert.equal(first.routes.passed.length, 1);
    const empty = await run("later=Insert(page,{type:'frame',width:480,height:160}); Play(home)");
    assert.equal(empty.routes.status, "incomplete");
    assert.deepEqual(empty.routes.emptyTargets, [empty.refs.later]);
    assert.match(empty.incomplete, /later/);
    assert.equal(empty.routes.passed.length, 2);
    const last = await run("Insert(later,{type:'text',content:'Details'}); Play(home)");
    assert.equal(last.routes.status, "passed");
    assert.equal(last.incomplete, undefined);
  }
);

test(
  "responsive measurements, previews and real clicks stay separate from the authored page",
  browserTestOptions,
  async (t) => {
    const { task, run, images } = await fixture(t);
    const first = await run(`home=Insert(page,{width:840,layout:'vertical',gap:12,padding:20})
    line=Insert(home,{type:'text',content:'内容'.repeat(39),fontSize:20,width:'fill_container'})
    target=Insert(home,{type:'frame',width:200,height:60,hidden:true})
    open=Insert(home,{type:'button',text:'Open',toggle:target})
    CheckLayout(home,[390,768,1440])
    Print(Get(home,(n,c)=>n.id===line?c.bounds.width:undefined,{viewportWidth:390}),Bounds(line).width)
    TakeScreenshot([home],{widths:[390,768],detail:true})
    Play(home,[{click:open,expect:{visible:target}}],{viewportWidth:390})`);
    assert.deepEqual(
      first.viewports.map((v) => v.width),
      [390, 768, 1440]
    );
    assert.ok(first.viewports[0].height > first.viewports[2].height);
    assert.deepEqual(first.output, [[[350], 800]]);
    assert.deepEqual(
      images.map((p) => p.width),
      [390, 768]
    );
    assert.equal(first.play[0].status, "passed", JSON.stringify(first.play));
    const file = first;
    assert.equal((await readScene(task, file.artifactPath)).doc.boards[0].width, 840);
  }
);
test(
  "Pen paint and photo export render to real files, persist once, and never replace local files",
  browserTestOptions,
  async (t) => {
    const { task, run, images } = await fixture(t);
    const out = join(task.workspaceRoot, task.taskId, "artifacts");
    const paint =
      await run(`swatches=Insert("page",{type:'frame',name:'Swatches',y:272,width:572,height:166,padding:28,gap:28,alignItems:'center',fill:'#F3F2E8'})
tile=Insert(swatches,{type:'rectangle',name:'Tile',width:126,height:96,cornerRadius:[24,4,24,4],fill:[{type:'gradient',gradientType:'linear',rotation:90,colors:[{color:'#EE752C',position:0},{color:'#822D46',position:1}]},'#F6EACF22'],stroke:'#873F2433',strokeWidth:3,effect:{type:'shadow',offset:{x:1,y:4},blur:10,color:'#602A2240'}})
Insert(swatches,{type:'ellipse',name:'Ring',innerRadius:0.72,startAngle:0,sweepAngle:270,width:86,height:86,fill:'#AE4938'})
Insert(swatches,{type:'polygon',name:'Hex',polygonCount:6,width:82,height:82,fill:'#164845'})
Insert(swatches,{type:'path',name:'Line',geometry:'M0 0 L30 32 L58 5 L80 20',viewBox:[0,0,80,32],stroke:'#F1793A',strokeWidth:5,strokeLinecap:'round',strokeLinejoin:'round',width:96,height:54})
TakeScreenshot([swatches])
Export([swatches],'png','./exports',{scale:1})`);
    const png = paint.exports[0].artifactPath;
    const raw = await readFile(join(out, png));
    const picture = PNG.sync.read(raw);
    assert.deepEqual([picture.width, picture.height], [572, 166]);
    const sample = (png, x, y) => [
      ...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 3)
    ];
    assert.deepEqual(sample(picture, 337, 82), [22, 72, 69]);
    assert.ok(sample(picture, 47, 66)[0] < sample(picture, 133, 66)[0]);
    assert.deepEqual(sample(picture, 224, 82), [243, 242, 232]);
    assert.deepEqual(sample(picture, 188, 80), [174, 73, 56]);
    const photos =
      await run(`folio=Insert("page",{type:'frame',name:'Proofs',y:518,width:552,height:192,gap:24,padding:24,fill:'#FFF1DB'})
for(const mode of ['cover','contain','stretch'])Insert(folio,{type:'rectangle',name:mode,width:152,height:144,fill:[{type:'color',color:'#FFFDF7'},{type:'image',url:'./${png}',mode}],cornerRadius:24})
TakeScreenshot([folio],'detail')
Export([folio],'png','./exports',{scale:1})`);
    const exported = PNG.sync.read(await readFile(join(out, photos.exports[0].artifactPath)));
    assert.deepEqual(sample(exported, 144, 96), [22, 72, 69]);
    assert.deepEqual(sample(images.at(-1), 144, 96), sample(exported, 144, 96));
    assert.deepEqual(sample(exported, 262, 38), [255, 253, 247]);
    const repeat = await run("Export([swatches],'png','./exports',{scale:1})");
    assert.match(repeat.exports[0].artifactPath, /-2\.png$/);
    assert.deepEqual(await readFile(join(out, png)), raw);
    const file = photos;
    const { doc } = await readScene(task, file.artifactPath);
    assert.equal(Object.keys(doc.media).length, 1);
    await unlink(join(out, png));
    await run("Update(folio,{name:'Archived'}); TakeScreenshot([folio],'detail')");
    assert.deepEqual(sample(images.at(-1), 144, 96), [22, 72, 69]);
    for (const url of ["../x.png", "/private/secret.png", "file:///test.jpg"]) {
      const failed = await executeDesign(task, {
        input: "Update(tile,{fill:{type:'image',url:'" + url + "'}})"
      });
      assert.equal(failed.status, "rolled_back");
    }
    const invalid = await executeDesign(task, {
      input: "Update(tile,{fill:'#CCCCCC'}); Export([tile],'svg','../tmp')"
    });
    assert.equal(invalid.status, "rolled_back");
  }
);
test("real offline HTML controls, SVG geometry, WebP, JPEG and PDF pages", browserTestOptions, async (t) => {
  const { task, run } = await fixture(t);
  const other = await run(`home=Insert(page,{name:'Home',width:400,height:300,padding:20,layout:'vertical'})
    next=Insert(page,{name:'Case',width:400,height:430})
    go=Insert(home,{type:'button',text:'Next',icon:'arrow-right',focusBoard:next})
    show=Insert(home,{type:'button',text:'Show',toggle:'info'})
    info=Insert(home,{type:'text',hidden:true,content:'</script><script>throw 1</script>',id:'info'})
    back=Insert(next,{type:'button',text:'Back',focusBoard:home})
    dot=Insert(next,{type:'ellipse',width:40,height:40,fill:'#993344'})
    Export([home,next],"html-css","./review.html")
    Export([home,next],"pdf","./print")
    Export([home],"svg","./print")
    Export([dot],"webp","./icons")
    Export([dot],"jpeg","./icons",{quality:80,scale:1})
    Export([home,next],"html-tailwind","./utility.html",{includeLayerIds:true})`);
  assert.equal(other.exportError, undefined, JSON.stringify(other));
  const output = join(task.workspaceRoot, task.taskId, "artifacts");
  const [html, pdf, svg, webp, jpeg, utility] = await Promise.all(
    other.exports.map((f) => readFile(join(output, f.artifactPath)))
  );
  assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
  assert.equal(pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length, 2);
  assert.equal(webp.subarray(8, 12).toString(), "WEBP");
  assert.equal(jpeg[0], 255);
  assert.match(svg.toString(), /<text\b/);
  assert.match(svg.toString(), /<path\b/);
  assert.doesNotMatch(html.toString(), /prototype\.invalid|<use |design\/2|<script>throw/);
  const temp = join(task.workspaceRoot, "standalone.html");
  await writeFile(temp, html);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (/^https?:/.test(r.url())) errors.push(r.url());
  });
  await page.goto(pathToFileURL(temp).href);
  page.setDefaultTimeout(3000);
  await page.getByText("Show", { exact: true }).click();
  const note = page.getByText("</script><script>throw 1</script>", { exact: true });
  assert.equal(await note.isVisible(), true);
  await page.getByText("Next", { exact: true }).click();
  await page.getByText("Back", { exact: true }).click();
  assert.equal(await note.isVisible(), true);
  await page.getByText("Show", { exact: true }).click();
  assert.equal(await note.isVisible(), false);
  const baseline = await page.locator("[data-view]:visible [data-shape=board]").boundingBox();
  await writeFile(temp, utility);
  await page.reload();
  const board = page.locator("[data-view]:visible [data-shape=board]");
  assert.deepEqual(await board.boundingBox(), baseline);
  assert.equal(await board.getAttribute("data-layer-id"), other.refs.home);
  assert.equal(await board.evaluate((n) => n.style.width), "");
  assert.ok(await board.evaluate((n) => n.classList.contains("w-[400px]")));
  await page.getByText("Show", { exact: true }).click();
  assert.equal(await note.isVisible(), true);
  await page.getByText("Next", { exact: true }).click();
  await page.getByText("Back", { exact: true }).click();
  assert.equal(await note.isVisible(), true);
  assert.deepEqual(errors, []);
});

test(
  "automatic trial reaches a gated popover action without retesting every link for each switch",
  browserTestOptions,
  async (t) => {
    const { run } = await fixture(t);
    const result = await run(`home=Insert(page,{width:720,height:780,layout:'vertical',gap:14,padding:22})
 dest=Insert(page,{width:720,height:320,children:[{type:'text',content:'Account'}]})
 for(let i=0;i<4;i++){
  const pair=Insert(home,{type:'frame',width:600,height:48,gap:10})
  const note=Insert(pair,{type:'text',content:'Tip '+i,hidden:true})
  Insert(pair,{type:'switch',text:'Hint '+i,toggle:note})
 }
 for(let i=0;i<4;i++) Insert(home,{type:'button',text:'Action '+i,focusBoard:dest})
 open=Insert(home,{type:'button',text:'Start'})
 dialog=Insert(home,{type:'frame',hidden:true,width:340,height:180,gap:12,layout:'vertical'})
 Update(open,{toggle:dialog})
 lang=Insert(dialog,{type:'radio',group:'lang',text:'中文'})
 done=Insert(dialog,{type:'text',content:'Ready',hidden:true})
 download=Insert(dialog,{type:'button',text:'Select',enabledBy:'lang',toggle:done})
 close=Insert(dialog,{type:'button',text:'Cancel',toggle:dialog})
 Play(home)`);
    const { routes, refs } = result;
    assert.equal(routes?.status, "passed", JSON.stringify(result));
    assert.equal(routes.remaining, 0);
    assert.equal(routes.passed.length, 10);
    assert.ok(
      routes.passed.some((row) => row.slice(0, 3).join() === [refs.open, refs.lang, refs.download].join())
    );
  }
);

test(
  "boolean expectations assert the clicked element, including a negative result",
  browserTestOptions,
  async (t) => {
    const { run } = await fixture(t);
    const result = await run(`home=Insert(page,{width:320,height:180})
 choice=Insert(home,{type:'checkbox',text:'选中'})
 Play(home,[{click:choice,expect:{checked:true,hidden:false}},{press:"Space",expect:{unchecked:choice}},{click:choice,expect:{checked:true,visible:true}}])
 Play(home,[{click:choice,expect:{checked:false}}],{required:false})`);
    assert.deepEqual(
      result.play.map((p) => p.status),
      ["passed", "needs_changes"],
      JSON.stringify(result)
    );
  }
);

test(
  "monospace code keeps words together in measured rows and live flex reflow",
  browserTestOptions,
  async (t) => {
    const { run, task } = await fixture(t);
    const result = await run(`
    home=Insert(page,{width:440,height:450,layout:'vertical',padding:20,gap:8})
    row=Insert(home,{type:'frame',width:256,layout:'horizontal',gap:8})
    const code={type:'text',fontFamily:'mono',fontSize:16,lineHeightPx:20}
    keyword=Insert(row,{...code,content:'import'})
    names=Insert(row,{...code,content:'{ parseDuration, formatDuration }'})
    source=Insert(row,{...code,content:'from'})
    snippet=Insert(home,{...code,width:160,content:'import { parseDuration, formatDuration } from "duration-kit";'})
    command=Insert(home,{...code,width:88,content:'npm install\\n终端命令'})
    narrow=Insert(home,{...code,width:56,content:'parseDuration'})
    note=Insert(home,{type:'text',content:'OK',hidden:true})
    Insert(home,{type:'button',text:'Show',toggle:note})
    Print([keyword,source,names,snippet,command,narrow].map(id=>Bounds(id)))
    Export(home,'html-css','./code.html',{includeLayerIds:true})
  `);
    assert.equal(result.exportError, undefined, JSON.stringify(result));
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const p = await browser.newPage({ offline: true });
    await p.goto(pathToFileURL(join(task.workspaceRoot, task.taskId, "artifacts", "code.html")).href);
    await p.evaluate(() => document.fonts.ready);
    const lines = () =>
      p.evaluate((refs) => {
        const range = document.createRange();
        return ["keyword", "source", "names", "snippet", "command", "narrow"].map((key) => {
          const el = document.querySelector('[data-layer-id="' + refs[key] + '"] > span');
          const node = el.firstChild;
          const rows = new Map();
          for (let i = 0; i < node.length; i++) {
            if (node.data[i] === "\n") continue;
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            const y = Math.round(range.getBoundingClientRect().y);
            rows.set(y, (rows.get(y) ?? "") + node.data[i]);
          }
          return [...rows.values()].map((s) => s.trim());
        });
      }, result.refs);
    const expected = [
      ["import"],
      ["from"],
      ["{ parseDuration,", "formatDuration }"],
      ["import {", "parseDuration,", "formatDuration }", 'from "duration-kit";'],
      ["npm install", "终端命令"],
      ["parseDuration"]
    ];
    assert.deepEqual(await lines(), expected);
    const boxes = result.output[0][0];
    assert.deepEqual(
      boxes.map((b) => b.height),
      expected.map((s) => s.length * 20)
    );
    assert.ok(boxes[0].width >= 48 && boxes[1].width >= 32);
    assert.deepEqual(result.layoutIssues, [result.refs.narrow + " 文字被截断"]);
    await p.getByRole("button", { name: "Show" }).click();
    assert.deepEqual(await lines(), expected);
  }
);

test(
  "paired view buttons stay selected when clicked twice in Play and in the exported player",
  browserTestOptions,
  async (t) => {
    const { task, run } = await fixture(t);
    const result = await run(`home=Insert(page,{width:420,height:430,padding:20,gap:8,layout:'vertical'})
  tabs=Insert(home,{type:'frame',gap:8})
  list=Insert(home,{type:'frame',width:340,height:90,children:[{type:'text',content:'Rows'}]})
  grid=Insert(home,{type:'frame',width:340,height:170,hidden:true,children:[{type:'text',content:'Cards'}]})
  const tabStyle={type:'button',fill:'#eeeeee',color:'#333333',activeFill:'#2563eb',activeColor:'#ffffff'}
  a=Insert(tabs,{...tabStyle,text:'List',toggle:list,alternate:grid})
  b=Insert(tabs,{...tabStyle,text:'Grid',icon:'play',activeIcon:'pause',toggle:grid,alternate:list})
  Play(home,[{click:a,expect:{visible:list,hidden:grid,checked:a,unchecked:b}},{click:b,expect:{visible:grid,checked:b,unchecked:a}},{click:b,expect:{visible:grid,hidden:list}},{click:a,expect:{visible:list}}])
  Export(home,'html-css','./tabs.html')
  Export(home,'svg','./tabs')`);
    assert.equal(result.play?.[0].status, "passed", JSON.stringify(result.play));
    assert.deepEqual(result.directChecks.failed, []);
    const auto = await run("Play(home)");
    assert.equal(auto.routes.status, "passed", JSON.stringify(auto.routes));
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const p = await browser.newPage({ offline: true });
    p.setDefaultTimeout(3000);
    await p.goto(pathToFileURL(join(task.workspaceRoot, task.taskId, "artifacts", "tabs.html")).href);
    const mistaken = await run("Update(a,{toggle:grid,alternate:list})");
    assert.match(mistaken.warnings.join(" "), /a and b toggle the same way/);
    assert.match(mistaken.warnings.join(" "), /Update\(b,\{toggle:list,alternate:grid\}\)/);
    const select = p.getByRole("button", { name: "Grid" });
    const list = p.getByRole("button", { name: "List" });
    const visual = (locator) =>
      locator.evaluate((el) => {
        const { backgroundColor, color } = getComputedStyle(el);
        const icons = [...el.querySelectorAll("svg[data-icon]")].filter((svg) => svg.checkVisibility());
        return [backgroundColor, color, ...icons.map((svg) => svg.dataset.icon)];
      });
    const off = ["rgb(238, 238, 238)", "rgb(51, 51, 51)"];
    const on = ["rgb(37, 99, 235)", "rgb(255, 255, 255)"];
    const before = await select.boundingBox();
    assert.deepEqual(await visual(list), on);
    assert.deepEqual(await visual(select), [...off, "play"]);
    const vector = result.exports.find((item) => item.artifactPath.endsWith(".svg"));
    const svg = await readFile(
      join(task.workspaceRoot, task.taskId, "artifacts", vector.artifactPath),
      "utf8"
    );
    assert.match(svg, /rgb\(37, 99, 235\)/);
    assert.match(svg, /data-icon="play"/);
    assert.doesNotMatch(svg, /data-icon="pause"/);
    await select.click();
    await select.press("Space");
    assert.equal(await select.getAttribute("aria-pressed"), "true");
    assert.deepEqual(await visual(list), off);
    assert.deepEqual(await visual(select), [...on, "pause"]);
    // Flex reflow can round the fixed scene coordinates by a fraction of a pixel.
    const after = await select.boundingBox();
    for (const key of ["width", "height", "x", "y"]) assert.ok(Math.abs(after[key] - before[key]) < 0.1);
    assert.equal(await p.getByText("Cards", { exact: true }).isVisible(), true);
    await list.click();
    assert.equal(await select.getAttribute("aria-pressed"), "false");
    assert.deepEqual(await visual(select), [...off, "play"]);
  }
);

test(
  "ellipse and vector masks, gradient text and loose artwork survive offline vector and bitmap export",
  browserTestOptions,
  async (t) => {
    const { run, task, images } = await fixture(t);
    const base =
      await run(`sample=Insert(page,{name:'Book',width:320,height:126,layout:'none',fill:'#ffffff'})
    Insert(sample,{type:'frame',x:8,y:15,width:96,height:96,mask:'ellipse',fill:'#62401B'})
    Insert(sample,{type:'frame',x:112,y:15,width:96,height:96,mask:{geometry:'M0 0 L100 0 L0 100 Z',viewBox:[0,0,100,100]},children:[{type:'rectangle',width:96,height:96,fill:'#004E95'}]})
    Insert(sample,{type:'text',x:222,y:25,width:96,height:74,fontFamily:'Inter',fontSize:42,fontWeight:'700',content:'Ink',fill:{type:'gradient',gradientType:'linear',rotation:90,colors:[{position:0,color:'#0000ff'},{position:1,color:'#ff0000'}]}})
    glyph=Insert(page,{name:'Mark',type:'path',width:82,height:76,geometry:'M10 20 L60 20 L35 80 Z',viewBox:[10,20,50,60],fill:'#109832'})
    Export([sample,glyph],'png','./proof',{scale:1})
    Export([sample,glyph],'svg','./proof')
    Export([sample],'html-css','./proof/book.html')
    TakeScreenshot([sample],'detail')`);
    assert.equal(base.exportError, undefined, JSON.stringify(base));
    const files = base.exports.map((e) => join(task.workspaceRoot, task.taskId, "artifacts", e.artifactPath));
    const pixel = (picture, x, y) => [
      ...picture.data.slice((y * picture.width + x) * 4, (y * picture.width + x) * 4 + 3)
    ];
    const check = (p, label) => {
      assert.deepEqual([p.width, p.height], [320, 126], label);
      assert.deepEqual(pixel(p, 11, 18), [255, 255, 255], label);
      assert.deepEqual(pixel(p, 54, 58), [98, 64, 27], label);
      assert.deepEqual(pixel(p, 130, 33), [0, 78, 149], label);
      assert.deepEqual(pixel(p, 203, 97), [255, 255, 255], label);
      let red = 0,
        blue = 0;
      for (let y = 20; y < 103; y++)
        for (let x = 220; x < p.width; x++) {
          const [r, g, b] = pixel(p, x, y);
          if (g < 100 && r > b) red++;
          if (g < 100 && b > r) blue++;
        }
      assert.ok(
        red > 15 && blue > 15,
        label + ": expected red and blue in the type, found " + red + " and " + blue
      );
    };
    const mark = (p) => {
      assert.deepEqual([p.width, p.height], [82, 76]);
      assert.deepEqual(pixel(p, 41, 38), [16, 152, 50]);
      assert.equal(p.data[(70 * 82 + 5) * 4 + 3], 0);
    };
    check(images.at(-1), "screenshot");
    check(PNG.sync.read(await readFile(files[0])), "PNG");
    mark(PNG.sync.read(await readFile(files[1])));
    await run("TakeScreenshot([sample],'detail')");
    check(images.at(-1), "reopened");
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ offline: true, viewport: { width: 450, height: 320 } });
    const capture = async (file, select) => {
      await page.goto(pathToFileURL(file).href);
      return PNG.sync.read(await page.locator(select).screenshot({ omitBackground: true, timeout: 3000 }));
    };
    check(await capture(files[4], "[data-shape=board]"), "offline HTML");
    check(await capture(files[2], "svg:root"), "SVG");
    mark(await capture(files[3], "svg:root"));
  }
);

test(
  "a model can use the skill example, update a const binding and visit the detail screen and return",
  browserTestOptions,
  async (t) => {
    const { run, task, images } = await fixture(t);
    const guide = await readFile(new URL("../.pi/skills/prototype-design/SKILL.md", import.meta.url), "utf8");
    const [example, tabs] = [...guide.matchAll(/```js\n([\s\S]+?)\n```/g)].map((match) => match[1]);
    assert.ok(example && tabs);
    const first = await run(example);
    assert.equal(first.status, "saved");
    const inspected = await run(`Update(title,{fontSize:68})
 Print(Get(story,node=>node.content),Get(title).fontSize)
 TakeScreenshot([home],'detail')
 Play(home)`);
    assert.equal(inspected.routes.status, "passed", JSON.stringify(inspected.routes));
    assert.equal(inspected.routes.steps, 2);
    assert.equal(inspected.routes.passed.length, 1);
    assert.deepEqual(inspected.output, [[["Our survey counted 41 species.", "Back"], 68]]);
    assert.equal(images.at(-1).width, 1200);
    const selected = await run(tabs);
    assert.equal(selected.play?.[0].status, "passed", JSON.stringify(selected));
    assert.equal((await designFiles(task)).length, 1);
  }
);

test(
  "the asset catalog keeps an embedded task attachment available after the original is gone",
  browserTestOptions,
  async (t) => {
    const { run, task, images } = await fixture(t);
    const { InputStore } = await import("../dist/src/workspace/input-store.js");
    const { Readable } = await import("node:stream");
    const store = new InputStore(join(task.workspaceRoot, "staging"));
    const image = new PNG({ width: 42, height: 26 });
    for (let i = 0; i < image.data.length; i += 4) image.data.writeUInt32BE(0x8a1332ff, i);
    const file = await store.receive("素材.png", Readable.from([PNG.sync.write(image)]));
    await mkdir(join(task.workspaceRoot, task.taskId), { recursive: true });
    await store.attach(task.workspaceRoot, task.taskId, [file.uploadId]);
    const url = "attachment:" + file.uploadId;
    const fill = JSON.stringify({ type: "image", url, mode: "cover" });
    const wrong = await executeDesign(
      { ...task, taskId: "neighbor" },
      { input: "Insert(page,{width:200,height:120,fill:" + fill + "})" }
    );
    assert.equal(wrong.status, "saved");
    assert.equal(wrong.mediaPending, 1);
    assert.equal(wrong.images[0].status, "failed");
    const neighbor = await readFile(
      join(task.workspaceRoot, "neighbor", "artifacts", wrong.artifactPath),
      "utf8"
    );
    assert.equal(JSON.parse(neighbor).media, undefined);
    assert.ok(!neighbor.includes("素材.png"));
    const paint = await run(
      "home=Insert(page,{width:220,height:112,fill:" + fill + "}); TakeScreenshot(home,'detail')"
    );
    assert.equal(paint.visualCheck, "rendered", JSON.stringify(paint));
    await unlink(join(task.workspaceRoot, task.taskId, "inputs", file.uploadId, file.relativePath));
    await rm(join(task.workspaceRoot, task.taskId, ".runtime"), { recursive: true, force: true });
    const after = await run(`Print(Assets())`);
    assert.equal(after.output[0][0].length, 1, JSON.stringify(after));
    assert.match(after.output[0][0][0], /^asset_[a-f0-9]{64}$/);
    assert.equal(after.next, undefined);
    const next = await run(`copy=Insert(page,{width:140,height:144,fill:{type:'image',url:Assets()[0]}})
    TakeScreenshot(copy,'detail')
    Export(copy,'png','./exports',{scale:1})`);
    assert.equal(next.exportError, undefined, JSON.stringify(next));
    const check = (p) => assert.equal(p.data.readUInt32BE(1800), 0x8a1332ff);
    check(images.at(-1));
    check(
      PNG.sync.read(
        await readFile(join(task.workspaceRoot, task.taskId, "artifacts", next.exports[0].artifactPath))
      )
    );
  }
);
