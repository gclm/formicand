import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { presentToolCall } from "../web/assets/tool-presentation.js";
import { toolDetailsBody } from "../web/assets/ui/tool-details.js";
import { toolLabel } from "../scripts/browser-handoff/extension/tool-labels.js";

const text = (text, details) => ({ content: [{ type: "text", text }], details });
const json = (data) => text(JSON.stringify(data), data);

function view(name, args, result, options = {}) {
  const call = { name, arguments: args, rawResult: result, completed: true, ...options };
  const summary = presentToolCall(call, { includeDetails: false });
  const presentation = presentToolCall(call);
  assert.equal(summary.hasDetails, presentation.hasDetails);
  assert.deepEqual(summary.detailSections, []);
  const read = (expanded = [], raw = false) => {
    const body = toolDetailsBody(presentation, { state: "inline" }, { raw, expanded: new Set(expanded) });
    return parseHTML(`<main>${body}</main>`).document.querySelector("main");
  };
  return { summary, read };
}

test("table previews keep five rows, show a lone extra row and never duplicate the JSON result", () => {
  const table = (n) =>
    view(
      "mcp__tracker__list_issues",
      { label: "导出" },
      json({
        issues: Array.from({ length: n }, (_, i) => ({
          id: "internal-id",
          number: i + 1,
          title: "<b>issue " + (i + 1) + "</b>",
          open: false
        }))
      })
    );
  const { summary, read } = table(30);
  assert.equal(summary.title, "tracker · list_issues");
  assert.equal(summary.summary, "30 项");
  const body = read();
  assert.equal(body.querySelectorAll("tbody tr").length, 5);
  assert.equal(body.querySelectorAll("th").length, 3);
  assert.equal(body.querySelectorAll("b").length, 0);
  assert.match(body.textContent, /<b>issue 1<\/b>false/);
  assert.doesNotMatch(body.textContent, /issue 6|internal-id|details/);
  assert.equal(read([0]).querySelectorAll("tbody tr").length, 30);
  assert.match(read([], true).textContent, /internal-id/);
  assert.equal(table(6).read().querySelectorAll("tbody tr").length, 6);
  assert.equal(table(6).read().querySelectorAll("button").length, 0);
});

test("legacy records, structured fields and a long article remain usable without details", () => {
  const data = {
    number: 482,
    labels: ["bug", "导出"],
    url: "https://example.org/a",
    unsafe: "javascript:alert(1)"
  };
  const { read } = view("new_tool", { title: "问题" }, text(JSON.stringify(data)));
  assert.equal(read().querySelectorAll("a").length, 1);
  assert.match(read().textContent, /bug、导出/);
  assert.equal(read().textContent.split("482").length, 2);
  const doc = view("other", {}, text("## Title\n\n" + "word ".repeat(2000) + "ending"));
  assert.equal(doc.read().querySelector("h2").textContent, "Title");
  assert.doesNotMatch(doc.read().textContent, /ending/);
  assert.match(doc.read([0]).textContent, /ending/);
  for (const output of [false, 0, "legacy plain text", ["one", "two"], { answer: 42 }, text("invalid {")]) {
    const { summary, read } = view("custom", {}, output);
    assert.equal(summary.hasDetails, true);
    assert.ok(read().textContent.trim());
  }
});

test("numbers, offsets and literal JSON survive file previews and the raw view", () => {
  const body = '{\n  "content": "literal",\n  "foo": 2\n}\n';
  const { summary, read } = view("read", { path: "demo.json", offset: 101 }, text(body));
  assert.equal(summary.title, "读取文件");
  assert.equal(summary.summary, "101–104 行");
  assert.equal(read().querySelector(".tool-line i").textContent, "101");
  assert.equal(
    read().querySelectorAll(".tool-line")[1].querySelector("code").textContent,
    '  "content": "literal",'
  );
  assert.equal(
    JSON.parse(read([], true).querySelector('[data-reading-key="返回结果"]').textContent).content[0].text,
    body
  );
  const list = (length) =>
    view(
      "browse_workspace",
      { mode: "tree" },
      json({ entries: Array.from({ length }, (_, i) => ({ path: "file" + i })) })
    );
  assert.equal(list(7).read().querySelectorAll("li").length, 7);
  assert.equal(list(8).read().querySelectorAll("li").length, 6);
  const sheet = view(
    "read_attachment",
    { id: "up" },
    json({ file: { name: "data.xlsx" }, text: "[工作表 A]\n[行 1] name\tcount\n[行 2] first\t12" })
  );
  assert.equal(sheet.read().querySelector("td").textContent, "first");
  assert.equal(sheet.read().querySelector("th").textContent, "name");
});

