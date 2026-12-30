import { createServer } from "node:http";
import { listenOnFixtureHttpPort } from "./fixtures/http-server.mjs";
import { profileId, providerConfig, providerCredentials } from "./model-provider-fixture.mjs";
import { createModelSettings } from "../dist/src/dashboard/model-settings.js";
import { readFormicandConfig } from "../dist/src/runtime/config.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { browserTestOptions } from "./browser-fixture.mjs";
import { sessionContextFixture, withoutMainState } from "./fixtures/session-context-pi.mjs";
import { listTaskArtifacts } from "../dist/src/workspace/artifact-store.js";
import { executeDesign, designContext } from "../dist/src/workspace/design.js";
import { reviewPrompt } from "../web/assets/prototype/messages.js";

const call = (name, args, step) => ({ name, arguments: args, callId: "design_" + step });
const result = (body) => {
  const tool = body.messages.findLast((m) => m.role === "tool");
  const text = typeof tool.content === "string" ? tool.content : tool.content.map((p) => p.text).join("");
  return withoutMainState(text);
};
const files = (runner) => listTaskArtifacts({ workspaceRoot: runner.workspace, taskId: runner.taskId });
const screenshot = (body) => {
  const image = body.messages
    .slice(body.messages.findLastIndex((m) => m.role === "tool"))
    .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    .find((p) => p.type === "image_url");
  return PNG.sync.read(Buffer.from(image.image_url.url.split(",")[1], "base64"));
};

