import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { PNG } from "pngjs";
import { executeDesign, designContext } from "../dist/src/workspace/design.js";
import { designFiles, readScene } from "../dist/src/workspace/prototype.js";
import { restoreSource } from "../dist/src/workspace/design-document.js";
import { listTaskArtifacts, publishTaskArtifact } from "../dist/src/workspace/artifact-store.js";
import { InputStore } from "../dist/src/workspace/input-store.js";
import { designServices } from "../dist/src/workspace/design-providers.js";
import { createServer } from "node:http";
import { listenOnFixtureHttpPort } from "./fixtures/http-server.mjs";

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "design-file-"));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const task = { workspaceRoot, taskId: "portfolio", runId: "draw" };
  const run = (input, options) => executeDesign(task, typeof input === "string" ? { input } : input, options);
  const doc = async (item) => (await readScene(task, item.artifactPath)).doc;
  const root = join(workspaceRoot, task.taskId);
  return { task, run, doc, root };
}

test("30 batches, multiple stops, a failed write and rebuilding the index keep one independently editable file", async (t) => {
  const { task, run, doc, root } = await fixture(t);
  await run("const ink='#282828';const label=(p,s)=>Insert(p,{type:'text',content:s,fill:ink})");
  assert.deepEqual(await designFiles(task), []);
  const start = await run(
    "Title('First');const home=Insert(page,{width:440,height:350}); const caption=label(home,'Title 1')"
  );
  assert.ok(start.saved, JSON.stringify(start));
  assert.equal(start.artifactPath, `prototypes/${start.doc}.formicand`);
  let last = start;
  for (let i = 1; i <= 30; i++) {
    if (i > 1) {
      const change = await run(
        `Title("Title ${i}"); Update(caption,{content:"Title ${i}"})${i === 12 ? "; details=Insert(page,{width:800,height:500})" : ""}`
      );
      assert.equal(change.artifactId, start.artifactId, JSON.stringify(change));
      assert.notEqual(change.sha256, last.sha256);
      last = change;
    }
    if ([1, 8, 18].includes(i)) {
      task.runId = "resume-" + i;
      const ctx = await designContext(task);
      assert.equal(ctx.doc, start.doc);
      assert.equal(ctx.refs.caption, start.refs.caption);
      assert.equal(ctx.boards.length, i < 12 ? 1 : 2);
      assert.equal((await doc(start)).boards[0].layers[0].text, "Title " + i);
    }
    const entries = await listTaskArtifacts(task);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].displayName, i === 1 ? "First" : "Title " + i);
    assert.equal(entries[0].boardCount, i < 12 ? 1 : 2);
    assert.equal(entries[0].sha256, last.sha256);
  }
  const path = join(root, "artifacts", start.artifactPath);
  const before = await readFile(path);
  assert.deepEqual(await readdir(join(root, "artifacts", "prototypes")), [start.doc + ".formicand"]);
  assert.equal((await run("Update(caption,{content:'Poison'});Delete('invalid')")).status, "rolled_back");
  await assert.rejects(
    publishTaskArtifact({
      ...task,
      producerAgentId: "main",
      relativePath: start.artifactPath,
      content: "oops",
      expectedSha256: start.sha256
    }),
    /changed/
  );
  assert.deepEqual(await readFile(path), before);
  assert.doesNotMatch(
    await readFile(join(root, ".runtime", "design-session.json"), "utf8"),
    /"nodes":|"boards":|"version":|"revision":/
  );
  await rm(join(root, ".runtime"), { recursive: true });
  const [rebuilt] = await designFiles(task);
  assert.equal(rebuilt.artifactId, start.artifactId);
  assert.equal(rebuilt.count, 2);
  assert.equal(rebuilt.title, "Title 30");
  assert.equal((await run("Update(caption,{content:'Reopened'})")).artifactId, start.artifactId);
  assert.equal((await doc(start)).boards[0].layers[0].text, "Reopened");
});

// Kill a disposable writer at the actual atomic replacement boundary. This
// also exercises dead-owner lock recovery and the write acknowledgement.
for (const moment of ["before", "after"]) {
  test(
    "process stops " + moment + " atomic replace, replay inserts only once",
    { timeout: 30000 },
    async (t) => {
      const { task, run, doc } = await fixture(t);
      const first = await run("const home=Insert(page,{width:760,height:320})");
      const input = "Title('New');const hero=Insert(home,{type:'text',content:'Once'})";
      const callId = "stable";
      const moduleUrl = new URL("../dist/src/workspace/design.js", import.meta.url);
      const code = `import fs from "node:fs/promises";
      import {syncBuiltinESMExports} from "node:module";
      const rename=fs.rename;
      fs.rename=async (src,dst)=>{
        if(!dst.endsWith(${JSON.stringify(first.doc + ".formicand")}))return rename(src,dst);
        if("${moment}"==="after")await rename(src,dst);
        process.exit(72);
      };
      syncBuiltinESMExports();
      const {executeDesign}=await import(${JSON.stringify(moduleUrl.href)});
      await executeDesign(${JSON.stringify(task)},${JSON.stringify({ input })},${JSON.stringify({ callId })});`;
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
        encoding: "utf8",
        timeout: 18000
      });
      assert.equal(child.status, 72, child.stderr);
      const current = await doc(first);
      assert.equal(current.boards[0].layers.length, moment === "before" ? 0 : 1);
      const retry = await run(input, { callId });
      assert.equal(retry.status, moment === "before" ? "saved" : "replayed", JSON.stringify(retry));
      assert.equal(retry.saved, true);
      assert.deepEqual(
        await readdir(join(task.workspaceRoot, task.taskId, ".runtime", "artifact-staging")),
        []
      );
      assert.equal((await run(input, { callId })).status, "replayed");
      const read = "Print(home)";
      await run(read, { callId: "read" });
      assert.equal((await run(read, { callId: "read" })).saved, undefined);
      assert.equal((await doc(first)).boards[0].layers.length, 1);
      assert.equal((await designFiles(task))[0].title, "New");
      assert.equal((await run("Update(hero,{fontSize:31})")).saved, true);
    }
  );
}

