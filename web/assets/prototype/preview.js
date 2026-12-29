import { prototypeReference } from "../../../src/kit/prototype/reference.js";
import { ui } from "../ui/language.js";
import { escapeHtml as esc } from "../ui/html.js";
import { studioMark, sessionDesigns } from "./messages.js";

// The normal attachment index, caps, backend binding and cancellation still
// apply. The design engine is only fetched after opening a prototype.
export function createPrototypePreview({
  editRequest,
  commentRequest,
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
  let active;
  const cameras = new Map();
  const key = ({ backend, taskId, ref }) => JSON.stringify([backend, taskId, ref.id]);
  function leave() {
    if (active?.view) {
      cameras.set(key(active), active.view.snapshot());
      if (cameras.size > 32) cameras.delete(cameras.keys().next().value);
    }
    active?.view?.destroy();
    active?.styles?.remove();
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
      active.view.library(items);
      if (drawing || (!running && !completed)) active.view.drawing(drawing);
      if (intent) active.intent = intent;
      // A fast run can finish while its last saved batch is still loading.
      // Let that batch reach the live scene before finishing the cursor.
      if (cached.status === "loading") return true;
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
    if (cached.status === "error") {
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
    const reuse = active?.mountSpace &&
      active.taskId === taskId &&
      active.backend === backend && { styles: active.styles, mountSpace: active.mountSpace };
    if (reuse && cached.status === "ready") active.styles = undefined;
    leave();
    delete drawer.dataset.signature;
    drawer.dataset.tab = tab.id;
    // Keep the open canvas and its controls through the first file and CSS
    // requests. mountSpace replaces the preparation view in the same panel.
    const preparing = drawer.querySelector(".design-preparing")?.parentElement;
    const root = preparing ?? document.createElement("section");
    root.className = "prototype-space";
    root.setAttribute("aria-label", ui("交互原型"));
    const placeholder = (message) =>
      `<header class="prototype-head">${studioMark}<strong>${esc(ref.title)}</strong><span class="prototype-spacer"></span></header><div class="drawer-state" role="status">${message}</div>`;
    if (!preparing) {
      root.innerHTML = placeholder(ui("正在加载原型…"));
      drawer.replaceChildren(root);
    }
    const session = {
      drawing: drawing || finishing,
      finishing,
      items,
      taskId,
      backend,
      ref,
      cached,
      intent: pending,
      tab
    };
    active = session;
    if (cached.status === "ready") {
      const mount = (mountSpace) => {
        if (active !== session) return;
        if (cached.truncated || cached.previewKind !== "text") throw new Error(ui("原型文件过大或格式有误"));
        session.mountSpace = mountSpace;
        session.view = mountSpace(root, {
          field,
          json: cached.content,
          ref,
          taskId,
          backend,
          drawing: session.drawing,
          editRequest: editRequest && ((body, signal) => editRequest(backend, taskId, body, signal)),
          commentRequest: (body, signal) => commentRequest(backend, taskId, body, signal),
          browserRequest: (body, signal) => browserRequest(backend, taskId, body, signal),
          camera: cameras.get(key(session)),
          items: session.items,
          readDesign,
          viewed,
          selectDesign(path) {
            if (active !== session) return;
            openArtifact(path);
          },
          intent: session.intent,
          send: (text) => sendPrototypeComments(taskId, text),
          showToast,
          expanded,
          toggleFull
        });
        viewed(ref);
        if (session.finishing) session.view.drawing(false, true);
        session.intent = undefined;
      };
      const fail = (error) => {
        if (active !== session) return;
        session.failed = true;
        session.styles?.remove();
        root.innerHTML = placeholder(ui("无法打开原型") + " · " + esc(error.message));
      };
      if (reuse) {
        session.styles = reuse.styles;
        try {
          mount(reuse.mountSpace);
        } catch (error) {
          fail(error);
        }
        return true;
      }
      const styles = document.createElement("link");
      styles.rel = "stylesheet";
      styles.href = "/assets/markdown/generated/shell/prototype-canvas.css";
      const ready = new Promise((resolve, reject) => {
        styles.onload = resolve;
        styles.onerror = () => reject(new Error(ui("无法加载画布样式")));
      });
      session.styles = styles;
      document.head.append(styles);
      // Measure the viewport only after its dimensions and controls are styled.
      void Promise.all([import("./space.js"), ready])
        .then(([{ mountSpace }]) => mount(mountSpace))
        .catch(fail);
    }
    return true;
  }
  return {
    render,
    leave,
    measure: () => active?.view?.measure(),
    escape: () => active?.view?.escape()
  };
}