test(
  "design skill leads from a chart brief to an editable ring in the saved screenshot",
  {
    ...browserTestOptions,
    timeout: 60000
  },
  async (t) => {
    let arc;
    const runner = await sessionContextFixture(t, (body, step) => {
      if (step === 1) return call("load_skill", { name: "prototype-design" }, step);
      const data = JSON.parse(result(body));
      switch (step) {
        case 2:
          assert.match(data.content, /design_style\(\{topics/);
          return call("design_style", { topics: ["web-app", "charts"] }, step);
        case 3:
          assert.ok(data.recommendations.some((s) => s.name === "Technical Phosphor 4"));
          assert.ok(data.guides["new-design"] && data.guides.charts);
          return call("design_help", { topic: "ellipse,paints" }, step);
        case 4:
          assert.ok(data.answers[0].fields.includes("innerRadius"));
          assert.ok(data.answers[1].types.strokeAlignment.includes("inner"));
          return call(
            "design_execute",
            {
              input: data.answers[0].example + "\nTakeScreenshot([Names(page).named.Charge],'detail')"
            },
            step
          );
        case 5: {
          assert.equal(data.status, "saved", JSON.stringify(data));
          arc = data.named["Charge arc"];
          assert.ok(arc);
          const png = screenshot(body);
          function rgb(x, y) {
            const i =
              4 * (Math.floor((y * png.height) / 180) * png.width + Math.floor((x * png.width) / 180));
            return png.data.subarray(i, i + 3).toString("hex");
          }
          assert.equal(rgb(155, 90), "79e3a5");
          assert.equal(rgb(58, 34), "24473b");
          assert.equal(rgb(90, 50), "0b211b");
          return call("design_context", {}, step);
        }
        case 6:
          assert.equal(data.named["Charge arc"], arc);
          return { text: "已检查电量环。" };
        default:
          throw Error("Unexpected step " + step);
      }
    });
    await runner.launch("画一张显示 82% 电量的仪表，检查截图。", {
      launchEnv: { FORMICAND_SUPPORTS_IMAGES: "1" }
    });
    assert.equal((await files(runner)).length, 1);
  }
);

test(
  "bundled skill exposes compact design tools, edits and verifies a four-board portfolio in one current file",
  { ...browserTestOptions, timeout: 65000 },
  async (t) => {
    let editId;
    const runner = await sessionContextFixture(t, async (body, step) => {
      if (step === 1) return call("load_skill", { name: "prototype-design" }, step);
      const tools = body.tools.filter((t) => t.function.name.startsWith("design_")).map((t) => t.function);
      assert.deepEqual(tools.map((t) => t.name).sort(), [
        "design_browser",
        "design_context",
        "design_document",
        "design_execute",
        "design_help",
        "design_read_skill",
        "design_style"
      ]);
      assert.ok(Buffer.byteLength(JSON.stringify(tools)) < 6500);
      const data = JSON.parse(result(body));
      const run = (input) => call("design_execute", { input }, step);
      switch (step) {
        case 2:
          assert.match(data.content, /TakeScreenshot/);
          return call(
            "design_style",
            { name: "Technical Console 1", topics: ["charts"], palette: "Electric Cobalt" },
            step
          );
        case 3:
          assert.equal(data.variables.accent.value, "#0062FF");
          assert.ok(data.typography.heading.lineHeightPx);
          assert.equal(data.typography.readout.fontFamily, "IBM Plex Mono");
          return run(`Title('知遥');home=Insert(page,{type:'frame',name:'首页',width:480,height:300,padding:40,gap:12,layout:'vertical'})
        Insert(home,{type:'text',content:'知遥',fontSize:30})
        next=Insert(home,{type:'button',text:'下一案例',icon:'arrow-right',iconPosition:'right',focusBoard:'@atlas'})
        TakeScreenshot([next],'detail')`);
        case 4: {
          assert.equal(data.status, "saved", JSON.stringify(data));
          assert.equal(data.pending[0].target, "@atlas");
          assert.equal(data.named.首页, data.refs.home);
          assert.equal((await files(runner)).length, 1);
          const png = screenshot(body);
          assert.equal(png.width, data.screenshots[0].width);
          assert.ok(png.width > 100 && png.width < 180);
          return run(
            "atlas=Insert(page,{type:'frame',name:'Atlas',width:480,height:300}); back=Insert(bad,{type:'button',text:'返回',focusBoard:home})"
          );
        }
        case 5:
          assert.equal(data.status, "rolled_back");
          editId = data.editId;
          return call("design_execute", { editId, edits: [{ find: "bad", replace: "atlas" }] }, step);
        case 6:
          assert.equal(data.saved, true);
          assert.deepEqual(data.pending, []);
          return run(`for (const name of ['Forma','Tide']) { const b=Insert(page,{type:'frame',name,width:480,height:300}); Insert(b,{type:'text',content:name}) }
          Play(home,[{click:next,expect:{board:atlas}},{click:back,expect:{board:home},shot:true}])
          TakeScreenshot([atlas],'full')`);
        case 7:
          assert.equal(data.play[0].status, "passed", JSON.stringify(data));
          assert.deepEqual(
            data.screenshots.map(({ image, mode, step }) => [image, mode, step]),
            [
              [1, "initial", undefined],
              [2, "played", 2]
            ]
          );
          assert.equal(
            body.messages
              .slice(body.messages.findLastIndex((m) => m.role === "tool"))
              .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
              .filter((p) => p.type === "image_url").length,
            2
          );
          assert.equal((await files(runner)).length, 1);
          return call("design_context", {}, step);
        case 8:
          assert.equal(data.boards.length, 4);
          assert.equal(data.saved, true);
          assert.ok(data.refs.home);
          return { text: "已完成知遥的四个画板，验证了详情与返回。" };
        default:
          throw Error("Unexpected phase " + step + " " + JSON.stringify(data).slice(0, 360));
      }
    });
    await runner.launch("制作知遥的四个画板，检查首个案例的往返路径。", {
      launchEnv: { FORMICAND_SUPPORTS_IMAGES: "1" }
    });
    const artifacts = await files(runner);
    assert.equal(artifacts.length, 1, JSON.stringify(artifacts));
    assert.match(artifacts[0].relativePath, /^prototypes\/[a-f0-9]{20}\.formicand$/);
    assert.equal(artifacts[0].displayName, "知遥");
    assert.equal(artifacts[0].boardCount, 4);
    const doc = JSON.parse(
      await readFile(join(runner.workspace, runner.taskId, "artifacts", artifacts[0].relativePath), "utf8")
    );
    assert.equal(doc.format, "formicand.design/2");
    assert.equal(doc.boards[0].layers[1].focusBoard, doc.boards[1].id);
  }
);

test(
  "Pi rejects malformed and schema-invalid design arguments without replaying a large payload",
  { timeout: 50000 },
  async (t) => {
    const input = "Title('invalid');" + "x".repeat(52000);
    const runner = await sessionContextFixture(t, (body, step) => {
      if (step === 1) return call("enable_tools", { groups: ["design"] }, step);
      if (step === 2)
        return { ...call("design_execute", {}, step), rawArguments: JSON.stringify({ input }) + "!" };
      const text = result(body);
      assert.ok(Buffer.byteLength(text) < 1800, "error length " + Buffer.byteLength(text));
      assert.ok(!JSON.stringify(body.messages).includes("x".repeat(800)), "input echoed into model history");
      if (step === 3) {
        assert.match(text, /Invalid arguments|Invalid design|JSON/);
        return call("design_execute", { input, wrong: true }, step);
      }
      if (step === 4) {
        assert.match(text, /Invalid arguments|Invalid design/);
        return call(
          "design_execute",
          {
            input:
              "home=Insert(page,{type:'frame',name:'Clean',width:420,height:210}); Insert(home,{type:'text',content:'OK'})"
          },
          step
        );
      }
      assert.equal(step, 5);
      assert.equal(JSON.parse(text).status, "saved");
      return { text: "修正后创建成功。" };
    });
    await runner.launch("检查设计参数恢复。");
    assert.equal((await files(runner)).length, 1);
    const transcript = JSON.stringify(await runner.history());
    assert.ok(!transcript.includes("x".repeat(800)), "rejected arguments persisted in session");
  }
);

test(
  "Pi keeps a failed long script for exact patch recovery without resending the script to the model",
  { timeout: 50000 },
  async (t) => {
    const marker = "SAMPLE_UNRELATED_RECORD_".repeat(600);
    const runner = await sessionContextFixture(t, async (body, step) => {
      if (step === 1) return call("enable_tools", { groups: ["design"] }, step);
      if (step === 2)
        return call(
          "design_execute",
          {
            input: `/*${marker}*/
      home=Insert(page,{type:'frame',name:'Patch',width:480,height:200})
      Insert(home,{type:'rectangle',height:40,width:badWidth})`
          },
          step
        );
      assert.ok(
        !JSON.stringify(body.messages).includes(marker.slice(0, 500)),
        "full script returned to model"
      );
      const data = JSON.parse(result(body));
      if (step === 3) {
        assert.equal(data.status, "rolled_back");
        assert.match(data.near, /badWidth/);
        const archived = body.messages.findLast((m) => m.tool_calls)?.tool_calls[0];
        assert.equal(JSON.parse(archived.function.arguments).input, undefined);
        assert.doesNotMatch(JSON.stringify(body.messages), /byte design call/);
        assert.equal(data.errors[0].line, 3);
        return call(
          "design_execute",
          { editId: data.editId, edits: [{ find: "badWidth", replace: "200" }] },
          step
        );
      }
      assert.equal(step, 4);
      assert.equal(data.status, "saved", JSON.stringify(data));
      assert.equal(data.created, 2);
      return { text: "修复成功。" };
    });
    await runner.launch("修复长脚本中的字段。");
    assert.equal((await files(runner)).length, 1);
    assert.ok(
      JSON.stringify(await runner.history()).includes(marker),
      "original script available in local session"
    );
  }
);

test(
  "Pi immediately saves an unfinished board and does not intercept settlement",
  { ...browserTestOptions, timeout: 55000 },
  async (t) => {
    const runner = await sessionContextFixture(t, async (body, step) => {
      if (step === 1) return call("enable_tools", { groups: ["design"] }, step);
      if (step === 2)
        return call(
          "design_execute",
          {
            input:
              "home=Insert(page,{type:'frame',name:'Home',width:420,height:200}); Insert(home,{type:'button',text:'Next',focusBoard:'@detail'})"
          },
          step
        );
      if (step === 3) {
        assert.equal(JSON.parse(result(body)).pending.length, 1);
        return { text: "已画首页。" };
      }
      throw new Error("A pending link must not create an extra model turn");
    });
    await runner.launch("做首页和详情，按钮连接详情。");
    const artifacts = await files(runner);
    assert.equal(artifacts.length, 1, JSON.stringify(artifacts));
    assert.equal(artifacts[0].boardCount, 1);
    assert.equal(runner.requests.length, 3);
  }
);

test("malformed provider arguments never escape into design stream summaries or conversation snapshots", async () => {
  const { viewRuntimeEvent, viewConversationMessage } =
    await import("../dist/src/runtime/conversation-history.js");
  const raw = "z".repeat(52000);
  for (const name of ["design_help", "design_execute", "design_context", "design_style"]) {
    const toolCall = {
      type: "toolCall",
      name,
      id: "id",
      arguments: { input: raw },
      argumentsError: "Invalid JSON at position 12345\n\nReceived arguments:\n" + raw
    };
    const stream = viewRuntimeEvent({
      type: "runtime_event",
      payload: { type: "message_update", assistantMessageEvent: { type: "toolcall_end", toolCall } }
    });
    const compact = stream.payload.assistantMessageEvent.toolCall;
    assert.deepEqual(compact.arguments, {});
    assert.match(compact.argumentsError, /position 12345/);
    assert.match(compact.argumentsError, /52000 bytes/);
    const message = { role: "assistant", content: [toolCall] };
    assert.deepEqual(viewConversationMessage(message).content[0], compact);
    assert.deepEqual(
      viewRuntimeEvent({ type: "runtime_event", payload: { type: "message_end", message } }).payload.message
        .content[0],
      compact
    );
    assert.equal(toolCall.arguments.input, raw);
    assert.ok(JSON.stringify(compact).length < 800);
  }
});

test(
  "Pi follows comments across a change in the same file and rejects an out-of-scope edit atomically",
  { timeout: 60000 },
  async (t) => {
    const bounds = { x: 12, y: 18, width: 180, height: 54 };
    const runner = await sessionContextFixture(t, async (body, step) => {
      const run = (input) => call("design_execute", { input }, step);
      if (step === 1) return call("enable_tools", { groups: ["design"] }, step);
      if (step === 2) return call("design_context", {}, step);
      const data = JSON.parse(result(body));
      if (step === 3) {
        assert.equal(data.doc, start.doc);
        assert.deepEqual(data.editableBoards, ["atlas"]);
        assert.deepEqual(data.selection, [{ boardId: "atlas", layerId: "title", bounds, exists: true }]);
        return run("Update('title',{content:'改到一半'});Update('intro',{content:'不应改动'})");
      }
      if (step === 4) {
        assert.equal(data.errors[0].code, "review_scope");
        return run("Print(Get('title').content,Get('intro').content);Update('title',{content:'按月统计'})");
      }
      assert.equal(data.status, "saved", JSON.stringify(data));
      assert.deepEqual(data.output, [["图表", "最新版首页"]]);
      return { text: "已按批注调整 Atlas 标题。" };
    });
    const task = { workspaceRoot: runner.workspace, taskId: runner.taskId, runId: runner.runId };
    const start = await executeDesign(task, {
      input: `
  const home=Insert(page,{type:'frame',id:'home',name:'首页',width:500,height:300})
  Insert(home,{type:'text',id:'intro',content:'原首页'})
  const atlas=Insert(page,{type:'frame',id:'atlas',name:'Atlas',width:500,height:300})
  Insert(atlas,{type:'text',id:'title',content:'图表'})`
    });
    assert.equal(start.status, "saved", JSON.stringify(start));
    const base = start;
    const latest = await executeDesign(task, { input: "Update('intro',{content:'最新版首页'})" });
    assert.equal(latest.artifactId, base.artifactId);
    const read = async (path) =>
      JSON.parse(await readFile(join(runner.workspace, runner.taskId, "artifacts", path), "utf8"));
    const previous = await read(latest.artifactPath);
    await runner.launch(
      reviewPrompt({ path: base.artifactPath, id: base.doc, title: base.displayName }, [
        { boardId: "atlas", board: "Atlas", layerId: "title", target: "标题", bounds, text: "改为按月统计" }
      ])
    );
    const entries = await files(runner);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].artifactId, base.artifactId);
    const doc = await read(base.artifactPath);
    assert.deepEqual(doc.boards[0], previous.boards[0]);
    assert.equal(doc.boards[1].layers[0].text, "按月统计");
  }
);

