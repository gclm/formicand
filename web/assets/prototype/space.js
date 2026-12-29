import { browserView } from "./browser-view.js";
import { mountLibrary } from "./library.js";
import { liveScene } from "./live-scene.js";
import { parsePrototype } from "../../../src/kit/prototype/scene.ts";
import { ui } from "../ui/language.js";
import { icon } from "../ui/icons.js";
import { playMotion } from "../ui/motion.js";
import { escapeHtml as esc } from "../ui/html.js";
import { placePopover } from "../ui/popover-place.js";
import { studioMark, boardCount, paintDesignSize } from "./messages.js";
import { createViewport } from "./viewport.js";
import { mountScene } from "./scene-view.js";
import { createInspector } from "./inspector.js";
import { createComments } from "./comments.js";

function tool(name, glyph, label, caption = "") {
  return `<button type="button" data-studio="${name}" title="${label}" aria-label="${label}">${icon(glyph)}${caption ? `<span>${caption}</span>` : ""}</button>`;
}
function shell({ title, boards }) {
  const history = ui("正在查看评论");
  return `<header class="prototype-head">
    <button type="button" data-studio="designs" aria-haspopup="true" aria-expanded="false" title="${ui("切换设计稿")}">
      ${studioMark}<strong title="${esc(title)}">${esc(title)}</strong>${icon("chevron-down")}
    </button>
    <i></i>
    <button type="button" data-studio="boards" aria-label="${boardCount(boards.length)}" aria-haspopup="true" aria-expanded="false">${icon("grid")}<span>${boardCount(boards.length)}</span>${icon("chevron-down")}</button>
    <span class="prototype-spacer"></span>
    <button type="button" data-studio="threads" aria-expanded="false" aria-haspopup="true" title="${ui("评论列表")}" aria-label="${ui("评论列表")}">${icon("chat")}</button>
    <button type="button" data-studio="pending" aria-expanded="false" aria-haspopup="true" hidden><span>${ui("待发送")}</span><b class="prototype-number"></b>${icon("chevron-down")}</button>
    <button type="button" data-studio="expand"></button>
    ${tool("close", "close", ui("关闭设计稿"))}
    </header>
    <div class="prototype-stage">
      <div class="prototype-canvas" tabindex="0" aria-label="${ui("无限画布")}">
        <div class="prototype-world"></div>
        <div class="prototype-hover" hidden></div>
        <div class="prototype-inspected" hidden></div>
      </div>
      <div class="prototype-pins"></div>
      <aside class="prototype-inspector" aria-label="${ui("图层属性")}" hidden></aside>
      <div class="prototype-map" aria-hidden="true"></div>
      <div class="prototype-dock" role="group" aria-label="${ui("画布工具")}">
        ${tool("pan", "move", ui("平移画布"))}<i></i>
        <div class="prototype-modes">
          ${tool("play", "play", ui("体验"), ui("体验"))}
          ${tool("comment", "chat", ui("评论"), ui("评论"))}
          ${tool("inspect", "layers", ui("检查图层"))}
        </div>
        ${tool("restart", "rotate-ccw", ui("重新开始"))}
        ${tool("history", "history", ui("退出评论回看"), history)}
        <i></i>${tool("minus", "minus", ui("缩小"))}
        <button type="button" data-studio="zoom" data-studio-zoom aria-label="${ui("恢复为 100%")}">100%</button>
        ${tool("plus", "plus", ui("放大"))}<i></i>
        ${tool("fit", "fit", ui("适应全部画板"))}
      </div>
      <section class="prototype-editor" role="dialog" aria-label="${ui("原型评论")}" hidden></section>
    </div>
    <div class="prototype-menu" hidden></div>`;
}

