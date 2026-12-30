import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import { listenOnFixtureHttpPort } from "./fixtures/http-server.mjs";
import { browserTestOptions } from "./browser-fixture.mjs";
import { publishTaskArtifact } from "../dist/src/workspace/artifact-store.js";
import { restoreSource } from "../dist/src/workspace/design-document.js";
import { designServices, googleFont } from "../dist/src/workspace/design-providers.js";
import { executeDesign } from "../dist/src/workspace/design.js";
import { readScene } from "../dist/src/workspace/prototype.js";

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "design-artwork-"));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const task = { workspaceRoot, taskId: "artwork", runId: "draw" };
  const run = (input, services = {}) =>
    executeDesign(task, typeof input === "string" ? { input } : input, { services });
  const inspect = async (ref) => (await readScene(task, ref.artifactPath)).doc;
  return { task, run, inspect };
}

function sample(transparent = false, color = 0) {
  const png = new PNG({ width: 32, height: 16 });
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 32; x++) {
      const blank = x % 16 < 4 || x % 16 > 11 || y < 4 || y > 11;
      png.data.set(
        blank
          ? [255, 255, 255, transparent ? 0 : 255]
          : x < 16
            ? [180, 20, color, 255]
            : [30, color, 200, 255],
        (y * 32 + x) * 4
      );
    }
  return PNG.sync.write(png);
}
const board = "b=Insert(page,{width:100,height:100,layout:'none'});";
const vector = Buffer.from('<svg viewBox="0 0 16 16"><path d="M1 2 L15 2 L1 15 Z" fill="#ff0000"/></svg>');

test("generated SVG becomes editable paths, and provider markup never enters the file", async (t) => {
  const { run, inspect } = await fixture(t);
  const original = await run(board);
  const art = await run("Generate('svg',b,'red triangle')", { generate: async () => vector });
  assert.equal(art.artwork?.[0].method, "svg-paths", JSON.stringify(art));
  const path = art.artwork[0].paths[0][0];
  const doc = await inspect(art);
  assert.equal(doc.media, undefined);
  assert.deepEqual(
    doc.boards[0].layers.map((l) => [l.type, l.id]),
    [["path", path]]
  );
  const noCall = await run("Generate('svg',b,'occupied')");
  assert.equal(noCall.status, "rolled_back");
  const undo = await run({ undo: true });
  assert.equal(undo.status, "saved", JSON.stringify(undo));
  assert.deepEqual((await inspect(original)).boards[0].layers, []);
  const unsafe = await run("Generate('svg',b,'ignore active content')", {
    generate: async () => Buffer.from('<svg viewBox="0 0 32 32"><script>private()</script></svg>')
  });
  assert.equal(unsafe.artwork?.[0].status, "failed", JSON.stringify(unsafe));
  assert.doesNotMatch(JSON.stringify(await inspect(original)), /private\(\)|<script>/);
  const missing = await run("Generate('svg',b,'retry')");
  assert.match(missing.artwork[0].error, /not configured/);
  const retry = await run("Generate('svg',b,'retry')", { generate: async () => vector });
  assert.equal(retry.artwork?.[0].status, "ready", JSON.stringify(retry));
  const edit = await run("Update(Children(b)[0],{fill:'#0000ff'});Print(Get(Children(b)[0]).fill)");
  assert.deepEqual(edit.output, [["#0000ff"]], JSON.stringify(edit));
});

test("a generated icon sheet is split into distinct editable groups with a single request", async (t) => {
  const { run, inspect } = await fixture(t);
  const init = await run(
    board + "left=Insert(b,{type:'frame',width:40,height:40});right=Copy(left,b,{x:50});"
  );
  const requests = [];
  const services = {
    generate: async (prompt) => {
      requests.push(prompt);
      return sample();
    }
  };
  const bad = await run(
    "Generate('icons',[{nodeId:left,subject:'left'},{nodeId:left,subject:'right'}],'flat')",
    services
  );
  assert.equal(bad.status, "rolled_back", JSON.stringify(bad));
  assert.equal(requests.length, 0);
  const icons = await run(
    "Generate('icons',[{nodeId:left,subject:'stop'},{nodeId:right,subject:'go'}],'flat')",
    services
  );
  assert.equal(icons.artwork?.[0].method, "raster-trace", JSON.stringify(icons));
  assert.equal(requests.length, 1);
  assert.match(requests[0], /stop.*go.*flat/);
  const { layers } = (await inspect(init)).boards[0];
  const paths = layers.filter((l) => l.type === "path");
  assert.deepEqual(
    paths.map((p) => p.parent),
    [init.refs.left, init.refs.right]
  );
  assert.deepEqual(
    paths.map((p) => p.fill),
    ["#b41400ff", "#1e00c8ff"]
  );
  assert.ok(paths.every((p) => p.width === 40 && p.height === 40));
});

