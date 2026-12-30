import { browserView } from "./browser-view.js";
import { mountLibrary } from "./library.js";
import { liveScene } from "./live-scene.js";
import { buildScene, readPrototype } from "../../../src/kit/prototype/scene.ts";
import { ui } from "../ui/language.js";
import { icon } from "../ui/icons.js";
import { createMotionGroup } from "../ui/motion.js";
import { escapeHtml as esc } from "../ui/html.js";
import { placePopover } from "../ui/popover-place.js";
import { studioMark, boardCount, paintDesignSize } from "./messages.js";
import { createViewport } from "./viewport.js";
import { attachMediaUrls } from "./paints.js";
import { createLightPreview, layersPerFrame, mountScene, smallBatchLayers } from "./scene-view.js";
import {
  isComplexDesign,
  previewCacheable as cacheableDocument,
  previewKey,
  selectPreviewLayers
} from "./light-preview.js";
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
    <button type="button" data-studio="pending" aria-expanded="false" aria-haspopup="true" hidden><span>${ui("待发送")}</span><b class="prototype-number"></b>${icon("chevron-down")}</button>
    <button type="button" data-studio="expand"></button>
    ${tool("close", "close", ui("关闭设计稿"))}
    </header>
    <div class="prototype-stage">
      <div class="prototype-canvas" aria-label="${ui("无限画布")}">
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

// Embedded images can make validation expensive even for a single frame.
// A preview owns the worker only until the document is ready or superseded.
async function readLargeDocument(json, path, signal) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const abort = () => reject(signal.reason);
  let worker, result;
  try {
    worker = new Worker("/assets/markdown/generated/shell/design-reader-worker.js", { type: "module" });
    signal.addEventListener("abort", abort);
    worker.onmessage = ({ data }) => resolve(data);
    worker.onmessageerror = worker.onerror = reject;
    worker.postMessage({ json, path });
    result = await promise;
  } catch (error) {
    signal.throwIfAborted();
    console.warn("Could not start the design reader, loading in the preview", error);
    return { doc: readPrototype(json, path) };
  } finally {
    signal.removeEventListener("abort", abort);
    worker?.terminate();
  }
  if (result.error) throw new Error(result.error);
  return { doc: result.doc, blobs: result.blobs };
}

