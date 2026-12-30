import { startLocalProvider } from "../test/fixtures/pi-process-fixture.mjs";
import { executeDesign } from "../dist/src/workspace/design.js";
import { join } from "node:path";

// A small interactive document. Coordinates in each frame are local, including
// the two sections that move in the second revision.
export function overviewBoards() {
  const ink = "#1B212A",
    muted = "#737B88",
    blue = "#355FE6",
    line = "#DEE3E8";
  const rect = (id, x, y, width, height, props = {}) => ({ id, type: "rect", x, y, width, height, ...props });
  const label = (id, text, x, y, width, fontSize = 15, fontWeight = 400, color = ink, props = {}) =>
    rect(id, x, y, width, Math.ceil(fontSize * 1.6), {
      type: "text",
      text,
      fontSize,
      fontWeight,
      color,
      ...props
    });
  const symbol = (id, icon, x, y, size, color) =>
    rect(id, x, y, size, size, {
      type: "icon",
      icon,
      color,
      library: icon === "search" ? "Material Symbols Rounded" : "lucide"
    });
  const button = (id, text, x, y, width, focusBoard, props = {}) =>
    rect(id, x, y, width, 40, { type: "button", text, focusBoard, ...props });
  function machine(id, name, x, lineColor) {
    return [
      rect(id, x, 52, 354, 144, {
        type: "frame",
        name,
        fill: "#F9FBFB",
        stroke: line,
        radius: 14,
        focusBoard: "device"
      }),
      ...[
        symbol(id + "Icon", x ? "server" : "laptop", 20, 20, 20, "#68727D"),
        label(id + "Name", name, 50, 17, 220, 16, 600),
        symbol(id + "Go", "chevron-right", 314, 20, 17, muted),
        label(id + "Count", x ? "1" : "3", 20, 44, 28, 32, 600),
        label(id + "Run", "运行中", 53, 61, 78, 14, 450, muted),
        label(id + "Wait", "1 条待回复", 20, 99, 150, 13, 400, muted),
        label(id + "Cpu", x ? "CPU   16%" : "CPU   32%", 272, 53, 80, 12, 450, muted),
        rect(id + "Graph", 196, 85, 136, 31, {
          type: "path",
          stroke: lineColor,
          strokeWidth: 1.8,
          path: "M1 22 Q10 16 16 20 T28 15 L38 17 45 8 60 14 69 10 75 3 83 9 96 8 105 16 112 18 120 11 131 15"
        })
      ].map((l) => ({ ...l, parent: id }))
    ].map((l) => (l.id === id ? { ...l, parent: "computers" } : l));
  }
  const question = "离线搜索也要匹配备注里的文字吗？";
  const options = (prefix, parent, x, y, width, dy) =>
    ["同时搜索备注", "只搜名称和城市"].map((text, i) =>
      rect(prefix + i, x + (dy ? 0 : i * 164), y + dy * i, width, 40, {
        type: "radio",
        name: text,
        text,
        group: prefix,
        radius: 9,
        stroke: line,
        ...(parent ? { parent } : {})
      })
    );
  return [
    {
      id: "home",
      name: "工作概览",
      x: -120,
      y: 20,
      width: 790,
      height: 714,
      layers: [
        label("heading", "工作概览", 34, 30, 380, 27, 650),
        label("date", "12 月 26 日，周六    ·    10:24 更新", 34, 73, 450, 13, 400, muted),
        rect("projects", 628, 42, 128, 39, { radius: 11, stroke: line }),
        symbol("folder", "folder", 644, 54, 16, "#6C727A"),
        label("filter", "全部项目", 670, 50, 65, 14, 500),
        symbol("arrow", "chevron-down", 733, 54, 14, muted),
        rect("computers", 34, 125, 722, 201, { type: "frame", name: "电脑状态" }),
        label("devicesTitle", "电脑状态", 0, 0, 300, 18, 600, ink, { parent: "computers" }),
        rect("dot", 650, 10, 8, 8, { type: "ellipse", fill: "#24AB82", parent: "computers" }),
        label("online", "2 台在线", 664, 4, 58, 13, 400, muted, { parent: "computers" }),
        ...machine("laptop", "MacBook Pro", 0, "#12A582"),
        ...machine("server", "Mac mini", 368, blue),
        rect("inbox", 34, 364, 722, 318, { type: "frame", name: "待我回复" }),
        ...[
          label("inboxTitle", "待我回复", 0, 0, 200, 18, 600),
          rect("count", 87, 4, 25, 21, { fill: "#F1F2F5", radius: 6 }),
          label("pending", "2", 96, 5, 20, 12, 500, muted),
          label("priority", "最新优先", 647, 4, 65, 13, 400, muted),
          symbol("cycle", "chevron-down", 705, 7, 14, muted),
          rect("question", 0, 45, 722, 162, { stroke: "#CFD6DF", radius: 14 }),
          rect("searchBg", 20, 65, 35, 35, { fill: "#FFF1E4", radius: 10 }),
          symbol("searchIcon", "search", 29, 74, 17, "#CB630E"),
          label("itemTitle", "离线搜索收藏地点", 68, 62, 155, 15, 600),
          label("source", "Atlas   ·   MacBook Pro", 228, 63, 246, 13, 400, muted),
          label("time", "3 分钟前", 620, 64, 81, 12, 400, muted),
          symbol("more", "chevron-up", 680, 66, 14, muted),
          label("questionText", question, 68, 94, 540, 15, 400, "#465061"),
          ...options("answer", null, 68, 142, 150, 0),
          button("reply", "回复", 608, 142, 86, "done", { enabledBy: "answer", name: "回复按钮" }),
          rect("another", 0, 222, 722, 95, { stroke: line, radius: 14, focusBoard: "replyBoard" }),
          rect("docBg", 20, 242, 35, 35, { fill: "#EFEDFB", radius: 10 }),
          symbol("doc", "file", 29, 250, 17, "#655CB7"),
          label("docTitle", "文件预览改版", 68, 238, 133, 15, 600),
          label("docSource", "Formicand   ·   Mac mini", 193, 240, 246, 13, 400, muted),
          label("docText", "再打开文件时，要回到上次读到的位置吗？", 68, 270, 510, 15, 400, "#465061"),
          symbol("docMore", "chevron-down", 680, 245, 14, muted)
        ].map((l) => ({ ...l, parent: "inbox" }))
      ]
    },
    {
      id: "replyBoard",
      name: "回复任务",
      x: 776,
      y: 20,
      width: 458,
      height: 386,
      layers: [
        rect("box", 28, 26, 41, 41, { fill: "#FFF1E4", radius: 11 }),
        symbol("lens", "search", 39, 37, 19, "#CB630E"),
        label("task", "离线搜索收藏地点", 82, 23, 315, 17, 600),
        label("taskSource", "Atlas   ·   MacBook Pro", 82, 49, 280, 12, 400, muted),
        rect("divider", 28, 92, 402, 1, { fill: line }),
        label("q", question, 28, 116, 400, 17, 600),
        ...options("option", null, 28, 167, 402, 53),
        button("post", "回复", 306, 318, 124, "done", { enabledBy: "option" }),
        label("later", "稍后回复", 28, 325, 110, 14, 450, muted, { focusBoard: "home" })
      ]
    },
    {
      id: "done",
      name: "已回复",
      x: 776,
      y: 516,
      width: 458,
      height: 218,
      layers: [
        rect("success", 28, 27, 40, 40, { type: "ellipse", fill: "#DBF5EB" }),
        symbol("ok", "check", 38, 37, 20, "#059979"),
        label("status", "已回复", 82, 31, 320, 19, 600),
        label("result", "同时搜索备注", 28, 91, 386, 16, 550),
        label("caption", "Atlas 正在继续处理「离线搜索收藏地点」。", 28, 121, 400, 14, 400, muted),
        label("back", "←  返回工作概览", 28, 167, 232, 14, 500, blue, { focusBoard: "home" })
      ]
    },
    {
      id: "device",
      name: "电脑详情",
      x: -120,
      y: 843,
      width: 790,
      height: 406,
      layers: [
        symbol("deviceLogo", "laptop", 38, 35, 29, muted),
        label("deviceName", "MacBook Pro", 83, 24, 480, 22, 600),
        label("system", "macOS   ·   Apple M4 Pro", 83, 59, 380, 14, 400, muted),
        label("state", "●  在线", 689, 35, 90, 14, 500, "#069C7D"),
        rect("data", 34, 109, 722, 132, { fill: "#FAFBFB", stroke: line, radius: 12 }),
        label("cpu", "CPU   32%", 54, 124, 260, 16, 600),
        rect("spark", 54, 162, 670, 54, {
          type: "path",
          stroke: "#0CA687",
          strokeWidth: 2,
          path: "M0 41 L32 40 45 31 68 38 89 21 121 28 141 23 178 36 223 26 260 28 300 10 322 25 360 9 400 21 460 28 476 25 500 40 530 35 570 31 601 28 625 33 651 20 670 23"
        }),
        label("running", "运行中", 34, 265, 125, 16, 600),
        label("action", "离线搜索收藏地点", 34, 303, 330, 15, 500, muted),
        label("return", "←  返回工作概览", 34, 352, 220, 14, 500, blue, { focusBoard: "home" })
      ]
    }
  ];
}