test("file changes keep fourteen whole rows and defer the remaining DOM", () => {
  const patch = [
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -1,1 +1,28 @@",
    "-old",
    ...Array.from({ length: 28 }, (_, i) => "+line " + i)
  ].join("\n");
  const { summary, read } = view("edit", { path: "a.ts" }, text("edited", { patch }));
  assert.equal(summary.summary, "+28 −1");
  assert.equal(read().querySelectorAll(".diff-row").length, 14);
  assert.doesNotMatch(read().innerHTML, /line 12|line 27|edited/);
  assert.equal(read([0]).querySelectorAll(".diff-row").length, 30);
  assert.match(read([0]).textContent, /line 27/);
});

test("job progress and simple failures stay on the row; new tool names are bilingual", () => {
  const running = view(
    "check_job",
    {},
    json({
      jobId: "job",
      command: "npm run dev -- --port 5000",
      state: "running",
      elapsedMs: 192000,
      tail: "ok"
    })
  );
  assert.equal(running.summary.status, "running");
  assert.equal(running.summary.summary, "已运行 3 分 12 秒");
  assert.equal(running.summary.subject, "npm run dev");
  assert.equal(running.read().querySelector(".terminal-line").textContent, "ok");
  const missing = view("read", { path: "missing" }, text("ENOENT: no such file or directory"), {
    isError: true
  });
  assert.equal(missing.summary.failureReason, "文件不存在");
  assert.equal(missing.summary.hasDetails, false);
  assert.match(missing.read([], true).textContent, /ENOENT/);
  for (const name of [
    "ask_main",
    "powershell",
    "computer_wait",
    "browser_open",
    "project_ledger",
    "read",
    "memory",
    "read_image",
    "dispatch_job",
    "start_work",
    "message_work",
    "answer_work",
    "read_work",
    "stop_work",
    "work_progress",
    "deliver_work",
    "ask_owner"
  ]) {
    assert.match(toolLabel(name, "zh-CN"), /\p{Script=Han}/u);
    assert.match(toolLabel(name, "en"), /^[A-Z][^\p{Script=Han}]+$/u);
  }
});

test("grep groups by path, bounds each group, and treats matches as text rather than a pattern or markup", () => {
  const files = ["src/a.ts", "test/b.ts", "C:\\work\\c.ts"];
  const matches = files.flatMap((path) =>
    [1, 2, 3, 4].map((line) => ({ path, line, text: "foo (.*) <img>" }))
  );
  const calls = [
    view("grep", { pattern: "(.*)" }, text(matches.map((m) => `${m.path}:${m.line}: ${m.text}`).join("\n"))),
    view("browse_workspace", { mode: "search", query: "(.*)" }, json({ matches }))
  ];
  for (const { summary, read } of calls) {
    assert.equal(summary.summary, "3 个文件 12 处");
    const preview = read();
    assert.equal(preview.querySelectorAll(".tool-hit").length, 2);
    assert.equal(preview.querySelectorAll("mark").length, 6);
    assert.equal(preview.querySelector("mark").textContent, "(.*)");
    assert.equal(preview.querySelectorAll("img").length, 0);
    assert.doesNotMatch(preview.innerHTML, /c\.ts/);
    assert.match(preview.textContent, /展开其余 6 处/);
    const full = read([0]);
    assert.equal(full.querySelectorAll(".tool-line").length, 12);
    assert.match(full.textContent, /c\.ts/);
  }
  const none = view("grep", { pattern: "none" }, text("No matches found"));
  assert.equal(none.summary.summary, "没有结果");
  assert.equal(none.summary.hasDetails, false);
});

test("web sources link only to web addresses, with four visible and a fifth kept when it is the last", () => {
  const sources = Array.from({ length: 7 }, (_, i) => ({
    url: "https://example.test/" + i,
    title: "report " + i,
    snippet: "short"
  }));
  sources[1].url = "javascript:alert(0)";
  sources[2].url = "https://user@example.test/ignored";
  const { read, summary } = view("search", { query: "reports" }, json({ sources }));
  assert.equal(summary.summary, "7 个来源");
  assert.equal(read().querySelectorAll("li").length, 4);
  assert.equal(read().querySelectorAll("a").length, 2);
  assert.equal(read([0]).querySelectorAll("li").length, 7);
  assert.doesNotMatch(read().textContent, /report 4/);
  assert.equal(
    view("search", {}, json({ sources: sources.slice(0, 5) }))
      .read()
      .querySelectorAll("li").length,
    5
  );
  const page = view(
    "visit",
    { url: "https://example.test" },
    text("first\n\n**second**", { url: sources[0].url, title: "Report" })
  );
  assert.equal(page.summary.subject, "Report");
  assert.equal(page.read().querySelector("strong").textContent, "second");
  assert.equal(page.read().querySelector("a").getAttribute("href"), sources[0].url);
});