test("a removed title is reported, the last change alone is undoable, and a deleted target never falls through", async (t) => {
  const { task, run, root, doc } = await fixture(t);
  const init = await run(
    "const a=Insert(page,{width:500,height:300}); const title=Insert(a,{type:'text',content:'Portfolio'})"
  );
  const gone = await run("Delete(title)");
  assert.equal(gone.removed.items[0].content, "Portfolio");
  assert.equal(gone.removed.preview, init.refs.a);
  assert.ok((await designContext(task)).canUndo);
  assert.equal((await run(gone.undo.arguments)).saved, true);
  assert.equal((await doc(init)).boards[0].layers[0].text, "Portfolio");
  assert.equal((await run({ undo: true })).errors[0].code, "undo_unavailable");
  const sibling = await run({ duplicate: true });
  await unlink(join(root, "artifacts", sibling.artifactPath));
  const missing = await designContext(task);
  assert.equal(missing.error, "missing_document");
  assert.deepEqual(
    missing.documents.map((d) => d.doc),
    [init.doc]
  );
  assert.equal((await run("Delete(title)")).status, "rolled_back");
  assert.equal((await doc(init)).boards[0].layers[0].text, "Portfolio");
});

test("aliases, flow coordinates, text sizing and readback agree, with compact, verified repairs", async (t) => {
  const { run, doc } = await fixture(t);
  const start =
    await run(`const home=Insert(page,{layout:'none',width:720,height:640,clipsContent:true,cursor:'crosshair'});
   const row=Insert(home,{type:'frame',width:650,height:150,layout:'horizontal',alignItems:'flex-end',x:28,y:14});
   const label=Insert(row,{type:'text',content:'A long line of text',fontSize:18,x:5,y:7,rotate:2,textGrowth:'fixed-width',width:72,height:5});
   const empty=Insert(home,{type:'frame',x:42,y:255,width:100,height:90});
   Print(Get(row).layout,Get(Get(row).children[0]).parentId,Get(home).children[0].truncated,Get(empty).children,Bounds(row).x,Bounds(label).height)`);
  assert.equal(start.saved, true, JSON.stringify(start));
  assert.ok(start.warnings.some((w) => w.includes("cursor")));
  assert.equal(start.warnings.filter((w) => w.includes("flow")).length, 1);
  assert.deepEqual(start.output[0].slice(0, -1), ["horizontal", start.refs.row, true, [], 28]);
  assert.ok(start.output[0].at(-1) > 18);
  const read = await run("Print(Get(label,{fields:['content']}))");
  assert.deepEqual(read.warnings, []);
  assert.equal(read.output[0][0].bounds, undefined);
  assert.equal(read.output[0][0].content, "A long line of text");
  const fixed = await run(
    `Update(label,{x:null,y:null,textGrowth:'fixed-width-height',height:25});Print(Bounds(label).height)`
  );
  assert.deepEqual(fixed.output, [[25]]);
  assert.ok(!("x" in restoreSource(await doc(start)).nodes[2].props));
  const automatic = await run("Update(label,{textGrowth:'auto'});Print(Bounds(label).width)");
  assert.ok(automatic.output[0][0] > 72);
  const bad = await run("Update(n3,{fontSize:19});Update(n4,{width:111})");
  assert.equal(bad.next.tool, "design_execute", JSON.stringify(bad));
  assert.equal(bad.next.arguments.edits.length, 2);
  const repaired = await run(bad.next.arguments);
  assert.equal(repaired.updated, 2, JSON.stringify(repaired));
  const partial = await run("Replace(home,Get(home))");
  assert.equal(partial.status, "rolled_back");
  assert.match(partial.errors[0].message, /truncated/);
});

test("layout aliases stay distinct from text alignment and position different font sizes on one baseline", async (t) => {
  const { run, doc } = await fixture(t);
  const result =
    await run(`const home=Insert(page,{width:600,height:140,align:'baseline',justify:'space-between'});
  const small=Insert(home,{type:'text',content:'days',fontSize:12,align:'right'});
  const large=Insert(home,{type:'text',content:'24',fontSize:40});
  Print(Bounds(small).y,Bounds(large).y,Get(small).textAlign,Get(home).alignItems)`);
  assert.equal(result.status, "saved", JSON.stringify(result));
  const [smallY, largeY, align, cross] = result.output[0];
  assert.equal(align, "right");
  assert.equal(cross, "baseline");
  assert.ok(smallY > largeY + 20 && smallY < largeY + 32, JSON.stringify(result.output));
  const first = await doc(result);
  assert.equal(first.boards[0].layout.justify, "space-between");
  const changed = await run(`Update(home,{align:'center',justify:'end'}); Update(small,{align:'left'});
  Print(Get(home).alignItems,Get(home).justifyContent,Get(small).textAlign)`);
  assert.deepEqual(changed.output, [["center", "end", "left"]]);
});

test("irrelevant shape typography and an empty update cannot discard content or report a false edit", async (t) => {
  const { run, doc } = await fixture(t);
  const initial = await run(
    "const screen=Insert(page,{width:600}); const dot=Insert(screen,{type:'ellipse',width:20,height:20})"
  );
  const result = await run(
    "Update(dot,{fontSize:14}); Update(Children(screen).find(c=>c.name==='none'),{}); Insert(screen,{type:'text',content:'Still here'})"
  );
  assert.equal(result.saved, true, JSON.stringify(result));
  assert.equal(result.updated, 0);
  assert.match(result.warnings.join(" "), /fontSize/);
  assert.equal((await doc(initial)).boards[0].layers[1].text, "Still here");
  const noop = await run("Update(dot,{fontSize:24})");
  assert.equal(noop.status, "read");
  assert.equal(noop.updated, 0);
  assert.equal((await run("Update(undefined,{fontSize:18})")).status, "rolled_back");
});

