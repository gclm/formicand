import { mountLibrary } from "./library.js";
import { liveScene } from "./live-scene.js";
import { buildScene, parsePrototype } from "../../../src/kit/prototype/scene.ts";
import { ui, language } from "../ui/language.js";
import { icon } from "../ui/icons.js";
import { playMotion } from "../ui/motion.js";
import { escapeHtml as esc } from "../ui/html.js";
import { placePopover } from "../ui/popover-place.js";
import { studioMark, boardCount, paintDesignSize } from "./messages.js";
import { createViewport } from "./viewport.js";
import { mountScene } from "./scene-view.js";
import { createComments } from "./comments.js";

function tool(name, glyph, label, caption = "") {
  return `<button type="button" data-studio="${name}" title="${label}" aria-label="${label}">${icon(glyph)}${caption ? `<span>${caption}</span>` : ""}</button>`;
}
function shell({ title, version, boards }) {
  const history = language === "en" ? `Viewing V${version} comments` : `正在查看 V${version} 的评论`;
  return `<header class="prototype-head">
    <button type="button" data-studio="designs" aria-haspopup="true" aria-expanded="false" title="${ui("切换设计稿")}">
      ${studioMark}<strong title="${esc(title)}">${esc(title)}</strong>${icon("chevron-down")}
    </button>
    <button type="button" class="prototype-version" data-studio="versions" aria-label="${ui("原型版本")}" aria-haspopup="true" aria-expanded="false">V${version} ${icon("chevron-down")}</button>
    <span class="prototype-status" role="status" hidden>${ui("正在设计")}</span>
    <i></i>
    <button type="button" data-studio="boards" aria-label="${boardCount(boards.length)}" aria-haspopup="true" aria-expanded="false">${icon("grid")}<span>${boardCount(boards.length)}</span>${icon("chevron-down")}</button>
    <span class="prototype-spacer"></span>
    <span class="prototype-update" role="status" hidden>
      <span>${ui("已更新至")} V${version}</span>
      <button type="button" data-studio="previous">${ui("查看上一版")}</button>
    </span>
    <button type="button" data-studio="latest" hidden></button>
    <button type="button" data-studio="pending" aria-expanded="false" aria-haspopup="true" hidden><span>${ui("待发送")}</span><b class="prototype-number"></b>${icon("chevron-down")}</button>
    <button type="button" data-studio="expand"></button>
    </header>
    <div class="prototype-stage">
      <div class="prototype-canvas" tabindex="0" aria-label="${ui("无限画布")}">
        <div class="prototype-world"></div>
        <div class="prototype-hover" hidden></div>
      </div>
      <div class="prototype-pins"></div>
      <div class="prototype-map" aria-hidden="true"></div>
      <div class="prototype-dock" role="group" aria-label="${ui("画布工具")}">
        ${tool("pan", "move", ui("平移画布"))}<i></i>
        <div class="prototype-modes">
          ${tool("play", "play", ui("体验"), ui("体验"))}
          ${tool("comment", "chat", ui("评论"), ui("评论"))}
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

function renderBoards(menu, boards, drawing, counts, focused) {
  menu.innerHTML = `<div>${boards
    .map((board, i) => {
      const count = counts.get(board.id);
      return `<button type="button" data-board="${board.id}" aria-current="${board.id === focused}"><span class="prototype-thumbnail" aria-hidden="true"></span><small>${String(i + 1).padStart(2, "0")}</small><strong>${esc(board.name)}</strong>${count ? `<span class="prototype-number">${count}</span>` : ""}</button>`;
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
  const { json, toggleFull, expanded, openVersion } = options;
  let { ref } = options;
  const scene = options.draft ? buildScene({ title: ref.title, boards: [] }) : parsePrototype(json, ref.path);
  const { boards } = scene;
  root.innerHTML = shell({ ...scene.doc, boards });
  const controller = new AbortController();
  const { signal } = controller;
  const button = (name) => root.querySelector(`[data-studio="${name}"]`);
  const menu = root.querySelector(".prototype-menu");
  const world = root.querySelector(".prototype-world");
  let followUpdate = false;
  let pin = options.intent?.pin;
  let versions = options.versions,
    comments,
    opened,
    pastMode = options.previous ? options.camera.pastMode : "play";
  let thumbnails, live, ignored, commentController;
  const title = root.querySelector(".prototype-head strong");
  const version = button("versions");
  const drawing = mountScene(world, scene, (id) => view.focus(id), signal);
  let designs = options.items;
  const currentDesign = () => (ref.version ? ref.id : options.draft?.scriptId);
  function updateLibrary(items) {
    const changed = items.length !== designs.length || items.some((item, i) => item.path !== designs[i].path);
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
    camera: options.camera,
    onView(rect, scale) {
      comments?.position();
      drawing.paint(rect, scale);
    },
    canSelect: () => !comments.busy && !comments.isHistory,
    onSelect: (note) => {
      pauseDesign();
      comments.select(note);
    }
  });

  function setMode(mode) {
    if (mode !== "pan") pastMode = mode;
    root.dataset.mode = mode;
    world.inert = !ref.version || mode !== "play";
    for (const key of ["pan", "play", "comment"])
      button(key).setAttribute("aria-pressed", String(key === mode));
    view.clearHover();
    comments?.paint();
  }
  function paintFull() {
    paintDesignSize(button("expand"), expanded());
  }
  function canFollow() {
    return (
      !signal.aborted &&
      !pin?.() &&
      !drawing.interacted &&
      !comments.isHistory &&
      !comments.editing &&
      !comments.pending.length &&
      !comments.busy &&
      !opened &&
      !view.moving
    );
  }
  function updateHeader() {
    const latest = versions[0];
    const pending = comments.pending;
    const send = button("pending");
    send.hidden = !pending.length || comments.isHistory;
    send.querySelector("b").textContent = pending.length;
    const newer = latest && latest.version > ref.version;
    const next = button("latest");
    next.hidden = !newer;
    if (newer) next.innerHTML = `${ui("查看新版")} V${latest.version} ${icon("arrow-right")}`;
    root.querySelector(".prototype-update").hidden =
      newer || !options.previous || !versions.some((v) => v.path === options.previous);
    button("versions").disabled = versions.length <= 1;
    if (opened === "pending") {
      if (send.hidden) closeMenu();
      else paintMenu();
    }
    if (newer && followUpdate && !comments.busy) {
      // Consume the opportunity once. Closing an editor later must never
      // cause a delayed jump to a version the user chose to leave unopened.
      followUpdate = false;
      if (canFollow())
        queueMicrotask(() => {
          if (canFollow() && latest.path === versions[0]?.path) openVersion(latest.path, true);
          else rollback();
        });
      else rollback();
    }
  }

  function attachComments() {
    commentController?.abort();
    commentController = new AbortController();
    comments = createComments(root, scene, view, {
      ...options,
      ref,
      signal: commentController.signal,
      changed: updateHeader,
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
    view.boardsChanged(follow);
    if (opened === "boards") {
      thumbnails?.disconnect();
      paintMenu();
    }
  }
  function designMode(active) {
    root.toggleAttribute("data-designing", active);
    if (ref.version) options.markRevision(ref.path, active ? live.card : undefined);
    for (const id of ["comment", "play", "restart"]) button(id).disabled = !ref.version;
    button("pan").disabled = !ref.version;
    version.hidden = active && !ref.version;
    root.querySelector(".prototype-status").hidden = !active;
  }
  function rollback() {
    if (!live) return;
    live.rollback();
    live = undefined;
    designMode(false);
  }
  function pauseDesign() {
    // A delivered version is usable at once. Using it ends the cursor's last strokes.
    if (!live) drawing.halt();
    if (!ref.version || !live) return;
    ignored = live.card;
    rollback();
  }
  function progress(card) {
    if (!card || card.status !== "drawing" || ignored === card) return;
    if (card.review && card.review.id !== ref.id) return;
    if (ref.version && (card.base?.path !== ref.path || versions[0]?.path !== ref.path)) return;
    if (!live) {
      if (ref.version && !canFollow()) {
        ignored = card;
        return;
      }
      live = liveScene(scene, drawing, geometry, card);
      designMode(true);
    }
    if (live.card !== card) return;
    if (!ref.version && card.title && title.textContent !== card.title)
      title.textContent = title.title = card.title;
    const indicator = root.querySelector(".prototype-status");
    const status = card.action === "revise" ? ui("正在修改") : ui("正在设计");
    if (indicator.textContent !== status) indicator.textContent = status;
    live.schedule();
  }
  function publish(json, next, list, previous) {
    // A very short patch may arrive wholly inside one SSE tick.
    live ??= liveScene(scene, drawing, geometry, { ops: [] });
    live.publish(json, next.path);
    live = undefined;
    const mode = ref.version ? root.dataset.mode : "play";
    ref = next;
    versions = list;
    options.previous = previous;
    followUpdate = false;
    title.textContent = title.title = ref.title;
    version.innerHTML = `V${ref.version} ${icon("chevron-down")}`;
    root.querySelector(".prototype-update > span").textContent = ui("已更新至") + " V" + ref.version;
    button("history").querySelector("span").textContent =
      language === "en" ? `Viewing V${ref.version} comments` : `正在查看 V${ref.version} 的评论`;
    closeMenu();
    designMode(false);
    attachComments();
    comments.review(null, mode);
    updateHeader();
    return true;
  }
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
      align: opened === "pending" ? "end" : "start",
      gap: 7
    });
    const left = Number.parseFloat(menu.style.left) - box.left;
    menu.style.left = Math.max(8, Math.min(left, box.width - menu.offsetWidth - 8)) + "px";
    menu.style.top = Number.parseFloat(menu.style.top) - box.top + "px";
  }
  function paintMenu() {
    menu.hidden = false;
    menu.dataset.menu = opened;
    if (opened === "pending") {
      menu.innerHTML = comments.listMarkup();
      menu.querySelector("ol").inert = comments.busy;
    } else if (opened === "designs") {
      thumbnails = mountLibrary(menu, designs, currentDesign(), options.readDesign);
    } else if (opened === "boards") {
      const counts = new Map();
      for (const note of comments.pending) counts.set(note.boardId, (counts.get(note.boardId) ?? 0) + 1);
      thumbnails = renderBoards(menu, boards, drawing, counts, view.focused);
    } else {
      menu.innerHTML = versions
        .map(
          (version, i) =>
            `<button type="button" data-version="${version.version}" aria-pressed="${version.version === ref.version}"><strong>V${version.version}</strong><span>${i === 0 ? ui("最新版") : ""}</span>${version.version === ref.version ? icon("check") : ""}</button>`
        )
        .join("");
    }
    positionMenu();
  }
  function toggleMenu(key) {
    if (opened === key) return closeMenu();
    closeMenu();
    if (key === "pending" && !comments.canStart() && !comments.busy) return;
    if (key === "pending") comments.close();
    opened = key;
    button(key).setAttribute("aria-expanded", "true");
    paintMenu();
  }
  const observer = new ResizeObserver(positionMenu);
  observer.observe(root);
  signal.addEventListener(
    "abort",
    () => {
      live?.stop();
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
  function expand() {
    toggleFull();
    paintFull();
    revealStage(0.65);
  }
  root.addEventListener(
    "click",
    (event) => {
      const control = event.target.closest("button");
      if (!control || control.disabled) return;
      const { note, index, studio, board, version } = control.dataset;
      if (note) {
        if (note === "edit" || note === "open") closeMenu();
        comments.action(note, Number(index));
        return;
      }
      if (["pending", "versions", "boards", "designs"].includes(studio)) return toggleMenu(studio);
      closeMenu();
      if (board) return view.focus(board);
      if (control.dataset.designPath || version || studio === "latest" || studio === "previous") {
        if (comments.editing && !comments.canStart()) {
          options.showToast(ui("请先暂存或取消当前评论"));
          return;
        }
        if (control.dataset.designPath) {
          if (control.dataset.designPath !== ref.path) options.selectDesign(control.dataset.designPath);
          return;
        }
        const selected = version ? versions.find((v) => v.version === Number(version)) : versions[0];
        const path = studio === "previous" ? options.previous : selected?.path;
        if (path && path !== ref.path) openVersion(path);
        return;
      }
      switch (studio) {
        case "expand":
          expand();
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
        case "comment":
        case "play":
          if (!comments.canStart()) break;
          comments.close();
          setMode(studio);
          break;
        case "restart":
          pauseDesign();
          drawing.reset();
          view.focus(boards[0].id);
          break;
      }
    },
    { signal }
  );

  function update(next, intent) {
    const versionChanged = versions.length !== next.length || versions[0]?.path !== next[0]?.path;
    // Follow only a newly arrived revision of the version that was current.
    // A manual return to history or a later draft edit must never re-arm it.
    if (versions[0]?.path !== next[0]?.path)
      followUpdate = versions[0]?.path === ref.path && next[0]?.version > ref.version;
    versions = next;
    // A delivered card requests that exact version, even if the same
    // attachment is currently being used as a draft's background.
    if (intent?.pin) {
      pin = intent.pin;
      pauseDesign();
    } else if (intent?.live) {
      pin = ignored = undefined;
    }
    if (intent?.review || (intent && comments.isHistory)) {
      closeMenu();
      if (intent.review) pauseDesign();
      comments.review(intent.review);
    }
    if (intent || versionChanged) updateHeader();
    if (versionChanged && opened === "versions") paintMenu();
  }
  function escape() {
    if (closeMenu() || comments.close()) return true;
    if (comments.isHistory) {
      comments.review(null);
      updateHeader();
      return true;
    }
    return false;
  }
  paintFull();
  comments.review(
    options.intent?.review,
    options.draft ? "pan" : options.previous ? options.camera.mode : undefined
  );
  if (options.draft) button("boards").disabled = true;
  progress(options.draft ?? options.revision);
  updateHeader();
  if (!options.camera) revealStage(0);
  return {
    library: updateLibrary,
    update,
    progress,
    rollback,
    publish,
    escape,
    canFollow,
    snapshot: () => ({ ...view.snapshot(), mode: root.dataset.mode, pastMode }),
    updateBoard: drawing.updateBoard,
    destroy: () => controller.abort()
  };
}
