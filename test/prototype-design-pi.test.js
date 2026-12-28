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
  "the model sees a scoped screenshot, an edit and a fresh crop of the same file",
  { ...browserTestOptions, timeout: 60000 },
  async (t) => {
    const runner = await sessionContextFixture(t, (body, step) => {
      function call(name, args) {
        return { name, arguments: args, callId: "check_" + step };
      }
      if (step === 1) return call("enable_tools", { groups: ["design"] });
      const { data, images } = response(body);
      if (step === 2)
        return call("design_style", {
          name: "Technical Console 1",
          topics: ["charts"],
          palette: "Electric Cobalt"
        });
      if (step === 3) {
        assert.equal(data.colors.accent, "#0062FF");
        return call("design_execute", {
          input: `Title('节点管理')
   home=Insert(page,{type:'frame',name:'概览',width:520,height:410,fill:'#CC2200'})
   detail=Insert(page,{type:'frame',name:'详情',width:480,height:360,fill:'#00AA22'})
   thumbnail=Insert(detail,{type:'rectangle',name:'预览',width:200,height:160,fill:'#0000FF'})
   TakeScreenshot([home,thumbnail])`
        });
      }
      const color = (image) =>
        Array.from(
          image.data.slice(
            4 * (Math.floor(image.height / 2) * image.width + Math.floor(image.width / 2)),
            4 * (Math.floor(image.height / 2) * image.width + Math.floor(image.width / 2)) + 3
          )
        );
      if (step === 4) {
        assert.equal(images.length, 2);
        assert.deepEqual(color(images[0]), [204, 34, 0]);
        assert.deepEqual(color(images[1]), [0, 0, 255]);
        assert.equal(data.screenshots[1].boardName, "详情");
        return call("design_execute", {
          input: "Update(thumbnail,{fill:'#FFCC99'}); TakeScreenshot([thumbnail],'detail')"
        });
      }
      assert.equal(images.length, 1);
      assert.deepEqual(color(images[0]), [255, 204, 153]);
      assert.equal(data.screenshots[0].detail, true);
      return { text: "检查完成。" };
    });
    await runner.launch("设计一份节点管理原型，检查截图并调整第二屏。", {
      launchEnv: { FORMICAND_SUPPORTS_IMAGES: "1" }
    });
    const files = await listTaskArtifacts({ workspaceRoot: runner.workspace, taskId: runner.taskId });
    assert.equal(files.length, 1);
    assert.ok(files[0].relativePath.endsWith(".prototype.json"));
  }
);
