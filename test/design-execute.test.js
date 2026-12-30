import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { designContext, executeDesign } from "../dist/src/workspace/design.js";
import { readScene, designFiles } from "../dist/src/workspace/prototype.js";

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "formicand-design-"));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const task = { workspaceRoot, taskId: "portfolio", runId: "first" };
  const run = (input, opts) => executeDesign(task, typeof input === "string" ? { input } : input, opts);
  const list = () => designFiles(task);
  const inspect = async (ref) => (await readScene(task, ref.artifactPath)).doc;
  return { task, run, list, inspect };
}

const setup = `
const pos=FindEmptySpace("page",{width:640,height:1300,padding:60})
board=Insert(pos.parentId,{type:"frame",name:"Atlas",width:640,height:1300,layout:"none",clip:true,fill:"#FFFFFF",x:pos.x,y:pos.y})
chart=Insert(board,{type:"frame",name:"Atlas · monthly visits",x:0,y:0,width:640,height:240,clip:true,layout:"vertical",padding:24,gap:12,fill:"#FAF8F3"})
Insert(chart,{type:"text",name:"Chart title",content:"ATLAS    /    Jan – Aug",fontSize:16,fontWeight:"600",fill:"#302B29"})
bars=Insert(chart,{type:"frame",name:"Visits",width:"fill_container",height:120,alignItems:"end",justifyContent:"space_around"})
for(const [i,h] of [33,50,63,49,73,98,80,116].entries())Insert(bars,{type:"rectangle",name:"Month "+(i+1),width:36,height:h,fill:"#AA492B"})
axis=Insert(chart,{type:"frame",name:"Axis",width:"fill_container",height:22,alignItems:"center",justifyContent:"space_around"})
old=Insert(axis,{type:"text",name:"Legacy label",content:"Jan – Aug",fontSize:13,fill:"#423B34"})
`;
const edit = `Delete(old)
for (const m of "Jan Feb Mar Apr May Jun Jul Aug".split(" ")) Insert(axis,{type:"text",name:"Label "+m,content:m,textGrowth:"fixed-width",width:"fill_container",textAlign:"center",fontSize:13,fill:"#423B34"})
Update(axis,{name:"Months"})
TakeScreenshot([chart],"detail")`;
const verify = `const centers=id=>Get(id,(n,c)=>c.depth===1?c.bounds.x+c.bounds.width/2:undefined)
Print(centers(bars),centers(axis)); Print(Get(board,n=>n.id).length-1)`;

for (const extra of [0, 120]) {
  test(`Atlas script changes eight labels in a ${13 + extra}-layer board without resending siblings`, async (t) => {
    const { run, list, inspect, task } = await fixture(t);
    const start = await run(
      setup +
        `for(let i=0;i<${extra};i++)Insert(board,{type:"text",name:"Row "+i,x:24+(i%4)*148,y:260+Math.floor(i/4)*33,textGrowth:"fixed-width-height",width:140,height:26,content:"Record "+(i+1),fontSize:14,fontWeight:"500",fill:"#332418"})`
    );
    assert.equal(start.status, "saved", JSON.stringify(start));
    assert.equal(start.created, 14 + extra);
    assert.match(start.doc, /^[0-9a-f]{20}$/);
    const [item] = await list();
    assert.equal(item.artifactId, start.artifactId);
    assert.equal(item.sha256, start.sha256);
    const first = start;
    const before = await inspect(first);
    task.runId = "continue";
    assert.equal((await designContext(task)).refs.axis, start.refs.axis);
    const failed = await run(edit.replace("Update(axis", 'Update("missing-axis"'));
    assert.equal(failed.status, "rolled_back");
    assert.equal((await list())[0].sha256, start.sha256);
    assert.equal(failed.errors[0].line, 3);
    assert.ok(JSON.stringify(failed).length < 2048);
    assert.deepEqual((await run("Print(Get(old).content)")).output, [["Jan – Aug"]]);
    const patch = { editId: failed.editId, edits: [{ find: '"missing-axis"', replace: "axis" }] };
    const success = await run(patch);
    assert.equal(success.status, "saved", JSON.stringify(success));
    assert.equal(success.created, 8);
    assert.equal(success.deleted, 1);
    assert.equal(success.visualCheck, "unavailable");
    assert.equal((await run(patch)).status, "replayed");
    const checked = await run(verify);
    const centers = [37, 111, 185, 259, 333, 407, 481, 555];
    assert.deepEqual(checked.output, [[centers, centers], [20 + extra]]);
    assert.equal(checked.status, "read");
    assert.equal((await list()).length, 1);
    assert.equal(success.artifactId, start.artifactId);
    const next = success;
    const after = await inspect(next);
    const siblings = (doc) => doc.boards[0].layers.filter((l) => l.name?.startsWith("Row "));
    assert.equal(siblings(after).length, extra);
    assert.deepEqual(siblings(after), siblings(before));
    assert.deepEqual(await inspect(first), after);
  });
}

test("forward links settle once, components update together, copies keep local interactions", async (t) => {
  const { run, task, inspect } = await fixture(t);
  const first = await run(`Title('知遥')
    SetVariables({accent:{type:'color',value:'#AA492B'}})
    home=Insert(page,{type:'frame',name:'首页',layout:'vertical',width:1440,padding:[40,80],gap:24})
    card=Insert(home,{type:'frame',name:'卡片',reusable:true,layout:'vertical',fill:'$accent',gap:4,padding:12})
    label=Insert(card,{type:'text',content:'标题'})
    more=Insert(card,{type:'text',content:'说明',hidden:true})
    contact=Insert(card,{type:'button',icon:'mail',text:'联系',toggle:more})
    next=Insert(home,{type:'button',text:'详情',icon:'arrow-right',iconPosition:'right',focusBoard:'@atlas'})
    instance=Copy(card,home,{descendants:{[label]:{content:'另一张'}}})
  `);
  assert.equal(first.status, "saved", JSON.stringify(first));
  assert.equal(first.pending[0].target, "@atlas");
  assert.equal((await inspect(first)).boards.length, 1);
  const second = await run(`
    atlas=Insert(page,{type:'frame',name:'Atlas',width:1440,layout:'vertical'})
    Insert(atlas,{type:'button',text:'返回',focusBoard:home})
    Update(card,{cornerRadius:18})
    SetVariables({accent:{type:'color',value:'#914620'}})
    Print(Get(instance,{resolveInstances:true,resolveVariables:true,depth:1}))
  `);
  assert.equal(second.status, "saved", JSON.stringify(second));
  assert.deepEqual(second.pending, []);
  const tree = second.output[0][0];
  assert.equal(tree.cornerRadius, 18);
  assert.equal(tree.fill, "#914620");
  assert.equal(tree.children[0].content, "另一张");
  assert.notEqual(tree.children[1].id, first.refs.more);
  assert.equal(tree.children[2].toggle, tree.children[1].id);
  const third = await run(`atlas=Insert(page,{type:'frame',name:'Forma',width:1440,height:640})
    tide=Insert(page,{type:'frame',name:'Tide',width:1440,height:640})
    Print(Get(next).focusBoard)
  `);
  assert.deepEqual(third.output, [[second.refs.atlas]]);
  const receipt = third;
  const doc = await inspect(receipt);
  assert.equal(doc.boards.length, 4);
  assert.equal(doc.boards[0].layers.find((l) => l.id === first.refs.contact).library, "lucide");
  const review = { id: receipt.doc, boards: new Set([second.refs.atlas]) };
  const violation = await run("Update(label,{content:'越界'})", { review });
  assert.equal(violation.status, "rolled_back");
  const submit = await run(`Insert('${second.refs.atlas}',{type:'text',content:'新说明'})`, { review });
  assert.equal(submit.status, "saved", JSON.stringify(submit));
  const reviewed = submit;
  assert.deepEqual((await inspect(reviewed)).boards[0], doc.boards[0]);
});

test("sandbox limits and validation preserve the prior batch, including aliases", async (t) => {
  const { run, task, list } = await fixture(t);
  const start = await run("home=Insert(page,{type:'frame',width:640,height:600})");
  assert.equal(start.status, "saved", JSON.stringify(start));
  const invalid = await run("for(let i=0;i<80;i++)Insert(home,{type:'rectangle',fill:'#000'})");
  assert.equal(invalid.errors[0].count, 80);
  assert.match(invalid.errors[0].message, /width.*height/);
  const bad = await run("Update(home,{gap: bad})");
  const ambiguous = await run({ editId: bad.editId, edits: [{ find: "a", replace: "1" }] });
  assert.equal(ambiguous.status, "rolled_back");
  for (const input of [
    "Insert(page,{",
    "Insert(home,{type:'text',content:'oops',fonSize:32})",
    "Move(home,home)",
    "throw Error('x'.repeat(20000))",
    "while(true){}"
  ]) {
    const failed = await run(input);
    assert.equal(failed.status, "rolled_back");
    assert.equal((await list())[0].sha256, start.sha256);
    assert.ok(Buffer.byteLength(JSON.stringify(failed)) < 2048);
  }
  const check = await run("Print(typeof process,typeof require,typeof fetch,Get(home,n=>n.id))");
  assert.deepEqual(check.output, [["undefined", "undefined", "undefined", [start.refs.home]]]);
  assert.equal((await list())[0].sha256, start.sha256);
  const applied = await run("Update(home,{gap:8})");
  assert.equal(applied.status, "saved");
  assert.equal(
    (await run({ editId: bad.editId, edits: [{ find: "bad", replace: "1" }] })).errors[0].code,
    "stale_edit"
  );
  assert.equal((await designContext(task)).doc, applied.doc);
  assert.equal((await list())[0].sha256, applied.sha256);
});