test("patch errors identify the exact unmatched entry and keep the full batch available", async (t) => {
  const { run, task } = await fixture(t);
  const bad = await run(
    "home=Insert(page,{width:440})\nInsert(home,{type:'text',content:'Test',fontSize:badSize})"
  );
  const edits = [
    { find: "440", replace: "450" },
    { find: "fontSize:missing", replace: "fontSize:20" }
  ];
  const retry = await run({ editId: bad.editId, edits });
  assert.equal(retry.errors[0].path, "edits[1].find");
  assert.equal(retry.next.arguments.line, 2);
  assert.match((await designContext(task, retry.next.arguments)).text, /fontSize:badSize/);
  edits[1].find = "fontSize:badSize";
  assert.equal((await run({ editId: bad.editId, edits })).created, 2);
});

function png() {
  const img = new PNG({ width: 20, height: 12 });
  img.data.fill(120);
  return PNG.sync.write(img);
}
const panel =
  "const home=Insert(page,{layout:'vertical',width:600,height:540});const tile=Insert(home,{type:'rectangle',width:180,height:130})";

test("a nested frame accepts an Assets path as its only paint and stays editable offline", async (t) => {
  const { run, root, doc } = await fixture(t);
  const folder = join(root, "artifacts", "generated");
  await mkdir(folder, { recursive: true });
  const file = join(folder, "本地 头图.png");
  await writeFile(file, png());
  const offline = { services: { online: false } };
  const saved = await run(
    `const board=Insert(page,{width:600,height:400})
     const url=Assets().find(path=>path.startsWith('./'))
     const cover=Insert(board,{width:420,height:300,fill:{type:'image',url,mode:'cover'}})
     Print(url,Get(cover).type)`,
    offline
  );
  assert.equal(saved.status, "saved", JSON.stringify(saved));
  assert.deepEqual(saved.output, [["./generated/本地 头图.png", "frame"]]);
  assert.equal(saved.mediaPending, 0);
  const original = await doc(saved);
  assert.equal(Object.keys(original.media).length, 1);
  assert.equal(Object.values(restoreSource(original).images)[0].kind, "artifact");
  await unlink(file);
  const edited = await run(
    `const card=Insert(cover,{width:200,height:100,fill:{type:'color',color:'#FAFAFA'}})
     const label=Insert(card,{type:'text',content:'Caption'})
     Print(Get(card).type,Get(label).type)`,
    offline
  );
  assert.equal(edited.status, "saved", JSON.stringify(edited));
  assert.deepEqual(edited.output, [["frame", "text"]]);
  assert.deepEqual((await doc(edited)).media, original.media);
});

test("Import before the first board, attachment, stock and a long URL are embedded once and reopen offline", async (t) => {
  const { run, task, root, doc } = await fixture(t);
  const image = png();
  let downloads = 0;
  const url = "https://images.example.org/picture.png?token=" + "a".repeat(220);
  const services = {
    download: async (source) => {
      assert.equal(source, url);
      downloads++;
      return image;
    },
    libraries: {
      wikimedia: async () => [{ url, href: "https://example.org/photo", credit: "Test photographer" }]
    }
  };
  const loaded = await run(
    `const pic=Import(${JSON.stringify(url)});Print(pic===Import({url:${JSON.stringify(url)}}))`,
    { services }
  );
  assert.equal(loaded.images[0].status, "ready", JSON.stringify(loaded));
  assert.equal(downloads, 1);
  assert.deepEqual(loaded.output, [[true]]);
  assert.deepEqual(await designFiles(task), []);
  const store = new InputStore(join(task.workspaceRoot, "uploads"));
  const file = await store.receive("scene.png", Readable.from([image]));
  await store.attach(task.workspaceRoot, task.taskId, [file.uploadId]);
  const base = await run(panel + `;Update(tile,{fill:{type:'image',url:pic}});Print(Assets())`, { services });
  assert.ok(base.output[0][0].includes("attachment:" + file.uploadId));
  const next = await run(
    `const photo=Copy(tile,home);Generate('stock',photo,'ocean');
   const another=Copy(tile,home);Update(another,{fill:{type:'image',url:"attachment:${file.uploadId}"}})`,
    { services }
  );
  assert.equal(next.mediaPending, 0, JSON.stringify(next));
  assert.equal(downloads, 2);
  assert.equal(Object.keys((await doc(base)).media).length, 1);
  assert.equal((await doc(base)).boards[0].layers.length, 3);
  const credited = Object.values(restoreSource(await doc(base)).images);
  assert.equal(credited.length, 1);
  assert.equal(credited[0].credit, "Test photographer");
  assert.ok(!JSON.stringify(restoreSource(await doc(base))).includes("token="));
  await rm(join(root, "inputs"), { recursive: true });
  const offline = await run("Update(tile,{width:181})", { services: { online: false } });
  assert.equal(offline.mediaPending, 0);
  assert.equal(offline.images, undefined);
  assert.equal(Object.keys((await doc(base)).media).length, 1);
});

test("a failed photo replacement keeps the embedded pixels, source and credit without erasing other edits", async (t) => {
  const { run, doc } = await fixture(t);
  const original = await run(panel + ";const second = Copy(tile,home); Generate('stock',second,'bay')", {
    services: {
      libraries: {
        wikimedia: async () => [
          { url: "https://example.test/bay.png", credit: "Photographer", href: "https://example.test/bay" }
        ]
      },
      download: async () => png()
    }
  });
  const first = await doc(original);
  const next = await run(
    "Generate('stock',tile,'missing'); Generate('stock',second,'missing');Update(tile,{height:137})",
    { services: { libraries: { wikimedia: async () => [] } } }
  );
  assert.equal(next.saved, true, JSON.stringify(next));
  assert.equal(next.mediaPending, 0);
  assert.equal(next.images[0].status, "failed");
  assert.deepEqual(next.images[0].nodes, [original.refs.tile, original.refs.second]);
  assert.equal(next.failedReplacements[0].node, original.refs.second);
  assert.match(next.failedReplacements[0].error, /No match/);
  const current = await doc(original);
  assert.deepEqual(current.media, first.media);
  assert.equal(current.boards[0].layers[0].height, 137);
  assert.deepEqual(
    current.boards[0].layers[1].designInfo.credits,
    first.boards[0].layers[1].designInfo.credits
  );
  const id = next.failedReplacements[0].asset;
  assert.deepEqual(restoreSource(current).images[id], restoreSource(first).images[id]);
});