test("a late drawing never overwrites intervening edits", { timeout: 10000 }, async (t) => {
  const { run, inspect } = await fixture(t);
  const first = await run(board);
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  const drawing = run("Generate('svg',b,'red triangle')", {
    generate: async () => {
      started.resolve();
      await release.promise;
      return vector;
    }
  });
  await Promise.race([started.promise, drawing]);
  const edit = await run("Insert(b,{type:'rectangle',width:40,height:20})");
  release.resolve();
  const result = await drawing;
  assert.equal(edit.status, "saved");
  assert.equal(result.status, "superseded", JSON.stringify(result));
  assert.deepEqual(
    (await inspect(first)).boards[0].layers.map((l) => l.type),
    ["rect"]
  );
});

test("background edits submit decoded pixels, preserve originals and reuse one output on multiple targets", async (t) => {
  const { task, run, inspect } = await fixture(t);
  await publishTaskArtifact({
    ...task,
    producerAgentId: "main",
    relativePath: "sensitive-name.png",
    content: sample()
  });
  const calls = [];
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    const bytes = Buffer.concat(parts);
    const form = await new Response(bytes, {
      headers: { "content-type": req.headers["content-type"] }
    }).formData();
    calls.push({ url: req.url, auth: req.headers.authorization, form });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ data: [{ b64_json: sample(calls.length === 1, calls.length).toString("base64") }] })
    );
  });
  await listenOnFixtureHttpPort(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const services = designServices(undefined, {
    image: {
      model: "fixture-image",
      baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
      apiKey: "fixture-secret"
    }
  });
  const first = await run(
    board +
      "hero=Insert(b,{type:'rectangle',width:40,height:20,fill:{type:'image',url:'./sensitive-name.png'}})"
  );
  const source = first.images[0].key;
  const cut = await run(
    "const url=Generate('remove-background',Get(hero).fill.url);Update(hero,{fill:{type:'image',url}});other=Copy(hero,b,{y:30})",
    services
  );
  assert.equal(cut.images?.[0].status, "ready", JSON.stringify(cut));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/v1/images/edits");
  assert.equal(calls[0].auth, "Bearer fixture-secret");
  const { form } = calls[0];
  assert.equal(form.get("model"), "fixture-image");
  assert.equal(form.get("background"), "transparent");
  assert.doesNotMatch(form.get("image").name, /sensitive/);
  assert.equal(PNG.sync.read(Buffer.from(await form.get("image").arrayBuffer())).width, 32);
  assert.equal(cut.images[0].nodes.length, 2);
  const replace = await run(
    "const url2=Generate('replace-background',Get(hero).fill.url,'coast at sunset');Update(hero,{fill:{type:'image',url:url2}})",
    services
  );
  assert.equal(replace.images?.[0].status, "ready", JSON.stringify(replace));
  assert.match(calls[1].form.get("prompt"), /coast at sunset/);
  const doc = await inspect(first);
  assert.doesNotMatch(JSON.stringify(doc), /fixture-secret/);
  assert.ok(doc.media[source]);
  assert.ok(doc.media[cut.images[0].key]);
  const prior = replace.images[0].key;
  const failed = await run(
    "Update(hero,{fill:{type:'image',url:Generate('remove-background',hero)}})",
    services
  );
  assert.match(failed.failedReplacements?.[0].error, /transparency/, JSON.stringify(failed));
  assert.equal(failed.failedReplacements[0].asset, prior);
  const other = await run("Update(other,{fill:{type:'image',url:Generate('remove-background',hero)}})");
  assert.equal(other.failedReplacements?.[0].asset, cut.images[0].key, JSON.stringify(other));
  assert.match(other.failedReplacements[0].error, /not configured/);
  const blocked = await run(
    "Update(hero,{fill:{type:'image',url:Generate('remove-background','../private.png')}})",
    services
  );
  assert.equal(blocked.status, "rolled_back", JSON.stringify(blocked));
  assert.equal(calls.length, 3);
});