test("changing a master or variable cannot alter an unmarked instance, including a mixed batch", async (t) => {
  const { task, run, inspect } = await fixture(t);
  const start = await run(`SetVariables({accent:{type:'color',value:'#800000'}})
  home=Insert(page,{type:'frame',width:640,height:600})
  card=Insert(home,{type:'frame',reusable:true,padding:16,fill:'$accent'})
  label=Insert(card,{type:'text',content:'Master'})
  detail=Insert(page,{type:'frame',width:640,height:600})
  card2=Copy(card,detail)`);
  const first = start;
  const previous = await inspect(first);
  const review = { id: first.doc, boards: new Set([start.refs.home]) };
  for (const script of [
    "Update(label,{content:'Shared'})",
    "SetVariables({accent:{type:'color',value:'#778899'}})",
    "Update(detail,{height:200})",
    "Insert(page,{type:'frame'})"
  ]) {
    const failure = await run("Insert(home,{type:'text',content:'Also edited'});" + script, { review });
    assert.equal(failure.errors[0].code, "review_scope", JSON.stringify(failure));
  }
  assert.deepEqual(await inspect(start), previous);
  const change = await run("Insert(home,{type:'text',content:'Local'})", { review });
  assert.equal(change.created, 1);
  const receipt = change;
  assert.deepEqual((await inspect(receipt)).boards[1], previous.boards[1]);
});

test("copy remaps descendants, Move reorders, Replace preserves identity and Delete checks incoming links", async (t) => {
  const { task, run, inspect } = await fixture(t);
  const start = await run(`home=Insert(page,{type:'frame',layout:'vertical',width:640,height:600})
   block=Insert(home,{type:'frame',layout:'vertical'})
   info=Insert(block,{type:'text',content:'Details',hidden:true})
   open=Insert(block,{type:'button',text:'More',toggle:info})
   group2=Copy(block,home,{descendants:{[info]:{content:'Independent'}}})
   Move(group2,home,0)
   Replace(info,{type:'text',content:'Edited',hidden:true})
   Print(Get(home).children.map(n=>n.id))`);
  assert.equal(start.status, "saved", JSON.stringify(start));
  assert.deepEqual(start.output, [[[start.refs.group2, start.refs.block]]]);
  const broken = await run("Delete(info)");
  assert.equal(broken.status, "rolled_back");
  const receipt = start;
  const { layers } = (await inspect(receipt)).boards[0];
  assert.equal(layers[1].text, "Independent");
  assert.equal(layers[2].toggle, layers[1].id);
  assert.equal(layers[4].id, start.refs.info);
  assert.equal(layers[4].text, "Edited");
  assert.equal(layers[5].toggle, start.refs.info);
});

test("published authoring data alone restores editable variables, names and instances in a fresh workspace", async (t) => {
  const first = await fixture(t),
    second = await fixture(t);
  const start = await first.run(`SetVariables({accent:{type:'color',value:'#AA492B'}})
 home=Insert(page,{type:'frame',width:730,height:520})
 card=Insert(home,{type:'frame',reusable:true,padding:14,fill:'$accent'})
 label=Insert(card,{type:'text',content:'Selected work'})
 other=Copy(card,home)`);
  const receipt = start;
  const { resolveTaskArtifact, publishTaskArtifact } =
    await import("../dist/src/workspace/artifact-store.js");
  const { readFile } = await import("node:fs/promises");
  const { absolutePath } = await resolveTaskArtifact({ ...first.task, relativePath: receipt.artifactPath });
  const content = await readFile(absolutePath, "utf8");
  assert.equal(JSON.parse(content).format, "formicand.design/2");
  await publishTaskArtifact({
    ...second.task,
    relativePath: receipt.artifactPath,
    content,
    displayName: receipt.displayName,
    producerAgentId: "main"
  });
  const ctx = await designContext(second.task);
  assert.deepEqual(ctx.refs, start.refs);
  assert.equal(ctx.doc, start.doc);
  const result = await second.run(
    "Update(label,{content:'Reopened'});SetVariables({accent:{type:'color',value:'#224455'}})"
  );
  assert.equal(result.status, "saved", JSON.stringify(result));
  const next = result;
  assert.equal(next.doc, start.doc);
  const layers = (await second.inspect(next)).boards[0].layers;
  assert.deepEqual(
    layers.filter((l) => l.type === "text").map((l) => l.text),
    ["Reopened", "Reopened"]
  );
  assert.deepEqual(
    layers.filter((l) => l.type === "frame").map((l) => l.fill),
    ["#224455", "#224455"]
  );
});

test("serialized writes retain both additions, ignore retries, isolate tasks and respect cancellation", async (t) => {
  const { task, run, inspect } = await fixture(t);
  const start = await run("home=Insert(page,{type:'frame',width:640,height:420})", { callId: "init" });
  const retry = await run("home=Insert(page,{type:'frame',width:640,height:420})", { callId: "init" });
  assert.equal(retry.status, "replayed");
  const results = await Promise.all(
    ["One", "Two"].map((text) => run("Insert(home,{type:'text',content:'" + text + "'})"))
  );
  assert.ok(results.every((r) => r.saved && r.artifactId === start.artifactId));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(run("Delete(home)", { signal: controller.signal }), { name: "AbortError" });
  const failure = await run("Delete(missing)");
  const other = { ...task, taskId: "other" };
  const cross = await executeDesign(other, {
    editId: failure.editId,
    edits: [{ find: "missing", replace: "home" }]
  });
  assert.equal(cross.errors[0].code, "missing_edit");
  assert.deepEqual((await designContext(other)).boards, []);
  const next = start;
  const doc = await inspect(next);
  assert.equal(doc.boards[0].id, start.refs.home);
  assert.deepEqual(doc.boards[0].layers.map((l) => l.text).sort(), ["One", "Two"]);
});

test("grouped field errors identify source lines, failed edits are discoverable and local diagnostics cover the entire board", async (t) => {
  const { task, run } = await fixture(t);
  const bad = await run(`home=Insert(page,{type:'frame',width:480,height:240})
 for(let i=0;i<80;i++)Insert(home,{type:'rectangle'})
 Insert(home,{type:'frame',alignItems:'middle'})
 Insert(home,{type:'button',text:'Hi',fonSize:21})`);
  assert.equal(bad.status, "rolled_back");
  assert.deepEqual(
    bad.errors.map((e) => [e.line, e.path, e.count]),
    [
      [2, "width,height", 80],
      [3, "alignItems", undefined],
      [4, "fonSize", undefined]
    ]
  );
  assert.ok(Buffer.byteLength(JSON.stringify(bad)) < 2048);
  const ctx = await designContext(task);
  assert.deepEqual(ctx.retries, [bad.editId]);
  const failed = await run({
    editId: bad.editId,
    edits: [
      { find: "type:'rectangle'", replace: "type:'rectangle',width:2,height:10" },
      { find: "middle", replace: "center" },
      { find: "fonSize", replace: "fontSize" }
    ]
  });
  assert.equal(failed.status, "saved", JSON.stringify(failed));
  const broken = await run("Update('n2',{toggle:'missing',focusBoard:'badBoard',enabledBy:'missingGroup'})");
  assert.deepEqual(
    broken.errors.map((e) => e.path),
    ["toggle", "focusBoard", "enabledBy"]
  );
  const long = await run(`Update(home,{layout:'none'})
 for(let i=0;i<18;i++)last=Insert(home,{type:'rectangle',width:20,height:20,x:500,y:0})
 field=Insert(home,{type:'input'})
 Print(Problems(last),Get(field,(n,c)=>c.bounds))`);
  assert.equal(long.status, "saved", JSON.stringify(long));
  assert.equal(long.layoutIssues.length, 10);
  assert.ok(long.issueCount >= 18);
  assert.equal(long.output[0][0][0].id, long.refs.last);
  assert.deepEqual(long.output[0][1][0], { x: 0, y: 0, width: 240, height: 40 });
});

test("two sessions edit the same file, re-read after a conflict and keep all component instances", async (t) => {
  const { task, run, inspect, list } = await fixture(t);
  const start = await run(`home=Insert(page,{type:'frame',width:640,height:480,layout:'vertical'})
 caption=Insert(home,{type:'text',content:'Caption',width:240,height:28})
 card=Insert(home,{type:'frame',reusable:true,padding:4})
 label=Insert(card,{type:'text',content:'Title'})
 other=Copy(card,home)`);
  const remote = { ...task, runId: "remote" };
  assert.equal((await designContext(remote)).doc, start.doc);
  const local = await run("Update(label,{content:'Local'})");
  assert.equal(local.artifactId, start.artifactId);
  const stale = await executeDesign(remote, { input: "Update(label,{content:'Stale'})" });
  assert.equal(stale.errors[0].code, "file_changed", JSON.stringify(stale));
  await designContext(remote);
  const changed = await executeDesign(remote, { input: "Update(caption,{content:'Remote'})" });
  assert.equal(changed.artifactId, start.artifactId);
  await designContext(task);
  const merged = await run("Print(Get(caption).content);Update(card,{cornerRadius:14})");
  assert.deepEqual(merged.output, [["Remote"]]);
  assert.equal((await list()).length, 1);
  const layers = (await inspect(start)).boards[0].layers;
  assert.equal(layers[0].text, "Remote");
  assert.deepEqual(
    layers.filter((l) => l.type === "frame").map((l) => l.radius),
    [14, 14]
  );
  assert.equal(layers.filter((l) => l.text === "Local").length, 2);
});

test("duplicating a design creates an independent document and never silently redirects a missing target", async (t) => {
  const { task, run, inspect, list } = await fixture(t);
  const original = await run(
    "Title('Portfolio');art=Insert(page,{width:440,height:260});label=Insert(art,{type:'text',content:'First'})"
  );
  const other = await run({ duplicate: true, input: "Update(label,{content:'Second'})" });
  assert.notEqual(other.doc, original.doc);
  assert.notEqual(other.artifactId, original.artifactId);
  assert.equal((await inspect(other)).boards[0].layers[0].text, "Second");
  assert.equal((await inspect(original)).boards[0].layers[0].text, "First");
  assert.equal((await run({ doc: "missing", input: "Delete(label)" })).status, "rolled_back");
  task.runId = "third";
  assert.equal((await designContext(task)).documents.length, 2);
  assert.equal((await run("Delete(label)")).status, "rolled_back");
  assert.equal((await run({ doc: original.doc, input: "Update(label,{content:'Third'})" })).status, "saved");
  assert.equal((await inspect(other)).boards[0].layers[0].text, "Second");
  assert.equal((await list()).length, 2);
});