test("asset failures keep the file visible, do not send private URLs, and a delayed result cannot overwrite a replacement", async (t) => {
  const { run, doc } = await fixture(t);
  const init = await run(panel);
  let requested = 0;
  const blocked = await run("Update(tile,{fill:{type:'image',url:'https://127.0.0.1/private'}})", {
    services: {
      download: async () => {
        requested++;
        return png();
      }
    }
  });
  assert.equal(requested, 0);
  assert.ok(blocked.saved);
  assert.equal(blocked.mediaPending, 0);
  assert.deepEqual(blocked.images[0].nodes, [init.refs.tile]);
  const ai = await run("Generate('ai',tile,'mountain')");
  assert.match(ai.images[0].error, /not configured/);
  const ready = Promise.withResolvers(),
    release = Promise.withResolvers();
  const slow = run("Generate('stock',tile,'tree')", {
    services: {
      libraries: { wikimedia: async () => [{ url: "https://example.org/stock.png" }] },
      download: async () => {
        ready.resolve();
        return release.promise;
      }
    }
  });
  await Promise.race([ready.promise, slow.then((v) => assert.fail(JSON.stringify(v)))]);
  assert.equal(Object.values(restoreSource(await doc(init)).images)[0].status, "pending");
  try {
    assert.equal((await run("Update(tile,{fill:'#AABBCC'})")).saved, true);
  } finally {
    release.resolve(png());
  }
  assert.equal((await slow).status, "superseded");
  const latest = await doc(init);
  assert.equal(latest.boards[0].layers[0].fill, "#AABBCC");
  assert.equal(latest.media, undefined);
});

test("AI image rate limits restore authored fills and leave no work queued after the file reopens", async (t) => {
  const { run, doc, task } = await fixture(t);
  let calls = 0;
  const server = createServer((req, res) => {
    req.resume();
    calls++;
    res.writeHead(429, { "content-type": "application/json", "x-request-id": "req_429-project" });
    res.end(
      JSON.stringify({
        error:
          calls === 1
            ? {
                code: "project_spend_limit_exceeded",
                type: "insufficient_quota",
                message:
                  "Project spend limit exceeded. Bearer fixture-secret org-private https://example.test/?token=private",
                param: "private response body"
              }
            : "private response body"
      })
    );
  });
  await listenOnFixtureHttpPort(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const services = designServices(undefined, {
    image: {
      baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
      model: "fixture-image",
      apiKey: "fixture-secret"
    }
  });
  const first = await run(panel + ";Update(tile,{fill:'#121417'}); Generate('ai',tile,'night sky')", {
    services
  });
  const saved = await doc(first);
  const tile = first.refs.tile;
  assert.equal(first.images?.[0].status, "failed", JSON.stringify(first));
  assert.match(first.images[0].error, /HTTP 429.*project_spend_limit_exceeded/);
  assert.match(first.images[0].diagnostic.message, /project spend limit/i);
  assert.deepEqual(first.images[0].diagnostic, {
    status: 429,
    code: "project_spend_limit_exceeded",
    type: "insufficient_quota",
    message: first.images[0].diagnostic.message,
    requestId: "req_429-project"
  });
  assert.deepEqual(first.images[0].nodes, [tile]);
  assert.deepEqual(
    [
      first.mediaPending,
      saved.boards[0].layers[0].fill,
      saved.boards[0].layers[0].paints,
      restoreSource(saved).nodes.find((n) => n.id === tile).props.fill
    ],
    [0, "#121417", undefined, "#121417"]
  );
  assert.doesNotMatch(
    JSON.stringify([first, restoreSource(saved)]),
    /fixture-secret|private response body|org-private|token=private/
  );
  assert.doesNotMatch(JSON.stringify(saved), /req_429-project/);
  const again = await run("Generate('ai',tile,'still night'); Update(tile,{height:141})", { services });
  assert.equal(again.images?.[0].status, "failed", JSON.stringify(again));
  assert.equal(again.mediaPending, 0);
  assert.doesNotMatch(JSON.stringify(again), /rate limit or quota|private response body/);
  assert.equal(again.images[0].diagnostic.code, undefined);
  assert.equal((await doc(again)).boards[0].layers[0].fill, "#121417");
  task.runId = "after-reopen";
  const changed = await run({ doc: first.doc, input: "Update('" + tile + "',{width:197})" }, { services });
  assert.equal(changed.status, "saved", JSON.stringify(changed));
  assert.equal(changed.mediaPending, 0);
  assert.equal(changed.images, undefined);
  const reopened = (await doc(changed)).boards[0].layers[0];
  assert.deepEqual([reopened.fill, reopened.width, reopened.height], ["#121417", 197, 141]);
  assert.equal(calls, 2);
});

test("Images errors distinguish rate, credit and spending limits without exposing upstream data", async (t) => {
  const { run, doc, task } = await fixture(t);
  let reply;
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(429, { "content-type": "application/json", ...reply.headers });
    res.write(reply.body);
    res.end();
  });
  const port = await listenOnFixtureHttpPort(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const services = designServices(undefined, {
    image: { baseUrl: "http://127.0.0.1:" + port + "/v1", model: "fixture-image", apiKey: "fixture-secret" }
  });
  await run(panel);
  const reject = async (error, headers = {}) => {
    reply = { body: typeof error === "string" ? error : JSON.stringify({ error }), headers };
    const r = await run("Generate('ai',tile,'test scene')", { services });
    assert.equal(r.mediaPending, 0, JSON.stringify(r));
    const [item] = r.images;
    assert.equal(item.status, "failed");
    assert.match(item.error, /HTTP 429/);
    assert.doesNotMatch(
      JSON.stringify(r),
      /private-text|fixture-secret|rate limit or quota|injected|org-private|sk-test/
    );
    return item.diagnostic;
  };
  const limited = await reject(
    {
      code: "rate_limit_exceeded",
      type: "images",
      message: "Rate limit reached for org-private on images per min (IPM). private-text"
    },
    { "x-request-id": "req_test429", "retry-after": "12", "x-private": "private-text" }
  );
  assert.equal(limited.type, "images");
  assert.equal(limited.code, "rate_limit_exceeded");
  assert.equal(limited.requestId, "req_test429");
  assert.equal(limited.retryAfterSeconds, 12);
  assert.match(limited.message, /rate limit/i);
  const saved = await doc(await run("Update(tile,{height:120})"));
  assert.doesNotMatch(JSON.stringify([saved, restoreSource(saved)]), /private-text|org-private|req_test429/);
  assert.match((await designContext(task)).images[0].error, /rate_limit_exceeded/);
  const broad = await reject({ type: "insufficient_quota", message: "Rate limit reached for this account." });
  assert.match(broad.message, /quota/i);
  const unclear = await reject({ message: "Rate limit reached? No." });
  assert.doesNotMatch(unclear.message, /rate limit/i);
  const withoutCode = await reject({
    message: "Rate limit reached for image generation on images per min (IPM)."
  });
  assert.match(withoutCode.message, /rate limit/i);
  for (const id of ["req_fixture-secret", "req_sk-test", "req_org-private", "req_proj_example"]) {
    const d = await reject({ type: "rate_limit_error" }, { "x-request-id": id });
    assert.equal(d.requestId, undefined);
    assert.equal(d.type, "rate_limit_error");
  }
  for (const [code, pattern] of [
    ["credit_balance_exhausted", /credit balance/i],
    ["organization_usage_limit_exceeded", /organization usage limit/i],
    ["organization_spend_limit_exceeded", /organization spend limit/i],
    ["api_key_spend_limit_exceeded", /api key spend limit/i],
    ["insufficient_quota", /quota/i]
  ]) {
    const d = await reject({ code, type: "insufficient_quota", message: "private-text" });
    assert.equal(d.code, code);
    assert.match(d.message, pattern);
  }
  for (const invalid of [
    "<html>private-text</html>",
    '{"error":',
    { code: "sk-test", type: "Bearer fixture-secret", message: "injected" },
    JSON.stringify({ error: { code: "rate_limit_exceeded", message: "private-text".repeat(7000) } })
  ]) {
    const d = await reject(invalid, { "x-request-id": "sk-test", "retry-after": "NaN" });
    assert.equal(d.status, 429);
    assert.equal(d.code, undefined);
    assert.equal(d.type, undefined);
    assert.equal(d.requestId, undefined);
    assert.equal(d.retryAfterSeconds, undefined);
    assert.doesNotMatch(d.message, /rate limit|exhausted|quota/i);
  }
});