test("history keeps the last saved receipt on interruption and coalesces it with a complete result", async () => {
  const { settledRuntimeEvents } = await import("../dist/src/runtime/conversation-history.js");
  const records = [];
  const push = (type, call, props) =>
    records.push({
      type: "runtime_event",
      agentId: "main",
      runId: "r",
      payload: { type, toolName: "design_execute", toolCallId: call, ...props }
    });
  const info = (doc, sha256) => ({
    details: {
      doc,
      saved: true,
      sha256,
      artifactPath: "prototypes/" + doc + ".formicand",
      artifactId: doc
    }
  });
  const a = "a".repeat(20),
    b = "b".repeat(20);
  push("tool_execution_update", "first", { partialResult: info(a, "early") });
  push("tool_execution_update", "first", { partialResult: info(a, "late") });
  push("tool_execution_update", "second", { partialResult: info(b, "drafting") });
  push("tool_execution_end", "second", { result: info(b, "final") });
  push("tool_execution_end", "first", { isError: true });
  push("agent_end");
  const saved = settledRuntimeEvents(records).flatMap(
    ({ payload: p }) => (p.partialResult ?? p.result)?.details?.sha256 ?? []
  );
  assert.deepEqual(saved, ["late", "final"]);
});

test(
  "Pi splits a truncated design call and can reuse a saved helper after history compaction",
  { timeout: 50000 },
  async (t) => {
    let saved;
    const runner = await sessionContextFixture(t, (body, step) => {
      if (step === 1) return call("enable_tools", { groups: ["design"] }, step);
      if (step === 2)
        return call(
          "design_execute",
          {
            input:
              "home=Insert(page,{name:'Gallery',width:400,height:160}); function heading(board,title){Insert(board,{type:'text',content:title})}\n//" +
              "padding".repeat(800)
          },
          step
        );
      if (step === 3) {
        saved = JSON.parse(result(body));
        assert.equal(saved.status, "saved");
        return {
          ...call("design_execute", { input: "Delete(home); // incomplete operation" }, step),
          finishReason: "length"
        };
      }
      if (step === 4) {
        const notice = result(body);
        assert.match(notice, /not executed/i);
        assert.match(notice, /split.*section/i);
        const context = JSON.stringify(body.messages);
        assert.doesNotMatch(context, /incomplete operation|Re-issue the tool call|paddingpaddingpadding/);
        assert.match(context, /heading\(board,\s*title\)/);
        return call("design_execute", { input: "heading(home,'Part one')" }, step);
      }
      assert.equal(step, 5);
      const finished = JSON.parse(result(body));
      assert.equal(finished.status, "saved");
      assert.equal(finished.doc, saved.doc);
      assert.equal(finished.created, 1);
      return { text: "Saved the first section." };
    });
    await runner.launch("Draw a gallery in small sections.");
    assert.equal(runner.requests.length, 5);
    assert.equal((await files(runner)).length, 1);
  }
);

