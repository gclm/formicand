import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { listTaskArtifacts } from "../dist/src/workspace/artifact-store.js";
import { sessionContextFixture, withoutMainState } from "./fixtures/session-context-pi.mjs";

test(
  "Maestro discovers the design group, edits two boards and saves one design without image input",
  { timeout: 45000 },
  async (t) => {
    const runner = await sessionContextFixture(t, (body, step) => {
      const toolNames = body.tools.map((t) => t.function.name);
      function call(name, args) {
        return { name, arguments: args, callId: "design_call_" + step };
      }
      function result() {
        const { content } = body.messages.findLast((m) => m.role === "tool");
        return JSON.parse(
          withoutMainState(typeof content === "string" ? content : content.map((p) => p.text).join(""))
        );
      }

      const design = (input) => call("design_execute", { input });
      if (step === 1) {
        assert.ok(!toolNames.includes("design_execute"));
        return call("enable_tools", { groups: ["design"] });
      }
      assert.deepEqual(toolNames.filter((n) => n.startsWith("design_")).sort(), [
        "design_browser",
        "design_comments",
        "design_context",
        "design_document",
        "design_execute",
        "design_help",
        "design_read_skill",
        "design_style"
      ]);
      if (step === 2) return call("design_help", { topic: "icons", query: "layout-dashboard" });
      if (step === 3) {
        assert.ok(result().icons.includes("layout-dashboard"));
        return design(`Title('工作概览')
       home=Insert(page,{type:'frame',width:560,height:420,layout:'none',name:'概览'})
       go=Insert(home,{type:'button',text:'查看',icon:'layout-dashboard',x:20,y:20,focusBoard:'@details'})
       TakeScreenshot([home])`);
      }
      if (step === 4) {
        assert.equal(result().visualCheck, "unavailable");
        assert.equal(result().pending.length, 1);
        return design(
          "details=Insert(page,{type:'frame',width:340,height:420,name:'详情'}); Update(go,{x:120,text:'查看详情'})"
        );
      }
      if (step === 5) {
        assert.deepEqual(result().pending, []);
        return call("design_context", {});
      }
      assert.equal(result().boards.length, 2);
      return { text: "已完成工作概览。" };
    });
    await runner.launch("为工作概览设计两张画板，再把查看按钮向右移并改名。", {
      launchEnv: { FORMICAND_SUPPORTS_IMAGES: "0" }
    });
    assert.equal(runner.requests.length, 6);
    const files = await listTaskArtifacts({ workspaceRoot: runner.workspace, taskId: runner.taskId });
    assert.equal(files.length, 1);
    const doc = JSON.parse(
      await readFile(join(runner.workspace, runner.taskId, "artifacts", files[0].relativePath), "utf8")
    );
    const button = doc.boards[0].layers[0];
    assert.equal(button.x, 120);
    assert.equal(button.text, "查看详情");
    assert.equal(button.focusBoard, doc.boards[1].id);
    assert.equal(button.library, "lucide");
    assert.equal(files[0].relativePath, `prototypes/${doc.id}.formicand`);
  }
);