export function drawBoards(boards = overviewBoards(), title = "观测首页") {
  const script = [`Title(${JSON.stringify(title)})`];
  for (const { layers, ...board } of boards) {
    script.push(`Insert(page,${JSON.stringify({ ...board, type: "frame", layout: "none" })})`);
    for (const { parent, ...layer } of layers) {
      const node = layer.type === "frame" ? { ...layer, layout: "none" } : layer;
      script.push(`Insert(${JSON.stringify(parent ?? board.id)},${JSON.stringify(node)})`);
    }
  }
  return script;
}
export async function publishDesign(task, script, doc) {
  const input = Array.isArray(script) ? script.join("\n") : script;
  const result = await executeDesign(task, { input, doc });
  if (!result.saved || result.incomplete) throw Error(JSON.stringify(result).slice(0, 800));
  const ref = result;
  const absolutePath = join(task.workspaceRoot, task.taskId, "artifacts", ref.artifactPath);
  return { ...ref, absolutePath };
}

// Hold the real clip animation until the test closes, resizes or finishes
// the panel. Let any work already scheduled by the click reach the browser.
export function pauseDesignMotion(button) {
  return button.evaluate(async (control) => {
    control.focus({ preventScroll: true });
    control.click();
    const pane = document.querySelector("#design-pane");
    const motion = pane.getAnimations().find((a) => a.effect.getKeyframes().some((f) => f.clipPath));
    motion.pause();
    motion.currentTime = motion.effect.getTiming().duration * 0.8;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return motion.effect.getKeyframes().map((frame) => frame.clipPath);
  });
}