test("Pi keeps its saved file on provider length and resumes in place", { timeout: 50000 }, async (t) => {
  const runner = await sessionContextFixture(t, async (body, step) => {
    if (step === 1) return call("enable_tools", { groups: ["design"] }, step);
    if (step === 2)
      return call(
        "design_execute",
        {
          input:
            "demo=Insert(page,{type:'frame',name:'Experiment',width:400,height:160}); Insert(demo,{type:'text',content:'Draft'})"
        },
        step
      );
    if (step === 3) return { text: "Preparing the next panel…", finishReason: "length" };
    throw Error("Saving must not trigger extra model calls");
  });
  await runner.launch("Make two small boards.");
  const artifacts = await files(runner);
  assert.equal(artifacts.length, 1);
  const task = { workspaceRoot: runner.workspace, taskId: runner.taskId, runId: runner.runId };
  assert.equal(runner.requests.length, 3);
  const resumed = await executeDesign(
    { ...task, runId: "new-run" },
    {
      input:
        "Update(demo,{name:'Finished'}); second=Insert(page,{type:'frame',name:'More',width:400,height:160})"
    }
  );
  assert.equal(resumed.artifactId, artifacts[0].artifactId);
  assert.deepEqual(
    (await designContext(task)).boards.map((b) => b.name),
    ["Finished", "More"]
  );
});