function renderBoards(menu, boards, drawing, counts, focused, specs) {
  const multi = new Set(boards.map((board) => specs.get(board.id)?.pageId)).size > 1;
  menu.innerHTML = `<div>${boards
    .map((board, i) => {
      const count = counts.get(board.id);
      return `<button type="button" data-board="${board.id}" aria-current="${board.id === focused}"><span class="prototype-thumbnail" aria-hidden="true"></span><small>${String(i + 1).padStart(2, "0")}</small><strong>${esc(multi ? specs.get(board.id)?.pageName + " / " + board.name : board.name)}</strong>${count ? `<span class="prototype-number">${count}</span>` : ""}</button>`;
    })
    .join("")}</div>${tool("fit", "fit", ui("适应全部画板"), ui("适应全部画板"))}`;
  const slots = menu.querySelectorAll(".prototype-thumbnail");
  if (!drawing.virtual) {
    slots.forEach((el, index) => el.append(drawing.thumbnail(boards[index])));
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!target.isConnected) continue;
        if (isIntersecting) target.replaceChildren(drawing.thumbnail(boards[Number(target.dataset.index)]));
        else target.replaceChildren();
      }
    },
    { root: menu.firstElementChild, rootMargin: "100px 0px" }
  );
  slots.forEach((el, index) => {
    el.dataset.index = index;
    observer.observe(el);
  });
  return observer;
}