test("image search links to pictures and source pages separately, without loading remote images", () => {
  const url = "https://example.test/gallery";
  const picture = "https://img.example.test:443/image/ab%2Fc?a=1&b=2";
  const sources = [
    { url, title: "画展", image: { url: picture, alt: "海报 <img>" } },
    { url, image: { originalUrl: url + "/original.webp" } },
    { url, image: { thumbnailUrl: url + "/thumb" } },
    { url, image: { url: "javascript:alert(1)" } },
    { url, image: { url: "https://user:secret@example.test" } }
  ];
  const { summary, read } = view(
    "search",
    { type: "image_to_image", image: { attachment: "upload-test" } },
    json({ sources })
  );
  assert.equal(summary.title, "以图搜图");
  const body = read();
  assert.equal(body.querySelectorAll("img").length, 0);
  assert.match(body.textContent, /海报 <img>/);
  assert.equal(body.querySelector("a").getAttribute("href"), url);
  const links = [...body.querySelectorAll("a")].filter((link) => link.textContent === "查看图片");
  assert.deepEqual(
    links.map((link) => link.getAttribute("href")),
    [picture, url + "/original.webp", url + "/thumb"]
  );
  assert.ok(links.every((link) => link.rel === "noopener noreferrer"));
});

test("unfinished and failed collaborators precede completed work without changing the raw order", () => {
  const agents = Array.from({ length: 8 }, (_, i) => ({
    name: "agent " + i,
    status: i === 6 ? "timed_out" : i === 7 ? "running" : "succeeded",
    agentId: "subagent_" + (i + 1)
  }));
  const team = view("get_subagent_status", {}, json({ agents }));
  assert.equal(team.summary.subject, "1 个进行中 · 1 个失败 · 6 个完成");
  const preview = team.read();
  assert.deepEqual(
    [...preview.querySelectorAll("b")].map((b) => b.textContent),
    ["agent 7", "agent 6", "agent 0", "agent 1"]
  );
  assert.equal(team.read([0]).querySelectorAll("li").length, 8);
  assert.equal(
    JSON.parse(team.read([], true).querySelector('[data-reading-key="返回结果"]').textContent).details
      .agents[0].name,
    "agent 0"
  );
  const wait = view(
    "wait_for_subagents",
    {},
    json({ pending: ["one"], calls: [{ callId: "one", name: "Messor", status: "leased", task: "review" }] })
  );
  assert.equal(wait.summary.subject, "Messor 仍在进行");
  assert.equal(wait.summary.status, "waiting");
  assert.doesNotMatch(wait.read().textContent, /callId|pending/);
  const sent = view(
    "send_subagent_message",
    { message: "Check the file" },
    json({ agentId: "subagent_3", callId: "one", status: "queued" })
  );
  assert.equal(sent.summary.subject, "发给 Messor");
  assert.match(sent.read().textContent, /Check the file/);
});

test("project, notes, computer and Queen records keep user content and hide identifiers", () => {
  const lookup = view(
    "project_read",
    { action: "lookup", request: "fix CSV" },
    json({ lookup: { candidates: [{ title: "Export", matched: ["CSV"] }] } })
  );
  assert.equal(lookup.summary.summary, "1 个可能相关");
  assert.match(lookup.read().textContent, /Export/);
  const notes = view(
    "session_notes",
    { action: "append", text: "Title\n\n- use local time" },
    text("Saved session notes.")
  );
  assert.equal(notes.summary.subject, "Title");
  assert.equal(notes.read().querySelector("li").textContent, "use local time");
  const script = view(
    "cua_script",
    { code: "await tab.wait()" },
    json({
      calls: [
        { operation: "open", status: "completed" },
        { operation: "wait", status: "failed" }
      ],
      error: "time ran out",
      errorCode: "wait_timeout"
    }),
    { failed: true }
  );
  assert.equal(script.summary.subject, "2 步，第 2 步没有完成");
  assert.match(script.read().textContent, /time ran out/);
  assert.match(script.read().textContent, /tab\.wait/);
  const jobs = view(
    "read_jobs",
    {},
    text(
      JSON.stringify({
        jobs: [
          { id: "job-123", state: "working", computerName: "Studio", title: "Export" },
          { state: "done", title: "Import" }
        ]
      })
    )
  );
  assert.equal(jobs.summary.subject, "1 个进行中");
  assert.match(jobs.read().textContent, /Studio/);
  assert.doesNotMatch(jobs.read().textContent, /job-123/);
  for (const [name, args, data] of [
    ["finish_task", { summary: "Done" }, { completed: true }],
    ["clear_context", { action: "inspect" }, { context: { used: 124000, capacity: 200000 } }],
    ["grant_capabilities", { projectWrite: false }, { ok: true }],
    ["enable_tools", { groups: ["images"] }, { groups: { images: { enabled: true } } }],
    ["project_development", { action: "request_merge" }, { pending: true }],
    ["computer_act", { action: { type: "key", keys: ["Meta", "s"] } }, { completed: true }]
  ]) {
    const row = view(name, args, json(data));
    assert.equal(row.summary.hasDetails, false, name);
    assert.ok(row.summary.subject);
    assert.ok(row.read([], true).textContent.includes("参数"));
  }
});