test("a stalled Images error body keeps the HTTP status and headers, but user cancellation wins", async (t) => {
  const started = Promise.withResolvers();
  let calls = 0;
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(429, {
      "content-type": "application/json",
      "x-request-id": "req_stalled",
      "retry-after": "15"
    });
    res.write('{"error":');
    if (++calls === 2) started.resolve();
  });
  const port = await listenOnFixtureHttpPort(server);
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const { generate } = designServices(undefined, {
    image: { baseUrl: "http://127.0.0.1:" + port + "/v1", model: "fixture-image", apiKey: "private" }
  });
  await assert.rejects(generate("slow", AbortSignal.timeout(4000)), (error) => {
    assert.equal(error.diagnostic?.status, 429);
    assert.equal(error.diagnostic.requestId, "req_stalled");
    assert.equal(error.diagnostic.retryAfterSeconds, 15);
    return true;
  });
  const controller = new AbortController();
  const cancelled = generate("cancel", controller.signal);
  await started.promise;
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal(calls, 2);
});

test("one failed image receipt includes both restored fills and an empty target", async (t) => {
  const { run, doc } = await fixture(t);
  const result = await run(
    panel +
      `
    dark=Copy(tile,home,{fill:"black"})
    light=Copy(tile,home,{fill:"white"})
    clear=Copy(tile,home,{fill:"transparent"})
    plain=Copy(tile,home,{fill:"#121417"})
    for (const target of [tile,dark,light,clear,plain]) Generate("ai",target,"same")
  `,
    {
      services: {
        generate: async () => {
          throw new Error("Image service HTTP 429");
        }
      }
    }
  );
  assert.equal(result.status, "saved", JSON.stringify(result));
  assert.equal(result.mediaPending, 0);
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].status, "failed");
  const nodes = restoreSource(await doc(result)).nodes;
  const byName = (name) => nodes.find((n) => n.id === result.refs[name]).props.fill;
  assert.deepEqual(["dark", "light", "clear", "plain"].map(byName), [
    "black",
    "white",
    "transparent",
    "#121417"
  ]);
  assert.deepEqual(
    new Set(result.images[0].nodes),
    new Set(["tile", "dark", "light", "clear", "plain"].map((name) => result.refs[name]))
  );
});

