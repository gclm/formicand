import assert from "node:assert/strict";
import { test } from "node:test";
import { PNG } from "pngjs";
import { browserTestOptions } from "./browser-fixture.mjs";
import { sessionContextFixture, withoutMainState } from "./fixtures/session-context-pi.mjs";
import { listTaskArtifacts } from "../dist/src/workspace/artifact-store.js";

function response(body) {
  const i = body.messages.findLastIndex((m) => m.role === "tool");
  const { content } = body.messages[i];
  const text = typeof content === "string" ? content : content.map((p) => p.text).join("");
  const urls = body.messages
    .slice(i)
    .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    .filter((p) => p.type === "image_url")
    .map((p) => p.image_url.url);
  assert.doesNotMatch(text, /data:image/);
  return {
    data: JSON.parse(withoutMainState(text)),
    images: urls.map((url) => {
      assert.match(url, /^data:image\/png;base64,/);
      return PNG.sync.read(Buffer.from(url.split(",")[1], "base64"));
    })
  };
}

test(
  "the bundled prototype skill enables Maestro, which sees real overview, crop and revision pixels",
  { ...browserTestOptions, timeout: 60000 },
  async (t) => {
    let path;
    const runner = await sessionContextFixture(t, (body, step) => {
      const design = (args) => ({ name: "design_prototype", arguments: args, callId: "prototype_" + step });
      if (step === 1) {
        assert.match(JSON.stringify(body.messages), /prototype-design/);
        return { name: "load_skill", arguments: { name: "prototype-design" }, callId: "activate" };
      }
      assert.ok(body.tools.some((t) => t.function.name === "design_prototype"));
      const { data, images } = response(body);
      if (step === 2) {
        assert.match(data.content, /screenshot/);
        return design({
          action: "style",
          style: "Technical Console 1",
          topics: ["web-app", "charts"],
          palette: "Electric Cobalt"
        });
      }
      if (step === 3) {
        assert.ok(data.guides.charts.length);
        assert.equal(data.colors.accent, "#0062FF");
        return design({
          action: "create",
          title: "节点管理",
          boards: [
            {
              id: "hosts",
              name: "节点",
              width: 640,
              height: 320,
              x: -800,
              y: -320,
              layers: [
                {
                  id: "heading",
                  type: "text",
                  text: "主机 Node 07",
                  x: 30,
                  y: 20,
                  widthMode: "hug",
                  heightMode: "hug",
                  ...data.typography.heading
                },
                {
                  id: "group",
                  type: "frame",
                  x: 60,
                  y: 90,
                  width: 400,
                  height: 164,
                  fill: "#eeeeee",
                  radius: 10
                },
                {
                  id: "value",
                  type: "frame",
                  parent: "group",
                  x: 12,
                  y: 32,
                  width: 240,
                  height: 80,
                  fill: data.colors.accent
                },
                {
                  id: "symbol",
                  type: "icon",
                  parent: "value",
                  library: "lucide",
                  icon: "server",
                  x: 20,
                  y: 18,
                  width: 32,
                  height: 32,
                  fill: "#fff"
                },
                {
                  id: "status",
                  type: "icon",
                  parent: "value",
                  library: "Material Symbols Rounded",
                  icon: "check_circle",
                  x: 84,
                  y: 18,
                  width: 32,
                  height: 32,
                  fill: "#fff"
                }
              ]
            },
            { id: "next", name: "状态", width: 320, height: 160, x: 0, y: -320, fill: "#00aa55", layers: [] }
          ]
        });
      }
      assert.equal(images.length, 2, data.visualCheck);
      if (step === 4) {
        path = data.artifactPath;
        assert.equal(data.version, 1);
        assert.equal(data.screenshots[1].nodeId, "hosts");
        assert.deepEqual(
          images.map((img) => [img.width, img.height]),
          [
            [400, 115],
            [640, 320]
          ]
        );
        return design({ action: "screenshot", artifactPath: path, nodeIds: ["value", "next"], detail: true });
      }
      const rgb = (image, x, y) => [
        ...image.data.subarray(4 * (y * image.width + x), 4 * (y * image.width + x) + 3)
      ];
      if (step === 5) {
        assert.equal(data.artifactId, undefined);
        assert.deepEqual(
          images.map((img) => [img.width, img.height]),
          [
            [240, 80],
            [320, 160]
          ]
        );
        assert.deepEqual(rgb(images[0], 200, 40), [0, 98, 255]);
        for (const left of [20, 84]) {
          let pixels = 0;
          for (let y = 18; y < 50; y++)
            for (let x = left; x < left + 32; x++) if (rgb(images[0], x, y)[0] > 90) pixels++;
          assert.ok(pixels > 15, "the crop must include the loaded icon");
        }
        assert.deepEqual(rgb(images[1], 10, 10), [0, 170, 85]);
        return design({ action: "revise", artifactPath: path, changes: [{ id: "next", fill: "#f0aabb" }] });
      }
      assert.equal(step, 6);
      assert.equal(data.version, 2);
      assert.equal(data.screenshots[1].nodeId, "next");
      assert.deepEqual(rgb(images[1], 10, 10), [240, 170, 187]);
      return { text: "已检查两版。" };
    });
    await runner.launch("设计一份节点管理原型，检查截图并调整第二屏。", {
      launchEnv: { FORMICAND_SUPPORTS_IMAGES: "1" }
    });
    assert.equal(runner.requests.length, 6);
    const files = await listTaskArtifacts({ workspaceRoot: runner.workspace, taskId: runner.taskId });
    assert.equal(files.length, 2);
    assert.ok(files.every((file) => file.relativePath.endsWith(".prototype.json")));
  }
);