export const moveSections = [
  "Update('home',{stroke:'#365fe0',strokeWidth:2})",
  "Update('inbox',{y:125})",
  "Update('computers',{y:482})",
  "Update('reply',{x:395})"
];
export async function prototypeProvider({
  beforeEnable,
  beforeRevision,
  beforeFirst,
  afterFirst,
  afterRevision,
  batches = [drawBoards().join("\n")],
  newDesign = false,
  revision = moveSections.join("\n")
} = {}) {
  let stage = 0;
  return startLocalProvider({
    model: "browser-fixture",
    async handle(body, requests) {
      const call = (name, args) => ({ name, arguments: args, callId: "prototype_" + requests.length });
      const has = (name) => body.tools?.some((t) => t.function.name === name);
      if (has("formicand_connection_check"))
        return call("formicand_connection_check", { status: "connected", color: "none", code: "none" });
      if (!has("design_execute")) {
        await beforeEnable?.();
        return call("enable_tools", { groups: ["design"] });
      }
      const index = stage++;
      if (index < batches.length) {
        if (index === 0) await beforeFirst?.();
        const item = batches[index];
        const script = typeof item === "function" ? await item() : item;
        return call("design_execute", { input: script });
      }
      if (index === batches.length) {
        await afterFirst?.();
        return { text: "上方是两台电脑的运行状态，下面是两条待回复的任务。可以直接试着回复第一条。" };
      }
      if (index === batches.length + 1)
        return newDesign ? call("enable_tools", { groups: ["design"] }) : call("design_context", {});
      if (index === batches.length + 2) {
        await beforeRevision?.();
        return call("design_execute", { input: revision, doc: newDesign ? "new" : undefined });
      }
      await afterRevision?.();
      return { text: "已把「待我回复」移到电脑状态上方，并把回复按钮移到选项旁。" };
    }
  });
}
