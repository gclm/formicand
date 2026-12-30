import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { browserTestOptions } from "./browser-fixture.mjs";
import { checkSurface, shaderInputs } from "../dist/src/kit/prototype/surface.js";
import { buildScene, readPrototype } from "../dist/src/kit/prototype/scene.js";
import { publishTaskArtifact } from "../dist/src/workspace/artifact-store.js";
import { executeDesign } from "../dist/src/workspace/design.js";
import { encodeSource, restoreSource } from "../dist/src/workspace/design-document.js";
import { linkedPhotos } from "../dist/src/workspace/design-media.js";
import { readScene } from "../dist/src/workspace/prototype.js";
import { PrototypeBrowser } from "../dist/src/workspace/prototype-browser.js";

const shader =
  "uniform sampler2D u_image; uniform vec2 u_resolution; void main(){gl_FragColor=texture2D(u_image,gl_FragCoord.xy/u_resolution);}";
const setup = "WriteAsset('fx.frag'," + JSON.stringify(shader) + ");const fx={type:'shader',url:'fx.frag'};";
const photo = "https://example.org/texture.png";
const sampled = (value) => ({
  type: "shader",
  url: "fx.frag",
  fragment: shader,
  uniforms: { u_image: value }
});

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "design-samplers-"));
  const task = { workspaceRoot, taskId: "test", runId: "first" };
  const browser = new PrototypeBrowser(workspaceRoot);
  t.after(async () => {
    await browser.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  const bitmap = new PNG({ width: 4, height: 4 });
  bitmap.data.fill(255);
  const bytes = PNG.sync.write(bitmap);
  const requests = [];
  const saves = [];
  const run = (input, extra = {}) =>
    executeDesign(task, typeof input === "string" ? { input } : input, {
      browser,
      services: {
        online: true,
        download: async (url) => {
          requests.push(url);
          return bytes;
        }
      },
      onSaved: (doc) => saves.push(structuredClone(doc)),
      ...extra
    });
  const inspect = async (ref) => (await readScene(task, ref.artifactPath)).doc;
  return { task, bytes, requests, saves, run, inspect };
}

test("shader uniforms distinguish real sampler declarations from comments, annotations and spoofed bindings", () => {
  const main = "void main(){gl_FragColor=vec4(1.0);}";
  const parsed = shaderInputs(
    "/* uniform sampler2D ghost; */ uniform /* foo */ mediump sampler2D alpha; // uniform sampler2D fake;\n/* @resolution */ uniform vec2 res; " +
      main
  );
  assert.deepEqual([...parsed.keys()], ["alpha", "res"]);
  assert.equal(parsed.get("alpha").kind, "sampler2D");
  assert.equal(parsed.get("res").binding, "resolution");
  const four = ["a", "b", "c", "d"].map((k) => "uniform sampler2D " + k + ";").join("");
  assert.equal(shaderInputs(four + main).size, 4);
  for (const declaration of [
    four + "uniform sampler2D e;",
    "uniform sampler2D a, b;",
    "uniform sampler2D a[1];",
    "uniform samplerCube a;",
    "uniform sampler2D a; uniform float a;",
    "uniform sampler2D __proto__;",
    "uniform sampler2D u_time;",
    "#define HIDDEN sampler2D\n"
  ])
    assert.throws(() => shaderInputs(declaration + main), undefined, declaration);
  for (const field of ["paints", "strokePaints", "effects"]) {
    const check = (value, media) => checkSurface({ [field]: [sampled(value)] }, media);
    check("formicand:object");
    check("formicand:background");
    check("saved", { saved: "data:image/png;base64,AA==" });
    for (const value of [
      null,
      true,
      3,
      [1, 2],
      "#ffffff",
      "unknown",
      "constructor",
      "formicand:input",
      photo,
      "../photo.jpg",
      "file:///foo.png"
    ])
      assert.throws(() => check(value), /sampler2D/);
    assert.throws(
      () =>
        checkSurface({
          [field]: [
            {
              ...sampled("formicand:object"),
              uniforms: { u_image: "formicand:object", u_resolution: [1, 2] }
            }
          ]
        }),
      /u_resolution/
    );
  }
});

test(
  "paints, strokes and frame effects share one prepared texture and persist only validated bindings",
  browserTestOptions,
  async (t) => {
    const { run, requests, saves, inspect } = await fixture(t);
    const result = await run(
      setup +
        `
 const texture={...fx,uniforms:{u_image:'${photo}'}};
 const pinned={...fx,uniforms:{u_image:Import('${photo}')}};
 board=Insert(page,{width:200,height:180,effect:fx,fill:texture});
 child=Insert(board,{type:'rectangle',width:140,height:110,fill:'#123456',stroke:pinned,strokeWidth:4,effect:[texture,{...fx,uniforms:{u_image:'formicand:background'}}]});
 Print(Get(board).bounds)`
    );
    assert.equal(result.status, "saved", JSON.stringify(result));
    assert.equal(result.mediaPending, 0);
    assert.deepEqual(requests, [photo]);
    assert.equal(saves.length, 2);
    const key = result.images[0].key;
    assert.match(key, /^asset_[a-f0-9]{64}$/);
    for (const snapshot of saves) {
      const item = snapshot.boards[0];
      const input = item.paints[0].uniforms.u_image;
      assert.ok(snapshot.media[input]?.startsWith("data:image/png;base64,"));
      assert.ok(PNG.sync.read(Buffer.from(snapshot.media[input].split(",")[1], "base64")).width > 0);
      assert.equal(item.effects[0].uniforms.u_image, "formicand:object");
      assert.equal(item.layers[0].strokePaints[0].uniforms.u_image, input);
      assert.deepEqual(
        item.layers[0].effects.map((value) => value.uniforms.u_image),
        [input, "formicand:background"]
      );
      assert.ok(!JSON.stringify(item).includes(photo));
    }
    const doc = await inspect(result);
    assert.deepEqual(Object.keys(doc.media), [key]);
    assert.equal(restoreSource(doc).nodes[0].props.fill.uniforms.u_image, key);
    for (const forged of ["gone", photo, "formicand:fake", "file:///tmp/bad.png", false]) {
      const clone = structuredClone(doc);
      clone.boards[0].layers[0].effects[0].uniforms.u_image = forged;
      assert.throws(
        () => readPrototype(JSON.stringify(clone), result.artifactPath),
        /sampler2D|Invalid prototype/
      );
    }
    const forged = structuredClone(doc);
    forged.media[key] = "https://example.org/rogue.png";
    assert.throws(() => readPrototype(JSON.stringify(forged), result.artifactPath), /Invalid prototype/);
    const edited = await run(`
 const original=Get(board,{resolveVariables:true}).fill;
 Update(child,{stroke:original});
 Update(board,{fill:{...original,opacity:0.5,uniforms:{u_image:'https://127.0.0.1/private'}}})`);
    assert.equal(edited.status, "saved", JSON.stringify(edited));
    assert.equal(edited.failedReplacements?.[0].asset, key, JSON.stringify(edited));
    assert.deepEqual(requests, [photo]);
    const restored = (await inspect(edited)).boards[0].paints[0];
    assert.equal(restored.uniforms.u_image, key);
    assert.equal(restored.opacity, 0.5);
  }
);

test("opening an older design upgrades sampler bindings and preserves its script and labels", async (t) => {
  const { run, task, inspect, requests } = await fixture(t);
  const script =
    "return [{type:'rectangle',width:formicand.width,height:formicand.height,fill:formicand.input.ink}]";
  const result = await run(
    setup +
      `
    board=Insert(page,{name:'pencil:object',width:180,height:120,fill:{...fx,uniforms:{u_image:'formicand:background'}}});
    WriteAsset('tile.js',${JSON.stringify(script)});
    tile=Insert(board,{type:'script',scriptUri:'tile.js',width:60,height:20,inputs:{ink:'#678abc'},effect:fx})`
  );
  assert.equal(result.status, "saved", JSON.stringify(result));
  const path = join(task.workspaceRoot, task.taskId, "artifacts", result.artifactPath);
  const doc = await inspect(result);
  const source = restoreSource(doc);
  const original = "var pencil; /* const pencil */ " + script.replaceAll("formicand.", "pencil.");
  const opaque = { type: "shader", uniforms: { u_image: "pencil:object" } };
  source.nodes[0].props.metadata = { example: opaque };
  source.nodes[1].props.inputs.example = opaque;
  source.assets["tile.js"] = original;
  source.nodes[0].props.fill.uniforms.u_image = "pencil:background";
  doc.authoring = encodeSource(source);
  doc.boards[0].paints[0].uniforms.u_image = "pencil:background";
  doc.boards[0].layers[0].effects[0].uniforms.u_image = "pencil:object";
  const before = JSON.stringify(doc);
  await writeFile(path, before);
  const reopened = await inspect(result);
  assert.equal(reopened.boards[0].paints[0].uniforms.u_image, "formicand:background");
  assert.equal(reopened.boards[0].layers[0].effects[0].uniforms.u_image, "formicand:object");
  const restored = restoreSource(reopened);
  assert.equal(restored.nodes[0].props.fill.uniforms.u_image, "formicand:background");
  assert.deepEqual(restored.nodes[0].props.metadata.example, opaque);
  assert.deepEqual(restored.nodes[1].props.inputs.example, opaque);
  const escaped = readPrototype(before.replaceAll("pencil:", "pencil\\u003a"), result.artifactPath);
  assert.equal(escaped.boards[0].paints[0].uniforms.u_image, "formicand:background");
  assert.equal(await readFile(path, "utf8"), before);
  task.runId = "reopen";
  const edited = await run(
    "Update(tile,{width:90});Print(Get(board).name,ReadAsset('tile.js'),Get(Children(tile)[0]).bounds.width)"
  );
  assert.deepEqual(edited.output, [["pencil:object", original, 90]], JSON.stringify(edited));
  const saved = JSON.parse(await readFile(path, "utf8"));
  assert.equal(saved.boards[0].paints[0].uniforms.u_image, "formicand:background");
  assert.equal(saved.boards[0].layers[0].effects[0].uniforms.u_image, "formicand:object");
  assert.equal(restoreSource(saved).assets["tile.js"], original);
  assert.deepEqual(restoreSource(saved).nodes[0].props.metadata.example, opaque);
  assert.deepEqual(restoreSource(saved).nodes[1].props.inputs.example, opaque);
  assert.deepEqual(requests, []);
});

test("saved drawing helpers use current shader keys when they resume", async (t) => {
  const { run, inspect, requests } = await fixture(t);
  const start = await run(`
    board=Insert(page,{width:140,height:120,fill:'#ebdfc6'});
    sketch=(p)=>{
      WriteAsset('ink.glsl',ReadAsset('pencil://shaders/pencil-sketch.glsl'));
      Insert(p,{type:'rectangle',width:100,height:80,fill:{type:'shader',url:'ink.glsl',
        uniforms:{u_image:'pencil:background',u_pencil:'#836342'}}});
    }`);
  assert.equal(start.status, "saved", JSON.stringify(start));
  const resumed = await run("sketch(board)");
  assert.equal(resumed.status, "saved", JSON.stringify(resumed));
  const scene = await inspect(resumed);
  const paint = scene.boards[0].layers[0].paints[0];
  assert.deepEqual(paint.uniforms, { u_image: "formicand:background", u_graphite: "#836342" });
  assert.deepEqual(restoreSource(scene).nodes[1].props.fill.uniforms, paint.uniforms);
  assert.deepEqual(requests, []);
});

test(
  "a task image survives a themed binding, a generated layer and cross-document component imports",
  browserTestOptions,
  async (t) => {
    const { run, task, bytes, requests, inspect } = await fixture(t);
    await publishTaskArtifact({
      ...task,
      producerAgentId: "main",
      relativePath: "photo.png",
      content: bytes
    });
    const initial = await run(
      setup +
        `
 board=Insert(page,{width:200,height:180});
 card=Insert(board,{name:'Filter',width:80,height:60,reusable:true,fill:{...fx,uniforms:{u_image:'./photo.png'}}})`
    );
    assert.equal(initial.status, "saved", JSON.stringify(initial));
    const key = initial.images[0].key;
    assert.match(key, /^asset_/);
    const body =
      "return [{type:'rectangle',width:40,height:40,fill:{type:'shader',url:'fx.frag',uniforms:{u_image:formicand.input.image}}}]";
    task.runId = "second";
    const update = await run(`
 const fx={type:'shader',url:'fx.frag'};
 SetVariables({texture:{type:'string',value:'${key}'}});
 Update(card,{fill:{...fx,uniforms:{u_image:'$texture'}}});
 WriteAsset('scripts/tile.js',${JSON.stringify(body)});
 tile=Insert(board,{type:'script',scriptUri:'scripts/tile.js',inputs:{image:'${key}'},width:40,height:40});
 twin=Copy(card,board)`);
    assert.equal(update.status, "saved", JSON.stringify(update));
    const layers = (await inspect(update)).boards[0].layers;
    assert.equal(layers.filter((layer) => layer.paints?.[0]?.uniforms?.u_image === key).length, 3);
    const imported = await run({
      doc: "new",
      input: `
 panel=Insert(page,{width:240,height:200});
 kit=Import("${update.doc}","Filter"); copy=Copy(kit,panel)`
    });
    assert.equal(imported.status, "saved", JSON.stringify(imported));
    const doc = await inspect(imported);
    assert.deepEqual(Object.keys(doc.media), [key]);
    const filter = doc.boards.find((b) => b.id === "n1").layers.find((l) => l.paints?.[0]?.type === "shader")
      .paints[0];
    assert.equal(filter.uniforms.u_image, key);
    assert.match(filter.url, /^shaders\/lib/);
    assert.deepEqual(requests, []);
  }
);

test(
  "untrusted recipes, tokens and invalid sampler paths cannot initiate media requests",
  browserTestOptions,
  async (t) => {
    const { run, requests } = await fixture(t);
    const first = await run(setup + "board=Insert(page,{width:200,height:180,effect:fx})");
    assert.equal(first.status, "saved", JSON.stringify(first));
    const recipe =
      "return [{type:'rectangle',width:20,height:20,effect:{type:'shader',url:'fx.frag',uniforms:{u_image:'" +
      photo +
      "'}}}]";
    for (const input of [
      "Update(board,{fill:fx})",
      "Update(board,{effect:{...fx,fragment:'void main(){}'}})",
      "Update(board,{effect:{...fx,uniforms:{unknown:'" + photo + "'}}})",
      "SetVariables({tex:{type:'string',value:'" +
        photo +
        "'}});Update(board,{effect:{...fx,uniforms:{u_image:'$tex'}}});Print(Get(board).bounds)",
      "WriteAsset('scripts/auto.js'," +
        JSON.stringify(recipe) +
        ");Insert(board,{type:'script',width:50,height:50,scriptUri:'scripts/auto.js'})",
      ...[
        "../bad.png",
        "file:///tmp/p.png",
        "http://example.org/unsafe.png",
        "formicand:camera",
        "missing_key"
      ].map((value) => "Update(board,{effect:{...fx,uniforms:{u_image:'" + value + "'}}})")
    ]) {
      const fail = await run(input);
      assert.equal(fail.status, "rolled_back", input + " " + JSON.stringify(fail));
    }
    assert.deepEqual(requests, []);
  }
);

test("offline exports resolve shader textures, object descendants and preceding backdrop photos in paint order", () => {
  const cdn = (name) => "https://images.unsplash.com/photo-" + name;
  const photoLayer = (id, parent, hidden) => ({
    id,
    type: "rect",
    width: 80,
    height: 80,
    parent,
    hidden,
    paints: [{ type: "image", url: id }]
  });
  const doc = {
    title: "Output",
    media: Object.fromEntries(
      ["under", "child", "texture", "after", "hidden"].map((name) => [name, cdn(name)])
    ),
    boards: [
      {
        id: "board",
        name: "Card",
        width: 200,
        height: 200,
        layers: [
          photoLayer("under"),
          { id: "object", type: "frame", width: 80, height: 80, effects: [sampled("formicand:object")] },
          photoLayer("child", "object"),
          {
            id: "target",
            type: "rect",
            width: 80,
            height: 80,
            paints: [sampled("texture")],
            strokePaints: [sampled("formicand:background")]
          },
          photoLayer("after"),
          { ...photoLayer("hidden", undefined, true), effects: [sampled("formicand:object")] }
        ]
      }
    ]
  };
  const scene = buildScene(doc);
  const collect = (ids, includeHidden = false) => {
    const external = new Set();
    const required = linkedPhotos(scene, ids, false, { external, includeHidden });
    return [required, external];
  };
  assert.deepEqual(collect(["target"]), [new Set(["under", "child", "texture"].map(cdn)), new Set()]);
  assert.deepEqual(collect(["board"]), [
    new Set(["under", "child", "texture"].map(cdn)),
    new Set(["under", "child", "after"].map(cdn))
  ]);
  assert.deepEqual(collect(["board"], true), [
    new Set(["under", "child", "texture", "hidden"].map(cdn)),
    new Set(["under", "child", "after", "hidden"].map(cdn))
  ]);
  assert.deepEqual(
    linkedPhotos(scene, ["target"], false, { includeHidden: false }),
    new Set(["under", "child", "texture"].map(cdn))
  );
  doc.boards[0].layers[3].strokePaints = [];
  assert.deepEqual(collect(["board"])[0], new Set(["child", "texture"].map(cdn)));
});

test(
  "SVG and HTML bake linked textures, and a lone PNG gets pixels from earlier layers",
  browserTestOptions,
  async (t) => {
    const { task, run } = await fixture(t);
    const bitmap = new PNG({ width: 8, height: 8 });
    for (let i = 0; i < bitmap.data.length; i += 4) bitmap.data.set([240, 40, 80, 255], i);
    const url = "https://images.unsplash.com/photo-test-20?fit=crop&w=320";
    const requests = [];
    const options = {
      services: {
        online: true,
        libraries: {
          unsplash: async () => [{ url, credit: "Test · Unsplash", href: "https://unsplash.com/@example" }]
        },
        download: async (address) => {
          requests.push(address);
          return PNG.sync.write(bitmap);
        }
      }
    };
    const create = await run(
      setup +
        `
  board=Insert(page,{width:100,height:100,layout:'none'});
  pic=Insert(board,{type:'rectangle',width:100,height:100});
  Generate('stock',pic,'fruit',{provider:'unsplash'})`,
      options
    );
    assert.equal(create.images?.[0].status, "ready", JSON.stringify(create));
    const asset = create.images[0].key;
    const exported = async (input, count) => {
      const result = await run(input, options);
      assert.ok(result.exports?.length, JSON.stringify(result));
      assert.deepEqual(requests, Array(count).fill(url));
      return readFile(join(task.workspaceRoot, task.taskId, "artifacts", result.exports[0].artifactPath));
    };
    const linked = await exported("Export(board,'svg','./linked')", 1);
    assert.match(linked.toString(), /images\.unsplash\.com/);
    const baked = await exported(
      `
  Update(pic,{fill:{...fx,uniforms:{u_image:'${asset}'}}});
  Export(pic,'svg','./baked')`,
      2
    );
    assert.match(baked.toString(), /data:image\/png;base64,/);
    const group = await exported(
      `
  Update(pic,{fill:{type:'image',url:'${asset}'}});
  Update(board,{effect:fx});
  Export(board,'html-css','./group.html')`,
      3
    );
    assert.match(group.toString(), /data:image\/png;base64,/);
    const layer = await exported(
      `
  Update(board,{effect:null});
  glass=Insert(board,{type:'rectangle',width:100,height:100,fill:{...fx,uniforms:{u_image:'formicand:background'}}});
  Export(glass,'png','./glass')`,
      4
    );
    const image = PNG.sync.read(layer);
    const center = (Math.floor(image.height / 2) * image.width + Math.floor(image.width / 2)) * 4;
    assert.deepEqual([...image.data.subarray(center, center + 4)], [240, 40, 80, 255]);
  }
);
