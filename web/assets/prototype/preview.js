import { prototypeReference } from "../../../src/kit/prototype/reference.js";
import { ui } from "../ui/language.js";
import { escapeHtml as esc } from "../ui/html.js";
import { designField, designHeader, paintDesignSize, sessionDesigns } from "./messages.js";
import { fileBudget } from "../controllers/file-cache.js";
import { createPreviewCache, createRecentScene } from "./light-preview.js";
import { createDesignReader } from "./reader.js";

// The normal attachment index, caps, backend binding and cancellation still
// apply. The local canvas stylesheet can serve subsequent views.
export function createPrototypePreview({
  editRequest,
  browserRequest,
  field,
  expanded,
  toggleFull,
  openArtifact,
  readDesign,
  viewed,
  sendPrototypeComments,
  showToast
}) {
  let active, engine, stylesheet, stylesheetReady;
  const cameras = new Map();
  const previewCache = createPreviewCache();
  const recent = createRecentScene(fileBudget);
  const reader = createDesignReader();
  const key = ({ backend, taskId, ref }) => JSON.stringify([backend, taskId, ref.id]);
  function prepareReader(ref) {
    if (ref && !recent.has(ref)) reader.prepare(ref.size);
  }
  function prepare(ref) {
    prepareReader(ref);
    if (engine) return;
    engine = import("./space.js");
    void engine.catch((error) => {
      engine = undefined;
      console.warn("Could not prepare the design preview", error);
    });
  }
  function ensureStyles() {
    if (stylesheet?.isConnected) return stylesheetReady;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/assets/markdown/generated/shell/prototype-canvas.css";
    stylesheet = link;
    stylesheetReady = new Promise((resolve, reject) => {
      link.onload = resolve;
      link.onerror = () => {
        link.remove();
        if (stylesheet === link) {
          stylesheet = undefined;
          stylesheetReady = undefined;
        }
        reject(new Error(ui("无法加载画布样式")));
      };
    });
    document.head.append(link);
    return stylesheetReady;
  }
  function stash() {
    if (!active || active.stashed || !active.view) return;
    active.stashed = true;
    const camera = active.view.snapshot();
    cameras.set(key(active), camera);
    if (cameras.size > 32) cameras.delete(cameras.keys().next().value);
    const snapshot = active.view.previewSnapshot?.();
    if (!snapshot) return;
    previewCache.removeArtifact(snapshot);
    previewCache.set(snapshot);
  }
  // Closing or reversing cancels in-flight preparation at once. Keep the DOM
  // for the exit animation; leave() releases it at the end.
  function cancel() {
    if (!active || !active.pending) return;
    active.cancelled = true;
    active.controller?.abort();
    active = undefined;
  }
  function leave({ remember } = {}) {
    stash();
    if (remember) {
      active?.view?.keepScene();
      reader.clear();
    }
    active?.controller?.abort();
    active = undefined;
  }
  function render({ drawer, tab, cached, taskId, backend, artifacts, intent, drawing, running, completed }) {
    const identity = tab.kind === "attachment" && prototypeReference(tab.path);
    const items = identity ? sessionDesigns(artifacts, taskId) : [];
    const ref = identity && items.find((item) => item.id === identity.id);
    if (!ref) {
      leave();
      return false;
    }
    const same = active?.taskId === taskId && active.backend === backend && active.ref.id === ref.id;
    if (same && active.view) {
      active.stashed = false;
      active.view.library(items);
      if (drawing || (!running && !completed)) active.view.drawing(drawing);
      if (intent) active.intent = intent;
      // A fast run can finish while its last saved batch is still loading.
      // Let that batch reach the live scene before finishing the cursor.
      if (!cached || cached.status === "loading") return true;
      if (cached !== active.cached) {
        active.cached = cached;
        if (cached.status !== "ready" || cached.previewKind !== "text" || cached.truncated) {
          active.view.drawing(false);
          active.view.failedEdit();
          showToast(ui("无法打开原型"));
          return true;
        }
        // The artifact index can beat the tool receipt, or the whole turn can
        // finish before the file loads. Animate only a new save in an open view.
        if ((running || completed) && ref.digest && ref.digest !== active.ref.digest)
          active.view.drawing(true);
        active.ref = ref;
        active.view.replace(cached.content, ref);
      }
      if (completed && !drawing) active.view.drawing(false, true);
      if (active.intent) {
        active.view.update(active.intent);
        active.intent = undefined;
      }
      return true;
    }
    // A quick open can start the separate worker without posting any data.
    // Keep module evaluation off the entrance frames, then overlap the file.
    const saved = !drawing && !intent?.review && ref;
    if (!cached) prepareReader(saved);
    else if (cached.status === "loading") prepare(saved);
    if (cached?.status === "error") {
      leave();
      return false;
    }
    // Keep the live save through the initial file, stylesheet and module
    // requests. A stopped run or a later manual open must not replay it.
    const finishing = !drawing && completed && same && active.drawing && !active.failed;
    if (same && cached === active.cached && !(active.failed && intent)) {
      active.items = items;
      active.drawing = drawing || finishing;
      active.finishing = finishing;
      if (intent) active.intent = intent;
      return true;
    }
    const pending = intent ?? (same ? active.intent : undefined);
    // The panel can finish moving well before the file and lazy styles
    // arrive. Keep the same header, focused controls and grid throughout.
    const opening = same && active.cached?.status !== "ready" && active.root;
    leave();
    delete drawer.dataset.signature;
    drawer.dataset.tab = tab.id;
    const preparing = drawer.querySelector(".design-preparing")?.parentElement;
    const root = opening || preparing || document.createElement("section");
    root.className = "prototype-space";
    root.setAttribute("aria-label", ui("交互原型"));
    function placeholder(error) {
      const body = error
        ? `<div class="drawer-state" role="status">${ui("无法打开原型")} · ${esc(error.message)}</div>`
        : designField();
      root.innerHTML = designHeader(ref.title, ref.count, !error && items.length > 1) + body;
      const expand = root.querySelector('[data-studio="expand"]');
      paintDesignSize(expand, expanded());
      expand.onclick = toggleFull;
    }
    if (!preparing && !opening) {
      placeholder();
      drawer.replaceChildren(root);
    }
    const session = {
      root,
      drawing: drawing || finishing,
      finishing,
      items,
      taskId,
      backend,
      ref,
      cached,
      intent: pending,
      tab,
      pending: true,
      controller: new AbortController()
    };
    active = session;
    if (cached?.status === "ready") {
      const mount = async (mountSpace) => {
        if (active !== session || session.cancelled) return;
        if (cached.truncated || cached.previewKind !== "text") throw new Error(ui("原型文件过大或格式有误"));
        const view = await mountSpace(root, {
          signal: session.controller.signal,
          field,
          json: cached.content,
          ref,
          taskId,
          backend,
          previewCache,
          recent,
          reader,
          get drawing() {
            return session.drawing;
          },
          editRequest: editRequest && ((body, signal) => editRequest(backend, taskId, body, signal)),
          browserRequest: (body, signal) => browserRequest(backend, taskId, body, signal),
          camera: cameras.get(key(session)),
          get items() {
            return session.items;
          },
          readDesign,
          viewed,
          selectDesign(path) {
            if (active !== session) return;
            openArtifact(path);
          },
          get intent() {
            return session.intent;
          },
          send: (text) => sendPrototypeComments(taskId, text),
          showToast,
          expanded,
          toggleFull
        });
        if (active !== session || session.cancelled) return;
        session.pending = false;
        session.view = view;
        viewed(ref);
        if (session.finishing) session.view.drawing(false, true);
        session.intent = undefined;
      };
      const fail = (error) => {
        if (active !== session) return;
        session.controller.abort();
        session.failed = true;
        placeholder(error);
      };
      // Measure the viewport only after its dimensions and controls are styled.
      void Promise.all([engine ?? import("./space.js"), ensureStyles()])
        .then(([{ mountSpace }]) => mount(mountSpace))
        .catch(fail);
    }
    return true;
  }
  return {
    sync: recent.sync,
    reset() {
      leave();
      reader.clear();
      recent.clear();
    },
    prepare,
    render,
    stash,
    cancel,
    leave,
    measure: () => active?.view?.measure(),
    escape: () => active?.view?.escape()
  };
}