test("tool pictures keep captions and an ordinal, never tool-supplied URLs or binary strings", () => {
  const image = { type: "image", mimeType: "image/png", data: "sensitive pixels" };
  const entries = Array.from({ length: 9 }, (_, i) => ({
    path: "/user/secret/slide-" + i + ".png",
    width: 640,
    height: 400
  }));
  const ids = { id: "img-1|<item>", runId: "r2" };
  const gallery = view(
    "read_images",
    { images: entries },
    { content: entries.map(() => image), details: { images: entries } },
    ids
  );
  assert.equal(gallery.summary.subject, "slide-0.png 等 9 张");
  assert.equal(gallery.read().querySelectorAll("img").length, 6);
  assert.equal(gallery.read([0]).querySelectorAll("img").length, 9);
  assert.doesNotMatch(gallery.read().innerHTML, /secret|sensitive pixels|data:image| src=/);
  assert.equal(gallery.read().querySelector("figcaption").textContent, "slide-0.png · 640 × 400");
  assert.equal(
    gallery.read().querySelectorAll("img")[1].dataset.toolImage,
    "runId=r2&callId=img-1%7C%3Citem%3E&index=1"
  );
  const plain = view(
    "read",
    { path: "steps.png" },
    { content: [{ type: "text", text: "Read image file steps.png [image/png]" }, image] },
    ids
  );
  assert.equal(plain.summary.title, "查看图片");
  assert.equal(plain.read().querySelectorAll("img").length, 1);
  assert.doesNotMatch(plain.read().textContent, /Read image file/);
  assert.doesNotMatch(plain.read([], true).textContent, /sensitive pixels/);
  const older = view(
    "read_image",
    { path: "old.png" },
    { content: [{ type: "image", mimeType: "image/png" }] }
  );
  assert.match(older.read().textContent, /无法显示这张图片.*old.png/);
  assert.equal(older.read().querySelector("img"), null);
  const browser = (url) =>
    view(
      "browser_handoff",
      { operation: "screenshot" },
      { content: [image], details: { url, title: "Reports", width: 1280, height: 960 } },
      ids
    ).read();
  const page = browser("https://example.test/reports?q=2");
  assert.equal(page.querySelector("figcaption a").href, "https://example.test/reports?q=2");
  assert.equal(page.querySelector(".tool-link"), null);
  assert.equal(page.querySelector("figcaption").textContent, "example.test/reports · 1280 × 960");
  assert.equal(browser("https://user:pass@example.test/reports").querySelector("a"), null);
  const mixed = view(
    "mcp__chart__export",
    {},
    { content: [image, { type: "text", text: "Chart generated." }] },
    ids
  );
  assert.match(mixed.read().textContent, /Chart generated/);
  assert.equal(mixed.read().querySelectorAll("img").length, 1);
});

test("one patch keeps each file's path, complete source, counts and expansion separate", () => {
  const first = [
    "--- a/abc one.ts\t2026-12-01",
    "+++ b/abc one.ts\t2026-12-02",
    "@@ -9,1 +9,2 @@",
    "--- banner",
    "+++ heading",
    "+last",
    "\\ No newline at end of file",
    ""
  ].join("\r\n");
  const second = "--- a/old.ts\n+++ /dev/null\n@@ -1,19 +0,0 @@\n" + "-remove\n".repeat(19);
  const patch = first + second;
  const call = view("apply_patch", { patch }, text("ok"));
  assert.equal(call.summary.summary, "+2 −20");
  assert.equal(call.summary.subject, "2 个文件");
  const shown = presentToolCall({
    name: "edit",
    arguments: { path: "fallback" },
    rawResult: json({ patch }),
    completed: true
  });
  assert.deepEqual(
    shown.detailSections.map((s) => s.text),
    [first, second]
  );
  const blocks = call.read().querySelectorAll(".diff-block");
  assert.equal(blocks.length, 2);
  assert.deepEqual(
    [...blocks].map((b) => b.querySelector(".diff-path").textContent),
    ["abc one.ts", "old.ts"]
  );
  assert.equal(blocks[0].querySelector(".diff-count.is-add").textContent, "+2");
  assert.equal(blocks[0].querySelector(".diff-count.is-remove").textContent, "-1");
  assert.equal(blocks[0].querySelector(".is-remove .diff-text").textContent, "-- banner");
  assert.equal(blocks[1].querySelectorAll(".diff-row").length, 14);
  assert.equal(call.read([1]).querySelectorAll(".diff-block")[1].querySelectorAll(".diff-row").length, 20);
  assert.equal(
    JSON.parse(call.read([], true).querySelector('[data-reading-key="参数"]').textContent).patch,
    patch
  );
});