export async function mountSpace(root, options) {
  const { json, toggleFull, expanded, signal } = options;
  const ref = { ...options.ref };
  const saved = !options.drawing && !options.intent?.review;
  const largeFile = saved && json.length >= 1024 * 1024;
  const identity = {
    backend: options.backend,
    taskId: options.taskId,
    path: options.ref.path,
    id: options.ref.id,
    digest: options.ref.digest
  };
  const previewCache = options.previewCache;
  // A frame callback alone runs before paint. Resume in a task after the
  // browser has presented the panel and laid out the previous batch.
  async function nextFrame() {
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
    signal.throwIfAborted();
  }
  const layoutKey = () => `${window.innerWidth}x${window.innerHeight}`;
  let previewElement;
  let previewKeyValue;
  let previewDigest;
  let previewCacheable = false;
  let previewStale = false;
  let previewBuiltCamera;
  let cachedPreview;

  const loaded = largeFile
    ? await readLargeDocument(json, ref.path, signal)
    : { doc: readPrototype(json, ref.path) };
  const doc = loaded.doc;
  signal.throwIfAborted();
  const layerCount = doc.boards.reduce((count, board) => count + board.layers.length, 0);
  const large = largeFile || (saved && layerCount > layersPerFrame);
  const complex = isComplexDesign(doc, { saved });
  let releaseImages;
  if (largeFile && !complex && loaded.blobs) {
    releaseImages = attachMediaUrls(doc.media, loaded.blobs);
    if (releaseImages) {
      if (signal.aborted) {
        releaseImages();
        releaseImages = undefined;
      } else signal.addEventListener("abort", releaseImages, { once: true });
    }
  }
  const firstImageOpen = Boolean(releaseImages) && !options.camera;
  if (large && !largeFile) await nextFrame();
  const scene = buildScene(doc);
  if (large) await nextFrame();
  const { boards } = scene;
  // Resolve the fade tokens before inserting the stage. Looking them up
  // afterwards would force layout during the drawer's opening transition.
  const fade = !options.camera && !complex && createMotionGroup().prepare("fade");
  root.innerHTML = shell({ ...scene.doc, boards });
  const button = (name) => root.querySelector(`[data-studio="${name}"]`);
  paintDesignSize(button("expand"), expanded());
  button("expand").addEventListener("click", toggleFull, { signal });
  const menu = root.querySelector(".prototype-menu");
  const world = root.querySelector(".prototype-world");
  let comments,
    opened,
    pastMode = options.camera?.pastMode ?? "play";
  let thumbnails, commentController, inspector, pending;
  const title = root.querySelector(".prototype-head strong");
  const web = browserView(root, ref, options, signal);
  let view;
  let previewReady = !complex;
  const drawing = mountScene(world, scene, (id) => view.focus(id), signal, {
    panWithSpace: true,
    drawingArea: () => view.drawingArea(),
    preparing: complex
  });
  // A saved manual camera on a virtual canvas may show only a few boards.
  // Let normal culling choose those, and keep live drawing on its own path.
  if (large && !complex && (!drawing.virtual || !options.camera || options.camera.fitAll)) {
    const stage = root.querySelector(".prototype-stage");
    button("designs").disabled = button("boards").disabled = true;
    stage.setAttribute("aria-busy", "true");
    await drawing.prepare(nextFrame, firstImageOpen ? smallBatchLayers : layersPerFrame);
    if (firstImageOpen) await nextFrame();
    stage.removeAttribute("aria-busy");
    button("boards").disabled = false;
  }
  if (!complex) root.querySelector(".prototype-canvas").tabIndex = 0;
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
  view = createViewport(root, scene, {
    signal,
    field: options.field,
    camera: options.camera,
    onView(rect, scale, fittingAll) {
      comments?.position();
      inspector?.position();
      drawing.paint(rect, scale, fittingAll);
    },
    canSelect: () => previewReady && !comments?.busy && !comments?.isHistory,
    onSelect: (note, gesture) => {
      if (!previewReady) return;
      pauseDesign();
      if (root.dataset.mode === "inspect") inspector.select(note.layerId ?? note.boardId, gesture);
      else comments.select(note);
    }
  });
  function visibleRect(camera) {
    if (!camera?.k || !camera.width || !camera.height) return view.drawingArea().rect;
    // The saved camera already describes the viewport at the final size.
    return {
      x: -camera.x / camera.k,
      y: -camera.y / camera.k,
      width: camera.width / camera.k,
      height: camera.height / camera.k
    };
  }
  function previewFor(camera = options.camera) {
    return createLightPreview(scene, selectPreviewLayers(doc, { rect: visibleRect(camera) }));
  }
  function keyFor(camera, digest = previewDigest ?? identity.digest) {
    return previewKey({
      ...identity,
      digest,
      width: camera.width,
      height: camera.height,
      camera,
      layout: layoutKey()
    });
  }
  if (complex) {
    // Use the real viewport camera, then keep the light preview under its
    // transform while the real layers prepare.
    view.measure();
    const camera = options.camera;
    cachedPreview =
      camera &&
      previewCache?.match({
        ...identity,
        width: camera.width,
        height: camera.height,
        camera,
        layout: layoutKey()
      });
    if (cachedPreview) {
      previewElement = cachedPreview.element;
      previewKeyValue = keyFor(camera, identity.digest);
      previewBuiltCamera = cachedPreview.camera;
      previewDigest = identity.digest;
      previewCacheable = true;
    } else {
      previewElement = previewFor();
      previewKeyValue = undefined;
      previewBuiltCamera = camera;
      previewDigest = identity.digest;
      previewCacheable = cacheableDocument(doc);
    }
    root.querySelector(".prototype-canvas").append(previewElement);
    view.mirror(previewElement);
    world.dataset.preparing = "";
    button("boards").disabled = true;
  }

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
    root.dataset.mode = mode;
    world.inert = mode !== "play";
    for (const key of ["pan", "play", "comment", "inspect"])
      button(key).setAttribute("aria-pressed", String(key === mode));
    view.clearHover();
    comments?.paint();
    if (pending) queueMicrotask(flush);
  }
  function updateHeader() {
    const notes = comments.pending;
    const send = button("pending");
    send.hidden = !notes.length || comments.isHistory;
    send.querySelector("b").textContent = notes.length;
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
      if (next.ref.digest !== previewDigest) previewStale = true;
      refresh(next.json, next.ref.path, animating && (mode === "play" || mode === "pan"));
      Object.assign(ref, next.ref);
      title.textContent = title.title = scene.doc.title;
      inspector.refresh();
      comments.paint();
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
      thumbnails = renderBoards(menu, boards, drawing, counts, view.focused, scene.specs);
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
      inspector.clear();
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

  root.addEventListener(
    "click",
    (event) => {
      const control = event.target.closest("button");
      if (!control || control.disabled) return;
      if (!previewReady && control.closest(".prototype-dock")) return;
      const { note, index, studio, board } = control.dataset;
      if (note) {
        if (note === "edit" || note === "open") closeMenu();
        comments.action(note, Number(index));
        return;
      }
      if (["pending", "boards", "designs"].includes(studio)) return toggleMenu(studio);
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
  comments.review(options.intent?.review, options.camera?.mode === "history" ? "play" : options.camera?.mode);
  updateHeader();
  if (fade) {
    const arrival = fade(root.querySelector(".prototype-stage"));
    signal.addEventListener("abort", () => arrival.cancel(), { once: true });
  }
  function previewSnapshot() {
    if (!previewElement || previewStale || !previewCacheable) return;
    const camera = { ...view.snapshot(), mode: root.dataset.mode, pastMode };
    const layout = layoutKey();
    const key = previewKey({
      ...identity,
      digest: previewDigest,
      width: camera.width,
      height: camera.height,
      camera,
      layout
    });
    const element = key && key === previewKeyValue ? previewElement : previewFor(camera);
    return {
      ...identity,
      digest: previewDigest,
      width: camera.width,
      height: camera.height,
      camera,
      layout,
      element
    };
  }
  if (complex) {
    // Paint the shell, preview and controls before the first real batch.
    await nextFrame();
    // Start real preparation immediately, then wait for the existing panel
    // motion and the final viewport before taking the preview away.
    const preparation =
      !drawing.virtual || !options.camera || options.camera.fitAll
        ? drawing.prepare(nextFrame, smallBatchLayers)
        : undefined;
    let preparationError;
    if (preparation)
      await preparation.catch((error) => {
        preparationError = error;
      });
    signal.throwIfAborted();
    if (preparationError) throw preparationError;
    if (options.settled) await options.settled();
    signal.throwIfAborted();
    await nextFrame();
    view.measure();
    view.repaint();
    signal.throwIfAborted();
    previewElement?.remove();
    view.mirror(undefined);
    world.removeAttribute("data-preparing");
    drawing.finishPreparation();
    const settledCamera = { ...view.snapshot(), mode: root.dataset.mode, pastMode };
    const settledKey = keyFor(settledCamera);
    if (previewBuiltCamera && keyFor(previewBuiltCamera, previewDigest) === settledKey)
      previewKeyValue = settledKey;
    else {
      // Prepare a preview for this viewport after the handoff, so closing can
      // reuse it without sampling again.
      let idle;
      const refresh = () => {
        if (signal.aborted || previewStale || !previewElement) return;
        const current = { ...view.snapshot(), mode: root.dataset.mode, pastMode };
        if (keyFor(current) !== settledKey) return;
        previewElement = previewFor(current);
        previewBuiltCamera = current;
        previewKeyValue = settledKey;
      };
      if (typeof window.requestIdleCallback === "function")
        idle = window.requestIdleCallback(refresh, { timeout: 1500 });
      else idle = setTimeout(refresh, 300);
      signal.addEventListener(
        "abort",
        () => {
          if (typeof window.cancelIdleCallback === "function" && typeof idle === "number")
            window.cancelIdleCallback(idle);
          else clearTimeout(idle);
        },
        { once: true }
      );
    }
    root.querySelector(".prototype-canvas").tabIndex = 0;
    button("boards").disabled = !boards.length;
    previewReady = true;
  }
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
    previewSnapshot,
    updateBoard: drawing.updateBoard
  };
}