test("small style index and topical help supply runnable examples for symbols, controls and themes", async (t) => {
  const { designStyle, designHelp } = await import("../dist/src/workspace/design-help.js");
  const { run } = await fixture(t);
  const index = designStyle({});
  assert.ok(index.styles.includes("Technical Console 1"));
  assert.equal(Object.keys(index.compositions).length, index.styles.length);
  assert.ok(Buffer.byteLength(JSON.stringify(index)) < 10240);
  const style = designStyle({
    name: "Technical Console 1",
    palette: "Electric Cobalt",
    topics: ["components", "responsive"]
  });
  assert.ok(!JSON.stringify(style.guides).includes("widthMode"));
  assert.equal(style.variables.accent.value, "#0062FF");
  assert.ok((await designHelp({ topic: "icons", query: "mail" })).icons.includes("mail"));
  assert.equal((await run((await designHelp({ topic: "start" })).example)).status, "saved");
  const grouped = await designHelp({ topic: "shape,shadow, icons，Views,views,overlay,Play", query: "mail" });
  assert.deepEqual(
    grouped.answers.map((a) => a.topic),
    ["shape", "shadow", "icons", "views", "overlay", "play"]
  );
  assert.ok(grouped.answers[2].icons.includes("mail"));
  const multiple = await designHelp({ topic: "rect,frame,button,path,image" });
  assert.ok(multiple.answers.every((x) => x.example && x.fields && x.types && x.defaults));
  const media = await designHelp({ topic: "image,Assets(),fill.url" });
  for (const answer of media.answers) {
    assert.match(answer.types.url, /Assets\(\).*\.\/hero\.png/);
    assert.match(answer.usage, /artifacts\//);
  }
  assert.ok(grouped.answers.every((a) => a.example));
  for (const answer of grouped.answers.slice(0, 5)) {
    const made = await run(answer.example);
    assert.equal(made.status, "saved", answer.topic + " " + JSON.stringify(made));
  }
  for (const topic of ["button", "radio", "checkbox", "icon", "layout", "text"]) {
    const help = await designHelp({ topic });
    const made = await run(help.example);
    assert.equal(made.status, "saved", topic + " " + JSON.stringify(made));
  }
  const title = { ...style.typography.heading, type: "text", content: "Input 01", fill: style.colors.ink };
  const result = await run(
    `Insert(page,{width:640,fill:"${style.colors.surface}",children:[${JSON.stringify(title)}]})`
  );
  assert.equal(result.status, "saved", JSON.stringify(result));
});

test("grouped help preserves shape fields, aliases and runnable instrument recipes", async (t) => {
  const { designHelp } = await import("../dist/src/workspace/design-help.js");
  const { answers } = await designHelp({
    topic: "ellipse,ring,gauge,ruler,radar,paints,frame,button"
  });
  for (const answer of answers) {
    assert.deepEqual(answer, await designHelp({ topic: answer.topic }));
    assert.ok(answer.fields.includes("strokeAlignment"), answer.topic);
  }
  for (const topic of ["ellipse", "ring", "arc", "圆环", "sweepAngle", "gauge"]) {
    const help = await designHelp({ topic });
    for (const key of ["innerRadius", "startAngle", "sweepAngle"]) {
      assert.ok(help.fields.includes(key), topic);
      assert.ok(help.types[key]);
    }
  }
  const { run, inspect } = await fixture(t);
  for (const answer of answers.slice(1, 6)) {
    const result = await run(answer.example);
    assert.equal(result.status, "saved", JSON.stringify(result));
    assert.deepEqual(result.layoutIssues, [], answer.topic);
    const layers = (await inspect(result)).boards.at(-1).layers;
    if (answer.topic === "ring")
      assert.ok(layers.some((l) => l.innerRadius > 0 && Math.abs(l.sweepAngle) === 295.2));
    if (answer.topic === "ruler") assert.ok(layers.length > 10);
    if (answer.topic === "radar") assert.ok(layers.some((l) => l.type === "path"));
    if (answer.topic === "paints")
      assert.ok(layers.some((l) => l.paints?.length === 2 && l.strokeAlignment === "inner"));
  }
});

test("component, slot, variant and draft help each run on a fresh page", async (t) => {
  const { designHelp } = await import("../dist/src/workspace/design-help.js");
  const { answers } = await designHelp({ topic: "component,slot,variants,placeholder,names" });
  for (const answer of answers) {
    const { run } = await fixture(t);
    assert.ok(answer.example, answer.topic);
    const result = await run(answer.example);
    assert.equal(result.status, "saved", JSON.stringify(result));
    assert.deepEqual(result.layoutIssues, [], answer.topic);
    assert.ok(!result.incomplete, JSON.stringify(result));
  }
});

test("scoped names distinguish earlier duplicates and edit only the chosen instance", async (t) => {
  const { run, task } = await fixture(t);
  const first = await run(`
    master=Insert(page,{name:"Track",width:320,reusable:true,layout:"vertical"})
    label=Insert(master,{type:"text",name:"Title",content:"Untitled"})
    slot=Insert(master,{name:"Actions",slot:[],width:200,height:48})
    board=Insert(page,{name:"Mixer",width:800})
    lead=Copy(master,board,{name:"Lead"})
    bass=Copy(master,board,{name:"Bass"})`);
  assert.equal(first.named.Mixer, first.refs.board);
  assert.equal(first.named.Title, first.refs.label);
  const next = await run(`
    duplicate=Insert(board,{type:"text",name:"Title",content:"Mixer"})
    Update(bass,{name:"Bass track"})`);
  assert.equal(next.named["Bass track"], first.refs.bass);
  assert.deepEqual(next.ambiguousNames.Title, [first.refs.label, next.refs.duplicate]);
  task.runId = "resume";
  const ctx = await designContext(task);
  assert.equal(ctx.named.Title, undefined);
  assert.equal(ctx.named.Bass, undefined);
  assert.deepEqual(ctx.ambiguousNames.Title, next.ambiguousNames.Title);
  assert.deepEqual(ctx.components[0].slots, [{ id: first.refs.slot, name: "Actions" }]);
  const edited = await run(`
    const a=Names(lead), b=Names(bass)
    Update(a.named.Title,{content:"Vocals"})
    Insert(b.named.Actions,{type:"button",text:"Solo",name:"Solo"})
    Print(Names(board).ambiguousNames.Title,Get(a.named.Title).content,Get(b.named.Title).content,
      Children(a.named.Actions).length,Children(b.named.Actions).length)`);
  assert.deepEqual(
    edited.output,
    [
      [
        [
          first.refs.lead + "/" + first.refs.label,
          first.refs.bass + "/" + first.refs.label,
          next.refs.duplicate
        ],
        "Vocals",
        "Untitled",
        0,
        1
      ]
    ],
    JSON.stringify(edited)
  );
});

test("bounded name summaries recover all matches in a scope and remove stale collisions", async (t) => {
  const { run, task } = await fixture(t);
  const result = await run(`
    board=Insert(page,{name:'Ruler',layout:'vertical',width:200})
    for(let i=0;i<42;i++) Insert(board,{type:'rectangle',name:i<8?'Tick':'Mark '+i,width:2,height:3})
  `);
  assert.ok(result.moreNames);
  assert.equal(result.ambiguousNames.Tick.length, 6);
  const ctx = await designContext(task);
  assert.ok(ctx.moreNames);
  assert.ok(!ctx.named["Mark 41"]);
  const selected = await run(`
    const marks=Names(Get(board,{depth:0}))
    for(const id of marks.ambiguousNames.Tick.slice(1))Delete(id)
    Print(marks.ambiguousNames.Tick.length,Get(marks.named['Mark 41']).name,Names(document).named.Tick)
  `);
  assert.deepEqual(
    selected.output,
    [[8, "Mark 41", result.ambiguousNames.Tick[0]]],
    JSON.stringify(selected)
  );
  assert.equal((await designContext(task)).named.Tick, result.ambiguousNames.Tick[0]);
});

test("style shortlist explains composition and adapts the guides, with instrument examples on demand", async (t) => {
  const { designStyle } = await import("../dist/src/workspace/design-help.js");
  const catalog = designStyle({});
  const charts = designStyle({ topics: ["charts"] });
  assert.ok(charts.recommendations.some((s) => s.name === "Technical Phosphor 4"));
  for (const item of [...catalog.recommendations, ...charts.recommendations]) {
    assert.ok(catalog.styles.includes(item.name));
    assert.equal(item.composition, designStyle({ name: item.name }).composition);
  }
  const panel = designStyle({ name: "Technical Phosphor 4" });
  assert.ok(panel.guides["new-design"] && panel.guides["web-app"] && panel.guides.charts);
  assert.equal(panel.typography.readout.fontFamily, "IBM Plex Mono");
  assert.ok(panel.typography.readout.fontSize > panel.typography.data.fontSize);
  const phone = designStyle({ name: panel.name, topics: ["mobile-app"] });
  assert.ok(phone.guides["mobile-app"] && !phone.guides["web-app"]);
  const { run, inspect } = await fixture(t);
  assert.equal(panel.example, undefined);
  const { designHelp } = await import("../dist/src/workspace/design-help.js");
  const result = await run((await designHelp({ topic: "gauge" })).example);
  assert.equal(result.status, "saved", JSON.stringify(result));
  assert.deepEqual(result.layoutIssues, []);
  assert.ok((await inspect(result)).boards[0].layers.some((l) => l.type === "ellipse"));
});

test("explicit node IDs settle forward links and the suggested edit matches single quoted input", async (t) => {
  const { run } = await fixture(t);
  const start = await run(`
 home=Insert(page,{type:'frame',width:560,height:480})
 axis=Insert(home,{type:'text',content:'Old'})
 link=Insert(home,{type:'button',text:'Go',focusBoard:'@destination'})
 `);
  assert.equal(start.pending.length, 1);
  const linked = await run(
    `const detail=Insert(page,{type:'frame',id:'destination',width:560,height:480});Print(Get('@destination').id, Get(link).focusBoard)`
  );
  assert.deepEqual(linked.output, [["destination", "destination"]], JSON.stringify(linked));
  assert.deepEqual(linked.pending, []);
  const bad = await run("Update('missing-axis',{content:'Corrected'})");
  assert.deepEqual(bad.errors[0].edit, { find: "'missing-axis'", replace: "axis" });
  const repaired = await run({ editId: bad.editId, edits: [bad.errors[0].edit] });
  assert.equal(repaired.updated, 1);
  const duplicate = await run("Update('missing-axis',{content:'missing-axis'})");
  assert.equal(duplicate.errors[0].edit, undefined);
});

test("changing from flow to manual positioning keeps the visible child boxes and clears inherited alignment", async (t) => {
  const { run } = await fixture(t);
  await run(setup);
  const split = await run(`Delete(old); Update(axis,{layout:'none'});
 const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug']
 for (const [i,m] of months.entries()) Insert(axis,{type:'text',name:m,content:m,fontSize:13,fill:'#423B34',width:36,textAlign:'center',x:19+i*74,y:2})
 Print(Problems(board))`);
  assert.equal(split.status, "saved", JSON.stringify(split));
  assert.deepEqual(split.output, [[[]]]);
  const boxes = await run(`
 section=Insert(board,{type:'frame',layout:'grid',x:24,y:360,width:400,gap:12,padding:8,columns:2})
 cell=Insert(section,{type:'rectangle',width:'fill_container',height:56,fill:'#123456'})
 Print(Bounds(section),Bounds(cell,'board'))
 Update(section,{layout:'none'})
 Print(Bounds(section),Bounds(cell,'board'))
 Print(Get(cell).x,Get(cell).width,Get(section).columns??null)
 `);
  assert.equal(boxes.status, "saved", JSON.stringify(boxes));
  assert.deepEqual(boxes.output[0], boxes.output[1]);
  assert.equal(boxes.output[0][1].centerY, 396);
  assert.deepEqual(boxes.output[2], [8, 186, null]);
  const manual = await run("Update(section,{layout:'none',gap:12}); Print(Bounds(cell,'board'))");
  assert.match(manual.warnings.join(), /Ignored gap/);
  assert.deepEqual(manual.output[0][0], boxes.output[0][1]);
});
test("treating a Get tree as an array returns the exact broken expression and a usable correction", async (t) => {
  const { run } = await fixture(t);
  await run(setup);
  const bad = await run("const ax=Get(axis,{depth:1})[0];\nPrint('axis',ax.x,ax.y)");
  assert.equal(bad.status, "rolled_back");
  assert.match(bad.errors[0].hint, /one node/);
  assert.deepEqual(bad.errors[0].edit, { find: "Get(axis,{depth:1})[0]", replace: "Get(axis,{depth:1})" });
  const repaired = await run({ editId: bad.editId, edits: [bad.errors[0].edit] });
  assert.equal(repaired.status, "read", JSON.stringify(repaired));
  const measurements = await run(
    "Print(Bounds(axis).width,Bounds(axis,'board').centerX,Bounds(axis,'world').centerX)"
  );
  assert.deepEqual(measurements.output, [[592, 320, 320]]);
});

test("a copied history placeholder cannot succeed as a read or advance the design", async (t) => {
  const { run, task } = await fixture(t);
  const empty = await run("/* 6947 byte design call. See result below. */\n// still no operations");
  assert.equal(empty.status, "rolled_back");
  assert.equal(empty.errors[0].code, "empty_batch");
  assert.equal(empty.editId, undefined);
  await run("home=Insert(page,{type:'frame',name:'Start',width:400,height:170})");
  assert.equal((await run("alias=home")).status, "saved");
  assert.equal((await designContext(task)).refs.alias, "n1");
  assert.equal((await run("Print(Children(home))")).status, "read");
});

test("a malformed batch can be inspected in bounded pieces and corrected at the end of a long line", async (t) => {
  const { run, task } = await fixture(t);
  const bad =
    "/*" +
    "memo".repeat(2200) +
    "*/\nboard=Insert(page,{type:'frame',name:'Board',width:480,height:800});\nfor(let i=0;i<3;i++){/*" +
    "body".repeat(130) +
    "*/Insert(board,{type:'text',content:'Repeat'})}}";
  const result = await run(bad);
  assert.equal(result.errors[0].code, "syntax");
  assert.match(result.near, /Repeat/);
  const { editId } = result;
  const section = await designContext(task, { editId, line: 3 });
  assert.equal(section.line, 3);
  assert.equal(section.lines, 3);
  assert.equal(section.text, bad.split("\n")[2]);
  const long = await designContext(task, { editId, line: 1 });
  assert.ok(long.text.length <= 1200);
  assert.equal(long.nextOffset, long.text.length);
  const rest = await designContext(task, { editId, line: 1, offset: long.nextOffset });
  assert.equal(rest.text, bad.slice(long.nextOffset, long.nextOffset + rest.text.length));
  assert.equal((await designContext(task, { editId, doc: "d8" })).error, "missing_edit");
  assert.equal(
    (await designContext(task, { editId }, { review: { id: "unrelated", boards: new Set() } })).error,
    "missing_edit"
  );
  assert.equal((await designContext(task, { editId, line: 9 })).error, "invalid_line");
  assert.ok(result.errors[0].edit);
  const patched = await run({ editId, edits: [result.errors[0].edit] });
  assert.equal(patched.status, "saved", JSON.stringify(patched));
  assert.equal(patched.created, 4);
  assert.equal((await designContext(task, { editId })).error, "missing_edit");
});

test("IDs have a short child lookup with a patch for property access on an ID", async (t) => {
  const { run } = await fixture(t);
  const invalid = await run(
    "card=Insert(page,{type:'frame',width:480,height:300}); \nclose=Insert(card,{type:'button',text:'Close'});\nconst last=card.children[card.children.length-1]; Update(last,{text:'Back'}); Print(Children(card),Get(last).text)"
  );
  assert.equal(invalid.errors[0].line, 3);
  assert.match(invalid.errors[0].hint, /string ID/);
  const fixed = await run({ editId: invalid.editId, edits: [invalid.errors[0].edit] });
  assert.deepEqual(fixed.output, [[["n2"], "Back"]]);
  assert.equal(fixed.status, "saved");
});

test("friendly inputs compile to native paints, typography and layout without losing unsupported fields", async (t) => {
  const { run, task } = await fixture(t);
  const board = await run(`root=Insert(page,{type:'frame',layout:'none',width:640,height:480,fill:'white'})
  card=Insert(root,{type:'frame',position:'relative',overflow:'hidden',layout:'vertical',width:360,gap:16,shadow:'0 12px 24px #12345633'})
  title=Insert(card,{type:'text',fontFamily:'Noto Serif SC',content:'思源宋体',color:'black',fontWeight:'600'})
  cta=Insert(card,{type:'button',text:'Continue',fontFamily:'Noto Sans SC',toggle:null,focusBoard:null,stroke:'none'})
  stack=Insert(card,{type:'frame',layout:'horizontal',width:'fill_container',height:24,fill:'transparent'})`);
  assert.equal(board.status, "saved", JSON.stringify(board));
  const out = board;
  const data = (await readScene(task, out.artifactPath)).doc;
  const [card, title, cta, stack] = data.boards[0].layers;
  assert.equal(card.clip, true);
  assert.deepEqual(card.shadow, { x: 0, y: 12, blur: 24, color: "#12345633" });
  assert.equal(title.fontFamily, "serif");
  assert.equal(title.color, "#000000");
  assert.equal(cta.fontFamily, "sans");
  assert.equal(cta.stroke, undefined);
  assert.equal(cta.toggle, undefined);
  assert.equal(stack.fill, "#00000000");
  assert.equal(title.face, "Noto Serif SC");
  assert.equal(cta.face, "Noto Sans SC");
  const fallback = await run("Update(title,{fontFamily:'Invented Font'})");
  assert.equal(fallback.status, "saved");
  assert.match(fallback.warnings.join(" "), /Invented Font.*fallback/);
  const invalidFace = await run("Update(title,{fontFamily:'url(example)'})");
  assert.equal(invalidFace.errors[0].path, "fontFamily");
  const badBoard = await run(
    "bad=Insert(page,{type:'frame',hidden:true});Insert(bad,{type:'text',content:'Hello'})"
  );
  assert.match(badBoard.errors[0].hint, /placeholder/);
  assert.equal(badBoard.errors.length, 1);
  assert.equal((await run("Insert(card,{type:'text',content:'Example',bogus:3})")).errors[0].path, "bogus");
});

test("an unknown style request lists valid directions and guide topics without losing valid guidance", async () => {
  const { designStyle, designHelp } = await import("../dist/src/workspace/design-help.js");
  const list = designStyle({ name: "Imaginary style", topics: ["visual", "composition"] });
  assert.ok(list.styles.length > 0);
  assert.ok(list.guides.composition);
  assert.deepEqual(list.skippedTopics, ["visual"]);
  assert.match(list.warning, /Unknown style/);
  const style = designStyle({ name: "Technical Console 1", palette: "No such palette", topics: ["visual"] });
  assert.ok(style.variables.accent);
  assert.match(style.warning, /palette/i);
  const help = await designHelp({ topic: "alternate" });
  assert.match(help.example, /toggle:/);
  assert.match(help.usage, /hidden/);
});

test("short global style objects and data carry across batches privately and roll back with an edit", async (t) => {
  const { run, task } = await fixture(t);
  const init = await run(`palette={ink:'#241516',accent:'#AE4D37',code:'private-marker'}
 groups=['新建','最近']
 const local=10
 SetVariables({accent:palette.accent,gap:12})
 home=Insert(page,{type:'frame',width:560,layout:'vertical',gap:'$gap'})`);
  assert.equal(init.status, "saved", JSON.stringify(init));
  assert.deepEqual((await designContext(task)).globals.sort(), ["groups", "local", "palette"]);
  const failed = await run("palette.ink='#FFFFFF'; groups.push('poison'); Insert(home,{type:'bad'})");
  assert.equal(failed.status, "rolled_back");
  const second = await run(`for(const word of groups)Insert(home,{type:'text',content:word,color:palette.ink})
 Print(typeof local,palette.ink,Children(home).length,GetVariables().variables.accent.value)`);
  assert.deepEqual(second.output, [["number", "#241516", 2, "#AE4D37"]]);
  const published = second;
  const { readFile } = await import("node:fs/promises");
  const { restoreSource } = await import("../dist/src/workspace/design-document.js");
  const file = JSON.parse(
    await readFile(join(task.workspaceRoot, task.taskId, "artifacts", published.artifactPath), "utf8")
  );
  assert.doesNotMatch(JSON.stringify(restoreSource(file)), /private-marker/);
  assert.equal((await run({ doc: "new", input: "Print(typeof palette)" })).output[0][0], "undefined");
  assert.equal((await run("palette=undefined; groups=undefined;local=undefined")).status, "read");
  assert.deepEqual((await designContext(task)).globals, []);
});

test("saved drawing helpers run in a fresh guest, use current globals and never travel with a published artifact", async (t) => {
  const { task, run, inspect } = await fixture(t);
  const start = await run(`C={color:'#445566'}
 T=(p,s='private default')=>Insert(p,{type:'text',content:s,color:C.color})
 H=(p)=>T(p,'Helper title')
 const local=()=>42
 home=Insert(page,{type:'frame',layout:'vertical',width:600})`);
  assert.equal(start.status, "saved");
  assert.deepEqual(start.helpers.sort(), ["H(p)", "T(p,s)", "local()"]);
  const fail = await run("T=(p,s)=>Delete(p);throw Error('undo')");
  assert.equal(fail.status, "rolled_back");
  const pasted = await run("C.color='#778899'; a=H(home);Print(Get(a).color,typeof process,typeof local)");
  assert.equal(pasted.status, "saved", JSON.stringify(pasted));
  assert.deepEqual(pasted.output, [["#778899", "undefined", "function"]]);
  assert.deepEqual((await designContext(task)).helpers.sort(), ["H(p)", "T(p,s)", "local()"]);
  const published = pasted;
  assert.equal((await inspect(published)).boards[0].layers[0].text, "Helper title");
  const { readFile } = await import("node:fs/promises");
  const { restoreSource } = await import("../dist/src/workspace/design-document.js");
  const doc = JSON.parse(
    await readFile(join(task.workspaceRoot, task.taskId, "artifacts", published.artifactPath), "utf8")
  );
  assert.doesNotMatch(JSON.stringify(restoreSource(doc)), /=>Insert/);
  assert.deepEqual((await run({ doc: "new", input: "Print(typeof T)" })).output, [["undefined"]]);
  const use = await run("T(home,'Next')");
  assert.equal(use.created, 1);
  assert.equal((await run("T=undefined; H=undefined;local=undefined")).status, "read");
  assert.deepEqual((await designContext(task)).helpers, []);
});

test("a bare forward interaction target gets the exact quoted edit and settles when the ID arrives", async (t) => {
  const { run } = await fixture(t);
  const result = await run(
    "home=Insert(page,{type:'frame',width:600,height:300});\nnav=Insert(home,{type:'button',text:'More',toggle:drawer})"
  );
  assert.deepEqual(result.errors[0].edit, { find: "toggle:drawer", replace: "toggle:'@drawer'" });
  const fixed = await run({ editId: result.editId, edits: [result.errors[0].edit] });
  assert.equal(fixed.pending[0].target, "@drawer");
  const settled = await run("drawer=Insert(home,{type:'frame',width:100,height:40,hidden:true})");
  assert.deepEqual(settled.pending, []);
});

test("flow margin, CSS padding and inherited text color work in both layouts and keep measured gaps", async (t) => {
  const { run, task, inspect } = await fixture(t);
  const start =
    await run(`home=Insert(page,{type:'frame',width:640,layout:'vertical',padding:[13,20,23],color:'#221100'})
  hero=Insert(home,{type:'frame',width:'fill_container',layout:'vertical',margin:[5,60],padding:[10]})
  a=Insert(hero,{type:'text',content:'Short',marginTop:8})
  b=Insert(hero,{type:'text',content:'Own',color:'#112233',margin:[8,0,12]})
  Print(Bounds(hero),Bounds(a),Bounds(b))`);
  assert.equal(start.status, "saved", JSON.stringify(start));
  const [h, a, b] = start.output[0];
  assert.equal(h.x, 80);
  assert.equal(h.y, 18);
  assert.equal(h.width, 480);
  assert.equal(a.y, 18);
  assert.ok(Math.abs(b.y - a.y - a.height - 8) < 0.01);
  const receipt = start;
  const [board] = (await inspect(receipt)).boards;
  assert.equal(board.layers[1].color, "#221100");
  assert.equal(board.layers[2].color, "#112233");
  assert.deepEqual(board.layout.padding, { top: 13, right: 20, bottom: 23, left: 20 });
  assert.ok(Math.abs(board.height - h.height - 46) < 0.01);
});

test("verified edits keep the existing corner radius and only remove a redundant literal", async (t) => {
  const { run } = await fixture(t);
  await run("home=Insert(page,{width:480,height:240})");
  for (const fields of ["corRadius:8,cornerRadius:999", "cornerRadius:999,'corRadius':8"]) {
    const bad = await run(
      `pill=Insert(home,{type:'button',text:'corRadius',${fields}})\nPrint(Get(pill).cornerRadius)`
    );
    assert.equal(bad.status, "rolled_back");
    assert.equal(bad.next.tool, "design_execute", JSON.stringify(bad));
    assert.doesNotMatch(bad.errors[0].hint, /mean radius/);
    const fixed = await run(bad.next.arguments);
    assert.equal(fixed.status, "saved", JSON.stringify(fixed));
    assert.deepEqual(fixed.output, [[999]]);
    assert.deepEqual((await run("Print(Get(pill).text)")).output, [["corRadius"]]);
  }
  const unsafe = await run(
    "Insert(home,{type:'button',text:'A',cornerRadius:999,corRadius:Print('side effect') || 4})"
  );
  assert.equal(unsafe.next.tool, "design_context");
  assert.equal(unsafe.errors[0].edit, undefined);
});

test("rollback points at the offending fields even after an update to the same node", async (t) => {
  const { run, list } = await fixture(t);
  const create = "presetBtn=Insert(home,{fontSize:16,icon:'play',text:'A'})";
  const error = await run(
    "home=Insert(page,{width:320,height:180})\n" + create + "\nUpdate(presetBtn,{text:'B'})"
  );
  assert.equal(error.status, "rolled_back");
  assert.equal(error.errors[0].line, 2);
  assert.equal(error.errors[0].nodeType, "frame");
  assert.equal(error.errors[0].source, create);
  assert.match(error.errors[0].hint, /type:'button'/);
  assert.equal((await list()).length, 0);
  const fixed = await run({
    editId: error.editId,
    edits: [{ find: "{fontSize", replace: "{type:'button',fontSize" }]
  });
  assert.equal(fixed.status, "saved", JSON.stringify(fixed));
  const missing = await run("item=Insert(home,{layout:'none',width:120})\nUpdate(item,{name:'hello'})");
  assert.equal(missing.errors[0].line, 1);
  assert.match(missing.errors[0].source, /Insert/);
  assert.equal(missing.errors[0].path, "height");
  const changed = await run("Update(presetBtn,{fonSize:20})\nUpdate(presetBtn,{name:'Later'})");
  assert.equal(changed.errors[0].line, 1);
  assert.match(changed.errors[0].source, /fonSize/);
  const sameLine = await run(
    "Insert(home,{type:'text',fontSize:16,content:'" +
      "X".repeat(190) +
      "'}); extraBtn=Insert(home,{content:'A',fontSize:14,icon:'play'})\nUpdate(extraBtn,{text:'B'})"
  );
  assert.equal(sameLine.errors[0].line, 1);
  assert.equal(sameLine.errors[0].ref, "extraBtn");
  assert.match(sameLine.errors[0].source, /extraBtn=Insert/);
  const subsequent = await run(
    "later=Insert(home,{type:'button',text:'A'})\nUpdate(later,{iconPosition:'right'})"
  );
  assert.equal(subsequent.errors[0].line, 2);
});

test("button and text nodes share the same label for reads, field filters and updates", async (t) => {
  const { run } = await fixture(t);
  const result = await run(`home=Insert(page,{width:320,height:180})
 b=Insert(home,{type:'button',text:'Play'})
 s=Insert(home,{type:'text',content:'Paused'})
 Update(b,{content:'Pause'});Update(s,{text:'Playing'})
 Print(Get(b).text,Get(s).content,Get(b,{fields:['text']}).text,Get(s,{fields:['text']}).text)
 Print(Get(home,n=>n.text,{fields:['text']}))
 Print(Get(b,{fields:['content']}).content)`);
  assert.deepEqual(result.output, [
    ["Pause", "Playing", "Pause", "Playing"],
    [["Pause", "Playing"]],
    ["Pause"]
  ]);
  const conflict = await run("Update(s,{text:'a',content:'b'})");
  assert.equal(conflict.status, "rolled_back");
  assert.match(conflict.errors[0].message, /only content/);
});

test("omitted node types default to frames and misspelled fields can be fixed in place", async (t) => {
  const { run } = await fixture(t);
  const made = await run(
    "home=Insert(page,{layout:'vertical',width:640,padding:20}); row=Insert(home,{layout:'horizontal',gap:20}); Insert(row,{children:[{type:'text',content:'A'}]})"
  );
  assert.equal(made.status, "saved", JSON.stringify(made));
  const error = await run(
    "art=Insert(row,{type:'frame',width:150,height:80,fillLayout:'none'}); Insert(art,{type:'text',content:'B',fonSize:19})"
  );
  assert.deepEqual(error.errors[0].edit, { find: "fillLayout", replace: "layout" });
  const next = await run({ editId: error.editId, edits: [error.errors[0].edit] });
  assert.deepEqual(next.errors[0].edit, { find: "fonSize", replace: "fontSize" });
  assert.equal((await run({ editId: error.editId, edits: [next.errors[0].edit] })).status, "saved");
  const box = await run("const box=Insert(row,{width:30,height:30}); Print(Get(box).type)");
  assert.equal(box.status, "saved", JSON.stringify(box));
  assert.deepEqual(box.output, [["frame"]]);
  for (const invalid of [
    "Insert(row,{type:'fram'})",
    "Insert(row,{type:null})",
    "Insert(document,{name:'Kit'})"
  ])
    assert.equal((await run(invalid)).status, "rolled_back", invalid);
});

test("manual frames infer omitted dimensions from fully specified descendants and remeasure a later edit", async (t) => {
  const { run } = await fixture(t);
  const first = await run(`home=Insert(page,{layout:'vertical',width:600})
  map=Insert(home,{layout:'none',height:140})
  inner=Insert(map,{layout:'none',x:8,y:16})
  tile=Insert(inner,{type:'rect',x:10,y:5,width:200,height:65})
  Print(Bounds(map).width,Bounds(inner).width,Bounds(inner).height)`);
  assert.deepEqual(first.output, [[218, 210, 70]], JSON.stringify(first));
  const second = await run("Update(tile,{width:310}); Print(Bounds(map).width)");
  assert.deepEqual(second.output, [[328]]);
  const bad = await run("Insert(home,{layout:'none',height:120})");
  assert.equal(bad.errors[0].path, "width");
});

test("clipped artwork gets notes without consuming the budget for cut text or controls", async (t) => {
  const { run } = await fixture(t);
  const result = await run(`
    stage=Insert(page,{width:420,height:240,layout:'none',clip:true})
    glow=Insert(stage,{type:'frame',x:20,y:-180,width:440,height:300,layout:'none',fill:{type:'gradient',gradientType:'radial',colors:[{position:0,color:'#2255FA'},{position:1,color:'#2255FA00'}]}})
    mask=Insert(stage,{type:'frame',x:20,y:30,width:200,height:120,layout:'none',clip:true})
    blur=Insert(mask,{type:'frame',x:-40,width:180,height:100,fill:'#7755FF',effect:{type:'blur',radius:32}})
    for(let i=0;i<12;i++)Insert(stage,{type:'ellipse',x:405,y:i*10,width:40,height:40})
    Print(Problems(stage))
    CheckLayout(stage,[420])
  `);
  assert.equal(result.status, "saved", JSON.stringify(result));
  assert.deepEqual(result.layoutIssues, []);
  assert.equal(result.issueCount ?? 0, 0);
  assert.equal(result.output[0][0].length, 0);
  assert.match(result.layoutNotes[0], new RegExp(result.refs.glow + " .*180px"));
  assert.match(result.layoutNotes[1], new RegExp(result.refs.blur + " .*40px"));
  assert.ok(result.layoutNotes.length <= 5);
  assert.equal(result.viewports[0].issueCount, 0);
  assert.deepEqual(result.viewports[0].notes, result.layoutNotes);
  const changed = await run(`
    caption=Insert(mask,{type:'text',x:12,y:102,width:100,height:20,fontSize:14,lineHeightPx:20,content:'横轴'})
    control=Insert(mask,{type:'button',x:152,y:4,width:84,height:48,text:'确定'})
    off=Insert(stage,{type:'ellipse',x:500,y:50,width:40,height:40})
    hit=Insert(stage,{type:'ellipse',x:-10,y:50,width:40,height:40,toggle:off})
    container=Insert(stage,{type:'frame',x:-50,y:160,width:200,height:50,effect:{type:'blur',radius:12},children:[{type:'text',content:'Title'}]})
  `);
  assert.equal(changed.status, "saved", JSON.stringify(changed));
  assert.equal(changed.layoutNotes, undefined);
  assert.match(changed.layoutIssues.join(" "), /下2px，文字被截断/);
  for (const name of ["control", "off", "hit", "container"])
    assert.ok(
      changed.layoutIssues.some((issue) => issue.startsWith(changed.refs[name] + " ")),
      name
    );
  const open = await run("Update(mask,{clip:false})");
  assert.ok(open.layoutIssues.some((issue) => issue.startsWith(result.refs.blur + " ")));
});

test("implicit frame widths in a grid constrain long paragraphs to their own cells", async (t) => {
  const { run } = await fixture(t);
  const scene = await run(`
    board=Insert(page,{type:'frame',layout:'grid',columns:2,width:660,gap:20,padding:20})
    left=Insert(board,{type:'frame',layout:'vertical',padding:12})
    Insert(left,{type:'text',content:'一列'})
    right=Insert(board,{type:'frame',layout:'vertical',padding:12})
    copy=Insert(right,{type:'text',fontSize:18,content:'自动布局应在网格单元内换行，避免长段落挤到另一列或画板以外。'.repeat(3)})
    small=Insert(board,{type:'frame',width:'fit_content',padding:6})
    Insert(small,{type:'text',content:'小'})
    fixed=Insert(board,{type:'frame',width:94,height:28})
    Print(Bounds(left).width,Bounds(right).width,Bounds(copy).width,Bounds(copy).height,Bounds(small).width,Bounds(fixed).width)
  `);
  assert.equal(scene.status, "saved", JSON.stringify(scene));
  const [left, right, copy, height, small, fixed] = scene.output[0];
  assert.deepEqual([left, right, fixed], [300, 300, 94]);
  assert.ok(copy <= 276 && height > 40);
  assert.ok(small < 100);
  assert.deepEqual(scene.layoutIssues, []);
});

const kitScript = `SetVariables({ink:{type:'color',value:[{theme:{mode:'light'},value:'#172A30'},{theme:{mode:'dark'},value:'#E5F7F2'}]},paper:{type:'color',value:[{theme:{mode:'light'},value:'#F5F6F1'},{theme:{mode:'dark'},value:'#132A2C'}]},gap:{type:'number',value:14}})
kit=Insert(document,{type:'page',name:'Kit'})
actions=Insert(kit,{type:'variants',name:'Action',layout:'vertical',gap:12,reusable:{size:['sm','lg']}})
for(const [size,pad] of [['sm',8],['lg',16]]){
 const base=Insert(actions,{type:'frame',name:'Action '+size,reusable:{size},layout:'horizontal',alignItems:'center',gap:8,fill:'$ink',padding:pad,cornerRadius:10})
 Insert(base,{type:'text',name:'Label',content:'New',fill:'$paper',fontSize:16})
}
card=Insert(kit,{type:'frame',name:'Card',x:230,width:260,height:160,reusable:true,layout:'vertical',gap:'$gap',padding:24,fill:'$paper'})
title=Insert(card,{type:'text',name:'Title',content:'Panel',fill:'$ink',fontSize:22})
slot=Insert(card,{type:'frame',name:'Body',slot:[],width:'fill_container',height:74})
root=Insert("page",{type:'frame',name:'Overview',width:572,height:200,padding:20,gap:12,fill:'#B3CEC6'})
a=Insert(root,{type:'ref',ref:card,name:'Today',descendants:{Title:{content:'Today'}}})
b=Copy(a,root,{name:'Tomorrow',theme:{mode:'dark'},descendants:{Title:{content:'Tomorrow'}}})
Print(Pages(),GetVariables(),Get(b,{depth:1}))`;
test("Pages, theme inheritance, named descendants, slots and variant overrides survive delivery", async (t) => {
  const { task, run, inspect } = await fixture(t);
  const first = await run(kitScript);
  assert.equal(first.status, "saved", JSON.stringify(first));
  const [pages, defs, ref] = first.output[0];
  assert.deepEqual(
    pages.map((p) => [p.id, p.isActive]),
    [
      ["page", true],
      [first.refs.kit, false]
    ]
  );
  assert.deepEqual(defs.themes.mode, ["light", "dark"]);
  assert.equal(ref.descendants[first.refs.title].content, "Tomorrow");
  const slots =
    await run(`left=Insert(a+'/'+slot,{type:'ref',name:'Read',ref:actions,descendants:{Label:{content:'Read now'}}})
right=Insert(b+'/'+slot,{type:'ref',name:'Save',ref:actions,variant:{size:'lg'},descendants:{Label:{content:'Save draft'}}})
Print(left,right,Get(a),Get(b,{resolveVariables:true,resolveInstances:true,depth:2}),Get(root,(n,c)=>[n.id,n.name,c.bounds],{resolveInstances:true}))
`);
  assert.equal(slots.status, "saved", JSON.stringify(slots));
  const [read, save, card, dark] = slots.output[0];
  assert.equal(card.descendants[first.refs.slot].children[0].id, read);
  assert.equal(dark.children[0].fill, "#E5F7F2");
  assert.equal(dark.children[1].children[0].id, save);
  const change = await run(`Update(left,{variant:{size:'lg'}})
Update(right,{variant:{size:'sm'}})
Update(title,{fontWeight:'bold'})
Print(Get(left),Get(root,(n,c)=>n.type==='text'?[n.content,n.fill,c.page,c.bounds]:undefined,{resolveInstances:true,resolveVariables:true}))
`);
  assert.equal(change.status, "saved", JSON.stringify(change));
  const [changed, labels] = change.output[0];
  assert.equal(changed.variant.size, "lg");
  assert.deepEqual(
    labels.map(([word, ink, page, bounds]) => [word, ink, page, bounds.x]),
    [
      ["Today", "#172A30", "page", 24],
      ["Read now", "#F5F6F1", "page", 16],
      ["Tomorrow", "#E5F7F2", "page", 24],
      ["Save draft", "#132A2C", "page", 8]
    ]
  );
  const receipt = change;
  const file = await inspect(receipt);
  assert.equal(file.boards[0].id, first.refs.root);
  assert.ok(file.boards[1].y > file.boards[0].height);
  const next = await run(`Update(right+'/Label',{content:'Done'})
    Print(Get((n,c)=>c.depth===0?[n.id,c.page]:undefined),Get(Children(right)[0]).content,Bounds(actions,'world').y,Get(kit,{depth:0}).truncated)`);
  assert.deepEqual(next.output, [
    [
      [
        ["page", "page"],
        [first.refs.kit, first.refs.kit]
      ],
      "Done",
      0,
      true
    ]
  ]);
  const bad = await run("Update(right,{variant:{size:'xx'}})");
  assert.match(bad.errors[0].message, /sm, lg/);
  const nextReceipt = next;
  const reopened = await inspect(nextReceipt);
  assert.equal(reopened.boards[1].y, file.boards[1].y);
  assert.equal(reopened.boards[0].layers.filter((n) => n.text === "Done").length, 1);
});
test("deep overrides keep masters independent and can replace a single nested instance layer", async (t) => {
  const { run } = await fixture(t);
  const step = await run(`board=Insert(page,{width:620,height:360})
    tag=Insert(board,{type:'frame',name:'Badge',reusable:true})
    word=Insert(tag,{type:'text',name:'Label',content:'base'})
    badge=Insert(board,{type:'frame',name:'Card',reusable:true})
    chip=Copy(tag,badge,{name:'Chip'})
    inst=Copy(badge,board,{descendants:{'Chip/Label':{content:'bound'}}})
    Print(Get(inst+'/'+chip+'/'+word).content,Get(chip+'/'+word).content)
    Update(inst+'/Chip/Label',{content:'changed'})
    Print(Get(inst+'/Chip/Label').content,Get(word).content)
    fresh=Replace(inst+'/Chip/Label',{type:'text',content:'only me'})
    Print(Get(fresh).content,Get(chip+'/'+word).content)`);
  assert.deepEqual(
    step.output,
    [
      ["bound", "base"],
      ["changed", "base"],
      ["only me", "base"]
    ],
    JSON.stringify(step)
  );
});
test("typed variable aliases, mode patches, replacement and cycles use atomic edits", async (t) => {
  const { run } = await fixture(t);
  const first =
    await run(`SetVariables({bg:{type:'color',value:[{theme:{mode:'light'},value:'#FFFFFF'},{theme:{mode:'dark'},value:'#223344'}]},panel:{type:'color',value:'$bg'},large:33})
  a=Insert(page,{width:320,height:160,theme:{mode:'dark'},fill:'$panel'})
  b=Insert(a,{type:'text',content:'$$42',fontSize:'$large',fill:'$panel'})
  SetVariables({bg:{type:'color',value:[{theme:{mode:'dark'},value:'#335577'}]}})
  const opts={resolveVariables:true}
  Print(GetVariables().themes.mode,Get(b,opts).fill,Get(b,opts).content,Get(b).fill)`);
  assert.deepEqual(first.output, [[["light", "dark"], "#335577", "$42", "$panel"]], JSON.stringify(first));
  assert.match((await run("SetVariables({bg:{type:'color',value:'$panel'}})")).errors[0].message, /yclic/);
  assert.equal((await run("SetVariables({large:11},true)")).status, "rolled_back");
  assert.deepEqual((await run("Print(Get(b,{resolveVariables:true}).fontSize)")).output, [[33]]);
});
test("component imports remain independent, linked masters follow source edits and isolate keys", async (t) => {
  const { run, task } = await fixture(t);
  const master = await run(kitScript);
  const other = await run({
    doc: "new",
    input: `SetVariables({ink:'#FF0000'})
  panel=Insert(page,{width:640,height:320,theme:{mode:'dark'}})
  kit=Import("${master.doc}","Action")
  linked=Link("${master.doc}","Action")
  button=Copy(kit,panel,{variant:{size:"lg"},descendants:{Label:{content:'Publish'}}})
  Print(Libraries()[0].doc,Import('${master.doc}','Action')===kit,Get(button,{resolveInstances:true,resolveVariables:true}).fill,GetVariables().variables.ink.value)`
  });
  assert.deepEqual(other.output, [[master.doc, true, "#E5F7F2", "#FF0000"]], JSON.stringify(other));
  await run({ doc: master.doc, input: "SetVariables({ink:'#335588'})" });
  const update = await run({
    doc: other.doc,
    input: `const view={resolveInstances:true,resolveVariables:true}
    Print(Get(button,view).fill)
    Update(button,{ref:linked})
    Print(Get(button,view).fill,Get(button,view).children[0].content)`
  });
  assert.deepEqual(update.output, [["#E5F7F2"], ["#335588", "Publish"]], JSON.stringify(update));
});

test("root slots and descendant replacements survive copy, serialization and master changes", async (t) => {
  const { run, task } = await fixture(t);
  const first = await run(`board=Insert(page,{name:'Preview',width:950,height:420,layout:'vertical'})
  stack=Insert(board,{type:'frame',name:'Stack',slot:[],reusable:true,width:200,height:65})
  filled=Copy(stack,board)
  price=Insert(filled,{type:'text',content:'$49.00'})
  box=Insert(board,{type:'frame',name:'Card',reusable:true,width:220,height:86})
  head=Insert(box,{type:'text',name:'Header',content:'Title'})
  body=Insert(box,{type:'frame',name:'Body',width:130,height:70})
  inherited=Insert(body,{type:'text',content:'default'})
  view=Copy(box,board,{descendants:{Header:{type:'text',content:'Replacement'},Body:{children:[{type:'text',content:'Custom'}]}}})
  Print(Children(filled),Get(view,(n)=>n.content,{resolveInstances:true}),Get(box,(n)=>n.content))
  trial=Copy(view,board)
  Print(Get(trial,(n)=>n.content,{resolveInstances:true}))
  `);
  assert.equal(first.status, "saved", JSON.stringify(first));
  assert.deepEqual(first.output, [
    [[first.refs.price], ["Replacement", "Custom"], ["Title", "default"]],
    [["Replacement", "Custom"]]
  ]);
  assert.match(
    (await run("normal=Copy(box,board); Insert(normal+'/'+body,{type:'text',content:'bad'})")).errors[0]
      .message,
    /empty|Replace/
  );
  const next = await run(`Insert(stack,{type:'text',content:'new default'})
  Insert(body,{type:'text',content:'added by owner'})
  Update(view,{descendants:{[body]:{children:[]}}})
  Print(Get(filled,(n)=>n.content,{resolveInstances:true}),Get(view,(n)=>n.content,{resolveInstances:true}),Get(trial,(n)=>n.content,{resolveInstances:true}))
  const tree=Get(trial)
  Replace(trial,tree)
  Print(Get(trial,(n)=>n.content,{resolveInstances:true}))`);
  assert.deepEqual(
    next.output,
    [[["$49.00"], ["Replacement"], ["Replacement", "Custom"]], [["Replacement", "Custom"]]],
    JSON.stringify(next)
  );
});

test("instance paths, copied pages and local themes keep the intended master", async (t) => {
  const { run, task } = await fixture(t);
  const result =
    await run(`SetVariables({ink:{type:'color',value:[{theme:{mode:'light'},value:'#112233'},{theme:{mode:'dark'},value:'#FFAA11'}]}})
  board=Insert(page,{name:'Preview',width:980,height:260,theme:{mode:'dark'}})
  master=Insert(board,{type:'frame',name:'Card',width:200,height:150,reusable:true})
  row=Insert(master,{type:'frame',name:'Row',width:180,height:60})
  label=Insert(row,{type:'text',name:'Label',content:'Default'})
  card=Copy(master,board,{fill:'$ink',descendants:{'Row/Label':{content:'Custom'}}})
  clone=Copy(card+'/Row/Label',board,{fill:'#CCAA43'})
  Print(Get(card,{resolveVariables:true}).fill,Get(clone).content,Get(card+'/Row/Label').content)
  extra=Copy(page,document,{name:'Independent'})
  Update(label,{content:'Renamed',name:'Changed'})
  Print(Get(extra,(n)=>n.content,{resolveInstances:true}))`);
  assert.deepEqual(
    result.output,
    [["#FFAA11", "Custom", "Custom"], [["Default", "Custom", "Custom"]]],
    JSON.stringify(result)
  );
  const after = await run(`Update(card+'/'+label,{content:null})
  Print(Get(card+'/'+label).content, Get(extra,(n)=>n.content,{resolveInstances:true}))`);
  assert.deepEqual(after.output, [["Renamed", ["Default", "Custom", "Custom"]]], JSON.stringify(after));
});

test("short drawing helpers accept zero layout defaults, per-side borders, and a path filled in later", async (t) => {
  const { task, run, inspect } = await fixture(t);
  const init =
    await run(`box=(p,layout='none',gap=0,padding=0)=>Insert(p,{type:'frame',width:180,height:96,layout,gap,padding})
 home=Insert(page,{name:'Marks',width:600,height:180,border:{color:'#223244',width:[0,0,1,0]}})
 art=box(home)
 trace=Insert(art,{type:'path',width:130,height:60,fill:'#B94229'})
 Insert(home,{type:'button',text:'Go',border:{color:'#B94229',width:1}})
 other=Insert(page,{name:'Details',width:600,height:180})`);
  assert.equal(init.status, "saved", JSON.stringify(init));
  assert.deepEqual(init.emptyBoards, [init.refs.other]);
  assert.match(init.incomplete, /other/);
  assert.deepEqual(init.helpers, ["box(p,layout,gap,padding)"]);
  assert.match(init.warnings.join(), /empty path/);
  const v = init;
  const doc = await inspect(v);
  assert.deepEqual(doc.boards[0].edges, { top: 0, right: 0, bottom: 1, left: 0 });
  assert.equal(doc.boards[0].layers[1].path, "M0 0");
  const edited = await run(`Update(trace,{geometry:'M0 0L44 99L0 100Z'})
 box(other,'none',12,0)
 Print(Get(trace,{includePathGeometry:true}).geometry)`);
  assert.deepEqual(edited.output, [["M0 0L44 99L0 100Z"]]);
  assert.doesNotMatch(edited.warnings.join(), /empty path/);
  assert.match(edited.warnings.join(), /Ignored gap/);
  assert.equal((await run("Update(trace,{geometry:'Not SVG'})")).status, "rolled_back");
});

test("a cross-batch array can reference saved helpers without letting functions into the scene", async (t) => {
  const { task, run, inspect } = await fixture(t);
  const first = await run(`board=Insert(page,{width:640,height:320})
 draw=(p,text)=>Insert(p,{type:'text',content:text})
 cards=[{label:'One',art:draw},{label:'Two',art:draw}]
 cards[0].art(board,cards[0].label)`);
  assert.deepEqual(first.globals, ["cards"], JSON.stringify(first));
  const again = await run(
    "for(const item of cards)item.art(board,item.label); Print(Get(board,n=>n.content))"
  );
  assert.deepEqual(again.output, [[["One", "One", "Two"]]], JSON.stringify(again));
  assert.equal((await run("Insert(board,{type:'text',content:cards[0].art})")).status, "rolled_back");
  const receipt = again;
  assert.equal((await inspect(receipt)).boards[0].layers.length, 3);
});

test("a named slot replacement overwrites the previous children, copying a page section preserves nested instances", async (t) => {
  const { run } = await fixture(t);
  const first = await run(`board=Insert(page,{width:840,height:320})
 master=Insert(board,{type:'frame',width:160,height:140,name:'Card',reusable:true,layout:'vertical'})
 label=Insert(master,{type:'text',content:'base',name:'Label'})
 area=Insert(master,{type:'frame',slot:[],name:'Area'})
 panel=Insert(board,{type:'frame',name:'Panel'})
 card=Copy(master,panel,{name:'Local',descendants:{Area:{children:[{type:'text',content:'Old'}]}}})`);
  assert.equal(first.status, "saved", JSON.stringify(first));
  const changed = await run(`Update(card,{descendants:{Area:{children:[{type:'text',content:'Next'}]}}})
 Print(Get(card,n=>n.content,{resolveInstances:true}))`);
  assert.deepEqual(changed.output, [[["base", "Next"]]], JSON.stringify(changed));
  const duplicate = await run(`other=Copy(panel,board,{descendants:{'Local/Label':{content:'New title'}}})
 Print(Get(other,n=>n.content,{resolveInstances:true}),Get(card,n=>n.content,{resolveInstances:true}))`);
  assert.deepEqual(
    duplicate.output,
    [
      [
        ["New title", "Next"],
        ["base", "Next"]
      ]
    ],
    JSON.stringify(duplicate)
  );
  const replace =
    await run(`clone=Copy(card,panel,{descendants:{Area:{children:[{type:'text',content:'Cloned'}]}}})
 Update(card,{descendants:{Label:{type:'text',content:'Replacement'}}})
 Update(card,{descendants:{Label:null}})
 Print(Get(card,n=>n.content,{resolveInstances:true}),Get(clone,n=>n.content,{resolveInstances:true}))`);
  assert.deepEqual(
    replace.output,
    [
      [
        ["base", "Next"],
        ["base", "Cloned"]
      ]
    ],
    JSON.stringify(replace)
  );
});
test("import brings the components suggested for a slot and reuses their local IDs", async (t) => {
  const { task, run } = await fixture(t);
  assert.equal(
    (
      await run(`button=Insert(page,{name:'Action',reusable:true,width:140,height:48,children:[{type:'text',content:'Read'}]})
 master=Insert(page,{name:'Card',reusable:true,width:220,height:112,children:[{type:'frame',name:'Body',width:200,height:70,slot:[button]}]})`)
    ).status,
    "saved"
  );
  const master = await designContext(task);
  const local = await run({
    doc: "new",
    input: `screen=Insert(page,{width:360,height:240})
  card=Import('${master.doc}','Card')
  action=Import('${master.doc}','Action')
  view=Copy(card,screen)
  Insert(view+'/Body',{type:'ref',ref:action})
  Print(Get(view,n=>n.content,{resolveInstances:true}),Get(card).children[0].slot[0]===action)`
  });
  assert.deepEqual(local.output, [[["Read"], true]], JSON.stringify(local));
});

test("switching variants and overriding a slot that only exists in the new variant is one edit", async (t) => {
  const { run } = await fixture(t);
  const first = await run(`screen=Insert(page,{width:900,height:680,layout:'vertical'})
 kit=Insert(screen,{type:'variants',reusable:{size:['sm','lg']}})
 sm=Insert(kit,{type:'frame',name:'Small',reusable:{size:'sm'},children:[{type:'text',name:'Label',content:'Small'}]})
 lg=Insert(kit,{type:'frame',name:'Large',reusable:{size:'lg'},children:[{type:'text',name:'Label',content:'Large'},{type:'frame',name:'Extra',slot:[]}]})
 card=Copy(kit,screen,{descendants:{Label:{content:'Kept'}}})
 Print(Names(card).named.Label,Names(card).named.Extra ?? null)`);
  assert.equal(first.status, "saved", JSON.stringify(first));
  assert.equal(first.output[0][1], null);
  const edit =
    await run(`Update(card,{variant:{size:'lg'},descendants:{Extra:{children:[{type:'text',content:'Added'}]}}})
 Print(Get(card,n=>n.content,{resolveInstances:true}))
 const parts=Names(card).named
 Update(parts.Label,{content:'New label'})
 Print(parts.Label,Get(parts.Extra).children[0].content,Get(parts.Label).content)`);
  assert.deepEqual(edit.output[0], [["Kept", "Added"]], JSON.stringify(edit));
  assert.notEqual(edit.output[1][0], first.output[0][0]);
  assert.deepEqual(edit.output[1].slice(1), ["Added", "New label"]);
});
test("an instance keeps its public paths and links through multiple replacements and reopen", async (t) => {
  const { run, task } = await fixture(t);
  const first = await run(`board=Insert(page,{width:740,height:220})
 master=Insert(board,{type:'frame',name:'Master',reusable:true,width:190,height:140})
 title=Insert(master,{type:'text',name:'Title',content:'Original'})
 opener=Insert(master,{type:'button',name:'Trigger',text:'Show',toggle:title})
 view=Copy(master,board)
 path=view+'/'+title
 original=Get(path)
 original.content='First'
 fresh=Replace(path,original)
 Print(Get(path).content,Get(view+'/Title').content,Get(fresh).content,Get(view+'/Trigger').toggle===Get(path).id)`);
  assert.deepEqual(first.output, [["First", "First", "First", true]], JSON.stringify(first));
  const next = await run(`Update(view+'/Title',{content:'Second'})
 Print(Get(path).content,Get(title).content)
 Replace(path,{type:'frame',name:'Now a frame',width:168,height:94})
 Insert(path,{type:'text',content:'Inside'})
 c=Copy(path,board)
 Print(Get(path).children[0].content,Get(c).children[0].content)
 Update(view,{descendants:{Title:null}})
 Print(Get(path).content)`);
  assert.deepEqual(
    next.output,
    [["Second", "Original"], ["Inside", "Inside"], ["Original"]],
    JSON.stringify(next)
  );
});

test("FindEmptySpace places a neighbor on the same page and skips only obstructions in the requested direction", async (t) => {
  const { run } = await fixture(t);
  const a = await run(`stage=Insert(document,{type:'page',name:'Stage'})
 distant=Insert(page,{width:1800,height:420})
 anchor=Insert(stage,{width:372,height:220,x:25,y:60})
 rail=Insert(stage,{width:220,height:140,x:60,y:500})
 banner=Insert(stage,{width:160,height:140,x:1000,y:60})
 Print(FindEmptySpace(anchor,{width:372,height:240}), FindEmptySpace(anchor,{width:150,height:90,padding:25,direction:'bottom'}))
 guard=Insert(stage,{width:50,height:110,x:424,y:90})
 Print(FindEmptySpace(anchor,{width:140,height:90,padding:25}), FindEmptySpace(anchor,{width:300,height:240,direction:'left'}))`);
  const make = (x, y) => ({ x, y, parentId: a.refs?.stage });
  assert.deepEqual(
    a.output,
    [
      [make(397, 60), make(25, 305)],
      [make(499, 60), make(-275, 60)]
    ],
    JSON.stringify(a)
  );
});

test("copying a linked header can clear its overlay and link back from a different screen", async (t) => {
  const { run } = await fixture(t);
  const start = await run(`home=Insert(page,{width:560,height:320})
 section=Insert(home,{type:'frame',name:'Header',width:334,height:96})
 action=Insert(section,{type:'button',text:'Contact',icon:'mail',name:'Action'})
 overlay=Insert(home,{type:'frame',width:130,height:112,hidden:true})
 Update(action,{toggle:overlay})`);
  assert.equal(start.status, "saved");
  const result = await run(`other=Insert(page,{width:560,height:320})
 const header=Copy(section,other,{descendants:{[action]:{toggle:null,focusBoard:home,icon:null,text:'Home'}}})
 const button=Get(header).children[0]
 Print(button.toggle??null,button.focusBoard,button.icon??null,Get(action).toggle)`);
  assert.deepEqual(
    result.output,
    [[null, start.refs.home, null, start.refs.overlay]],
    JSON.stringify(result)
  );
});
