import test from "node:test";
import { PNG } from "pngjs";
import { browserTestOptions } from "./browser-fixture.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { prepareToolResult } from "../dist/src/kit/session/tool-results.js";
import { summarizeToolResult } from "../dist/src/runtime/tool-event-summary.js";
import { recordContent } from "../web/assets/tool-records.js";
import { designPrototype } from "../dist/src/workspace/prototype.js";
import { parsePrototype, maxPrototypeBytes } from "../dist/src/kit/prototype/scene.js";
import { prototypeReference } from "../dist/src/kit/prototype/reference.js";
import { TEXT_PREVIEW_BYTES } from "../dist/src/workspace/file-preview.js";
import {
  reviewPrompt,
  readReview,
  reviewBubble,
  prototypeCard,
  publishedPrototypes
} from "../web/assets/prototype/messages.js";
import { envelope, selectionBox, localBox } from "../web/assets/prototype/viewport.js";

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "formicand-prototype-"));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const task = { workspaceRoot, taskId: "design-task", runId: "design-1" };
  const run = (args, override) => designPrototype({ ...task, ...override }, args);
  const inspect = (ref, boardId) => run({ action: "inspect", artifactPath: ref.artifactPath, boardId });
  const revise = (ref, edit) =>
    run({ action: "revise", artifactPath: ref.artifactPath, ...edit }, { runId: "design-2" });
  return { task, run, inspect, revise };
}
const box = (id, type = "rect", props = {}) => ({ id, type, x: 10, y: 12, width: 150, height: 46, ...props });
const board = (id, layers = []) => ({ id, name: id, width: 350, height: 260, layers });
const create = (...boards) => ({ action: "create", title: "订单 详情", boards });

test("a comment batch changes only its boards, including later self-checks, without restricting chat", async (t) => {
  const { task, run, inspect, revise } = await fixture(t);
  const home = board("home", [box("hero")]);
  const other = board("other", [box("untouched"), box("removeMe")]);
  const first = await run(create(home, other, board("third")));
  const original = await inspect(first);
  const review = { id: first.id, boards: new Set(["home"]) };
  const edit = (ref, args) =>
    designPrototype(task, { action: "revise", artifactPath: ref.artifactPath, ...args }, { review });
  const second = await edit(first, {
    boards: [
      { ...home, fill: "#112233", layers: [...home.layers, box("newHome")] },
      { ...other, fill: "#456789", layers: [...other.layers, box("newOther")] },
      board("new")
    ],
    changes: [
      { id: "hero", width: 125 },
      { id: "newHome", width: 92 },
      { id: "untouched", height: 75 }
    ],
    remove: ["removeMe", "third"]
  });
  const next = await inspect(second);
  assert.deepEqual(next.boards.slice(1), original.boards.slice(1));
  assert.equal(next.boards[0].fill, "#112233");
  assert.equal(next.boards[0].layers[0].width, 125);
  assert.equal(next.boards[0].layers[1].width, 92);
  assert.match(second.reviewNotice, /other/);
  const third = await edit(second, {
    changes: [
      { id: "hero", width: 110 },
      { id: "untouched", height: 66 },
      { id: "newOther", width: 92 }
    ]
  });
  const repaired = await inspect(third);
  assert.equal(repaired.boards[0].layers[0].width, 110);
  assert.deepEqual(repaired.boards.slice(1), original.boards.slice(1));
  assert.match(third.reviewNotice, /newOther/);
  await assert.rejects(revise(third, { changes: [{ id: "newOther", width: 90 }] }), /Unknown id: newOther/);
  const homeOnly = /only covers boards home\b/;
  await assert.rejects(edit(third, { remove: ["other"] }), homeOnly);
  await assert.rejects(edit(third, { changes: [{ id: "untouched", width: 35 }] }), homeOnly);
  await assert.rejects(edit(third, { boards: [board("new")] }), homeOnly);
  await assert.rejects(designPrototype(task, create(home), { review }), /revise/);
  assert.equal((await run({ action: "list" })).prototypes.length, 3);
  const chat = await revise(third, { changes: [{ id: "untouched", height: 89 }] });
  assert.equal((await inspect(chat)).boards[1].layers[0].height, 89);
  const batch = await designPrototype(
    task,
    {
      action: "revise",
      artifactPath: chat.artifactPath,
      changes: [
        { id: "hero", width: 80 },
        { id: "untouched", height: 55 }
      ]
    },
    { review: { id: first.id, boards: new Set(["home", "other"]) } }
  );
  const final = await inspect(batch);
  assert.equal(final.boards[0].layers[0].width, 80);
  assert.equal(final.boards[1].layers[0].height, 55);
  assert.deepEqual(final.boards[2], original.boards[2]);
  await assert.rejects(edit(await run(create(home)), { remove: ["hero"] }), /prototype/i);
});

