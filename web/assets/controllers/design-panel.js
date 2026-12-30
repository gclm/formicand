import { prototypeReference } from "../../../src/kit/prototype/reference.js";
import { normalizeArtifactPreview } from "../artifacts.js";
import { designField, paintDesignSize, sessionDesigns, studioMark } from "../prototype/messages.js";
import { designPointer, pointerColors } from "../prototype/pointers.js";
import { createDesignStreams } from "../prototype/streams.js";
import { createPrototypePreview } from "../prototype/preview.js";
import { icon } from "../ui/icons.js";
import { ui } from "../ui/language.js";
import { createMotionGroup, reducedMotion } from "../ui/motion.js";
import { captureConversationAnchor, trackConversationResize } from "./conversation-layout.js";
import { animateConversation, captureSideCards } from "./design-size.js";
import { splitColumns } from "./panel-widths.js";
import { createPreviewRequests } from "./preview-requests.js";

/** A canvas has its own request, camera, comments and lifecycle, independent of the file tabs. */
export function createDesignPanel({
  api,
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
  const desk = drawer.parentElement;
  const chat = $("#work-entry > .chat-body");
  const flights = createMotionGroup();
  const sessions = new Map();
  const requests = createPreviewRequests({ api: readPreview, render });
  let session, path, intent, trigger, reveal, reading, waiting;
  let fileLayout, deferred;

  function stopReveal() {
    reading?.disconnect();
    reading = undefined;
    reveal?.cancel();
    flights.cancel();
    desk.removeAttribute("data-design-reveal");
    desk.style.removeProperty("grid-template-columns");
    reveal = undefined;
    if (drawer.hasAttribute("data-closing")) {
      drawer.removeAttribute("data-closing");
      drawer.inert = drawer.hasAttribute("data-covered-panel");
    }
  }

  function captureReveal(opening) {
    const full = panels.designExpanded();
    return {
      columns: full ? undefined : splitColumns(desk),
      expanded: full
        ? { cards: captureSideCards(desk), overhang: preview.measure()?.directory?.width ?? 0 }
        : undefined,
      play: flights.prepare(opening ? "designIn" : "designOut")
    };
  }

  // Keep the live preview mounted through an exit. A second click can take
  // over at the current edge, even before the first design has finished loading.
  function revealPanel(opening, motion = captureReveal(opening), restore) {
    const style = reveal && getComputedStyle(drawer);
    // Clip the drawing under the directory too. Keep the expanded canvas
    // opaque so its text never overlaps the conversation behind it.
    const left = -(motion.expanded?.overhang ?? 0);
    const frame = (visible) => ({
      clipPath: `inset(0 0 ${visible ? 0 : 100}% ${left}px round var(--radius-panel))`,
      opacity: motion.expanded || visible ? 1 : 0
    });
    const start = frame(!opening);
    if (style && style.clipPath !== "none") {
      start.clipPath = style.clipPath;
      start.opacity = Number(style.opacity);
    }
    const scroll = $("#conversation");
    if (motion.columns && panels.filesOpen()) {
      const pane = scroll.parentElement;
      if (opening && !desk.parentElement.hasAttribute("data-work-panels")) {
        const sidebar = $("#conversation-sidebar");
        if (!sidebar.getClientRects().length)
          fileLayout = {
            sidebar,
            left: pane.getBoundingClientRect().left,
            side: motion.columns.side,
            width: window.innerWidth
          };
      }
      if (fileLayout?.width === window.innerWidth && !desk.hasAttribute("data-pair"))
        motion.directory = { ...fileLayout, pane, start: pane.getBoundingClientRect().left };
    }
    if (opening && motion.columns && scroll.clientHeight && scroll.scrollHeight > scroll.clientHeight * 3) {
      const pane = scroll.parentElement.getBoundingClientRect();
      motion.transcript = {
        scroll,
        width: pane.width,
        inset:
          scroll.getBoundingClientRect().left - pane.left + parseFloat(getComputedStyle(scroll).paddingLeft)
      };
    }
    restore ??= captureConversationAnchor(scroll);
    stopReveal();
    panels.clearMotion();
    // Capture before the grid changes. Reading the scroll height after
    // moving the card would force a full reflow before the first frame.
    reading = trackConversationResize(scroll, restore);
    if (opening) panels.openDesign();
    drawer.toggleAttribute("data-closing", !opening);
    drawer.inert = !opening;
    panels.markButtons();
    if (!animateConversation(chat, drawer, opening, motion)) {
      reading?.disconnect();
      reading = undefined;
      if (opening) restore?.();
    }
    const animation = motion.play(drawer, [start, frame(opening)]);
    reveal = animation;
    const finish = () => {
      if (reveal !== animation) return;
      // Keep the original line through teardown. Measuring it again after
      // removing the animated grid would briefly lay out the old split.
      const anchor = reading?.restore;
      if (!opening) return reset({ restore: anchor });
      stopReveal();
      anchor?.();
    };
    animation.finished.then(finish, finish);
  }

  function status() {
    panels.designStatus(streams.drawing(), Boolean(session?.unread.size));
  }
  const streams = createDesignStreams({
    change() {
      status();
      // An already open, empty pane needs no new offer or detail refresh.
      if (drawer.dataset.tab === "designs" && streams.drawing()) render();
    },
    begin(card) {
      queueMicrotask(() => {
        if (
          state.selected !== card.taskId ||
          state.subagent ||
          state.personalAgentOpen ||
          state.detail?.task?.activeRunId !== card.runId ||
          !drawer.hidden ||
          (!card.path && !streams.drawing() && !streams.firstPath()) ||
          panels.filesOpen()
        )
          return;
        if (window.matchMedia("(max-width: 900px)").matches && $("#composer-input").value.trim()) return;
        open(card.path, undefined, !card.path);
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
    preview.sync(session.latest);
    status();
  }

  const preview = createPrototypePreview({
    field: $(".work-field"),
    async editRequest(backend, taskId, body, signal) {
      const clearing = body.edit.select?.length === 0;
      if (getBackend() !== backend || (!clearing && state.selected !== taskId))
        throw new Error(ui("编辑已中断"));
      const seen = new Map(state.detail?.artifacts?.map((a) => [a.relativePath, a.sha256]));
      const result = await api("/api/tasks/" + encodeURIComponent(taskId) + "/design-edit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal,
        ...(clearing ? { keepalive: true } : {})
      });
      if (!result.files || signal.aborted || getBackend() !== backend || state.selected !== taskId) return;
      let changed = false;
      for (const file of result.files) {
        const item = state.detail?.artifacts?.find(
          (entry) => entry.relativePath === file.path && entry.taskId === taskId
        );
        if (!item || item.sha256 === file.sha256 || item.sha256 !== seen.get(file.path)) continue;
        Object.assign(item, {
          artifactId: file.artifactId,
          displayName: file.title,
          sha256: file.sha256,
          boardCount: file.count
        });
        fileEntry({ kind: "attachment", path: file.path }).cache.delete(file.path);
        changed = true;
      }
      if (changed) {
        sync(state.detail.artifacts);
        render();
      }
      if (result.notices?.length) showToast(result.notices[0]);
      return result;
    },
    browserRequest(backend, taskId, body, signal) {
      if (getBackend() !== backend) throw new Error(ui("网页预览已中断"));
      return api("/api/tasks/" + encodeURIComponent(taskId) + "/design-browser", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal
      });
    },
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

  function empty(loading, failed = false) {
    const preparing = !failed && !loading && (waiting || streams.drawing());
    const tab = failed ? "failed" : loading ? "designs-loading" : preparing ? "designs-preparing" : "designs";
    if (drawer.dataset.tab === tab) return;
    preview.leave();
    drawer.dataset.tab = tab;
    const body = loading
      ? designField()
      : preparing
        ? `<div class="design-empty design-preparing" role="status">${designPointer}</div>`
        : failed
          ? `<div class="design-empty" role="status">${ui("无法打开原型")}</div>`
          : `<div class="design-empty" role="status">${studioMark}<strong>${ui("当前会话还没有设计稿")}</strong><span>${ui("首次保存后，设计稿会出现在这里。")}</span></div>`;
    drawer.innerHTML = `<section class="prototype-space">
      <header class="prototype-head">${studioMark}<strong>${ui("设计稿")}</strong><span class="prototype-spacer"></span>
      ${preparing ? `<span class="prototype-status" role="status">${ui("正在准备画布")}</span>` : ""}
      <button type="button" data-studio="expand"></button>
      <button type="button" data-studio="close" aria-label="${ui("关闭设计稿")}" title="${ui("关闭设计稿")}">${icon("close")}</button></header>
      ${body}</section>`;
    if (preparing) drawer.querySelector(".design-preparing").style.color = pointerColors(1)[0];
    const expand = drawer.querySelector('[data-studio="expand"]');
    paintDesignSize(expand, panels.designExpanded());
    expand.onclick = panels.toggleDesignSize;
  }

  function selectDesign(items, path) {
    return (
      items.find((item) => item.path === path) ??
      items.find((item) => item.id === session?.lastId) ??
      items[0]
    );
  }

  // Leave the entire entrance to the panel, including on a cache hit. Read
  // the current selection again after the clip settles: the user may have
  // changed files, or a live design may have saved again in the meantime.
  function previewFile(tab) {
    const motion = reveal ?? panels.designTransition();
    if (!motion) return deferred ? undefined : requests.preview(fileEntry(tab));
    if (deferred === motion) return;
    deferred = motion;
    const resume = () => {
      if (deferred !== motion) return;
      deferred = undefined;
      render();
    };
    // Give the final panel frame a chance to paint before a synchronous
    // cache hit can start building layers.
    const afterPaint = () => {
      if (deferred === motion) setTimeout(resume, 0);
    };
    motion.finished.then(afterPaint, afterPaint);
  }

  function render() {
    if (drawer.hidden || drawer.hasAttribute("data-closing")) return;
    const loading = state.detail?.task?.taskId !== state.selected || state.detail?.loading;
    const items = loading ? [] : sessionDesigns(state.detail.artifacts, state.selected);
    // Until the receipt matches the artifact index, don't show another design
    // from this session in a pane that opened for the upcoming save.
    if (waiting) {
      path = streams.firstPath();
      if (!path && (loading || state.detail.runtime?.active)) {
        empty(loading);
        panels.refreshDesignTitle();
        return;
      }
      // The request ended before saving. Don't fall back to a previous
      // design unless the person explicitly opens it.
      if (!path && items.length) return close(false);
      waiting = false;
    }
    const selected = selectDesign(items, path);
    if (!selected) {
      path = undefined;
      requests.cancel();
      empty(loading);
      panels.refreshDesignTitle();
      return;
    }
    path = selected.path;
    const tab = { kind: "attachment", id: "attachment:" + path, path };
    const cached = previewFile(tab);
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
        running: Boolean(state.detail.runtime?.active),
        completed: state.detail.task.status === "completed",
        artifacts: state.detail.artifacts
      })
    )
      empty(false, true);
    panels.refreshDesignTitle();
  }

  function open(next, review, prepare = false) {
    if (!state.selected || state.detail?.task?.taskId !== state.selected) return;
    const opening = drawer.hidden || drawer.hasAttribute("data-closing");
    const animate = opening && !reducedMotion() && !document.hidden;
    const motion = animate && captureReveal(true);
    if (drawer.hidden) trigger = document.activeElement;
    reader.prepareCanvas();
    waiting = prepare;
    path = next ?? session?.unread.values().next().value;
    intent = { path, review };
    const restore = panels.prepareDesign();
    if (animate) revealPanel(true, motion, restore);
    else {
      if (opening) stopReveal();
      panels.openDesign();
      restore?.();
    }
    render();
  }

  function reset({ keep, restore, switching } = {}) {
    deferred = undefined;
    stopReveal();
    if (switching) preview.reset();
    else preview.leave({ remember: true });
    requests.clear();
    path = intent = trigger = fileLayout = undefined;
    waiting = false;
    drawer.replaceChildren();
    delete drawer.dataset.tab;
    if (!keep) panels.closeDesign(restore);
  }
  function close(restore = true) {
    if (drawer.hidden) return;
    deferred = undefined;
    requests.cancel();
    streams.dismiss();
    preview.stash();
    preview.cancel();
    const opener = trigger;
    if (restore && !drawer.inert && !reducedMotion() && !document.hidden) {
      panels.finishDesignSize();
      revealPanel(false);
    } else reset();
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

  // A quick click fires pointerenter and focus just before the entrance.
  // Only a sustained hover or focus should evaluate the renderer ahead of it.
  const toggle = $("#designs-pane-toggle");
  const prepare = () => {
    if (!drawer.hidden || !session?.latest.size) return;
    const current = session;
    requestAnimationFrame(() => {
      if (!drawer.hidden || session !== current || !toggle.matches(":hover, :focus")) return;
      const items = sessionDesigns(state.detail?.artifacts, state.selected);
      preview.prepare(selectDesign(items, current.unread.values().next().value));
    });
  };
  toggle.addEventListener("pointerenter", prepare);
  toggle.addEventListener("focus", prepare);
  drawer.addEventListener("click", (event) => {
    if (event.target.closest('[data-studio="close"]')) close();
  });

  return {
    streams,
    sync,
    measure() {
      stopReveal();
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
      if (drawer.hasAttribute("data-closing")) open(path);
      else if (drawer.hidden) open();
      else if (!panels.raise("design")) close();
    },
    reset(keep) {
      reset({ keep, switching: true });
      streams.reset();
      session = undefined;
      status();
    }
  };
}
