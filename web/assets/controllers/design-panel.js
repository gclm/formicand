import { prototypeReference } from "../../../src/kit/prototype/reference.js";
import { normalizeArtifactPreview } from "../artifacts.js";
import { paintDesignSize, sessionDesigns, studioMark } from "../prototype/messages.js";
import { createDesignStreams } from "../prototype/streams.js";
import { createPrototypePreview } from "../prototype/preview.js";
import { icon } from "../ui/icons.js";
import { ui } from "../ui/language.js";
import { createPreviewRequests } from "./preview-requests.js";

/** A canvas has its own request, camera, comments and lifecycle, independent of the file tabs. */
export function createDesignPanel({
  $,
  state,
  panels,
  getBackend,
  fileEntry,
  readPreview,
  sendPrototypeComments,
  showToast,
  reader
}) {
  const drawer = $("#design-pane");
  const sessions = new Map();
  const requests = createPreviewRequests({ api: readPreview, render });
  let session, path, intent, trigger;

  function status() {
    panels.designStatus(streams.drawing(), Boolean(session?.unread.size));
  }
  const streams = createDesignStreams({
    change: status,
    begin(card) {
      queueMicrotask(() => {
        if (
          state.selected !== card.taskId ||
          state.subagent ||
          state.personalAgentOpen ||
          state.detail?.task?.activeRunId !== card.runId ||
          path ||
          panels.filesOpen()
        )
          return;
        if (window.matchMedia("(max-width: 900px)").matches && $("#composer-input").value.trim()) return;
        open(card.path);
      });
    }
  });

  function sync(artifacts) {
    if (!state.selected || state.detail?.task?.taskId !== state.selected || state.detail.loading) return;
    const key = JSON.stringify([getBackend(), state.selected]);
    const previous = sessions.get(key);
    const items = sessionDesigns(artifacts, state.selected);
    const unread = new Set();
    for (const item of items) {
      if (previous && (previous.latest.get(item.path) !== item.digest || previous.unread.has(item.path)))
        unread.add(item.path);
    }
    session = {
      lastId: previous?.lastId,
      latest: new Map(items.map((item) => [item.path, item.digest])),
      unread
    };
    sessions.set(key, session);
    status();
  }

  const preview = createPrototypePreview({
    field: $(".work-field"),
    expanded: panels.designExpanded,
    toggleFull: panels.toggleDesignSize,
    openArtifact: open,
    viewed(ref) {
      if (!session || session.latest.get(ref.path) !== ref.digest) return;
      session.lastId = ref.id;
      if (session.unread.delete(ref.path)) status();
    },
    async readDesign(path, signal) {
      const { cached, urls, reusable } = fileEntry({ kind: "attachment", path });
      const preview =
        cached?.status === "ready"
          ? cached
          : normalizeArtifactPreview(await readPreview(urls.previewUrl, { signal, reusable }));
      if (!preview.truncated && preview.previewKind === "text") return preview.content;
    },
    sendPrototypeComments,
    showToast
  });

  // A save may reconcile an old message in place or add another link to
  // the same document. Follow the live collection, not a cached set of nodes.
  const cards = $("#conversation").getElementsByClassName("prototype-card");
  function highlight(next) {
    for (const card of cards) {
      if (next && card.dataset.messageArtifact === next) {
        if (!card.hasAttribute("aria-current")) card.setAttribute("aria-current", "true");
      } else card.removeAttribute("aria-current");
    }
  }

  function empty(loading, failed = false) {
    const tab = failed ? "failed" : loading ? "designs-loading" : "designs";
    if (drawer.dataset.tab === tab) return;
    preview.leave();
    drawer.dataset.tab = tab;
    const message = failed
      ? ui("无法打开原型")
      : loading
        ? ui("正在加载原型…")
        : `${studioMark}<strong>${ui("当前会话还没有设计稿")}</strong><span>${ui("首次保存后，设计稿会出现在这里。")}</span>`;
    drawer.innerHTML = `<section class="prototype-space">
      <header class="prototype-head">${studioMark}<strong>${ui("设计稿")}</strong><span class="prototype-spacer"></span>
      <button type="button" data-studio="expand"></button>
      <button type="button" data-studio="close" aria-label="${ui("关闭设计稿")}" title="${ui("关闭设计稿")}">${icon("close")}</button></header>
      <div class="design-empty" role="status">${message}</div></section>`;
    const expand = drawer.querySelector('[data-studio="expand"]');
    paintDesignSize(expand, panels.designExpanded());
    expand.onclick = panels.toggleDesignSize;
  }

  function render() {
    if (drawer.hidden) return;
    const loading = state.detail?.task?.taskId !== state.selected || state.detail?.loading;
    const items = loading ? [] : sessionDesigns(state.detail.artifacts, state.selected);
    const selected =
      items.find((item) => item.path === path) ??
      items.find((item) => item.id === session?.lastId) ??
      items[0];
    if (!selected) {
      path = undefined;
      highlight();
      requests.cancel();
      empty(loading);
      panels.refreshDesignTitle();
      return;
    }
    path = selected.path;
    highlight(path);
    const tab = { kind: "attachment", id: "attachment:" + path, path };
    const cached = requests.preview(fileEntry(tab));
    const pending = intent;
    intent = undefined;
    if (
      !preview.render({
        drawer,
        tab,
        cached,
        intent: pending,
        taskId: state.selected,
        backend: getBackend(),
        drawing: streams.active(path, state.detail),
        artifacts: state.detail.artifacts
      })
    )
      empty(false, true);
    panels.refreshDesignTitle();
  }

  function open(next, review) {
    if (!state.selected || state.detail?.task?.taskId !== state.selected) return;
    if (drawer.hidden) trigger = document.activeElement;
    reader.prepareCanvas();
    path = next ?? session?.unread.values().next().value;
    intent = { path, review };
    panels.openDesign();
    render();
  }

  function reset(keep) {
    preview.leave();
    requests.clear();
    highlight();
    path = intent = trigger = undefined;
    drawer.replaceChildren();
    delete drawer.dataset.tab;
    if (!keep) panels.closeDesign();
  }
  function close(restore = true) {
    if (drawer.hidden) return;
    streams.dismiss();
    const opener = trigger;
    reset(false);
    if (restore) {
      const target =
        opener?.isConnected &&
        opener !== document.body &&
        opener.getClientRects().length &&
        !opener.closest("[inert]")
          ? opener
          : $("#designs-pane-toggle");
      target.focus({ preventScroll: true });
    }
  }

  drawer.addEventListener("click", (event) => {
    if (event.target.closest('[data-studio="close"]')) close();
  });

  return {
    streams,
    sync,
    measure() {
      return preview.measure();
    },
    render,
    close,
    escape: preview.escape,
    openArtifact(path, review) {
      if (
        !prototypeReference(path) ||
        !sessionDesigns(state.detail?.artifacts, state.selected).some((item) => item.path === path)
      )
        return false;
      open(path, review);
      return true;
    },
    toggle() {
      if (drawer.hidden) open();
      else if (!panels.raise("design")) close();
    },
    reset(keep) {
      reset(keep);
      streams.reset();
      session = undefined;
      status();
    }
  };
}