test("OpenPencil hit testing, negative world offsets and clipped selections use board-local coordinates", async (t) => {
  const { run } = await fixture(t);
  const input = create(
    {
      ...board("main", [
        box("group", "frame", { x: 24, y: 26, width: 280, height: 200 }),
        box("title", "text", { parent: "group", text: "总计", fontSize: 16, color: "#00449980" }),
        box("cover", "rect", { parent: "group", fill: "#222", hidden: true })
      ]),
      x: -420,
      y: 100
    },
    board("receipt")
  );
  const snapshot = structuredClone(input);
  const ref = await run(input);
  assert.deepEqual(input, snapshot, "the tool call record is unchanged");
  const scene = parsePrototype(await readFile(ref.absolutePath, "utf8"), ref.artifactPath);
  const { graph, boards, page } = scene;
  assert.deepEqual(
    boards.map((b) => b.type),
    ["FRAME", "FRAME"]
  );
  assert.equal(graph.hitTestDeep(-375, 155, page.id).id, "title");
  assert.deepEqual(localBox(graph.getAbsoluteBounds("title"), boards[0]), {
    x: 34,
    y: 38,
    width: 150,
    height: 46
  });
  graph.updateNode("cover", { visible: true });
  assert.equal(graph.hitTestDeep(-375, 155, page.id).id, "cover");
  const boxOnBoard = selectionBox({ x: -320, y: 128 }, { x: -520, y: 412 }, boards[0]);
  assert.deepEqual(localBox(boxOnBoard, boards[0]), { x: 0, y: 28, width: 100, height: 232 });
  assert.deepEqual(envelope(boards), { x: -420, y: 0, width: 804, height: 360 });
  const meta = prototypeReference(ref.artifactPath);
  assert.equal(meta.title, "订单 详情");
  assert.equal(meta.count, 2);
  assert.equal(maxPrototypeBytes, TEXT_PREVIEW_BYTES);
});

test("search the offline design libraries by name without returning the entire catalog", async (t) => {
  const { run } = await fixture(t);
  const first = await run({ action: "icons", query: "Layout Dashboard" });
  assert.equal(first.icons[0], "layout-dashboard");
  assert.deepEqual(first.libraries, [
    "Material Symbols Rounded",
    "Material Symbols Outlined",
    "Material Symbols Sharp",
    "lucide",
    "feather",
    "phosphor"
  ]);
  const browse = { action: "icons", library: "lucide", query: "box", limit: 2 };
  const page = await run(browse);
  assert.equal(page.icons[0], "box");
  assert.equal(page.nextOffset, 2);
  assert.equal(page.icons.length, 2);
  const next = await run({ ...browse, offset: page.nextOffset });
  assert(!next.icons.some((n) => page.icons.includes(n)));
  assert.equal((await run({ action: "icons", library: "feather", query: "layout-dashboard" })).total, 0);
  assert((await run({ action: "icons" })).icons.length <= 40);
  await assert.rejects(run({ action: "icons", library: "https://invalid.example" }), /library/);
});

test("design icons have stable hit targets and use Material Symbols Rounded by default", async (t) => {
  const { run, inspect } = await fixture(t);
  await assert.rejects(run(create(board("main", [box("info", "icon")]))), /Missing icon: info/);
  const ref = await run(create(board("main", [box("info", "icon", { icon: "check" })])));
  assert.equal(ref.iconSubstitutions, undefined);
  assert.equal((await inspect(ref)).boards[0].layers[0].library, "Material Symbols Rounded");
  const { graph, page } = parsePrototype(await readFile(ref.absolutePath, "utf8"), ref.artifactPath);
  assert.equal(graph.hitTestDeep(72, 32, page.id).id, "info");
  assert.equal((await run({ action: "list" })).prototypes.length, 1);
});

test("a revision preserves legacy artwork until its icon is explicitly changed", async (t) => {
  const { run, inspect, revise } = await fixture(t);
  const v1 = await run(
    create(board("a", [box("old", "icon", { icon: "search" }), box("other", "icon", { icon: "settings" })]))
  );
  const raw = JSON.parse(await readFile(v1.absolutePath, "utf8"));
  for (const l of raw.boards[0].layers) delete l.library;
  await writeFile(v1.absolutePath, JSON.stringify(raw));
  const v2 = await revise(v1, {
    changes: [
      { id: "old", color: "#0ff" },
      { id: "other", icon: "arrow_back", library: "Material Symbols Sharp", weight: 600 }
    ]
  });
  const [old, symbol] = (await inspect(v2)).boards[0].layers;
  assert.equal(old.library, undefined);
  assert.equal(old.color, "#0ff");
  assert.equal(symbol.library, "Material Symbols Sharp");
  assert.equal(symbol.icon, "arrow_back");
  assert.equal(symbol.weight, 600);
  assert.equal((await inspect(v1)).boards[0].layers[1].icon, "settings");
  await assert.rejects(revise(v2, { changes: [{ id: "other", weight: 701 }] }), /weight/);
  await assert.rejects(revise(v2, { changes: [{ id: "other", icon: "../file" }] }), /icon/);
});