test("a project preview splits git metadata and starts each file with its own line numbers", () => {
  const a =
    "diff --git a/one.ts b/one.ts\nnew file mode 100644\n--- /dev/null\n+++ b/one.ts\n@@ -0,0 +1 @@\n+one\n";
  const b =
    "diff --git a/two.ts b/new.ts\nsimilarity index 95%\nrename from two.ts\nrename to new.ts\n--- a/two.ts\n+++ b/new.ts\n@@ -15 +16 @@\n-two\n+new";
  const out = view(
    "project_preview",
    {},
    json({ direct: { files: [{ path: "one.ts" }, { path: "new.ts" }], patch: a + b } })
  );
  const files = out.read().querySelectorAll(".diff-block");
  assert.equal(files.length, 2);
  assert.equal(files[1].querySelector(".diff-path").textContent, "new.ts");
  assert.equal(files[1].querySelectorAll(".diff-row.is-add .diff-number")[1].textContent, "16");
  assert.equal(files[0].querySelector(".diff-count.is-remove").textContent, "-0");
});

test("a local edit with just counts retains the result without a blank diff", () => {
  const { summary, read } = view(
    "edit",
    { path: "src/export.ts", additions: 17, deletions: 0 },
    text("src/export.ts +17 -0", { path: "src/export.ts", additions: 17, deletions: 0 })
  );
  assert.equal(summary.summary, "+17 −0");
  assert.equal(summary.hasDetails, false);
  assert.equal(read().querySelector(".diff-block"), null);
  assert.match(read([], true).textContent, /additions/);
});

test("browser results describe the actual action even when every observation includes pages", () => {
  const pages = [{ title: "Help", url: "https://example.test/help" }];
  const close = view("browser_close", { pageId: "tab2" }, json({ closed: "tab2", pages }));
  assert.equal(close.summary.title, "关闭网页");
  assert.equal(close.summary.subject, "tab2");
  assert.equal(close.summary.summary, "还剩 1 个标签页");
  assert.equal(close.read().querySelector("a").textContent, "Help");
  const all = view("browser_close", {}, json({ closed: "all", pages: [] }));
  assert.equal(all.summary.summary, "已全部关闭");
  assert.equal(all.summary.hasDetails, false);
  assert.equal(view("browser_observe", { list: true }, json({ pages })).summary.title, "查看浏览器标签页");
  const capture = {
    pages,
    title: "Report",
    ariaSnapshot: "Monthly report",
    url: "https://example.test/report"
  };
  const page = view("browser_open", { url: capture.url }, json(capture));
  assert.equal(page.summary.title, "打开网页");
  assert.match(page.read().textContent, /Monthly report/);
  const act = view(
    "browser_act",
    { action: { type: "click", target: { name: "下载" } } },
    json({ observation: capture, dispatchStatus: "sent" })
  );
  assert.equal(act.summary.title, "点击");
  assert.equal(act.summary.subject, "下载");
  const failed = view(
    "browser_act",
    { action: { type: "click", target: { name: "下载" } } },
    json({ error: "Wait timed out", dispatchStatus: "unknown", requiresObservation: true }),
    { isError: true }
  );
  assert.equal(failed.summary.status, "failed");
  assert.equal(failed.summary.title, "点击");
  assert.match(failed.read().textContent, /Wait timed out/);
  assert.doesNotMatch(failed.read().textContent, /dispatchStatus|requiresObservation/);
  const idle = view("computer_status", {}, json({ state: "idle" }));
  assert.equal(idle.summary.subject, "未选择窗口");
  assert.equal(idle.summary.hasDetails, false);
});