test("a delayed shared AI failure restores each target's paint and respects a newer fill", async (t) => {
  const { run, task, doc } = await fixture(t);
  const first = await run(
    panel +
      `;
    Update(tile,{fill:'#242424'});
    dark=Copy(tile,home);
    photo=Copy(tile,home,{fill:{type:'image',url:"https://example.test/first.png",mode:'contain'}});
    edited=Copy(tile,home)`,
    { services: { download: async () => png() } }
  );
  assert.equal(first.status, "saved", JSON.stringify(first));
  const original = await doc(first);
  const asset = first.images[0].key;
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let calls = 0;
  const slow = run(
    `
    SetVariables({shadow:{type:'color',value:'#050709'}});
    Update(dark,{fill:'$shadow'});
    for(const target of [tile,dark,photo,edited]) Generate('ai',target,'late')`,
    {
      services: {
        generate: async () => {
          calls++;
          started.resolve();
          await release.promise;
          throw new Error("Image service HTTP 429");
        }
      }
    }
  );
  await Promise.race([started.promise, slow.then((result) => assert.fail(JSON.stringify(result)))]);
  try {
    const update = await run("Update(edited,{fill:'#CD5333'});Update(photo,{height:142})");
    assert.equal(update.mediaPending, 1);
  } finally {
    release.resolve();
  }
  const result = await slow;
  assert.equal(calls, 1);
  assert.equal(result.mediaPending, 0, JSON.stringify(result));
  assert.equal(result.images?.[0].status, "failed");
  assert.deepEqual(
    new Set(result.images[0].nodes),
    new Set([first.refs.tile, first.refs.dark, first.refs.photo])
  );
  assert.equal(result.failedReplacements[0].asset, asset);
  task.runId = "reopened";
  const reopened = await run({ doc: first.doc, input: "Update('" + first.refs.tile + "',{width:211})" });
  assert.equal(reopened.mediaPending, 0, JSON.stringify(reopened));
  const current = await doc(reopened);
  const [tile, dark, photo, edited] = current.boards[0].layers;
  assert.deepEqual([tile.fill, dark.fill, edited.fill], ["#242424", "#050709", "#CD5333"]);
  assert.equal(restoreSource(current).nodes.find((n) => n.id === first.refs.dark).props.fill, "$shadow");
  assert.equal(photo.height, 142);
  assert.deepEqual(photo.paints, original.boards[0].layers[2].paints);
  assert.deepEqual(current.media, original.media);
  assert.deepEqual(restoreSource(current).images, restoreSource(original).images);
});

test("host-configured Images API runs once after validation and returns no credentials to the document", async (t) => {
  const { run, doc } = await fixture(t);
  let calls = 0,
    received;
  const server = createServer(async (req, res) => {
    calls++;
    let text = "";
    for await (const part of req) text += part;
    received = { auth: req.headers.authorization, body: JSON.parse(text) };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ b64_json: png().toString("base64") }] }));
  });
  await listenOnFixtureHttpPort(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const services = designServices(undefined, {
    image: {
      baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
      model: "fixture-image",
      apiKey: "fixture-secret"
    }
  });
  const first = await run(panel);
  const invalid = await run("Generate('ai',tile,'test scene');Update(n2,{width:199})", { services });
  assert.equal(invalid.status, "rolled_back");
  assert.equal(calls, 0);
  const saved = await run(invalid.next.arguments, { services });
  assert.equal(saved.mediaPending, 0, JSON.stringify(saved));
  assert.equal(calls, 1);
  assert.deepEqual(received, {
    auth: "Bearer fixture-secret",
    body: { model: "fixture-image", prompt: "test scene", n: 1 }
  });
  assert.doesNotMatch(JSON.stringify(restoreSource(await doc(first))), /fixture-secret/);
});

test("Pexels uses the selected shape and a private key, credits the photographer, then falls back on quota", async (t) => {
  const { run, doc } = await fixture(t);
  const mock = new MockAgent();
  const before = getGlobalDispatcher();
  mock.disableNetConnect();
  setGlobalDispatcher(mock);
  t.after(async () => {
    setGlobalDispatcher(before);
    await mock.close();
  });
  const pool = mock.get("https://api.pexels.com");
  const match = {
    path: "/v1/search?query=coast&per_page=10&orientation=landscape",
    headers: { authorization: "fixture-pexels" }
  };
  pool.intercept(match).reply(200, {
    photos: [
      {
        url: "https://www.pexels.com/photo/1",
        photographer: "A. Lee",
        src: { large2x: "https://images.pexels.com/photos/1.jpg" }
      }
    ]
  });
  pool
    .intercept({ ...match, path: "/v1/search?query=lighthouse&per_page=10&orientation=landscape" })
    .reply(429, "private message");
  const services = designServices({ services: [] }, { pexelsApiKey: "fixture-pexels" });
  let backup = 0;
  services.libraries.wikimedia = async () => {
    backup++;
    return [{ url: "https://example.test/second.jpg", credit: "Commons credit" }];
  };
  const downloads = [];
  services.download = async (url) => {
    downloads.push(url);
    return png();
  };
  const first = await run(panel + ";Generate('stock',tile,'coast')", { services });
  assert.equal(first.images?.[0]?.provider, "Pexels", JSON.stringify(first));
  assert.equal(backup, 0);
  assert.equal(first.images[0].credit, "A. Lee · Pexels");
  const content = await doc(first);
  assert.equal(content.boards[0].layers[0].designInfo.credits[0].href, "https://www.pexels.com/photo/1");
  const second = await run("Generate('stock',tile,'lighthouse');Print(Assets('info').services)", {
    services
  });
  assert.equal(backup, 1);
  assert.equal(downloads[1], "https://example.test/second.jpg");
  assert.doesNotMatch(
    JSON.stringify([first, second, restoreSource(content)]),
    /fixture-pexels|private message/
  );
  const info = Object.values(restoreSource(await doc(second)).images)[0];
  assert.equal(info.provider, "Wikimedia Commons");
  assert.match(info.fallback, /Pexels.*429/);
  mock.assertNoPendingInterceptors();
});

function mockStock(t) {
  const mock = new MockAgent();
  const previous = getGlobalDispatcher();
  mock.disableNetConnect();
  setGlobalDispatcher(mock);
  t.after(async () => {
    setGlobalDispatcher(previous);
    await mock.close();
  });
  return mock;
}

const unsplashImage = "https://images.unsplash.com/photo-14567-abcd?ixid=test123&fit=crop&w=1080";
function unsplashPhoto() {
  return {
    id: "ph_1",
    user: { username: "studio", name: "C. Chan" },
    urls: { regular: unsplashImage },
    links: { download_location: "https://api.unsplash.com/photos/ph_1/download?ixid=test123" }
  };
}