test("unavailable icon names keep the whole prototype usable and can be revised by id", async (t) => {
  const { run, inspect, revise } = await fixture(t);
  const first = await run(
    create(
      board("nodes", [
        box("brandicon", "icon", { icon: "box" }),
        box("overviewicon", "icon", { icon: "layout-dashboard" })
      ]),
      board(
        "add-node",
        Array.from({ length: 12 }, (_, i) => box(`other${i}`, "icon", { icon: "unknown-design-icon" }))
      )
    )
  );
  assert.equal(first.iconSubstitutions.length, 10);
  assert.equal(first.iconSubstitutions[0].id, "other0");
  const { boards } = await inspect(first);
  assert.deepEqual(
    boards[0].layers.map((l) => [l.library, l.icon]),
    [
      ["Material Symbols Rounded", "box"],
      ["lucide", "layout-dashboard"]
    ]
  );
  assert.equal(boards[1].layers.length, 12);
  assert(boards[1].layers.every((l) => l.icon === "square"));
  const next = await revise(first, {
    changes: [
      { id: "other0", icon: "server" },
      { id: "brandicon", icon: "custom-logo" }
    ]
  });
  assert.equal(next.iconSubstitutions.find((s) => s.id === "brandicon").used, "square");
  assert.equal((await inspect(next)).boards[1].layers[0].icon, "server");
  assert.equal((await inspect(first)).boards[0].layers[0].icon, "box");
});

test("a board outline and a layer move publish together without changing the previous version", async (t) => {
  const { run, inspect, revise } = await fixture(t);
  const first = await run(create(board("home", [box("reply", "button")])));
  const next = await revise(first, {
    changes: [
      { id: "home", stroke: "#365fe0", strokeWidth: 2 },
      { id: "reply", x: 105 }
    ]
  });
  const scene = parsePrototype(await readFile(next.absolutePath, "utf8"), next.artifactPath);
  assert.equal(scene.boards[0].strokes[0].weight, 2);
  assert.equal(scene.graph.getNode("reply").x, 105);
  assert.equal((await inspect(first)).boards[0].stroke, undefined);
  await assert.rejects(
    revise(next, {
      changes: [
        { id: "reply", x: 80 },
        { id: "home", text: "x" }
      ]
    }),
    /home.*text/
  );
  assert.equal((await run({ action: "list" })).prototypes.length, 2);
});

test("layout declarations survive inspection, reflow on edits and keep hit testing local", async (t) => {
  const { run, inspect, revise } = await fixture(t);
  const layout = { direction: "column", padding: { top: 12, left: 16, right: 16 }, gap: 8 };
  const gradient = {
    angle: 90,
    stops: [
      { offset: 0, color: "#BCD" },
      { offset: 1, color: "#AABBCC88" }
    ]
  };
  const shadow = { x: 1, y: 3, blur: 10, spread: -1, color: "#00000030" };
  const first = await run(
    create(
      {
        ...board("home", [
          {
            id: "bar",
            type: "frame",
            widthMode: "fill",
            height: 50,
            layout: { direction: "row", align: "center", gap: 10 },
            gradient
          },
          {
            id: "pay",
            type: "button",
            parent: "bar",
            widthMode: "hug",
            heightMode: "hug",
            text: "支付",
            fontSize: 16,
            lineHeight: 22,
            padding: 8,
            shadow
          },
          {
            id: "bill",
            type: "text",
            parent: "bar",
            widthMode: "fill",
            heightMode: "hug",
            text: "Studio 2\nB 棚",
            lineHeight: 20,
            letterSpacing: 0.5
          },
          {
            id: "pin",
            type: "ellipse",
            parent: "bar",
            position: "absolute",
            x: 2,
            y: 4,
            width: 4,
            height: 4
          },
          {
            id: "wrap",
            type: "frame",
            widthMode: "fill",
            heightMode: "hug",
            layout: { direction: "row", wrap: true, gap: 8 }
          },
          ...["a", "b", "c"].map((id) => ({ id, type: "rect", parent: "wrap", width: 150, height: 15 })),
          { id: "fixed", type: "frame", width: 120, height: 30 },
          box("child", "rect", { parent: "fixed", width: 50, height: 10 })
        ]),
        layout
      },
      board("manual", [box("untouched")])
    )
  );
  const orig = await inspect(first);
  const [bar, pay, bill, pin, wrap, a, b, c, fixed, child] = orig.boards[0].layers;
  assert.deepEqual(orig.boards[0].layout, layout);
  assert.deepEqual(bar.gradient, gradient);
  assert.deepEqual(pay.shadow, shadow);
  assert.deepEqual([bar.x, bar.y, bar.width, pay.y, pay.height, bill.height], [16, 12, 318, 6, 38, 40]);
  assert.deepEqual(
    [pin.x, pin.y, wrap.height, a.x, b.x, c.x, c.y, fixed.y, child.x, child.y],
    [2, 4, 38, 0, 158, 0, 23, 116, 10, 12]
  );
  const second = await revise(first, { changes: [{ id: "pay", text: "确认支付 ¥360" }] });
  const doc = await inspect(second);
  const [, long, narrow] = doc.boards[0].layers;
  assert.equal(long.widthMode, "hug");
  assert(long.width > pay.width + 35);
  assert(narrow.width < bill.width - 35);
  assert(Math.abs(narrow.x - long.width - 10) < 0.01);
  assert.deepEqual(doc.boards[1], orig.boards[1]);
  assert.deepEqual(await inspect(first), orig);
  const { graph, page } = parsePrototype(await readFile(second.absolutePath, "utf8"), second.artifactPath);
  assert.equal(graph.hitTestDeep(bar.x + long.width - 8, bar.y + 24, page.id).id, "pay");
});

