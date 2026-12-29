import { getParentWorldMatrix } from "@open-pencil/scene-graph/coordinate";
import Matrix from "@open-pencil/scene-graph/matrix";
import { escapeHtml as esc } from "../ui/html.js";
import { ui } from "../ui/language.js";

const round = (n) => Math.round(n * 100) / 100;
const action = (key, label) =>
  '<button type="button" data-canvas-action="' + key + '">' + label + "</button>";
const option = (id, name, active) =>
  '<option value="' + esc(id) + '"' + (active ? " selected" : "") + ">" + esc(name) + "</option>";
const txt = (name, label, value, type = "text", attributes = "") =>
  "<label>" +
  label +
  '<input type="' +
  type +
  '" name="' +
  name +
  '" value="' +
  esc(String(value)) +
  '" ' +
  attributes +
  "></label>";
const number = (key, label, value) => txt(key, label, round(value), "number", 'step="any" required');
const picker = (name, label, entries, current) =>
  "<label>" +
  label +
  '<select name="' +
  name +
  '">' +
  entries.map(([key, text]) => option(key, text, key === current)).join("") +
  "</select></label>";

// Read resolved values only. Submit changed fields so editing a label never
// replaces a variable binding, a responsive width, or a gradient elsewhere.
export function layerEditor({
  border,
  position,
  root,
  scene,
  drawer,
  canvas,
  lookup,
  select,
  signal,
  ref,
  editRequest,
  showToast
}) {
  const { graph } = scene;
  let ids = [],
    current,
    form,
    initial,
    busy = false,
    dirty = false,
    nextId,
    parentId,
    waiting;
  const viewId = crypto.randomUUID();
  const resize = document.createElement("span");
  resize.className = "canvas-resize";
  resize.setAttribute("aria-hidden", "true");
  border.append(resize);
  let drag;
  resize.addEventListener(
    "pointerdown",
    (e) => {
      e.stopPropagation();
      if (e.button || busy || waiting || dirty || !current) return;
      e.preventDefault();
      const n = graph.getNode(current);
      drag = {
        id: current,
        pointer: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        width: n.width,
        height: n.height,
        scale: border.getBoundingClientRect().width / n.width,
        digest: ref.digest
      };
      resize.setPointerCapture(e.pointerId);
    },
    { signal }
  );
  function dimensions(e) {
    const size = (length, amount) => Math.max(1, Math.min(16384, round(length + amount / drag.scale)));
    return { width: size(drag.width, e.clientX - drag.x), height: size(drag.height, e.clientY - drag.y) };
  }
  resize.addEventListener(
    "pointermove",
    (e) => {
      if (!drag || e.pointerId !== drag.pointer) return;
      const { width, height } = dimensions(e);
      border.style.width = width * drag.scale + "px";
      border.style.height = height * drag.scale + "px";
    },
    { signal }
  );
  function finishResize(e) {
    if (!drag || e.pointerId !== drag.pointer) return;
    const done = drag;
    const patch = dimensions(e);
    if (patch.width === round(done.width)) delete patch.width;
    if (patch.height === round(done.height)) delete patch.height;
    drag = undefined;
    position();
    if (
      e.type === "pointerup" &&
      done.digest === ref.digest &&
      done.id === current &&
      Object.keys(patch).length
    )
      void send([update(current, patch)]);
  }
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
    resize.addEventListener(type, finishResize, { signal });
  window.addEventListener(
    "pagehide",
    () => {
      if (current) publish([]);
    },
    { signal }
  );
  window.addEventListener(
    "pageshow",
    (event) => {
      if (current && event.persisted) publish(ids.slice());
    },
    { signal }
  );
  let publishing = Promise.resolve();
  function publish(select) {
    const body = { doc: ref.id, digest: ref.digest, edit: { select, view: viewId } };
    publishing = publishing
      .then(() => editRequest(body, select.length ? signal : new AbortController().signal))
      .catch((error) => {
        if (!signal.aborted) showToast(error.message);
      });
  }
  const spec = (id) => lookup(id);
  const target = (id) =>
    spec(id)?.designInfo?.path ??
    (spec(graph.getNode(id)?.parentId)?.standalone ? graph.getNode(id).parentId : id);
  const coordinate = (id, key) =>
    key === "y" ? (spec(id)?.designInfo?.pageY ?? graph.getNode(id).y) : graph.getNode(id).x;
  const inFlow = (id) => spec(graph.getNode(id)?.parentId)?.layout && spec(id).position !== "absolute";
  const update = (id, patch) => ({ action: "update", id: target(id), patch });
  function mark() {
    for (const el of root.querySelectorAll("[data-edit-selection]")) delete el.dataset.editSelection;
    if (ids.length > 1) {
      const selected = new Set(ids);
      for (const el of root.querySelectorAll(".prototype-world [data-layer]"))
        if (selected.has(el.dataset.layer)) el.dataset.editSelection = "";
    }
  }
  function clear() {
    if (current) publish([]);
    waiting = undefined;
    dirty = false;
    ids = [];
    current = undefined;
    nextId = undefined;
    mark();
  }
  function lock() {
    drawer.setAttribute("aria-busy", String(busy || Boolean(waiting)));
    const fieldset = drawer.querySelector("fieldset");
    if (fieldset) fieldset.disabled = busy || Boolean(waiting);
  }
  async function send(edit) {
    if (busy || waiting || signal.aborted) return;
    const digest = ref.digest;
    busy = true;
    lock();
    try {
      const result = await editRequest({ doc: ref.id, digest, edit }, signal);
      if (!result || signal.aborted) return;
      if (current && ref.digest === digest && result.file && result.file.sha256 !== digest)
        waiting = result.file.sha256;
      if (!result.error || result.error === "file_changed") dirty = false;
      if (result.error) {
        const messages = {
          file_changed: ui("设计稿已更新，请检查图层后再修改"),
          undo_unavailable: ui("没有可撤销的修改"),
          redo_unavailable: ui("没有可重做的修改")
        };
        showToast(messages[result.error] ?? result.message ?? ui("无法编辑图层"));
      } else if (current && Array.isArray(edit) && ["copy", "insert", "instance"].includes(edit[0].action))
        nextId = result.selection;
    } catch (error) {
      if (!signal.aborted) showToast(error.message);
    } finally {
      busy = false;
      lock();
      drawer.dispatchEvent(new Event("canvas-settled"));
    }
  }
  function offsetPatch(id, x, y) {
    const n = graph.getNode(id);
    // A pointer delta is a world vector, independent of the parent's origin.
    const inverse = Matrix.invert(getParentWorldMatrix(graph.getNode(n.parentId), graph));
    const [ox, oy, dx, dy] = inverse ? Matrix.mapPoints(inverse, [0, 0, x, y]) : [0, 0, x, y];
    return {
      x: round(n.x + dx - ox),
      y: round(coordinate(id, "y") + dy - oy),
      ...(inFlow(id) ? { position: "absolute" } : {})
    };
  }
  const shift = ({ x, y }) => send(ids.map((id) => update(id, offsetPatch(id, x, y))));
  function show(node, item, info, gesture = {}) {
    const { id } = node;
    if (!gesture.refresh && !gesture.extend && !(gesture.offset && ids.includes(id))) ids = [];
    ids = ids.filter((k) => spec(k) && k !== id && !graph.isWithin(id, k) && !graph.isWithin(k, id));
    if (ids.length >= 100) ids.shift();
    ids.push(id);
    publish(ids.slice());
    current = id;
    parentId = node.parentId;
    const board = scene.specs.has(id);
    const note = info.note;
    const frame = !note && !item.standalone && (board || item.type === "frame");
    const label = note ? graph.getChildren(id)[0]?.text : node.text;
    const text = note || item.type === "text" || Boolean(label);
    const surface = note ? "color" : item.type === "text" && item.color ? "color" : "fill";
    const fill = item[surface] ?? item.fill ?? (item.type === "text" ? "#1C2028" : "");
    const layout = item.layout;
    const multi = ids.length > 1;
    resize.hidden = multi;
    for (let p = node; p && p.id !== scene.page.id; p = graph.getNode(p.parentId)) {
      if (p.rotation || p.flipX || p.flipY) {
        resize.hidden = true;
        break;
      }
    }
    const layers = [];
    const visit = (parent, depth) => {
      for (const layer of graph.getChildren(parent)) {
        const child = spec(layer.id);
        if (!child) continue;
        layers.push(option(layer.id, "　".repeat(depth) + layer.name, layer.id === id));
        if (!child.designInfo?.note) visit(layer.id, depth + 1);
      }
    };
    visit(scene.page.id, 0);
    const fields = [];
    if (!multi) {
      fields.push(txt("name", ui("图层名称"), node.name, "text", 'maxlength="160" required class="wide"'));
      if (text)
        fields.push(
          '<label class="wide">' +
            ui("文字内容") +
            '<textarea name="content" rows="2" maxlength="8192">' +
            esc(label ?? "") +
            "</textarea></label>"
        );
    }
    fields.push(
      '<div class="canvas-values">' +
        (!multi ? number("x", "X", node.x) + number("y", "Y", coordinate(id, "y")) : "") +
        number("width", ui("宽度"), node.width) +
        number("height", ui("高度"), node.height) +
        (board
          ? ""
          : number("rotation", ui("旋转"), node.rotation ?? 0) +
            number("opacity", ui("不透明度"), item.opacity ?? 1)) +
        (text && !note
          ? number("fontSize", ui("字号"), node.fontSize) + number("fontWeight", ui("字重"), node.fontWeight)
          : "") +
        (!text && !note ? number("cornerRadius", ui("圆角"), node.cornerRadius ?? 0) : "") +
        txt(
          surface,
          item.type === "text" ? ui("文字颜色") : ui("填充"),
          fill,
          "text",
          'placeholder="#RRGGBB" pattern="#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})"'
        ) +
        "</div>"
    );
    if (frame && !multi) {
      fields.push(
        picker(
          "layout",
          ui("布局"),
          [
            ["none", ui("自由布局")],
            ["horizontal", ui("横向排列")],
            ["vertical", ui("纵向排列")],
            ...(layout?.columns ? [["grid", ui("网格")]] : [])
          ],
          layout?.columns
            ? "grid"
            : layout
              ? layout.direction === "row"
                ? "horizontal"
                : "vertical"
              : "none"
        )
      );
      if (layout)
        fields.push(
          '<div class="canvas-values">' +
            number("gap", ui("间距"), layout.gap ?? 0) +
            number("padding", ui("内边距"), typeof layout.padding === "number" ? layout.padding : 0) +
            "</div>"
        );
    }
    if (!multi && !board && scene.boards.length > 1) {
      fields.push(
        picker(
          "focusBoard",
          ui("点击跳转"),
          [["", ui("无")], ...scene.boards.map((b) => [b.id, b.name])],
          item.focusBoard ?? ""
        )
      );
    }
    const list = multi
      ? "<strong>" + ids.length + " · " + ui("已选图层") + "</strong>"
      : '<select data-edit-layers aria-label="' + ui("图层列表") + '">' + layers.join("") + "</select>";
    const toolbar =
      action("undo", ui("撤销")) +
      action("redo", ui("重做")) +
      action("copy", ui("复制图层")) +
      action("delete", ui("删除"));
    const tools = multi
      ? action("left", ui("左对齐")) + action("top", ui("顶对齐"))
      : frame || spec(parentId)
        ? '<select data-edit-add aria-label="' +
          ui("添加图层") +
          '">' +
          [
            ["", ui("添加图层")],
            ["text", ui("文字")],
            ["rectangle", ui("矩形")],
            ["ellipse", ui("椭圆")],
            ["frame", ui("容器")],
            ["note", ui("便签")],
            ...[...scene.specs.values(), ...scene.layers.values()]
              .filter((v) => v.designInfo?.reusable && (frame ? v.id !== id : true))
              .map((v) => ["ref:" + v.id, ui("组件") + " · " + (v.name ?? v.id)])
          ]
            .map(([v, l]) => option(v, l, false))
            .join("") +
          "</select>"
        : "";
    const component =
      !multi && !note && !info.component && !info.path?.includes("/")
        ? action("component", info.reusable ? ui("取消组件") : ui("创建组件"))
        : "";
    const order =
      !board && !multi && !info.path?.includes("/")
        ? action("earlier", ui("上移一层")) + action("later", ui("下移一层"))
        : "";
    drawer
      .querySelector("header")
      .insertAdjacentHTML(
        "afterend",
        '<form class="canvas-properties"><fieldset>' +
          list +
          '<div class="canvas-actions">' +
          toolbar +
          "</div>" +
          fields.join("") +
          '<div class="canvas-actions">' +
          tools +
          '<button type="submit">' +
          ui("应用修改") +
          '</button></div><div class="canvas-actions">' +
          order +
          component +
          "</div></fieldset></form>"
      );
    form = drawer.querySelector("form");
    dirty = false;
    initial = new FormData(form);
    form.oninput = (e) => {
      if (e.target.name) dirty = true;
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      const patch = {};
      for (const [name, value] of new FormData(form)) {
        if (value === initial.get(name)) continue;
        patch[name] =
          form.elements.namedItem(name).type === "number"
            ? Number(value)
            : name === "focusBoard" && !value
              ? null
              : value;
      }
      if (!Object.keys(patch).length) return;
      if (inFlow(id) && ("x" in patch || "y" in patch))
        Object.assign(patch, { position: "absolute", x: patch.x ?? node.x, y: patch.y ?? node.y });
      void send(ids.map((key) => update(key, patch)));
    };
    form.onchange = (e) => {
      if (e.target.hasAttribute("data-edit-layers")) {
        select(e.target.value);
        return;
      }
      if (!e.target.hasAttribute("data-edit-add") || !e.target.value) return;
      const type = e.target.value;
      e.target.value = "";
      const parent = target(frame ? id : parentId);
      if (type.startsWith("ref:")) {
        void send([{ action: "instance", parent, ref: type.slice(4) }]);
        return;
      }
      const patch =
        type === "text"
          ? { content: ui("文字"), fontSize: 16, fill: "#20242B" }
          : type === "note"
            ? { content: ui("便签") }
            : { width: 96, height: 64, fill: "#C7CEDB" };
      void send([{ action: "insert", type, parent, patch }]);
    };
    form.onclick = (e) => {
      const button = e.target.closest("[data-canvas-action]");
      if (!button) return;
      const key = button.dataset.canvasAction;
      if (key === "delete") {
        if (ids.length === 1 && board && scene.boards.length === 1) {
          showToast(ui("请保留一个画板"));
          return;
        }
        button.textContent = ui("确认删除");
        button.dataset.canvasAction = "confirm";
        button.onblur = () => {
          button.textContent = ui("删除");
          button.dataset.canvasAction = "delete";
        };
      } else if (key === "confirm") void send(ids.map((k) => ({ action: "delete", id: target(k) })));
      else if (key === "undo" || key === "redo") void send(key);
      else if (key === "copy") duplicate();
      else if (key === "component") void send([update(id, { reusable: !info.reusable })]);
      else if (key === "earlier" || key === "later") {
        const siblings = graph.getChildren(parentId);
        const index = siblings.findIndex((v) => v.id === id) + (key === "earlier" ? -1 : 1);
        if (index >= 0 && index < siblings.length)
          void send([{ action: "move", id: target(id), parent: target(parentId), index }]);
      } else if (key === "left" || key === "top") {
        if (!ids.every((k) => graph.getNode(k).parentId === parentId))
          return showToast(ui("请在同一容器内对齐"));
        const axis = key === "left" ? "x" : "y";
        const min = Math.min(...ids.map((k) => coordinate(k, axis)));
        void send(ids.map((k) => update(k, { ...offsetPatch(k, 0, 0), [axis]: min })));
      }
    };
    mark();
    lock();
    if (gesture.offset) void shift(gesture.offset);
    if (!gesture.refresh) canvas.focus({ preventScroll: true });
  }
  function duplicate() {
    void send(
      ids.map((id) => ({
        action: "copy",
        id: target(id),
        patch: inFlow(id) ? undefined : { x: graph.getNode(id).x + 16, y: coordinate(id, "y") + 16 }
      }))
    );
  }
  root.addEventListener(
    "keydown",
    (event) => {
      if (
        root.dataset.mode !== "inspect" ||
        !current ||
        event.target.closest("input,textarea,select,[contenteditable]")
      )
        return;
      const key = event.key.toLowerCase();
      const cmd = event.metaKey || event.ctrlKey;
      if (cmd && key === "z") void send(event.shiftKey ? "redo" : "undo");
      else if (cmd && key === "d") duplicate();
      else if (key.startsWith("arrow")) {
        const step = event.shiftKey ? 10 : 1;
        void shift({
          x: key === "arrowleft" ? -step : key === "arrowright" ? step : 0,
          y: key === "arrowup" ? -step : key === "arrowdown" ? step : 0
        });
      } else return;
      event.preventDefault();
      event.stopPropagation();
    },
    { signal }
  );
  return {
    show,
    clear,
    get dirty() {
      return dirty;
    },
    ready() {
      waiting = undefined;
      lock();
    },
    refreshed(id) {
      waiting = undefined;
      const next = nextId;
      nextId = undefined;
      if (next) ids = next.filter((key) => spec(key));
      return next && ids.length
        ? ids.at(-1)
        : spec(id)
          ? id
          : spec(parentId)
            ? parentId
            : scene.boards[0]?.id;
    }
  };
}
