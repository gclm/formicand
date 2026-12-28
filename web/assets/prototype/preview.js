import { prototypeReference } from "../../../src/kit/prototype/reference.js";
import { ui } from "../ui/language.js";
import { escapeHtml as esc } from "../ui/html.js";
import { studioMark, sessionDesigns } from "./messages.js";

// The normal attachment index, caps, backend binding and cancellation still
// apply. The design engine is only fetched after opening a prototype.
export function createPrototypePreview({
  reader,
  bindDrawer,
  attachResize,
  openArtifact,
  readDesign,
  viewed,
  sendPrototypeComments,
  showToast
}) {
  let active;
  // Keep only the last camera per conversation, never a live scene or draft.
  const cameras = new Map();
  const key = ({ backend, taskId }) => JSON.stringify([backend, taskId]);
  function leave() {
    if (active?.view && active.ref.version)
      cameras.set(key(active), { id: active.ref.id, camera: active.view.snapshot() });
    active?.view?.destroy();
    active?.styles?.remove();
    active = undefined;
  }
  function progress(card) {
    if (
      active?.taskId !== card.taskId ||
      (active.draft !== card && (!card.base || active.ref.path !== card.base.path))
    )
      return;
    active.view?.progress(card);
  }
  function finish(card) {
    if (active?.taskId !== card.taskId) return;
    if (active.draft === card) {
      if (card.path) active.promote = card.path;
      else leave();
      return true;
    }
    if (card.base?.path === active.ref.path && !card.path) active.view?.rollback();
  }
  function render({ drawer, tab, file, cached, taskId, backend, artifacts, intent, draft, revision }) {
    const ref = draft
      ? { id: draft.key, title: draft.title || ui("交互原型"), version: 0 }
      : tab.kind === "attachment" && prototypeReference(tab.path);
    const promoting =
      ref &&
      active?.taskId === taskId &&
      active.backend === backend &&
      active.promote &&
      active.promote === ref.path;
    if (promoting && cached.status === "loading") return true;
    const sameTask = ref && active?.taskId === taskId && active.backend === backend;
    const sameDocument = sameTask && active.ref.id === ref.id;
    const transition =
      sameTask && active.transition?.path === ref.path && !intent?.review ? active.transition : undefined;
    if (transition) {
      // Leave the existing canvas live until the requested file is ready.
      // A comment or interaction can start while that request is in flight.
      if (cached.status === "loading") return true;
      if (transition.automatic && (cached.status !== "ready" || !active.view.canFollow())) {
        const original = active;
        original.transition = undefined;
        original.view.rollback();
        queueMicrotask(() => {
          if (active === original) openArtifact(original.ref.path);
        });
        return true;
      }
    }
    if (!ref || cached.status === "error") {
      leave();
      return false;
    }
    const items = sessionDesigns(artifacts, taskId);
    const versions = artifacts
      .filter((a) => a.taskId === taskId)
      .map((a) => prototypeReference(a.relativePath))
      .filter((item) => item?.id === ref.id)
      .sort((a, b) => b.version - a.version);
    if (
      (promoting || transition?.automatic) &&
      active.view &&
      cached.status === "ready" &&
      cached.previewKind === "text" &&
      !cached.truncated
    ) {
      try {
        if (
          active.view.publish(
            cached.content,
            ref,
            versions,
            transition?.automatic ? active.ref.path : undefined
          )
        ) {
          Object.assign(active, {
            ref,
            cached,
            versions,
            tab,
            draft: undefined,
            revision: undefined,
            promote: undefined,
            transition: undefined,
            intent: undefined
          });
          active.view.library(items);
          viewed(ref);
          drawer.dataset.tab = tab.id;
          bindDrawer(drawer, { tab, file, cached });
          return true;
        }
      } catch (error) {
        // A corrupt attachment must never replace a verified version.
        active.view.rollback();
        showToast(ui("无法打开原型") + " · " + error.message);
        if (!promoting) {
          active.transition = undefined;
          const current = active;
          queueMicrotask(() => {
            if (active === current) openArtifact(current.ref.path);
          });
          return true;
        }
      }
    }
    // Only an explicit reopen retries a failed mount. Background refreshes
    // must not loop on a missing stylesheet.
    if (sameDocument && active.cached === cached && !(active.failed && intent)) {
      active.transition = undefined;
      active.items = items;
      active.versions = versions;
      active.view?.library(items);
      if (intent) active.intent = intent;
      active.view?.update(versions, intent);
      active.revision = revision;
      active.view?.progress(draft ?? revision);
      return true;
    }
    const pending = intent ?? (sameDocument && active.ref.path === ref.path ? active.intent : undefined);
    const camera = transition && sameDocument ? active.view.snapshot() : undefined;
    const previous = transition?.automatic ? active.ref.path : undefined;
    const reuse = transition && { styles: active.styles, mountSpace: active.mountSpace };
    if (reuse) active.styles = undefined;
    leave();
    reader.leave(true);
    delete drawer.dataset.signature;
    drawer.dataset.tab = tab.id;
    const root = document.createElement("section");
    root.className = "prototype-space";
    root.setAttribute("aria-label", ui("交互原型"));
    const placeholder = (message) =>
      `<header class="prototype-head">${studioMark}<strong>${esc(ref.title)}</strong><span class="prototype-spacer"></span></header><div class="drawer-state" role="status">${message}</div>`;
    root.innerHTML = placeholder(ui("正在加载原型…"));
    drawer.replaceChildren(root);
    bindDrawer(drawer, { tab, file, cached });
    attachResize(drawer);
    const session = { items, taskId, backend, ref, cached, versions, intent: pending, tab, draft, revision };
    active = session;
    if (draft || cached.status === "ready") {
      const mount = (mountSpace) => {
        if (active !== session) return;
        if (!draft && (cached.truncated || cached.previewKind !== "text"))
          throw new Error(ui("原型文件过大或格式有误"));
        session.mountSpace = mountSpace;
        const saved = session.intent?.live && cameras.get(key(session));
        session.view = mountSpace(root, {
          json: cached.content,
          draft,
          revision: session.revision,
          ref,
          markRevision: reader.markRevision,
          taskId,
          backend,
          camera: camera ?? (saved?.id === ref.id ? saved.camera : undefined),
          previous,
          items: session.items,
          readDesign,
          selectDesign(path) {
            if (active !== session) return;
            session.transition = { path };
            openArtifact(path, { published: true });
          },
          versions: session.versions,
          intent: session.intent,
          openVersion(path, automatic = false) {
            if (active !== session) return;
            session.transition = { path, automatic };
            openArtifact(path);
          },
          send: (text) => sendPrototypeComments(taskId, text),
          showToast,
          expanded: reader.isExpanded,
          toggleFull: () => reader.togglePrototype(session.tab)
        });
        if (!draft) viewed(ref);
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
    progress,
    finish,
    escape: () => active?.view?.escape()
  };
}