test("bad layout and paint name the element and leave the task unpublished", async (t) => {
  const { run } = await fixture(t);
  const bad = (patch) => run(create(board("home", [box("cta", "button", { text: "确认", ...patch })])));
  await assert.rejects(bad({ widthMode: "fill" }), /cta.*fill.*parent/);
  await assert.rejects(bad({ layout: { direction: "row" } }), /cta.*frame/);
  await assert.rejects(
    bad({
      gradient: {
        angle: 0,
        stops: [
          { offset: 1, color: "#FFF" },
          { offset: 0, color: "#333" }
        ]
      }
    }),
    /cta.*sort/
  );
  await assert.rejects(bad({ shadow: { x: 0, y: 1, blur: 2, color: "url(file:bad)" } }), /cta.*shadow/);
  await assert.rejects(bad({ style: "display:none" }), /cta/);
  await assert.rejects(
    run(create(board("home", [{ id: "tiny", type: "text", text: "a", width: 100, height: 20 }]))),
    /tiny.*x and y/
  );
  assert.deepEqual((await run({ action: "list" })).prototypes, []);
});

test("layout frames expose overflowing content to hit testing unless they explicitly clip", async (t) => {
  const { run, revise } = await fixture(t);
  const base = await run(
    create(
      board("page", [
        box("row", "frame", { width: 80, height: 50, layout: { direction: "row" } }),
        box("button", "button", { parent: "row", position: "absolute", x: 55, y: 5, width: 70, height: 36 }),
        box("manual", "frame", { x: 10, y: 100, width: 80, height: 50 }),
        box("legacy", "button", { parent: "manual", x: 55, y: 5, width: 70, height: 36 })
      ])
    )
  );
  const load = async (ref) => parsePrototype(await readFile(ref.absolutePath, "utf8"), ref.artifactPath);
  const original = await load(base);
  assert.equal(original.graph.hitTestDeep(110, 30, original.page.id)?.id, "button");
  assert.notEqual(original.graph.hitTestDeep(110, 115, original.page.id)?.id, "legacy");
  const next = await revise(base, { changes: [{ id: "row", clip: true }] });
  const clipped = await load(next);
  assert.notEqual(clipped.graph.hitTestDeep(110, 30, clipped.page.id)?.id, "button");
  assert.equal(clipped.graph.hitTestDeep(75, 30, clipped.page.id)?.id, "button");
  assert.equal(clipped.boards[0].clipsContent, true);
});

test("hug text wraps to the inner width and pushes following items without spurious warnings", async (t) => {
  const { run, inspect, revise } = await fixture(t);
  const first = await run(
    create({
      ...board("page", [
        {
          id: "card",
          type: "frame",
          width: 240,
          heightMode: "hug",
          layout: { direction: "column", padding: 20, gap: 10 }
        },
        {
          id: "caption",
          parent: "card",
          type: "text",
          text: "孩子的冬令营",
          widthMode: "hug",
          heightMode: "hug",
          fontSize: 13,
          lineHeight: 18
        },
        {
          id: "action",
          parent: "card",
          type: "button",
          widthMode: "fill",
          height: 38,
          text: "查看",
          shadow: { x: 0, y: 7, blur: 35, color: "#00000033" }
        }
      ]),
      layout: { direction: "column" }
    })
  );
  assert(!("layoutIssues" in first));
  const next = await revise(first, {
    changes: [{ id: "caption", text: "孩子的冬令营，含交通、保险和两套滑雪服" }]
  });
  const [card, caption, action] = (await inspect(next)).boards[0].layers;
  assert.equal(caption.width, 200);
  assert.equal(caption.height, 36);
  assert.equal(action.y, 66);
  assert.equal(card.height, 124);
  assert(!("layoutIssues" in next));
});