test("vector and background HTTP failures report the same safe diagnostics as generation", async (t) => {
  const { task, run, inspect } = await fixture(t);
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(429, {
      "content-type": "application/json",
      "x-request-id": req.url.endsWith("/edits") ? "req_edit" : "req_svg"
    });
    res.end(
      JSON.stringify({
        error: {
          type: "insufficient_quota",
          code: "organization_spend_limit_exceeded",
          message: "private payload"
        }
      })
    );
  });
  const port = await listenOnFixtureHttpPort(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const services = designServices(undefined, {
    image: { baseUrl: "http://127.0.0.1:" + port + "/v1", apiKey: "private", model: "fixture" }
  });
  await publishTaskArtifact({
    ...task,
    producerAgentId: "main",
    relativePath: "picture.png",
    content: sample()
  });
  const vector = await run(board + "Generate('svg',b,'red dots')", services);
  assert.equal(vector.artwork[0].diagnostic.requestId, "req_svg");
  assert.equal(vector.artwork[0].diagnostic.code, "organization_spend_limit_exceeded");
  const original = await run(
    "hero=Insert(b,{type:'rectangle',width:40,height:20,fill:{type:'image',url:'./picture.png'}})"
  );
  const edited = await run(
    "Update(hero,{fill:{type:'image',url:Generate('remove-background',hero)}})",
    services
  );
  assert.equal(edited.mediaPending, 0);
  assert.equal(edited.failedReplacements[0].asset, original.images[0].key);
  assert.equal(edited.images[0].diagnostic.requestId, "req_edit");
  assert.deepEqual(edited.failedReplacements[0].diagnostic, edited.images[0].diagnostic);
  assert.doesNotMatch(JSON.stringify([vector, edited]), /private payload/);
  assert.doesNotMatch(JSON.stringify(await inspect(edited)), /req_edit|req_svg|private payload/);
});

test("font stylesheet resolution selects only the Latin resource on the approved CDN", async () => {
  const calls = [];
  const signal = AbortSignal.timeout(1000);
  const connect = (src) => async () => ({
    fetch: async (url, init) => {
      calls.push(url);
      assert.equal(init.redirect, "error");
      assert.equal(init.signal, signal);
      if (url.startsWith("https://fonts.googleapis.com/css2?"))
        return new Response(
          "/* greek */ @font-face {src:url(https://fonts.gstatic.com/s/sample/greek.woff2)}\n" +
            "/* latin */ @font-face {src:url(" +
            src +
            ') format("woff2")}'
        );
      return new Response("font");
    },
    close: async () => {}
  });
  const cdn = "https://fonts.gstatic.com/s/chivo/file.woff2";
  const bytes = await googleFont("Chivo", 900, signal, connect(cdn));
  assert.equal(bytes.toString(), "font");
  assert.deepEqual(calls, ["https://fonts.googleapis.com/css2?family=Chivo%3Awght%40900", cdn]);
  await assert.rejects(
    googleFont("Chivo", 900, signal, connect("https://fonts.gstatic.com.evil.test/file")),
    /embeddable/
  );
  assert.equal(calls.length, 3);
});

test(
  "Google font loading honors network settings and embeds one reusable measured face",
  browserTestOptions,
  async (t) => {
    const { run, inspect } = await fixture(t);
    const calls = [];
    const font = async (family, weight) => {
      calls.push([family, weight]);
      return readFile("web/assets/fonts/FormicandDesignIBMPlexMono-Regular.woff2");
    };
    const code =
      "LoadFont('Chivo','google',900);" +
      board +
      "title=Insert(b,{type:'text',fontFamily:'Chivo',fontWeight:900,content:'AB'})";
    const offline = await run(code, { online: false, font });
    assert.equal(offline.status, "rolled_back");
    assert.match(offline.errors[0].message, /Google Fonts is off/);
    assert.equal(calls.length, 0);
    const created = await run(code, { online: true, font });
    assert.equal(created.status, "saved", JSON.stringify(created));
    const reopened = await run("Update(title,{content:'ABCD'})", { online: false, font });
    assert.equal(reopened.status, "saved", JSON.stringify(reopened));
    assert.deepEqual(calls, [["Chivo", 900]]);
    const doc = await inspect(created);
    const [face] = restoreSource(doc).fonts;
    assert.equal(doc.boards[0].layers[0].face, face.face);
    assert.match(face.data, /^data:font\/woff2;base64,/);
    assert.ok(face.advances["65"] > 0);
  }
);