test("Unsplash tracks one saved selection, rejects foreign tracking links, and retains the original CDN link and author", async (t) => {
  const { run, doc } = await fixture(t);
  const mock = mockStock(t);
  const api = mock.get("https://api.unsplash.com");
  const headers = { authorization: "Client-ID fixture-unsplash", "accept-version": "v1" };
  const photo = unsplashPhoto();
  api
    .intercept({
      path: "/search/photos?query=harbour&per_page=10&content_filter=high&orientation=landscape",
      headers
    })
    .reply(200, {
      results: [
        { ...photo, links: { download_location: "https://api.unsplash.com.evil.test/photos/ph_1/download" } },
        { ...photo, urls: { regular: "https://images.unsplash.com.evil.test/photo-1" } },
        photo
      ]
    });
  api
    .intercept({ path: "/photos/ph_1/download?ixid=test123", headers })
    .reply(200, { url: "https://unused.test/" });
  const services = designServices(
    { services: [] },
    { unsplashAccessKey: "fixture-unsplash", pexelsApiKey: "fixture-pexels" }
  );
  const downloads = [];
  services.download = async (url) => {
    downloads.push(url);
    return png();
  };
  const result = await run(
    panel +
      `;const twin=Copy(tile,home);Print(Assets('info').services)
  Generate('stock',tile,'harbour',{provider:'unsplash'})
  Generate('stock',twin,'harbour',{provider:'Unsplash'})`,
    { services }
  );
  assert.equal(result.mediaPending, 0, JSON.stringify(result));
  assert.deepEqual(result.output[0][0].stock, ["pexels", "unsplash", "wikimedia"]);
  assert.equal(result.images[0].provider, "Unsplash");
  assert.equal(result.images[0].requiresConnection, true);
  assert.deepEqual(downloads, [unsplashImage]);
  const saved = await doc(result);
  assert.deepEqual(Object.values(saved.media), [unsplashImage]);
  const credit = saved.boards[0].layers[0].designInfo.credits[0];
  assert.equal(credit.href, "https://unsplash.com/@studio?utm_source=formicand&utm_medium=referral");
  assert.equal(credit.text, "C. Chan · Unsplash");
  assert.doesNotMatch(JSON.stringify([saved, result]), /fixture-unsplash|fixture-pexels|download_location/);
  mock.assertNoPendingInterceptors();
});