test("layout issues are bounded, use parent and board coordinates, and never block publication", async (t) => {
  const { run, inspect, revise } = await fixture(t);
  const v1 = await run(
    create(
      board("page", [
        box("group", "frame", { x: 200, y: 0, width: 140, height: 90 }),
        box("label", "text", {
          parent: "group",
          text: "超出手写坐标的边界",
          x: 122,
          y: 15,
          width: 43,
          height: 12,
          fontSize: 16
        }),
        box("hidden", "text", { hidden: true, text: "Hidden", x: 600 })
      ])
    )
  );
  assert.equal(v1.layoutIssues.length, 1);
  assert.match(v1.layoutIssues[0], /label.*group.*右25px.*page.*右15px.*文字被截断/);
  assert(!("layoutIssues" in (await inspect(v1))));
  const v2 = await revise(v1, { changes: [{ id: "label", x: 0, width: 130, height: 55 }] });
  assert(!("layoutIssues" in v2));
  const many = await revise(v2, {
    boards: [
      board(
        "extra",
        Array.from({ length: 12 }, (_, i) => box("spill" + i, "rect", { x: -5, y: 245 }))
      )
    ]
  });
  assert.equal(many.layoutIssues.length, 10);
  assert.match(many.layoutIssues[0], /spill0.*extra.*左5px.*下31px/);
  assert.equal(many.version, 3);
});

test("prototype progress distinguishes an incomplete call, creation, a revision and inspection", () => {
  const label = (action) => {
    const view = recordContent({ name: "design_prototype", args: { action }, result: { data: {} } });
    return view.title ?? view.subject;
  };
  assert.equal(label(), "设计原型");
  assert.equal(label("create"), "设计原型");
  assert.equal(label("revise"), "更新原型");
  assert.equal(label("guide"), "查阅设计规范");
  assert.equal(label("style"), "参考设计风格");
  assert.equal(label("screenshot"), "检查原型截图");
  assert.equal(label("inspect"), "查看原型");
  assert.equal(label("list"), "查看原型");
});

test("an archived publication delivers once, bound to the matching task and indexed artifact", async (t) => {
  const { run } = await fixture(t);
  const ref = await run(create(...Array.from({ length: 50 }, (_, i) => board("board" + i))));
  const { replacement } = prepareToolResult(
    {
      toolName: "design_prototype",
      toolCallId: "make",
      isError: false,
      content: [{ type: "text", text: JSON.stringify(ref) }],
      details: ref
    },
    0
  );
  assert.doesNotMatch(replacement.content[0].text, /prototype\.json/);
  const { result } = summarizeToolResult(replacement, false);
  const event = { type: "tool_execution_end", toolName: "design_prototype", result, isError: false };
  const item = {
    taskId: "design-task",
    relativePath: ref.artifactPath,
    artifactId: ref.artifactId,
    sha256: ref.sha256,
    producerAgentId: "main"
  };
  const cards = (events, artifacts = [item]) => publishedPrototypes(events, item.taskId, artifacts);
  const links = cards([event, { type: "runtime_event", payload: event }]);
  assert.equal(links.size, 1);
  assert.equal(links.get(ref.artifactPath).taskId, item.taskId);
  assert.equal(cards([event], []).size, 0);
  assert.equal(cards([event], [{ ...item, taskId: "elsewhere" }]).size, 0);
  assert.equal(cards([event], [{ ...item, artifactId: "unrelated" }]).size, 0);
  assert.equal(cards([event], [{ ...item, sha256: "changed" }]).size, 0);
  assert.equal(cards([{ ...event, isError: true }]).size, 0);
  assert.equal(cards([{ ...event, toolName: "another_tool" }]).size, 0);
  assert.equal(cards([{ ...event, result: { details: { artifactPath: ref.artifactPath } } }]).size, 0);
});

test("revision history uses a single winner, keeps board positions, and rejects stale and cross-task edits", async (t) => {
  const { run, inspect, revise } = await fixture(t);
  const initial = await run(
    create(
      board("one", [box("group", "frame"), box("nested", "text", { parent: "group", text: "初稿" })]),
      board("two")
    )
  );
  const original = await inspect(initial);
  const work = [1, 2].map((i) =>
    revise(initial, {
      changes: [
        { id: "nested", text: "change " + i },
        { id: "one", width: 380 }
      ]
    })
  );
  const results = await Promise.allSettled(work);
  const winners = results.filter((r) => r.status === "fulfilled");
  assert.equal(winners.length, 1);
  assert.match(results.find((r) => r.status === "rejected").reason.message, /newer version/);
  const next = winners[0].value;
  assert.equal(next.version, 2);
  assert.equal(next.id, initial.id);
  assert.deepEqual((await inspect(next, "two")).boards, [original.boards[1]]);
  await assert.rejects(revise(initial, { remove: ["group"] }), /newer version/);
  const last = await revise(next, { title: "编辑后", remove: ["group"], boards: [board("three")] });
  assert.equal(last.version, 3);
  const after = await inspect(last);
  assert.deepEqual(after.boards[0].layers, []);
  assert.deepEqual(
    after.boards.map((b) => b.id),
    ["one", "two", "three"]
  );
  assert.deepEqual(await inspect(initial), original);
  assert.deepEqual(
    (await run({ action: "list" })).prototypes.map((p) => p.artifactPath),
    [last.artifactPath, next.artifactPath, initial.artifactPath]
  );
  await assert.rejects(
    run({ action: "inspect", artifactPath: last.artifactPath }, { taskId: "another" }),
    /ENOENT/
  );
  await assert.rejects(revise(last, { changes: [{ id: "absent", y: 34 }] }), /Unknown id/);
  await assert.rejects(run({ action: "inspect", artifactPath: "../" + last.artifactPath }), /task-relative/);
  await assert.rejects(inspect(last, "absent"), /Unknown board/);
});