export function mountSpace(root, options) {
  const { json, toggleFull, expanded } = options;
  const ref = { ...options.ref };
  const scene = parsePrototype(json, ref.path);
  const { boards } = scene;
  root.innerHTML = shell({ ...scene.doc, boards });
  const controller = new AbortController();
  const { signal } = controller;
  const button = (name) => root.querySelector(`[data-studio="${name}"]`);
  const menu = root.querySelector(".prototype-menu");
  const world = root.querySelector(".prototype-world");
  let comments,
    opened,
    pastMode = options.camera?.pastMode ?? "play";
  let thumbnails, commentController, inspector, pending;
  const title = root.querySelector(".prototype-head strong");
  const web = browserView(root, ref, options, signal);
  const drawing = mountScene(world, scene, (id) => view.focus(id), signal, {
    panWithSpace: true,
    drawingArea: () => view.drawingArea()
  });
  let animating = options.drawing;
  if (animating && !options.camera) for (const board of boards) drawing.mark(board.id, true);
  let designs = options.items;
  const currentDesign = () => ref.id;
  function updateLibrary(items) {
    const changed =
      items.length !== designs.length ||
      items.some((item, i) => item.path !== designs[i].path || item.digest !== designs[i].digest);
    designs = items;
    button("designs").disabled = !items.some((item) => item.id !== currentDesign());
    if (changed && opened === "designs") {
      if (button("designs").disabled) closeMenu();
      else {
        thumbnails.disconnect();
        paintMenu();
      }
    }
  }
  updateLibrary(designs);
  const view = createViewport(root, scene, {
    signal,
    field: options.field,
    camera: options.camera,
    onView(rect, scale, fittingAll) {
      comments?.position();
      inspector?.position();
      drawing.paint(rect, scale, fittingAll);
    },
    canSelect: () => !comments.busy && !comments.isHistory,
    onSelect: (note, gesture) => {
      pauseDesign();
      if (root.dataset.mode === "inspect") inspector.select(note.layerId ?? note.boardId, gesture);
      else comments.select(note);
    }
  });

  inspector = createInspector(
    root,
    scene,
    view,
    signal,
    () => setMode("play"),
    options.editRequest &&
      ref.digest && {
        ref,
        editRequest: options.editRequest,
        showToast: options.showToast
      }
  );
  function setMode(mode) {
    if (mode !== "play") web.close();
    if (mode !== "inspect") inspector.clear();
    if (mode !== "pan") pastMode = mode;
    const showThreads = mode === "comment" && root.dataset.mode !== mode;
    root.dataset.mode = mode;
    world.inert = mode !== "play";
    for (const key of ["pan", "play", "comment", "inspect"])
      button(key).setAttribute("aria-pressed", String(key === mode));
    view.clearHover();
    comments?.paint();
    if (showThreads) void comments?.refreshThreads();
    if (pending) queueMicrotask(flush);
  }
  function paintFull() {
    paintDesignSize(button("expand"), expanded());
  }
  function updateHeader() {
    const notes = comments.pending;
    const send = button("pending");
    send.hidden = !notes.length || comments.isHistory;
    send.querySelector("b").textContent = notes.length;
    if (opened === "threads") paintMenu();
    if (opened === "pending") {
      if (send.hidden) closeMenu();
      else paintMenu();
    }
    if (pending) queueMicrotask(flush);
  }

  function attachComments() {
    commentController?.abort();
    commentController = new AbortController();
    comments = createComments(root, scene, view, {
      ...options,
      ref,
      signal: commentController.signal,
      changed: updateHeader,
      onClose: () => queueMicrotask(flush),
      reveal: drawing.reveal,
      enterMode: setMode
    });
  }
  function geometry(follow) {
    const chooser = button("boards");
    const label = boardCount(boards.length);
    chooser.setAttribute("aria-label", label);
    chooser.querySelector("span").textContent = label;
    chooser.disabled = !boards.length;
    drawing.boardsChanged();
    view.boardsChanged(follow);
    if (opened === "boards") {
      thumbnails?.disconnect();
      paintMenu();
    }
  }
  const refresh = liveScene(scene, drawing, geometry);
  function pauseDesign() {
    drawing.halt();
  }
  function flush() {
    if (
      !pending ||
      signal.aborted ||
      inspector?.dirty ||
      comments?.editing ||
      comments?.busy ||
      comments?.isHistory ||
      (document.activeElement instanceof HTMLInputElement && world.contains(document.activeElement))
    )
      return;
    const next = pending;
    pending = undefined;
    try {
      const mode = root.dataset.mode;
      web.close();
      refresh(next.json, next.ref.path, animating && (mode === "play" || mode === "pan"));
      Object.assign(ref, next.ref);
      title.textContent = title.title = scene.doc.title;
      inspector.refresh();
      comments.paint();
      if (mode === "comment" || opened === "threads") void comments.refreshThreads();
      updateHeader();
      options.viewed(next.ref);
    } catch (error) {
      inspector.ready();
      options.showToast(ui("无法打开原型") + " · " + error.message);
    }
  }
  function replace(json, ref) {
    pending = { json, ref };
    flush();
  }
  root.querySelector(".prototype-inspector").addEventListener("canvas-settled", flush, { signal });
  world.addEventListener("focusout", () => queueMicrotask(flush), { signal });
  function protectInteraction(event) {
    if (
      root.dataset.mode === "play" &&
      event.target.closest('input:not(:disabled),[role]:not([aria-disabled="true"])')
    )
      pauseDesign();
  }
  world.addEventListener("pointerdown", protectInteraction, { capture: true, signal });
  world.addEventListener("keydown", protectInteraction, { capture: true, signal });
  attachComments();
  function closeMenu() {
    if (!opened) return false;
    button(opened).setAttribute("aria-expanded", "false");
    opened = undefined;
    thumbnails?.disconnect();
    thumbnails = undefined;
    menu.hidden = true;
    menu.replaceChildren();
    return true;
  }
  function positionMenu() {
    if (!opened) return;
    const anchor = button(opened);
    const box = root.getBoundingClientRect();
    // Popovers live inside the drawer so they also follow its resize/motion.
    placePopover(menu, anchor, Math.min(480, Math.max(120, box.height - 68)), {
      align: opened === "pending" || opened === "threads" ? "end" : "start",
      gap: 7
    });
    const left = Number.parseFloat(menu.style.left) - box.left;
    menu.style.left = Math.max(8, Math.min(left, box.width - menu.offsetWidth - 8)) + "px";
    menu.style.top = Number.parseFloat(menu.style.top) - box.top + "px";
  }
  function paintMenu() {
    menu.hidden = false;
    menu.dataset.menu = opened;
    if (opened === "threads") {
      const scroll = menu.querySelector("div")?.scrollTop ?? 0;
      menu.innerHTML = comments.threadListMarkup();
      menu.querySelector("div").scrollTop = scroll;
    } else if (opened === "pending") {
      menu.innerHTML = comments.listMarkup();
      menu.querySelector("ol").inert = comments.busy;
    } else if (opened === "designs") {
      thumbnails = mountLibrary(menu, designs, currentDesign(), options.readDesign);
    } else if (opened === "boards") {
      const counts = new Map();
      for (const note of comments.pending) counts.set(note.boardId, (counts.get(note.boardId) ?? 0) + 1);
      thumbnails = renderBoards(menu, boards, drawing, counts, view.focused, scene.specs);
    }
    positionMenu();
  }
  function toggleMenu(key) {
    if (opened === key) return closeMenu();
    closeMenu();
    if (key === "threads" && !comments.isHistory && !comments.canStart()) return;
    if (key === "pending" && !comments.canStart() && !comments.busy) return;
    if (key === "pending") comments.close();
    opened = key;
    button(key).setAttribute("aria-expanded", "true");
    if (key === "threads") void comments.refreshThreads();
    else paintMenu();
  }
  const observer = new ResizeObserver(positionMenu);
  observer.observe(root);
  signal.addEventListener(
    "abort",
    () => {
      drawing.halt();
      commentController.abort();
      thumbnails?.disconnect();
      observer.disconnect();
    },
    { once: true }
  );
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (opened && !menu.contains(event.target) && !button(opened).contains(event.target)) closeMenu();
    },
    { capture: true, signal }
  );

  // The drawer owns the downward reveal. A late-loading stage only fades in.
  let arrival;
  function revealStage(opacity) {
    arrival?.cancel();
    arrival = playMotion(root.querySelector(".prototype-stage"), "fade", {
      frames: [{ opacity }, { opacity: 1 }]
    });
  }
  signal.addEventListener("abort", () => arrival?.cancel(), { once: true });
  root.addEventListener(
    "click",
    (event) => {
      const control = event.target.closest("button");
      if (!control || control.disabled) return;
      const { note, index, studio, board } = control.dataset;
      if (note) {
        if (note === "edit" || note === "open" || note === "thread") closeMenu();
        comments.action(note, Number(index), control.dataset.thread);
        return;
      }
      if (["pending", "threads", "boards", "designs"].includes(studio)) return toggleMenu(studio);
      closeMenu();
      if (board) return view.focus(board);
      if (control.dataset.designPath) {
        if (comments.editing && !comments.canStart()) {
          options.showToast(ui("请先暂存或取消当前评论"));
          return;
        }
        if (control.dataset.designPath !== ref.path) options.selectDesign(control.dataset.designPath);
        return;
      }
      switch (studio) {
        case "expand":
          toggleFull();
          break;
        case "fit":
          view.fit();
          break;
        case "zoom":
          view.resetZoom();
          break;
        case "plus":
          view.zoomBy(1.25);
          break;
        case "minus":
          view.zoomBy(0.8);
          break;
        case "pan":
          if (!comments.isHistory) setMode(root.dataset.mode === "pan" ? pastMode : "pan");
          break;
        case "history":
          comments.review(null);
          updateHeader();
          break;
        case "inspect":
        case "comment":
        case "play":
          if (!comments.canStart()) break;
          comments.close();
          if (studio === "inspect") {
            pauseDesign();
            if (world.querySelector("[data-reflow]")) drawing.reset();
          }
          setMode(studio);
          break;
        case "restart":
          web.close();
          inspector.clear();
          pauseDesign();
          drawing.reset();
          flush();
          view.focus(boards[0].id);
          break;
      }
    },
    { signal }
  );

  function update(intent) {
    if (intent?.review || (intent && comments.isHistory)) {
      closeMenu();
      if (intent.review) pauseDesign();
      comments.review(intent.review);
    }
    updateHeader();
  }
  function escape() {
    if (closeMenu() || web.close() || comments.close()) return true;
    if (root.dataset.mode === "inspect") {
      setMode("play");
      return true;
    }
    if (comments.isHistory) {
      comments.review(null);
      updateHeader();
      return true;
    }
    return false;
  }
  paintFull();
  comments.review(options.intent?.review, options.camera?.mode === "history" ? "play" : options.camera?.mode);
  updateHeader();
  if (!options.camera) revealStage(0);
  return {
    library: updateLibrary,
    measure: view.measure,
    drawing(active, completed) {
      if (active && !animating) drawing.halt();
      if (!active && animating) {
        if (completed) drawing.complete();
        else drawing.halt();
      }
      animating = active;
    },
    update,
    replace,
    failedEdit: inspector.ready,
    escape,
    snapshot: () => ({ ...view.snapshot(), mode: root.dataset.mode, pastMode }),
    updateBoard: drawing.updateBoard,
    destroy: () => {
      inspector.clear();
      controller.abort();
    }
  };
}
