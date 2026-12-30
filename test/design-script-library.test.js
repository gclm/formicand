import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { browserTestOptions } from "./browser-fixture.mjs";
import { executeDesign } from "../dist/src/workspace/design.js";
import { drawRecipe, readAsset } from "../dist/src/workspace/design-recipes.js";
import { emptySource } from "../dist/src/workspace/design-document.js";
import { PrototypeBrowser } from "../dist/src/workspace/prototype-browser.js";

const examples = {
  contours: { lines: 14, stroke: 1.5, color: "#35675B", relief: 1.2, detail: 1.1, seed: 15 },
  "dot-field": {
    spacing: 12,
    maxSize: 9,
    color: "#16527F",
    focusX: 0.5,
    focusY: 0.45,
    falloff: 5,
    jitter: 0.1
  },
  "flow-field": {
    particles: 92,
    steps: 40,
    noiseScale: 0.019,
    lineWidth: 1.5,
    color1: "#F86A35",
    color2: "#C3718E",
    color3: "#55F7BC",
    color4: "#FBDB81",
    bgColor: "#1D3141"
  },
  "circle-text": {
    text: "SEA • SKY • ",
    fontSize: 16,
    fontFamily: "Inter",
    color: "#412155",
    circles: 2,
    ringGap: 6
  },
  "circular-visualizer": {
    bars: 64,
    radius: 48,
    maxHeight: 42,
    colorStart: "#0E61B9",
    colorEnd: "#E44A80",
    glow: true
  },
  "digital-spectrum": { bands: 20, intensity: 0.8, peakHold: true },
  chart: {
    series1: [10, 31, 15, 48],
    series2: "20,10,18,24",
    xLabels: "Jan,Feb,Mar,Apr",
    label1: "East",
    label2: "West",
    color1: "#125499",
    color2: "#A94011"
  },
  candlestick: {
    candles: [
      [12, 22, 9, 16, 20],
      [16, 17, 9, 12, 10],
      [12, 15, 11, 14, 18],
      [14, 21, 13, 19, 5]
    ],
    bullColor: "#18674E",
    bearColor: "#CA2917",
    showVolume: true,
    activeCandle: 1
  }
};
function draw(name, inputs) {
  const scriptUri = "scripts/" + name + ".js";
  const source = emptySource();
  source.assets = { [scriptUri]: readAsset(source, "formicand://" + scriptUri) };
  assert.match(source.assets[scriptUri], /\bformicand\b/);
  return drawRecipe(source, { scriptUri, inputs, width: 400, height: 240 }, {});
}

test("saved drawing helpers can still copy presets using their original addresses", () => {
  const source = emptySource();
  assert.equal(
    readAsset(source, "pencil://scripts/chart.js"),
    readAsset(source, "formicand://scripts/chart.js")
  );
  const sketch = readAsset(source, "pencil://shaders/pencil-sketch.glsl");
  assert.equal(sketch, readAsset(source, "formicand://shaders/graphite-sketch.glsl"));
  assert.match(sketch, /uniform vec4 u_graphite;/);
  assert.throws(() => readAsset(source, "pencil://scripts/../chart.js"), /unknown/i);
});

test("drawing scripts can use their own local names alongside the Formicand context", () => {
  const source = emptySource();
  const scriptUri = "scripts/drawing.js";
  source.assets = {
    [scriptUri]: "const pencil = '#334455'; return [{type:'rectangle',width:formicand.width,fill:pencil}]"
  };
  const [layer] = drawRecipe(source, { scriptUri, width: 60, height: 20 }, {});
  assert.equal(layer.fill, "#334455");
  assert.equal(layer.width, 60);
});

test("built-in recipes run standalone and generate repeatable editable geometry", () => {
  for (const [name, inputs] of Object.entries(examples)) {
    const sample = draw(name, {});
    assert.ok(sample.length, name);
    const custom = draw(name, inputs);
    assert.ok(custom.length, name);
    assert.ok(
      custom.every((layer) => ["ellipse", "text", "rectangle", "path"].includes(layer.type)),
      name
    );
    assert.deepEqual(custom, draw(name, inputs), name);
    assert.notDeepEqual(custom, sample, name);
  }
  assert.throws(() => readAsset(emptySource(), "formicand://scripts/../chart.js"), /unknown/i);
});