test("Pixabay embeds pixels, caches identical searches per host for 24h, and refreshes expired entries", async (t) => {
  const { task, run, doc } = await fixture(t);
  const mock = mockStock(t);
  const api = mock.get("https://pixabay.com");
  const cache = join(task.workspaceRoot, "host", "pixabay.json");
  const settings = { pixabayApiKey: "fixture-pixabay", pixabayCache: cache, disabledStock: ["wikimedia"] };
  const match = {
    path: "/api/?q=white+flower&per_page=10&safesearch=true&orientation=horizontal&key=fixture-pixabay"
  };
  const url = "https://pixabay.com/get/gabc_1280.jpg";
  const photo = { user: "Zoe", pageURL: "https://pixabay.com/photos/flower-102/", largeImageURL: url };
  api
    .intercept(match)
    .reply(200, { hits: [{ ...photo, largeImageURL: "https://pixabay.com.example.org/image.png" }, photo] });
  const downloads = [];
  const options = () => {
    const services = designServices({ services: [] }, settings);
    services.download = async (url) => {
      downloads.push(url);
      return png();
    };
    return { services };
  };
  const op = ";Generate('stock',tile,'white flower',{provider:'pixabay'})";
  const first = await run(panel + op, options());
  assert.equal(first.images?.[0]?.provider, "Pixabay", JSON.stringify(first));
  const saved = await doc(first);
  assert.match(Object.values(saved.media)[0], /^data:image\//);
  assert.equal(saved.boards[0].layers[0].designInfo.credits[0].text, "Zoe · Pixabay");
  const raw = await readFile(cache, "utf8");
  assert.doesNotMatch(JSON.stringify([saved, first, raw]), /fixture-pixabay/);
  assert.doesNotMatch(raw, /white|flower\+|example\.org/);
  assert.doesNotMatch(JSON.stringify(saved), /pixabay.com\/get\//);
  const second = await run(op, options());
  assert.equal(second.failedReplacements, undefined, JSON.stringify(second));
  assert.deepEqual(downloads, [url, url]);
  const entries = JSON.parse(raw);
  entries[0].time -= 24 * 3600000;
  await writeFile(cache, JSON.stringify(entries));
  api
    .intercept(match)
    .reply(200, { hits: [{ ...photo, largeImageURL: "https://cdn.pixabay.com/photo/2025/a.jpg" }] });
  await run(op, options());
  assert.equal(downloads[2], "https://cdn.pixabay.com/photo/2025/a.jpg");
  mock.assertNoPendingInterceptors();
});

test("a named stock request never switches sites, auto skips disabled sources, and identical queries keep their provider", async (t) => {
  const { run } = await fixture(t);
  const services = designServices(
    { services: [] },
    { unsplashAccessKey: "disabled-key", disabledStock: ["unsplash", "wikimedia"] }
  );
  const empty = await run(panel + ";Print(Assets('info').services.stock); Generate('stock',tile,'shell')", {
    services
  });
  assert.deepEqual(empty.output[0][0], []);
  assert.match(empty.images[0].error, /Settings > Tools/);
  const calls = [];
  services.libraries.pexels = async () => {
    calls.push("pexels");
    throw Error("private error");
  };
  services.libraries.pixabay = async () => {
    calls.push("pixabay");
    return [{ url: "https://pixabay.com/get/gabc.jpg" }];
  };
  services.download = async () => png();
  const chosen = await run(
    `const two=Copy(tile,home);const three=Copy(tile,home)
    Generate('stock',tile,'shell',{provider:'unsplash'})
    Generate('stock',two,'shell',{provider:'pexels'})
    Generate('stock',three,'shell',{provider:'auto'})`,
    { services }
  );
  assert.equal(chosen.mediaPending, 0, JSON.stringify(chosen));
  assert.equal(chosen.images.filter((img) => img.status === "failed").length, 2);
  assert.deepEqual(calls.sort(), ["pexels", "pexels", "pixabay"]);
  assert.match(chosen.images.find((img) => img.provider === "Pixabay").fallback, /Pexels/);
  assert.doesNotMatch(JSON.stringify(chosen), /private error|disabled-key/);
});

test("replacing an outstanding Unsplash fill suppresses its selection notification", async (t) => {
  const { run } = await fixture(t);
  const ready = Promise.withResolvers(),
    release = Promise.withResolvers();
  let used = 0;
  await run(panel);
  const slow = run("Generate('stock',tile,'forest',{provider:'unsplash'})", {
    services: {
      libraries: {
        unsplash: async () => [
          {
            url: unsplashImage,
            onUse: async () => {
              used++;
            }
          }
        ]
      },
      download: async () => {
        ready.resolve();
        return release.promise;
      }
    }
  });
  await ready.promise;
  await run("Update(tile,{fill:'#abcdef'})");
  release.resolve(png());
  assert.equal((await slow).status, "superseded");
  assert.equal(used, 0);
});

test("a delayed photo preserves a later title and the next document selection", async (t) => {
  const { run, doc, task } = await fixture(t);
  const init = await run(panel);
  const ready = Promise.withResolvers(),
    release = Promise.withResolvers();
  const slow = run("Generate('stock',tile,'first')", {
    services: {
      libraries: { wikimedia: async () => [{ url: "https://example.org/stock.png" }] },
      download: async () => {
        ready.resolve();
        return release.promise;
      }
    }
  });
  await ready.promise;
  await run("Title('Edited in the meantime')");
  const other = await run({ doc: "new", input: "other=Insert(page,{name:'Current'})" });
  release.resolve(png());
  const result = await slow;
  assert.equal(result.status, "saved", JSON.stringify(result));
  assert.equal((await doc(init)).title, "Edited in the meantime");
  assert.equal(Object.keys((await doc(init)).media).length, 1);
  assert.equal((await designContext(task)).doc, other.doc);
});

test("a captured closure, oversized selection and circular temporary do not erase the design", async (t) => {
  const { run } = await fixture(t);
  const first = await run(
    panel +
      `;
  const make=x=>()=>x, bad=make(23);
  const temporary="x".repeat(40000), circular={}; circular.self=circular;
  const palette={ink:'#223344'};
  const lib={title:(p,text)=>Insert(p,{type:'text',content:text,fill:palette.ink})};
  const refs=[home,tile];`
  );
  assert.equal(first.saved, true, JSON.stringify(first));
  assert.match(first.warnings.join(" "), /bad/);
  assert.match(first.warnings.join(" "), /temporary/);
  assert.match(first.warnings.join(" "), /circular/);
  const next = await run(
    "const cap=lib.title(refs[0],'Heading');Print(Get(cap).content,typeof bad,make(7)())"
  );
  assert.deepEqual(next.output, [["Heading", "undefined", 7]], JSON.stringify(next));
});

test("linked components refresh, independent imports stay fixed and a missing source can be unlinked", async (t) => {
  const { task, run, root } = await fixture(t);
  const lib = await run(
    "Title('Library'); const b=Insert(page,{name:'Lib',layout:'vertical'});const master=Insert(b,{type:'frame',name:'Card',layout:'vertical',reusable:true});const t=Insert(master,{type:'text',name:'Heading',content:'Old'});"
  );
  const other = await run({
    doc: "new",
    input: `const app=Insert(page,{width:500,layout:'vertical'});const c=Link('${lib.doc}','Card');const hit=Copy(c,app);const imp=Import('${lib.doc}','Card');const fixed=Copy(imp,app);`
  });
  assert.equal(other.saved, true, JSON.stringify(other));
  const changed = await run({ doc: lib.doc, input: "Update(t,{content:'New'})" });
  assert.equal(changed.saved, true, JSON.stringify(changed));
  const check =
    "Print(Get(hit,{resolveInstances:true}).children[0].content,Get(fixed,{resolveInstances:true}).children[0].content)";
  const synced = await run({ doc: other.doc, input: check });
  assert.deepEqual(synced.output, [["New", "Old"]], JSON.stringify(synced));
  const linked = (await designContext(task)).links[0];
  assert.equal(linked.doc, lib.doc);
  assert.equal(linked.status, "current");
  const circular = await run({ doc: lib.doc, input: `Link('${other.doc}','${other.refs.c}')` });
  assert.equal(circular.status, "rolled_back");
  assert.match(JSON.stringify(circular.errors), /circular|cycle/i);
  await unlink(join(root, "artifacts", lib.artifactPath));
  const missing = await designContext(task, { doc: other.doc });
  assert.equal(missing.links[0].status, "unavailable");
  assert.deepEqual((await run(check)).output, [["New", "Old"]]);
  assert.equal((await run("Unlink(c)")).saved, true);
  assert.deepEqual((await designContext(task)).links ?? [], []);
});

test("one update can switch a variant and replace its previous overrides", async (t) => {
  const { run } = await fixture(t);
  const result = await run(`const screen=Insert(page,{width:900,height:680,layout:'vertical'});
 const kit=Insert(screen,{type:'variants',reusable:{size:['sm','lg']}});
 const sm=Insert(kit,{type:'frame',name:'Small',reusable:{size:'sm'},children:[{type:'text',name:'Label',content:'Small'}]});
 const lg=Insert(kit,{type:'frame',name:'Large',reusable:{size:'lg'},children:[{type:'text',name:'L',content:'Large'}]});
 const card=Copy(kit,screen,{descendants:{Label:{content:'Kept'}}});
 Update(card,{variant:{size:'lg'},descendants:{Label:null,L:{content:'New'}}});
 Print(Get(card,{resolveInstances:true}).children[0].content)`);
  assert.deepEqual(result.output, [["New"]], JSON.stringify(result));
});