test("a truncated answer stops with the design still available", { timeout: 50000 }, async (t) => {
  const runner = await sessionContextFixture(t, async (_body, step) => {
    if (step === 1) return call("enable_tools", { groups: ["design"] }, step);
    if (step === 2)
      return call(
        "design_execute",
        { input: "Insert(page,{type:'frame',name:'Lab',width:400,height:160})" },
        step
      );
    assert.ok(step <= 4);
    return { text: "A partial answer", finishReason: "length" };
  });
  await runner.launch("Draft before delivery.");
  assert.equal((await files(runner)).length, 1);
  const state = await designContext({
    workspaceRoot: runner.workspace,
    taskId: runner.taskId,
    runId: runner.runId
  });
  assert.equal(state.saved, true);
  assert.equal(state.boards[0].name, "Lab");
});

test(
  "resident Pi reads the selected Images connection per design call and does not send the chat key",
  { timeout: 40000 },
  async (t) => {
    const requests = [];
    const server = createServer(async (req, res) => {
      let data = "";
      for await (const chunk of req) data += chunk;
      requests.push({ url: req.url, model: JSON.parse(data).model, key: req.headers.authorization });
      if (requests.length === 3) {
        res.writeHead(429, { "content-type": "application/json", "x-request-id": "req_fixture_123" });
        res.end(
          JSON.stringify({
            error: {
              code: "api_key_spend_limit_exceeded",
              type: "insufficient_quota",
              message: "API key spend limit exceeded for " + req.headers.authorization
            }
          })
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      const png = new PNG({ width: 40, height: 24, fill: true });
      res.end(JSON.stringify({ data: [{ b64_json: PNG.sync.write(png).toString("base64") }] }));
    });
    const port = await listenOnFixtureHttpPort(server);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const entries = ["alpha", "beta"].map((id) => ({
      id,
      baseUrl: "http://127.0.0.1:" + port + "/" + id + "/v1",
      model: "image-" + id,
      apiKey: "private-" + id
    }));
    const config = { ...providerConfig(entries), imageModel: { profileId: profileId(entries[0]) } };
    for (const provider of config.modelProviders.providers) delete provider.apiKey;
    const runner = await sessionContextFixture(
      t,
      async (body, step) => {
        if (step === 1) return call("load_skill", { name: "prototype-design" }, step);
        if (step === 2)
          return call(
            "design_execute",
            { input: "const home=Insert(page,{width:400,height:320}); Generate('ai',home,'day sky')" },
            step
          );
        const data = JSON.parse(result(body));
        assert.equal(data.saved, true, JSON.stringify(data));
        assert.equal(data.mediaPending, 0, JSON.stringify(data));
        assert.doesNotMatch(JSON.stringify(body), /private-(alpha|beta)/);
        if (step === 3) {
          const settings = createModelSettings(runner.root, readFormicandConfig(runner.root, {}));
          await settings.saveImage({ profileId: profileId(entries[1]) });
          return call("design_execute", { input: "Generate('ai',home,'night sky')" }, step);
        }
        if (step === 4) return call("design_execute", { input: "Generate('ai',home,'clouds')" }, step);
        const [failed] = data.images;
        assert.equal(failed.status, "failed");
        assert.equal(failed.provider, "image-beta");
        assert.equal(failed.diagnostic.code, "api_key_spend_limit_exceeded");
        assert.equal(failed.diagnostic.type, "insufficient_quota");
        assert.equal(failed.diagnostic.requestId, "req_fixture_123");
        assert.deepEqual(data.failedReplacements[0].diagnostic, failed.diagnostic);
        return { text: "好了" };
      },
      { config }
    );
    // The dashboard and its child Pi must see the same isolated configuration,
    // even when the test runner supplies a different FORMICAND_CONFIG.
    const previous = process.env.FORMICAND_CONFIG;
    process.env.FORMICAND_CONFIG = join(runner.root, "config.json");
    t.after(() => {
      if (previous === undefined) delete process.env.FORMICAND_CONFIG;
      else process.env.FORMICAND_CONFIG = previous;
    });
    await writeFile(join(runner.root, "credentials.json"), JSON.stringify(providerCredentials(entries)));
    await runner.launch("制作带有封面照片的设计稿");
    assert.equal(runner.requests.length, 5);
    assert.deepEqual(
      requests,
      [...entries, entries[1]].map((entry) => ({
        url: "/" + entry.id + "/v1/images/generations",
        model: entry.model,
        key: "Bearer " + entry.apiKey
      }))
    );
    assert.equal((await files(runner)).length, 1);
  }
);

test(
  "Main shares the operated browser page with design import and visual comparison",
  { ...browserTestOptions, timeout: 60000 },
  async (t) => {
    let visits = 0;
    const server = createServer((req, res) => {
      if (req.url === "/") visits++;
      res.setHeader("content-type", "text/html;charset=utf-8");
      res.end(
        '<body style="margin:0"><div id="swatch" style="width:160px;height:80px;background:#000"></div><button onclick="document.getElementById(\'swatch\').style.background=\'#234567\'">Change</button>'
      );
    });
    const port = await listenOnFixtureHttpPort(server);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    let pageId, compared;
    const runner = await sessionContextFixture(t, async (body, step) => {
      if (step === 1) return call("enable_tools", { groups: ["design", "browser"] }, step);
      if (step === 2)
        return call("browser_open", { url: "http://127.0.0.1:" + port + "/", observation: "none" }, step);
      if (step === 3) {
        pageId = JSON.parse(result(body)).pageId;
        assert.ok(pageId);
        return call(
          "browser_act",
          {
            pageId,
            action: { type: "click", target: { kind: "role", role: "button", name: "Change" } },
            observation: "none"
          },
          step
        );
      }
      if (step === 4)
        return call("design_browser", { action: "return-element", pageId, selector: "#swatch" }, step);
      if (step === 5) {
        const reference = JSON.parse(result(body));
        assert.equal(reference.pageId, pageId);
        assert.equal(reference.elements[0].background.toLowerCase(), "#234567ff");
        return call("design_browser", { action: "return-screenshot", pageId, selector: "#swatch" }, step);
      }
      if (step === 6) {
        const png = screenshot(body);
        assert.equal(png.width, 160);
        assert.equal(png.height, 80);
        const target = JSON.stringify({ pageId, selector: "#swatch" });
        return call(
          "design_execute",
          {
            input:
              "snapshot=ScreenshotWeb(page," +
              target +
              ");tile=ImportWeb(page," +
              target +
              "); board=Insert(page,{width:160,height:80,fill:'#234567'}); CompareWeb(board," +
              target +
              ")"
          },
          step
        );
      }
      assert.equal(step, 7);
      compared = JSON.parse(result(body));
      return { text: "已核对切换后的色块。" };
    });
    await runner.launch("切换网页色块，导入并对比设计稿。", {
      launchEnv: { FORMICAND_SUPPORTS_IMAGES: "1" }
    });
    assert.equal(compared?.status, "saved", JSON.stringify(compared));
    assert.equal(compared.web[0].pageId, pageId);
    assert.equal(compared.web[0].layers, 1);
    assert.equal(compared.web[1].pageId, pageId);
    assert.equal(compared.comparisons[0].mismatches, 0);
    assert.equal(compared.comparisons[0].status, "passed");
    assert.equal(visits, 1);
  }
);

test(
  "Pi reads guides, opens a named design and reopens the same saved file",
  { timeout: 40000 },
  async (t) => {
    const section = "// section annotation for the next edit\n".repeat(130);
    let doc,
      finished = false;
    const runner = await sessionContextFixture(t, async (body, step) => {
      if (step === 1) return call("enable_tools", { groups: ["design"] }, step);
      if (step === 2)
        return call("design_read_skill", { paths: ["guide/components.md", "formicand-schema.md"] }, step);
      const data = JSON.parse(result(body));
      switch (step) {
        case 3:
          assert.deepEqual(
            data.guides.map((g) => g.path),
            ["guide/components.md", "formicand-schema.md"]
          );
          return call("design_document", { action: "new", name: "Field guide" }, step);
        case 4:
          doc = data.doc;
          return call(
            "design_execute",
            {
              doc,
              input:
                section +
                "frame=Insert(page,{width:300,height:240,name:'Sample'}); label=Insert(frame,{type:'text',content:'Note'})"
            },
            step
          );
        case 5:
          assert.equal(data.doc, doc);
          assert.ok(
            JSON.parse(
              body.messages.findLast((m) => m.tool_calls).tool_calls[0].function.arguments
            ).input.startsWith(section)
          );
          assert.ok(data.refs.label);
          return call("design_document", { action: "save", doc }, step);
        case 6:
          assert.equal(data.title, "Field guide");
          return call("design_document", { action: "close", doc }, step);
        case 7:
          assert.equal(data.closed, true);
          return call("design_document", { action: "open", doc }, step);
        case 8:
          assert.equal(data.doc, doc);
          finished = true;
          return { text: "The saved design is open again." };
        default:
          throw Error("Unexpected step " + step);
      }
    });
    await runner.launch("Read the component guide, create the Field guide design and reopen it.");
    assert.equal(finished, true);
    assert.equal((await files(runner)).length, 1);
  }
);