test("malformed inputs, stale identity and interaction targets are rejected without publishing", async (t) => {
  const { run, inspect } = await fixture(t);
  const child = { id: "child", type: "text", parent: "later", width: 100, height: 20 };
  for (const layers of [[child], [child, box("later", "frame")]])
    await assert.rejects(run(create(board("one", layers))), /child.*parent later not found.*earlier frame/);
  const boards = Array.from({ length: 4 }, (_, b) =>
    board(
      `b${b}`,
      Array.from({ length: 1250 }, (_, i) => box(`item${b}_${i}`))
    )
  );
  await assert.rejects(run(create(...boards)), /5004 elements.*5000.*Reduce.*boards or layers/);
  const bad = [
    create({ ...board("edge"), x: 1_000_000 }, board("overflow")),
    create(board("one", [box("duplicate"), box("duplicate")])),
    create(board("one", [box("item", "button", { focusBoard: "absent" })])),
    create(board("one", [box("item", "button", { enabledBy: "missing" })])),
    create(board("one", [box("item", "radio")])),
    create(board("one", [box("item", "icon", { icon: "bad<name" })])),
    create(board("one", [box("item", "path", { path: "M0 0 url(file://host)" })])),
    create(board("one", [box("item", "button", { onClick: "unexpected" })])),
    create(
      board("one", [box("frame", "frame")]),
      board("two", [box("action", "button", { toggle: "frame" })])
    ),
    create(board("one", [box("item", "script")])),
    create(board("one", [box("item", "rect", { fill: "url(https://invalid)" })])),
    { ...create(board("one")), title: "../outside" },
    { ...create(board("one")), title: "con" },
    { ...create(board("one")), title: "   " },
    create(
      board(
        "one",
        Array.from({ length: 150 }, (_, i) => box("item" + i, "text", { text: "x".repeat(8000) }))
      )
    )
  ];
  for (const args of bad) await assert.rejects(run(args));
  assert.deepEqual((await run({ action: "list" })).prototypes, []);
  const ref = await run(create(board("first")));
  const content = await readFile(ref.absolutePath, "utf8");
  await writeFile(ref.absolutePath, JSON.stringify({ ...JSON.parse(content), version: 4 }));
  await assert.rejects(inspect(ref), /identity/);
  await writeFile(ref.absolutePath, "X".repeat(maxPrototypeBytes + 1));
  await assert.rejects(inspect(ref), /exceeds/);
  if (process.platform !== "win32") {
    const sibling = await run(create(board("sibling")));
    await unlink(ref.absolutePath);
    await symlink(sibling.absolutePath, ref.absolutePath);
    await assert.rejects(inspect(ref), /regular file/);
  }
});

test("a multi-board review preserves text, version, target and region across a saved user turn", () => {
  const path = "prototypes/aaaa0000aaaa0000aaaa/v12-2/inbox.prototype.json";
  const ref = prototypeReference(path);
  const comment = {
    boardId: "one",
    board: "首页",
    layerId: "box",
    target: "按钮",
    bounds: { x: 0, y: 5, width: 32, height: 22 },
    text: '删除「确认」\\n<img src=x onerror="bad()">\n@other'
  };
  const comments = [
    comment,
    { ...comment, board: "二", boardId: "two", target: "框选区域", layerId: undefined }
  ];
  const prompt = reviewPrompt(ref, comments);
  const review = readReview(prompt);
  assert.deepEqual(review.comments, JSON.parse(JSON.stringify(comments)));
  const markup = reviewBubble(review, "task-id");
  assert.doesNotMatch(markup, /<img src=x/);
  assert.match(markup, /&lt;img/);
  assert.match(markup, /首页 \/ 按钮/);
  assert.match(markup, /data-review-index="1"/);
  assert.equal(readReview(prompt.replace('"version":12', '"version":11')), undefined);
  assert.equal(readReview(prompt + " extra"), undefined);
  assert.equal(readReview("一般消息"), undefined);
  assert.equal(prototypeCard({ artifactPath: "file.prototype.json" }), undefined);
  assert.match(
    prototypeCard({ artifactPath: path, taskId: "task-id", href: "/files/test" }),
    /2 个画板 · V12/
  );
});

