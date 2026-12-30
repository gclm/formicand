import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { designHelp, designStyle, readDesignSkill } from "../dist/src/workspace/design-help.js";
import { executeDesign } from "../dist/src/workspace/design.js";
import { readScene } from "../dist/src/workspace/prototype.js";

test("the new design index points to all 25 retrievable references without loading the full shelf", async () => {
  const start = await readDesignSkill();
  assert.equal(start.path, "SKILL.md");
  assert.match(start.content, /^# Design in Formicand/);
  assert.ok(Buffer.byteLength(start.content) < 11000);
  const refs = [
    ...new Set([...start.content.matchAll(/\x60((?:guide\/)?[a-z-]+\.md)\x60/g)].map((m) => m[1]))
  ];
  assert.equal(refs.length, 25);
  assert.ok(refs.includes("formicand-schema.md"));
  assert.ok(refs.includes("scripts-and-shaders.md"));
  const titles = new Set();
  for (let offset = 0; offset < refs.length; offset += 4) {
    const paths = refs.slice(offset, offset + 4);
    const { guides } = await readDesignSkill({ paths });
    assert.deepEqual(
      guides.map((g) => g.path),
      paths
    );
    for (const { path, content } of guides) {
      titles.add(content.split("\n")[0]);
      assert.match(content, /^# .+\n/);
      assert.ok(Buffer.byteLength(content) < 6000, path);
    }
  }
  assert.equal(titles.size, refs.length);
  const { guides } = await readDesignSkill({ paths: ["./guide/logo.md", "LOGO", "new-design"] });
  assert.deepEqual(
    guides.map((g) => g.path),
    ["guide/logo.md", "new-design.md"]
  );
  assert.deepEqual(await designHelp({ topic: "guide/logo.md" }), guides[0]);
});

test("guide requests cannot open arbitrary skill or workspace files", async () => {
  for (const path of [
    "../formicand-docs/SKILL.md",
    "../../AGENTS.md",
    "/tmp/execute.md",
    "unknown",
    "guide/../execute.md",
    ""
  ])
    await assert.rejects(readDesignSkill({ path }), /Unknown design reference/);
  await assert.rejects(readDesignSkill({ paths: [] }), /one to four/);
  await assert.rejects(readDesignSkill({ paths: Array(5).fill("execute") }), /one to four/);
  await assert.rejects(readDesignSkill({ path: "logo", paths: ["table"] }), /path or paths/);
});

test("each style is discoverable by composition and has independent art direction for an original design", () => {
  const index = designStyle({});
  assert.equal(index.styles.length, 63);
  assert.equal(index.palettes.length, 26);
  const styles = index.styles.map((name) => designStyle({ name }));
  for (const field of ["identity", "composition", "execution", "typeDirection", "imagery", "creativeRange"]) {
    assert.equal(new Set(styles.map((s) => s[field])).size, styles.length, field);
  }
  for (const s of styles) {
    assert.equal(index.compositions[s.name], s.composition);
    assert.ok(Buffer.byteLength(JSON.stringify(s)) < 11264, s.name);
    assert.ok(s.guides["new-design"]);
    assert.ok(s.options.fonts.includes(s.typography.heading.fontFamily));
    assert.ok(s.options.fonts.includes(s.typography.body.fontFamily));
    assert.equal(s.options.fonts.length, 73);
    assert.equal(s.example, undefined);
  }
  assert.ok(new Set(styles.map((s) => s.typography.heading.fontFamily)).size >= 40);
  assert.ok(new Set(styles.map((s) => s.typography.body.fontFamily)).size >= 25);
});

test("styles with an explicit empty imagery list advertise no selectable image and reject unsupported overrides", () => {
  for (const name of [
    "Centered Device Cascade",
    "Color Block Stack",
    "Gradient Prompt Stack",
    "Split Inverse Showcase"
  ]) {
    const style = designStyle({ name, params: { decorativeImagery: "Landscape Photography" } });
    assert.deepEqual(style.options.decorativeImagery, []);
    assert.deepEqual(style.ignoredParams, ["decorativeImagery"]);
  }
});

test("style params override available roles without mutating defaults or leaking values across styles", () => {
  const name = "Aerial Gravitas";
  const original = designStyle({ name });
  const tuned = designStyle({
    name,
    palette: "Warm Linen",
    params: {
      headings: "  space grotesk ",
      body: "Inter",
      data: "IBM Plex Mono",
      captions: "CHIVO",
      colorPalette: "electric cobalt",
      elevation: "Soft Cloud",
      decorativeImagery: "Landscape Photography",
      roundness: "Basic Roundness"
    }
  });
  assert.equal(tuned.colors.name, "Electric Cobalt");
  assert.equal(tuned.variables.accent.value, "#0062FF");
  assert.equal(tuned.elevation, "Soft Cloud");
  assert.notDeepEqual(tuned.shadowLayers, original.shadowLayers);
  assert.notEqual(tuned.imagery, original.imagery);
  assert.equal(tuned.params.decorativeImagery, "Landscape Photography");
  assert.equal(tuned.params.roundness, "Basic Roundness");
  assert.equal(tuned.typography.heading.fontFamily, "Space Grotesk");
  assert.equal(tuned.typography.section.fontFamily, "Space Grotesk");
  assert.equal(tuned.typography.body.fontFamily, "Inter");
  assert.equal(tuned.typography.caption.fontFamily, "Chivo");
  assert.equal(tuned.typography.data.fontFamily, "IBM Plex Mono");
  assert.equal(tuned.ignoredParams, undefined);
  const phone = designStyle({ name, topics: ["mobile-app"] });
  assert.ok(phone.typography.heading.fontSize < original.typography.heading.fontSize);
  const invalid = designStyle({
    name,
    params: { headings: "Fake", expression: "Inter", colorPalette: "Fake", constructor: "x" }
  });
  assert.deepEqual(invalid.ignoredParams, ["headings", "expression", "colorPalette", "constructor"]);
  assert.deepEqual(invalid.typography, original.typography);
  assert.deepEqual(invalid.colors, original.colors);
  assert.deepEqual(designStyle({ name }), original);
});

test("the note, selection, group and asset help work together on an editable board", async (t) => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "formicand-help-"));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const task = { workspaceRoot, taskId: "help", runId: "trial" };
  const { answers } = await designHelp({ topic: "note,group,editasset,selection" });
  const result = await executeDesign(task, { input: answers.map((a) => a.example).join("\n") });
  assert.equal(result.status, "saved", JSON.stringify(result));
  assert.match(result.output[0][0], /#1C5546/);
  assert.deepEqual(result.output[1][1], []);
  const { doc } = await readScene(task, result.artifactPath);
  assert.equal(doc.boards[0].layers[0].text, "Queue starts at the east door at noon.");
  assert.equal(doc.boards[1].layers.filter((l) => l.type === "ellipse").length, 2);
});

for (const path of ["execute", "scripts-and-shaders", "components", "table", "charts"]) {
  test("the " + path + " design reference runs unmodified on a new canvas", async (t) => {
    const { content } = await readDesignSkill({ path });
    const input = content.match(/\x60{3}js\n([\s\S]+?)\x60{3}/)?.[1];
    assert.ok(input);
    const workspaceRoot = await mkdtemp(join(tmpdir(), "formicand-guide-"));
    t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
    const task = { workspaceRoot, taskId: "guide", runId: "trial" };
    const result = await executeDesign(task, { input });
    assert.equal(result.status, "saved", JSON.stringify(result));
    assert.deepEqual(result.layoutIssues, []);
    const { doc } = await readScene(task, result.artifactPath);
    assert.ok(doc.boards.length);
    if (path === "charts") {
      const marks = doc.boards[0].layers.filter((l) => l.name === "Work" || l.name === "Rest");
      assert.deepEqual(
        marks.map((l) => l.width),
        [240, 120]
      );
    }
    if (path === "components") {
      assert.ok(doc.boards[0].layers.some((l) => l.text === "Evening tide"));
      assert.ok(doc.boards[1].layers.some((l) => l.text === "Beyond the breakwater"));
    }
  });
}
