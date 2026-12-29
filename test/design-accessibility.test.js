import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { executeDesign } from "../dist/src/workspace/design.js";

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "design-contrast-"));
  const task = { workspaceRoot, taskId: "design", runId: "review" };
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  return async (input) => {
    const result = await executeDesign(task, { input });
    assert.ok(result.layoutIssues, JSON.stringify(result));
    return result;
  };
}

test("low contrast uses resolved text and panel colors, visible size and the renderer defaults", async (t) => {
  const run = await fixture(t);
  const result = await run(`
    SetVariables({muted:{type:"color",value:"#888888"}})
    b=Insert(page,{width:400,height:400,fill:"#111",layout:"vertical"})
    card=Insert(b,{width:300,height:240,fill:{type:"color",color:"#fff"},layout:"vertical"})
    group=Insert(card,{width:280,height:220,layout:"vertical"})
    small=Insert(group,{type:"text",content:"Label",fontSize:14,fill:"$muted"})
    large=Insert(group,{type:"text",content:"Large",fontSize:24,fill:"$muted"})
    heavy=Insert(group,{type:"text",content:"Heading",fontSize:19,fontWeight:700,fill:"$muted"})
    title=Insert(group,{type:"text",content:"Title",fontSize:26,color:"#bfbfbf"})
    action=Insert(group,{type:"button",content:"Continue",fill:"#eee"})
    hint=Insert(b,{type:"text",content:"Hint"})
  `);
  const issues = result.layoutIssues.filter((s) => s.includes("对比度"));
  assert.deepEqual(
    issues.map((s) => s.split(" ")[0]),
    ["small", "title", "action", "hint"].map((k) => result.refs[k]),
    JSON.stringify(result)
  );
  assert.match(issues[0], /4\.5:1.*fill.*#000/i);
  assert.match(issues[1], /3:1.*color/);
  assert.match(issues[3], /#fff/i);
  const changed = await run(
    "Update(small,{fill:'#111'}); Update(title,{color:'#333'});Update(action,{color:'#123'});Update(hint,{fill:'#eee'})"
  );
  assert.equal(changed.issueCount, undefined, JSON.stringify(changed));
  assert.deepEqual(changed.layoutIssues, []);
});

test("decorative overlays, hidden controls, partial alpha and complex paints do not invent contrast warnings", async (t) => {
  const run = await fixture(t);
  const result = await run(`
    b=Insert(page,{width:400,height:500,fill:"#fff",layout:"none"})
    const label={type:"text",content:"Faint",fill:"#eee",fontSize:14}
    Insert(b,{...label,opacity:0.5})
    Insert(b,{...label,y:40,hidden:true})
    Insert(b,{...label,y:80,fill:"#eeeeee88"})
    Insert(b,{type:"rectangle",y:120,width:140,height:40,fill:"#000"})
    Insert(b,{...label,y:125})
    Insert(b,{y:170,width:180,height:40,fill:["#fff","#eee"],children:[label]})
    Insert(b,{y:230,width:180,height:40,opacity:0.8,children:[label]})
    Insert(b,{y:310,width:180,height:40,fill:{type:"gradient",gradientType:"linear",colors:[{color:"#fff",position:0},{color:"#000",position:1}]},children:[label]})
  `);
  assert.equal(
    result.layoutIssues.some((s) => s.includes("对比度")),
    false,
    JSON.stringify(result)
  );
});

test("reciprocal tabs flag simultaneous selected panels and indistinguishable states without flagging a shared theme", async (t) => {
  const run = await fixture(t);
  const result = await run(`
    b=Insert(page,{width:400,height:400,layout:'vertical'})
    tabs=Insert(b,{gap:8})
    list=Insert(b,{width:340,height:60,children:[{type:'text',content:'Rows'}]})
    grid=Insert(b,{width:340,height:60,children:[{type:'text',content:'Cards'}]})
    const s={type:'button',fill:'#fff',color:'#111',activeFill:'#000',activeColor:'#fff'}
    rows=Insert(tabs,{...s,content:'Rows',toggle:list,alternate:grid})
    cards=Insert(tabs,{...s,content:'Cards',toggle:grid,alternate:list,activeFill:'#000000ff'})
  `);
  assert.equal(result.layoutIssues.length, 1, JSON.stringify(result));
  assert.match(result.layoutIssues[0], /同时选中.*hidden:true/);
  const fixed = await run("Update(grid,{hidden:true})");
  assert.deepEqual(fixed.layoutIssues, []);
  assert.equal(fixed.issueCount, undefined, JSON.stringify(fixed));
  const merged = await run("Update(rows,{activeFill:'#fff',activeColor:'#111'})");
  assert.match(merged.layoutIssues.join(" "), /选中.*activeFill/);
  const visible = await run("Update(rows,{activeFill:'#000',activeColor:'#444'})");
  assert.match(visible.layoutIssues.join(" "), /对比度.*activeColor/);
});