test("MCP resource receipts keep identifiers as text, deduplicate payloads and separate partial failures", () => {
  const resource = (value) => ({
    ...text(JSON.stringify(value), { server: "docs", tool: "bridge" }),
    structuredContent: value
  });
  const listing = view(
    "list_mcp_resources",
    {},
    resource({
      resources: [{ server: "docs", name: "手册", uri: "docs://guide", mimeType: "text/markdown" }],
      errors: [{ server: "media", error: "timed out" }]
    })
  );
  assert.equal(listing.summary.title, "列出资源");
  assert.match(listing.summary.summary, /1.*1/);
  assert.match(listing.read().textContent, /手册.*docs:\/\/guide.*Markdown.*media.*timed out/);
  const templates = view(
    "list_mcp_resource_templates",
    { server: "docs" },
    resource({
      resourceTemplates: [{ name: "订单", uriTemplate: "https://example.test/orders/{id}{?lang,page}" }]
    })
  );
  assert.equal(templates.read().querySelector("a"), null);
  assert.equal(templates.read().querySelector("td:last-child").textContent, "id, lang, page");
  const url = "https://example.test/guide";
  const contents = [
    { uri: url, text: "## 导出指南", mimeType: "text/markdown" },
    { uri: "docs://bytes", mimeType: "application/pdf", blob: "hugebinary" }
  ];
  const read = view(
    "read_mcp_resource",
    { server: "docs", uri: url },
    resource({ server: "docs", uri: url, contents })
  );
  assert.equal(read.summary.title, "读取资源");
  assert.equal(read.read().querySelectorAll("h2").length, 1);
  assert.equal(read.read().querySelector("a"), null);
  assert.doesNotMatch(read.read().textContent, /hugebinary|structuredContent/);
  assert.equal(read.read().textContent.split(url).length, 2);
  assert.match(read.read().textContent, /docs:\/\/bytes/);
  const empty = view("tool_search", { query: "no-such" }, json({ tools: [] }));
  assert.equal(empty.summary.summary, "没有匹配的工具");
  assert.equal(empty.summary.hasDetails, false);
});

test("local steps and scheduled commands keep their own states", () => {
  const steps = view(
    "update_steps",
    {
      steps: [
        { description: "抽查", status: "completed" },
        { description: "对比", status: "in_progress" }
      ]
    },
    json({ success: true })
  );
  assert.equal(steps.summary.title, "更新步骤");
  assert.equal(steps.summary.subject, "1 / 2");
  assert.equal(steps.read().querySelectorAll("li").length, 2);
  assert.match(steps.read().textContent, /抽查.*已完成.*对比.*进行中/);
  const planned = view("schedule", { command: "npm run report" }, json({ status: "queued" }));
  assert.equal(planned.summary.summary, "已排队");
  assert.equal(planned.summary.subject, "npm run report");
  assert.equal(view("tool", { title: "导出数据" }, json({ success: true })).summary.summary, "没有输出");
});

test("worker receipts distinguish accepted progress, questions and file names from actual delivery", () => {
  const accept = json({ accepted: true });
  const progress = view("work_progress", { text: "核对安装说明", completed: 0, total: 3 }, accept);
  assert.equal(progress.summary.subject, "核对安装说明");
  assert.equal(progress.summary.summary, "0 / 3");
  assert.equal(progress.read().querySelector("progress").getAttribute("value"), "0");
  for (const args of [{ text: "继续" }, { completed: 2, total: 1 }, { completed: 1, total: 0 }]) {
    const step = view("work_progress", args, accept);
    assert.equal(step.summary.summary, "已记录");
    assert.equal(step.read().querySelector("progress"), null);
  }
  const question = view("ask_owner", { question: "哪种格式？", options: ["CSV", "Excel"] }, accept);
  assert.equal(question.summary.subject, "哪种格式？");
  assert.equal(question.read().querySelectorAll("li").length, 2);
  assert.equal(question.read().querySelector("button"), null);
  const delivery = view("deliver_work", { summary: "整理完成", files: ["report.csv", "report.pdf"] }, accept);
  assert.equal(delivery.summary.subject, "整理完成");
  assert.equal(delivery.summary.summary, "已记录 2 个文件");
  assert.equal(delivery.read().querySelectorAll("li").length, 2);
  assert.equal(delivery.read().querySelector("[data-queen-preview]"), null);
  assert.match(delivery.read([], true).textContent, /accepted/);
  const refusal = view("deliver_work", { summary: "草稿" }, json({ error: "stopped" }), { isError: true });
  assert.doesNotMatch(refusal.summary.summary, /已记录/);
});

test("work file previews are resolved against the exact recorded work, version and file", () => {
  const file = { id: "f1", name: "report.csv", size: 4096 };
  const compact = { id: "work1", compact: true, versions: [{ number: 3, files: [file] }] };
  const history = (version, work = compact, fileId = file.id) => {
    const call = {
      name: "read_work",
      arguments: { work: "work1", file: fileId, version },
      completed: true,
      rawResult: json({ path: "inputs/dir/report.csv", input: "work/inputs/dir/report.csv" })
    };
    const presentation = presentToolCall(call, {
      detail: { workFor: (id) => (id === work.id ? work : undefined) }
    });
    const body = toolDetailsBody(presentation, { state: "inline" });
    return { presentation, doc: parseHTML("<main>" + body + "</main>").document };
  };
  const { presentation, doc } = history(3);
  assert.equal(presentation.subject, "report.csv");
  assert.equal(presentation.summary, "第 3 版");
  const open = doc.querySelector('[data-queen-preview="f1"]');
  assert.equal(open.dataset.workFile, "work1");
  assert.equal(open.dataset.workVersion, "3");
  assert.match(open.textContent, /report.csv.*4 KB/);
  assert.equal(history(2).doc.querySelector("button"), null);
  assert.equal(history(3, { ...compact, id: "work2" }).doc.querySelector("button"), null);
  assert.equal(history(3, compact, "other").doc.querySelector("button"), null);
  assert.equal(
    history(1, { id: "work1", versions: [{ files: [file] }] }).doc.querySelectorAll("[data-queen-preview]")
      .length,
    1
  );
});

