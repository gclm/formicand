import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { listTaskArtifacts } from "../dist/src/workspace/artifact-store.js";
import { sessionContextFixture, withoutMainState } from "./fixtures/session-context-pi.mjs";

test(
  "Maestro discovers the design group, publishes an OpenPencil scene and revises it in place as a new artifact",
  { timeout: 45000 },
  async (t) => {
    let first, next;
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
      if (step === 1) {
        assert.ok(!toolNames.includes("design_prototype"));
        return call("enable_tools", { groups: ["design"] });
      }
      assert.ok(toolNames.includes("design_prototype"));
      if (step === 2)
        return call("design_prototype", {
          action: "create",
          title: "工作概览",
          boards: [
            {
              id: "work",
              name: "概览",
              width: 560,
              height: 420,
              layers: [
                {
                  id: "item",
                  type: "button",
                  text: "查看",
                  x: 10,
                  y: 10,
                  width: 140,
                  height: 40,
                  focusBoard: "details"
                }
              ]
            },
            { id: "details", name: "详情", width: 340, height: 420, layers: [] }
          ]
        });
      if (step === 3) {
        first = result();
        assert.equal(first.version, 1);
        return call("design_prototype", {
          action: "inspect",
          artifactPath: first.artifactPath,
          boardId: "work"
        });
      }
      if (step === 4) {
        const doc = result();
        assert.equal(doc.boards.length, 1);
        assert.equal(doc.boards[0].layers[0].id, "item");
        return call("design_prototype", {
          action: "revise",
          artifactPath: doc.artifactPath,
          changes: [{ id: "item", text: "查看详情", x: 24 }]
        });
      }
      assert.equal(step, 5);
      next = result();
      return { text: `[${next.displayName}](<${next.absolutePath}>)` };
    });
    await runner.launch("为工作概览设计两张画板，再把查看按钮向右移并改名。");
    assert.equal(runner.requests.length, 5);
    assert.equal(next.id, first.id);
    assert.equal(next.version, 2);
    const files = await listTaskArtifacts({ workspaceRoot: runner.workspace, taskId: runner.taskId });
    assert.deepEqual(files.map((f) => f.relativePath).sort(), [first.artifactPath, next.artifactPath]);
    const read = async (ref) => JSON.parse(await readFile(ref.absolutePath, "utf8"));
    const original = await read(first);
    const revised = await read(next);
    assert.equal(original.boards[0].layers[0].x, 10);
    assert.equal(revised.boards[0].layers[0].text, "查看详情");
    assert.deepEqual(revised.boards[1], original.boards[1]);
  }
);