test("fields and instruments respect seeds, colour, density and highlights", () => {
  const terrain = draw("contours", examples.contours);
  assert.ok(terrain.every((l) => l.stroke === "#35675B" && l.strokeWidth === 1.5));
  assert.notEqual(terrain[0].geometry, draw("contours", { ...examples.contours, seed: 16 })[0].geometry);
  const dots = draw("dot-field", examples["dot-field"]);
  assert.ok(dots.length > draw("dot-field", { spacing: 24 }).length);
  const flow = draw("flow-field", examples["flow-field"]);
  assert.equal(flow[0].fill, "#1D3141");
  assert.deepEqual(
    new Set(flow.slice(1).map((l) => l.stroke)),
    new Set(["#F86A35", "#C3718E", "#55F7BC", "#FBDB81"])
  );
  const glyphs = draw("circle-text", examples["circle-text"]);
  assert.ok(glyphs.some((l) => l.content === "S" && l.fontFamily === "Inter" && l.rotation > 0));
  const bars = draw("circular-visualizer", examples["circular-visualizer"]);
  assert.equal(bars.length, 64);
  assert.equal(bars[0].stroke, "#0e61b9");
  assert.equal(bars[32].stroke, "#e44a80");
  assert.ok(bars[0].effect);
  const eq = examples["digital-spectrum"];
  assert.equal(
    draw("digital-spectrum", eq).length,
    draw("digital-spectrum", { ...eq, peakHold: false }).length + 1
  );
});

test("data recipes honour real values and reject missing points and inconsistent ranges", () => {
  const chart = draw("chart", examples.chart);
  assert.ok(chart.some((l) => l.content === "East"));
  assert.ok(chart.some((l) => l.content === "Apr"));
  const ends = chart.filter((l) => l.type === "ellipse" && l.name.endsWith(" last"));
  assert.equal(ends.length, 2);
  // The last samples are 48 and 24 on a zero-based scale.
  const zero = Number(
    chart
      .find((l) => l.name === "Zero")
      .geometry.split(" ")[1]
      .split("L")[0]
  );
  assert.ok(Math.abs((zero - ends[0].y - 3) / (zero - ends[1].y - 3) - 2) < 0.001);
  assert.throws(() => draw("chart", { series1: [1, 2], series2: [3] }), { message: /length/ });
  assert.throws(() => draw("chart", { series1: "10,,20" }), { message: /finite/ });
  const candles = draw("candlestick", examples.candlestick);
  const bodies = candles.filter((l) => l.name.endsWith(" body"));
  assert.deepEqual(
    bodies.map((l) => l.fill),
    ["#18674E", "#CA2917", "#18674E", "#18674E"]
  );
  const volumes = candles.filter((l) => l.name.endsWith(" volume"));
  assert.equal(volumes[0].height, 2 * volumes[1].height);
  assert.ok(volumes[1].opacity > volumes[0].opacity);
  const prices = draw("candlestick", { candles: '[{"o":12,"h":14,"l":11,"c":13,"v":3}]', showVolume: false });
  assert.equal(prices.length, 2);
  assert.throws(() => draw("candlestick", { candles: [[3, 1, 2, 4]] }), { message: /candle 1/ });
});

test(
  "all eight bundled scripts can be copied, inserted and seen in a saved preview",
  browserTestOptions,
  async (t) => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "formicand-scripts-"));
    const browser = new PrototypeBrowser(workspaceRoot);
    t.after(async () => {
      await browser.close();
      await rm(workspaceRoot, { recursive: true, force: true });
    });
    const task = { workspaceRoot, taskId: "scripts", runId: "drawing" };
    const images = [];
    const width = 300,
      height = 220;
    const items = Object.entries(examples).map(([name, inputs], i) => ({
      type: "script",
      name,
      scriptUri: "scripts/" + name + ".js",
      inputs,
      width,
      height,
      x: (i % 4) * width,
      y: Math.floor(i / 4) * height
    }));
    const input = [
      "const board=Insert(page,{name:'Samples',width:1200,height:440,layout:'none',fill:'#ffffff'})",
      ...items.flatMap((spec) => [
        "WriteAsset('" + spec.scriptUri + "',ReadAsset('formicand://" + spec.scriptUri + "'))",
        "Insert(board," + JSON.stringify(spec) + ")"
      ]),
      "TakeScreenshot([board],'detail')"
    ].join("\n");
    const result = await executeDesign(
      task,
      { input },
      { browser, onImage: (png) => images.push(PNG.sync.read(png)) }
    );
    assert.equal(result.status, "saved", JSON.stringify(result));
    assert.deepEqual(result.layoutIssues, []);
    assert.equal(images.length, 1);
    const [image] = images;
    assert.equal(image.width, width * 4);
    assert.equal(image.height, height * 2);
    for (const item of items) {
      // Anti-aliasing and flat fills must not make a blank field look populated.
      const counts = new Map();
      for (let y = item.y; y < item.y + height; y++)
        for (let x = item.x; x < item.x + width; x++) {
          const rgb = image.data.readUInt32BE((image.width * y + x) * 4);
          counts.set(rgb, (counts.get(rgb) ?? 0) + 1);
        }
      assert.ok(width * height - Math.max(...counts.values()) > width * height * 0.01, item.name);
    }
    task.runId = "resume";
    const edit = await executeDesign(task, {
      input:
        "const plot=Names(board).named.chart; Update(plot,{inputs:{series1:[2,4,3],label1:'Edited'}});Print(Get(plot,n=>n.content==='Edited'?n.content:undefined))"
    });
    assert.equal(edit.status, "saved", JSON.stringify(edit));
    assert.deepEqual(edit.output, [[["Edited"]]]);
  }
);