test("prototype screenshots pair the actual image with its scope and bounded layout checks", () => {
  const shot = {
    nodeId: "panel",
    boardName: "导出设置",
    nodeName: "导出设置面板",
    documentTitle: "月度报表",
    detail: true,
    width: 414,
    height: 184
  };
  const image = { type: "image", mimeType: "image/png", data: "png" };
  const check = (details, extra = {}) =>
    view(
      "design_execute",
      { description: "导出设置" },
      { details, content: [image] },
      { id: "call", runId: "run", ...extra }
    );
  const mixed = view(
    "design_execute",
    {},
    {
      details: {
        screenshots: [
          { ...shot, image: 1, mode: "initial" },
          { image: 2, mode: "played", play: 1, step: 2 },
          { image: 3, mode: "played", automatic: true, step: 3, failed: true }
        ]
      },
      content: [image, image, image]
    }
  );
  const captions = [...mixed.read().querySelectorAll("figcaption")].map((item) => item.textContent);
  assert.match(captions[0], /初始状态/);
  assert.match(captions[1], /第 1 次试用.*第 2 步/);
  assert.match(captions[2], /自动试用.*第 3 步.*失败/);
  const clean = check({
    status: "read",
    screenshots: [shot],
    layoutIssues: [],
    visualCheck: "rendered",
    warnings: []
  });
  assert.equal(clean.summary.title, "检查原型截图");
  assert.equal(clean.summary.subject, "月度报表 · 导出设置");
  assert.equal(clean.summary.summary, "");
  const panel = clean.read().querySelector(".tool-illustrated");
  assert.match(panel.querySelector("figcaption").textContent, /414 × 184/);
  assert.match(panel.querySelector(".tool-inspection").textContent, /未检测到越界或文字截断/);
  assert.match(panel.textContent, /导出设置面板/);
  assert.doesNotMatch(panel.textContent, /替代图标|未发现布局问题|0 个/);
  const glow = check({
    status: "saved",
    layoutIssues: [],
    layoutNotes: ["n2 装饰由 n1 裁剪，上180px", "n3 装饰由 n1 裁剪，右40px"]
  }).read();
  assert.match(glow.textContent, /已裁剪的装饰.*n2、n3/);
  assert.equal(glow.querySelector(".tool-note.is-warning"), null);
  const saved = view(
    "design_execute",
    { input: "TakeScreenshot()" },
    {
      details: {
        status: "saved",
        saved: true,
        displayName: "月度报表",
        layoutIssues: [],
        screenshots: [shot]
      },
      content: [image]
    }
  );
  assert.equal(saved.summary.summary, "已保存");
  assert.match(saved.read().textContent, /未检测到越界或文字截断/);
  const incomplete = check({
    status: "saved",
    screenshots: [shot],
    layoutIssues: [],
    issueCount: 2,
    emptyBoards: ["n2"],
    mediaPending: 1,
    failedReplacements: [{ node: "cover" }]
  });
  const details = incomplete.read().textContent;
  assert.doesNotMatch(details, /未检测到|第 \d+ 版|草稿/);
  assert.match(details, /仍有 2 项布局问题/);
  assert.match(details, /1 个空白画板/);
  assert.match(details, /1 张图片尚未就绪/);
  assert.match(details, /替换失败，已保留原图/);
  assert.doesNotMatch(check({ screenshots: [shot] }).read().textContent, /未检测到|通过/);
  const trouble = check({
    status: "needs_changes",
    saved: true,
    screenshots: [shot],
    layoutIssues: ["n3 超出画板 8px"],
    warnings: ["<img> → square"],
    directChecks: { passed: ["ok"], failed: [], notRun: [], remaining: 0 }
  });
  assert.equal(trouble.summary.summary, "已保存");
  assert.match(trouble.read().textContent, /n3 超出画板 8px/);
  assert.match(trouble.read().textContent, /直接交互.*1/);
  assert.match(trouble.read().textContent, /<img> → square/);
  assert.equal(trouble.read().querySelectorAll("img").length, 1);
  assert.doesNotMatch(trouble.read().textContent, /未检测到/);
});