test("style discovery provides usable roles and relevant guides without publishing an artifact", async (t) => {
  const { run, inspect } = await fixture(t);
  const index = await run({ action: "style" });
  assert.equal(index.styles.length, 63);
  assert.equal(index.palettes.length, 26);
  assert.equal(new Set(index.styles.map((s) => s.name)).size, index.styles.length);
  const found = await run({ action: "style", query: "technical console" });
  assert.ok(found.styles.some((s) => s.name === "Technical Console 1"));
  for (const { name } of index.styles) {
    const chosen = await run({ action: "style", style: name });
    assert.ok(index.palettes.includes(chosen.colors.name));
    assert.match(chosen.colors.ink, /^#[0-9a-f]{6}$/i);
    assert.ok(
      chosen.composition &&
        chosen.execution &&
        chosen.treatment &&
        chosen.typography.heading.fontSize > chosen.typography.body.fontSize
    );
  }
  const darkPanel = await run({ action: "style", style: "Product Demo", palette: "Parchment Gold" });
  assert.equal(darkPanel.colors.ink, "#1A1A1A");
  assert.equal(darkPanel.colors.onSubtle, "#FFFFFF");
  const guide = await run({ action: "guide", topics: ["table", "mobile-app"] });
  assert.deepEqual(Object.keys(guide.guides), ["table", "mobile-app"]);
  const withTopics = await run({ action: "style", topics: ["table", "mobile-app"] });
  assert.deepEqual(withTopics.guides, guide.guides);
  assert.deepEqual(withTopics.styles, index.styles);
  const ref = await run({
    action: "style",
    style: "PRODUCT DEMO",
    palette: "Terminal Green",
    fonts: { data: "mono" },
    elevation: "Flat",
    topics: ["mobile-app"]
  });
  assert.equal(ref.colors.onAccent, "#000000");
  assert.equal(ref.shadow, false);
  assert.deepEqual(ref.guides["mobile-app"], guide.guides["mobile-app"]);
  await assert.rejects(run({ action: "style", style: "constructor" }), /Unknown style/);
  await assert.rejects(
    run({ action: "style", style: "Product Demo", palette: "missing" }),
    /Unknown palette/
  );
  await assert.rejects(run({ action: "guide", topics: [".."] }), /Invalid prototype/);
  await assert.rejects(
    run({ action: "style", style: "Product Demo", fonts: { data: "url(https://example.org)" } }),
    /Invalid prototype/
  );
  assert.deepEqual(await run({ action: "list" }), { prototypes: [] });
  const v = await run(
    create({
      ...board("catalog"),
      layout: { direction: "column" },
      layers: ["sans", "text", "mono"].map((family) => ({
        id: family,
        type: "text",
        text: "000.11 iii 编号",
        widthMode: "hug",
        heightMode: "hug",
        ...ref.typography.data,
        fontFamily: family
      }))
    })
  );
  const [a, b, c] = (await inspect(v)).boards[0].layers;
  assert.equal(c.fontFamily, "mono");
  assert.notEqual(c.width, a.width);
  assert.notEqual(b.width, a.width);
  assert.equal(v.layoutIssues, undefined);
});

test("screenshot requests are read-only, bounded, task-scoped and honest for text models", async (t) => {
  const { run, task } = await fixture(t);
  const input = create(
    board("page", [
      box("gone", "frame", { hidden: true }),
      box("nested", "rect", { parent: "gone" }),
      box("outside", "rect", { x: 1000 })
    ])
  );
  const first = await designPrototype(task, input, {});
  const shot = (args) => run({ action: "screenshot", artifactPath: first.artifactPath, ...args });
  assert.match(first.visualCheck, /Image input unavailable/);
  const noImage = await shot({ boardId: "page" });
  assert.equal(noImage.screenshots, undefined);
  assert.deepEqual(noImage.layoutIssues, first.layoutIssues);
  assert.match(noImage.visualCheck, /Image input unavailable/);
  await assert.rejects(shot({ artifactPath: "../other/preview.html" }), /exact task-relative/);
  await assert.rejects(shot({ boardId: "absent" }), /Unknown board/);
  await assert.rejects(shot({ nodeIds: ["absent"] }), /Unknown screenshot target/);
  await assert.rejects(shot({ nodeIds: ["page"], boardId: "page" }), /either/);
  await assert.rejects(shot({ nodeIds: ["nested"] }), /hidden/);
  await assert.rejects(shot({ nodeIds: ["outside"] }), /fully clipped/);
  await assert.rejects(shot({ nodeIds: ["a", "b", "c", "d", "e"] }), /Invalid prototype/);
  await assert.rejects(shot({ url: "https://example.org/" }), /Invalid prototype/);
  await assert.rejects(
    run({ action: "screenshot", artifactPath: first.artifactPath }, { taskId: "not-mine" })
  );
  assert.equal((await run({ action: "list" })).prototypes.length, 1);
});

test(
  "targeted shots keep the requested boards even when covered by another board",
  browserTestOptions,
  async (t) => {
    const { task, run } = await fixture(t);
    const red = {
      ...board("red", [
        box("nested", "frame", { name: "Order details", fill: "#eebb44", focusBoard: "blue" })
      ]),
      x: -200,
      y: 32,
      fill: "#ff0000"
    };
    const blue = { ...board("blue"), x: red.x, y: red.y, fill: "#0000ff" };
    const images = [];
    const options = { onImage: (b) => images.push(PNG.sync.read(b)) };
    const at = (index, x, y) => {
      const { width, data } = images[index];
      const offset = (y * width + x) * 4;
      return data.subarray(offset, offset + 3).toString("hex");
    };
    const published = await designPrototype(task, create(red, blue), options);
    assert.equal(images.length, 2, published.visualCheck);
    assert.equal(at(0, 170, 125), "0000ff", "the overview keeps the real stacking order");
    assert.equal(at(1, 170, 125), "ff0000", "automatic detail belongs to the first board");
    const shot = await designPrototype(
      task,
      {
        action: "screenshot",
        artifactPath: published.artifactPath,
        nodeIds: ["blue", "nested", "red"],
        detail: true
      },
      options
    );
    assert.deepEqual(
      shot.screenshots.map((s) => s.nodeId),
      ["blue", "nested", "red"]
    );
    assert.equal(shot.layoutChecked, true);
    assert.equal(shot.screenshots[1].documentTitle, "订单 详情");
    assert.equal(shot.screenshots[1].boardName, "red");
    assert.equal(shot.screenshots[1].nodeName, "Order details");
    assert.deepEqual([at(2, 170, 125), at(3, 71, 23), at(4, 170, 125)], ["0000ff", "eebb44", "ff0000"]);
    const crop = await designPrototype(
      task,
      { action: "screenshot", artifactPath: published.artifactPath, nodeIds: ["nested"], detail: true },
      options
    );
    assert.equal(images.length, 6, crop.visualCheck);
    assert.equal(at(5, 71, 23), "eebb44", "a jump to an omitted board still renders its source");
    assert.equal((await run({ action: "list" })).prototypes.length, 1);
  }
);

test("screenshot diagnostics cover only the owning boards of the requested layers", async (t) => {
  const { run } = await fixture(t);
  const draft = await run(
    create(
      board(
        "before",
        Array.from({ length: 10 }, (_, i) => box("overflow" + i, "rect", { x: 330 }))
      ),
      board("wanted", [box("holder", "frame"), box("field", "rect", { parent: "holder", x: 40 })]),
      board("clean", [box("item")])
    )
  );
  const shot = (nodeIds) => run({ action: "screenshot", artifactPath: draft.artifactPath, nodeIds });
  assert.equal((await shot(["item"])).layoutIssues, undefined);
  const { layoutIssues } = await shot(["field", "wanted", "item"]);
  assert.equal(layoutIssues.length, 1);
  assert.match(layoutIssues[0], /field.*holder/);
});

test("an unavailable preview browser leaves the published prototype readable", async (t) => {
  const { task, inspect } = await fixture(t);
  const previous = process.env.FORMICAND_BROWSER_EXECUTABLE;
  process.env.FORMICAND_BROWSER_EXECUTABLE = join(task.workspaceRoot, "missing-browser");
  t.after(() => {
    if (previous === undefined) delete process.env.FORMICAND_BROWSER_EXECUTABLE;
    else process.env.FORMICAND_BROWSER_EXECUTABLE = previous;
  });
  t.mock.method(console, "warn", () => {});
  const receipt = await designPrototype(task, create(board("work")), {
    onImage() {
      assert.fail("no pixels when the browser is unavailable");
    }
  });
  assert.match(receipt.visualCheck, /Screenshot unavailable/);
  assert.equal(receipt.screenshots, undefined);
  assert.equal((await inspect(receipt)).version, 1);
});

test("after the artifact is committed, cancelling the optional preview preserves its receipt", async (t) => {
  const { task, inspect } = await fixture(t);
  const abort = new AbortController();
  let receipt;
  const ref = await designPrototype(task, create(board("work")), {
    signal: abort.signal,
    onPublished(value) {
      receipt = value;
      abort.abort();
    },
    onImage() {
      assert.fail("no screenshot after cancellation");
    }
  });
  assert.equal(receipt.artifactPath, ref.artifactPath);
  assert.match(ref.visualCheck, /cancelled/);
  assert.equal((await inspect(ref)).version, 1);
});