test("prototype records distinguish unavailable images, rollback and playback", () => {
  const unavailable = view(
    "design_execute",
    {},
    json({
      status: "read",
      visualCheck: "unavailable",
      layoutIssues: ["n1 超出父级"],
      screenshots: [{ nodeId: "x" }]
    })
  );
  assert.equal(unavailable.read().querySelector("img"), null);
  assert.match(unavailable.read().textContent, /截图不可用/);
  assert.match(unavailable.read().textContent, /超出父级/);
  const rolled = view(
    "design_execute",
    {},
    json({ status: "rolled_back", errors: [{ line: 7, message: "unknown variable" }] }),
    { isError: true }
  );
  assert.match(rolled.summary.failureReason, /已回滚/);
  assert.match(rolled.read().textContent, /7.*unknown variable/);
  assert.doesNotMatch(rolled.read().textContent, /未检测到|已保存/);
  const played = view(
    "design_execute",
    {},
    json({ status: "read", play: [{ status: "passed" }, { status: "failed" }], visualCheck: "not_run" })
  );
  assert.match(played.read().textContent, /交互回放.*通过 1.*失败 1/);
  assert.doesNotMatch(played.read().textContent, /截图不可用|未检测到/);
  const context = view(
    "design_context",
    {},
    json({ title: "月度报表", saved: true, boards: [{ name: "导出设置", width: 460, height: 226 }] })
  );
  assert.equal(context.summary.title, "查看原型");
  assert.match(context.read().textContent, /导出设置.*460 × 226/);
  assert.match(
    view("design_help", { topic: "screenshot" }, json({ usage: "Use a frame." })).read().textContent,
    /Use a frame/
  );
  assert.equal(view("design_style", {}, json({ name: "Tablet" })).summary.subject, "Tablet");
});

test("design details separate failed clicks, incomplete exploration and unsampled controls", () => {
  const trouble = view(
    "design_execute",
    { description: "试用联系入口" },
    json({
      status: "needs_changes",
      play: [
        { status: "passed" },
        {
          status: "needs_changes",
          steps: [
            {
              step: 2,
              target: "contact",
              ok: false,
              code: "target_occluded",
              hit: "card",
              coveringAncestor: "grid"
            }
          ]
        },
        { status: "unavailable" }
      ],
      directChecks: { passed: ["x"], failed: [], notRun: ["disabled"], remaining: 3 }
    })
  );
  assert.match(trouble.read().textContent, /交互回放.*通过 1.*失败 1.*未执行 1/);
  assert.match(trouble.read().textContent, /contact.*grid.*遮挡/);
  assert.match(trouble.read().textContent, /直接交互.*未执行 4/);
  const partial = view(
    "design_execute",
    {},
    json({
      status: "read",
      routes: {
        status: "incomplete",
        passed: [["a", "b"], ["c"]],
        failed: [],
        pendingCount: 3,
        uncheckedCount: 2,
        remaining: 4,
        omittedViews: 1,
        emptyTargets: ["b", "c"],
        oneWay: ["c"]
      }
    })
  );
  assert.match(partial.read().textContent, /待补页面 2/);
  assert.match(
    partial.read().textContent,
    /自动试用.*未完成.*通过 2.*待连接 3.*未试控件 2.*未试路径 4.*未试视图 1.*单向跳转 1/
  );
  const unavailable = view("design_execute", {}, json({ status: "read", routes: { status: "unavailable" } }));
  assert.match(unavailable.read().textContent, /自动试用.*不可用/);
  assert.doesNotMatch(unavailable.read().textContent, /通过/);
  const group = view(
    "design_help",
    { topic: "views,overlay" },
    json({
      answers: [
        { topic: "views", usage: "Use siblings." },
        { topic: "overlay", usage: "Place last." }
      ]
    })
  );
  assert.match(group.read().textContent, /Use siblings.*Place last/s);
});

test("local creations with counts and resources without a structured listing retain the actual result", () => {
  const data = { path: "src/start.ts", additions: 28, deletions: 0 };
  const created = view("write", data, text("src/start.ts +28 -0", data));
  assert.equal(created.summary.summary, "+28 −0");
  assert.equal(created.summary.hasDetails, false);
  const raw = view("list_mcp_resources", { server: "docs" }, text("Document provider offline"));
  assert.match(raw.read().textContent, /Document provider offline/);
  assert.doesNotMatch(raw.summary.summary, /没有结果/);
  assert.equal(presentToolCall({ name: "list_mcp_resources", arguments: { server: "docs" } }).summary, "");
  const onlyUri = view(
    "read_mcp_resource",
    { uri: "abc://guide" },
    json({ contents: [{ uri: "abc://guide", text: "Guide", mimeType: "text/plain" }] })
  );
  assert.equal(onlyUri.summary.subject, "abc://guide");
  assert.equal(onlyUri.read().textContent, "Guide");
  const paged = view(
    "list_mcp_resources",
    {},
    json({ resources: [{ name: "Guide", uri: "abc://guide" }], nextCursor: "private-cursor" })
  );
  assert.match(paged.read().textContent, /列表已截断/);
  assert.doesNotMatch(paged.read().textContent, /private-cursor/);
});
