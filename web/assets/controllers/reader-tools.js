import { captureConversationAnchor } from "./conversation-layout.js";
import { ui } from "../ui/language.js";
import { icon } from "../ui/icons.js";
import { animateLayout, playMotion, reducedMotion } from "../ui/motion.js";
import { fileIcon } from "../ui/file-icons.js";
import { hydrateLinkPreviews } from "../link-previews.js";
import { fileLanguage, previewLabel, previewSwitcher } from "./artifact-preview-content.js";
import { previewTable } from "./preview-table.js";
import { mountStaticPage } from "./preview-html.js";
import { mountMarkdownAnchors } from "./preview-markdown.js";
import { createReadingPositions } from "./reading-position.js";
import { createReaderSearch, searchBar } from "./reader-search.js";

const count = (value) => value.toLocaleString("en-US");
/** Lines in a file; a final newline ends the last line rather than starting another. */
function lineCount(text) {
  let lines = 1;
  for (let at = text.indexOf("\n"); at >= 0 && at < text.length - 1; at = text.indexOf("\n", at + 1)) lines++;
  return lines;
}

/** Fades the side of the tab strip that has tabs out of view; `reveal` scrolls the open tab into it. */
function fitTabs(tabs, reveal = false) {
  const hidden = tabs.scrollWidth - tabs.clientWidth;
  const active = tabs.querySelector(".drawer-tab.active");
  if (reveal && hidden > 0) {
    const left = active.offsetLeft - tabs.offsetLeft;
    if (left < tabs.scrollLeft || left + active.offsetWidth > tabs.scrollLeft + tabs.clientWidth)
      tabs.scrollLeft = left - (tabs.clientWidth - active.offsetWidth) / 2;
  }
  const before = hidden > 0 && tabs.scrollLeft > 1;
  const after = hidden > 0 && tabs.scrollLeft < hidden - 1;
  if (before || after) tabs.dataset.fade = before && after ? "both" : before ? "start" : "end";
  else delete tabs.dataset.fade;
}

function tool(data, glyph, label) {
  return `<button type="button" class="drawer-action is-icon" data-${data} title="${label}" aria-label="${label}">${icon(glyph)}</button>`;
}

export function createReaderTools({
  $,
  state,
  getBackend,
  render,
  openFiles,
  previewImage,
  shortcut,
  fileTarget
}) {
  const positions = createReadingPositions();
  const drawer = $("#artifact-drawer");
  const layout = $(".app-layout");
  let current,
    diagramObserver,
    linkObserver,
    tabsObserver,
    full = false;
  const search = createReaderSearch();
  let marked, revision;
  function markActive(tab) {
    if (tab?.kind === "draft" || (tab?.kind === "attachment" && tab.path === revision?.base.path))
      tab = undefined;
    if (!tab && !marked) return;
    if (
      tab?.id === marked?.id &&
      marked?.nodes.length &&
      marked.nodes.every((node) => node.isConnected && node.getAttribute("aria-current") === "true")
    )
      return;
    const body = $("#work-entry .chat-body");
    for (const node of marked?.nodes ?? []) node.removeAttribute("aria-current");
    marked = undefined;
    if (!tab?.path) return;
    if (tab.kind === "linked") {
      const nodes = tab.trigger?.isConnected ? [tab.trigger] : [];
      for (const node of nodes) node.setAttribute("aria-current", "true");
      marked = { id: tab.id, nodes };
      return;
    }
    const path = CSS.escape(tab.path);
    const nodes = [
      ...body.querySelectorAll(
        tab.kind === "upload"
          ? `[data-upload-preview="${path}"]`
          : `[data-file-ref="${path}"],[data-message-artifact="${path}"]`
      )
    ].filter((node) => {
      if (node.hasAttribute("data-message-artifact"))
        return tab.kind === "attachment" && !node.hasAttribute("data-review-index");
      if (tab.kind === "upload") return true;
      const target = fileTarget(tab.path);
      if (!target) return tab.kind === "project";
      return target.path === tab.path && tab.kind === (target.kind === "file" ? "change" : "attachment");
    });
    for (const node of nodes) node.setAttribute("aria-current", "true");
    marked = { id: tab.id, nodes };
  }
  let resumeConversation;
  const conversation = () => $(state.personalAgentOpen ? "#personal-agent-conversation" : "#conversation");
  const anchorConversation = () => captureConversationAnchor(conversation());
  let flight;
  function stopMotion() {
    flight?.animation.cancel();
    flight?.observer?.disconnect();
    flight = undefined;
    layout.removeAttribute("data-design-reveal");
    drawer.inert = false;
  }
  function moveDrawer(opening, change, restore, onFinish) {
    const overlay = full || window.matchMedia("(max-width: 900px)").matches;
    const start = flight && getComputedStyle(drawer);
    const opacity = start ? Number(start.opacity) : opening ? 0 : 1;
    const design = layout.hasAttribute("data-design-page");
    const outside = "translateX(100%)";
    const transform = start ? start.transform : opening ? outside : "none";
    const clip = start?.clipPath;
    stopMotion();
    const frames = [{ opacity }, { opacity: opening ? 1 : 0 }];
    if (design) {
      const closed = "inset(0 0 100% 0 round var(--radius-panel))";
      const open = "inset(0 0 0% 0 round var(--radius-panel))";
      frames[0].clipPath = clip && clip !== "none" ? clip : opening ? closed : open;
      frames[1].clipPath = opening ? open : closed;
    } else if (overlay) {
      frames[0].transform = transform;
      frames[1].transform = opening ? "none" : outside;
    }
    const effect = design ? (opening ? "designIn" : "designOut") : opening ? "panelIn" : "panelOut";
    const animation = playMotion(drawer, effect, { frames });
    let observer;
    if (!overlay && restore) {
      const scroll = conversation();
      let top = scroll.scrollTop;
      observer = new ResizeObserver(() => {
        // A deliberate scroll during the transition replaces the original anchor.
        if (scroll.scrollTop !== top) restore = anchorConversation();
        restore?.();
        top = scroll.scrollTop;
      });
      observer.observe(scroll);
    }
    flight = { animation, observer };
    // Read the timings and scroll position before changing the grid. The first
    // resize notification restores the anchor once the contents are mounted.
    if (design) {
      // The design page reveals vertically, without animating the sidebar columns.
      if (overlay) layout.setAttribute("data-design-reveal", "");
      change();
    } else animateLayout(change, { part: "reader" });
    const done = () => {
      if (flight?.animation !== animation) return;
      stopMotion();
      onFinish?.();
    };
    animation.finished.then(done, done);
  }
  function hide(afterClose) {
    // Leave the outgoing contents visible but inert through any intervening refresh.
    if (drawer.inert) return;
    const finish = () => {
      layoutMode();
      drawer.replaceChildren();
      afterClose?.();
    };
    if (!afterClose || drawer.hidden || reducedMotion() || document.hidden) return finish();
    paintToggles();
    moveDrawer(false, () => (drawer.inert = true), anchorConversation(), finish);
  }
  function layoutMode(mode, tab) {
    markActive(tab);
    if (!mode) full = false;
    const enteringDesign = mode === "design" && !layout.hasAttribute("data-design-page");
    layout.toggleAttribute("data-design-page", mode === "design");
    const next = full ? "full" : mode;
    if (next !== layout.dataset.reader || drawer.inert || enteringDesign) {
      const restore = resumeConversation ?? anchorConversation();
      const change = () => {
        drawer.hidden = !mode;
        if (next) layout.dataset.reader = next;
        else layout.removeAttribute("data-reader");
      };
      const opening =
        mode && (drawer.hidden || drawer.inert || enteringDesign) && !reducedMotion() && !document.hidden;
      if (opening) moveDrawer(true, change, restore);
      else {
        if (!mode || full || drawer.inert) stopMotion();
        change();
      }
      if (next && (full || window.matchMedia("(max-width: 900px)").matches)) resumeConversation = restore;
      else {
        resumeConversation = undefined;
        if (!opening) restore?.();
      }
    }
    paintToggles(mode);
  }
  function paintDesignTitle(button) {
    const action = button.getAttribute("aria-expanded") === "true" ? ui("关闭设计稿") : ui("打开设计稿");
    const status = button.hasAttribute("data-designing")
      ? ui("正在设计")
      : button.hasAttribute("data-unread")
        ? ui("有新的设计稿")
        : "";
    const title = status ? action + " · " + status : action;
    if (button.title !== title) button.title = title;
  }
  function paintToggles(mode) {
    const files = $("#files-pane-toggle");
    const hasUploads = state.attachments?.some((file) => file.uploadId);
    files.hidden = !mode && !state.selected && !hasUploads;
    files.disabled =
      !mode &&
      !hasUploads &&
      (state.detail?.task?.taskId !== state.selected || Boolean(state.detail?.loading));
    const designs = $("#designs-pane-toggle");
    if (designs) {
      designs.hidden = !state.selected || Boolean(state.subagent);
      designs.disabled =
        mode !== "design" &&
        (state.detail?.task?.taskId !== state.selected || Boolean(state.detail?.loading));
      designs.setAttribute("aria-expanded", String(mode === "design"));
      paintDesignTitle(designs);
    }
    files.setAttribute("aria-expanded", String(Boolean(mode) && mode !== "design"));
    $("#output-pane-toggle").setAttribute(
      "aria-expanded",
      String(!mode && !document.body.classList.contains("output-collapsed"))
    );
  }
  function toggleFull() {
    full = !full;
    layoutMode("file", current?.tab);
    const button = drawer.querySelector("[data-reader-full]");
    const label = full ? ui("退出放大阅读") : ui("放大阅读");
    button.title = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", String(full));
    button.innerHTML = icon(full ? "panel-right" : "fit");
    button.focus({ preventScroll: true });
  }
  function zoom(action) {
    if (!current) return;
    const { position } = current;
    const content = drawer.querySelector(".drawer-content");
    const value = action === "reset" ? 100 : Math.min(300, Math.max(50, position.zoom + Number(action)));
    position.zoom = value;
    content.style.setProperty("--read-scale", String(value / 100));
    const page = content.querySelector(".reader-html")?.contentDocument;
    if (page?.body) page.documentElement.style.zoom = String(value / 100);
    const label = drawer.querySelector('[data-read-zoom="reset"]');
    if (!label) return;
    label.textContent = value + "%";
    drawer.querySelector('[data-read-zoom="-10"]').disabled = value <= 50;
    drawer.querySelector('[data-read-zoom="10"]').disabled = value >= 300;
  }
  function describe({ tab, cached, change, view, changePath, pendingLine, drawOffice }) {
    const name = tab.kind === "upload" ? tab.label : (tab.path ?? tab.label);
    const version = String(cached?.signature ?? cached?.version ?? change?.key ?? "");
    const entry = positions.file(
      JSON.stringify([getBackend(), state.selected, tab.id, changePath, view]),
      version
    );
    const label = cached?.inspector ? "" : previewLabel(cached, name);
    if (pendingLine && label) entry.source = true;
    const raw = Boolean(label && entry.source);
    const position = raw ? entry.raw : entry.rendered;
    const ready = cached?.status === "ready" || change?.status === "ready";
    const readable =
      ready &&
      (drawOffice ||
        (cached ? cached.previewKind !== "download" && !cached.mediaError : tab.kind !== "choose"));
    const searchable =
      readable &&
      (drawOffice ||
        (!cached?.inspector && ["text", "office"].includes(cached?.previewKind)) ||
        (["diff", "change"].includes(tab.kind) && change?.content?.kind !== "image"));
    return { tab, entry, version, position, raw, label, name, readable, searchable, ready, view, change };
  }
  function controls(info, isChange) {
    const { name, searchable } = info;
    const list = info.tab.kind === "linked" ? "" : tool("reader-files", "folder-open", ui("文件列表"));
    const fileMark = isChange ? icon("git-branch") : fileIcon(name);
    const expand = tool(
      "reader-full",
      full ? "panel-right" : "fit",
      full ? ui("退出放大阅读") : ui("放大阅读")
    );
    return {
      lead: `${list}<span class="reader-type">${fileMark}</span>`,
      find: searchable ? tool("find-file", "search", ui("在文件中查找")) : "",
      expand
    };
  }
  /** What sits right of the file tabs: a short caption, the view switch and zoom. */
  function toolbar(info, preview) {
    const { name, readable, raw, label, tab, view, change } = info;
    if (!readable) return "";
    let caption = "";
    let toggle = "";
    const language = fileLanguage(name);
    const lines = (text) => ui`${count(lineCount(text))} 行内容`;
    if (tab.kind === "change") {
      if (!["deleted", "image"].includes(change.content?.kind))
        toggle = previewSwitcher(
          "change-view",
          [
            ["content", ui("内容")],
            ["diff", ui("改动")]
          ],
          view
        );
      if (view === "content" && change.content?.kind === "text") caption = lines(change.content.content);
    } else if (label) {
      toggle = previewSwitcher(
        "read-mode",
        [
          ["preview", label],
          ["source", ui("源码")]
        ],
        raw ? "source" : "preview"
      );
    }
    if (tab.kind !== "change" && preview?.previewKind === "text" && !preview.inspector) {
      if (label && !raw && language === "HTML") caption = `${icon("shield-check")} ${ui("静态预览")}`;
      else if (label && !raw && (language === "CSV" || language === "TSV")) {
        const { rows, columns } = previewTable(preview, language);
        if (rows) caption = ui`${count(Math.max(0, rows.length - 1))} 行 × ${columns} 列`;
      } else if (raw || !label) caption = lines(preview.content);
    }
    return `<span class="reader-caption">${caption}</span><div class="reader-tools">${toggle}
      <div class="reader-zoom" role="group" aria-label="${ui("缩放")}">
      ${tool('read-zoom="-10"', "minus", ui("缩小"))}
      <button type="button" data-read-zoom="reset" title="${ui("重置缩放")}" aria-label="${ui("重置缩放")}">100%</button>
      ${tool('read-zoom="10"', "plus", ui("放大"))}</div></div>`;
  }
  const findBar = ({ searchable }) => (searchable ? searchBar() : "");

  function leave(changing = false) {
    revision = undefined;
    tabsObserver?.disconnect();
    tabsObserver = undefined;
    linkObserver?.disconnect();
    linkObserver = undefined;
    diagramObserver?.disconnect();
    diagramObserver = undefined;
    positions.leave();
    search.unbind(changing);
    current = undefined;
  }
  function mount(info, { preview, officeDraw, download }) {
    current = info;
    const { position, entry, name, ready, raw } = info;
    const tabs = drawer.querySelector(".drawer-tabs");
    if (!tabs.hidden) {
      fitTabs(tabs, true);
      // The drawer can be resized; keep the open file's tab in view.
      tabsObserver = new ResizeObserver(() => fitTabs(tabs, true));
      tabsObserver.observe(tabs);
      tabs.onscroll = () => fitTabs(tabs);
    }
    const content = drawer.querySelector(".drawer-content");
    const button = drawer.querySelector("[data-reader-full]");
    button.setAttribute("aria-pressed", String(full));
    const article = content.querySelector(".artifact-markdown");
    if (article) {
      mountMarkdownAnchors(article, content);
      linkObserver = hydrateLinkPreviews([article], content);
    }
    const frame = content.querySelector(".reader-html");
    const image = content.querySelector(".artifact-image img");
    if (image) {
      const enlarge = () => previewImage({ name: image.alt || name, source: image.src, download });
      image.tabIndex = 0;
      image.setAttribute("role", "button");
      image.setAttribute("aria-label", ui("放大查看"));
      image.onclick = enlarge;
      image.onkeydown = (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          enlarge();
        }
      };
    }
    const waiting = !ready || (content.querySelector(".editor-spinner") && !officeDraw);
    const restore = waiting ? undefined : positions.mount(content, entry, position);
    const key = JSON.stringify([entry.key, entry.version, raw]);
    const bindSearch = () => search.bind(drawer, key);
    const display = () => {
      if (current !== info) return;
      zoom(0);
      restore?.();
      bindSearch();
    };
    zoom(0);
    if (frame) mountStaticPage(frame, preview.content, display, shortcut);
    else if (officeDraw) void officeDraw.then(display);
    else if (content.querySelector("[data-diagram-canvas]")) {
      // Mermaid changes the scroll height only after laying out its SVG.
      const charts = [...content.querySelectorAll("[data-diagram-canvas]")];
      const afterDiagrams = () => {
        if (charts.some((chart) => !chart.dataset.drawn || chart.dataset.drawn === "pending")) return;
        diagramObserver?.disconnect();
        diagramObserver = undefined;
        display();
      };
      diagramObserver = new MutationObserver(afterDiagrams);
      for (const chart of charts) diagramObserver.observe(chart, { attributeFilter: ["data-drawn"] });
      afterDiagrams();
    } else {
      const picture = content.querySelector(".drawer-pdf-page img, .artifact-image img");
      if (picture && !picture.complete) picture.addEventListener("load", display, { once: true });
      else display();
    }
  }

  drawer.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || button.disabled || !current) return;
    const { readMode, readZoom } = button.dataset;
    if (button.hasAttribute("data-reader-files")) openFiles();
    else if (button.hasAttribute("data-reader-full")) toggleFull();
    else if (button.hasAttribute("data-sheet")) search.refresh();
    else if (readZoom) zoom(readZoom);
    else if (readMode) {
      current.entry.source = readMode === "source";
      positions.track(current.entry);
      render();
    }
  });
  return {
    layoutMode,
    designStatus(drawing, unread) {
      const button = $("#designs-pane-toggle");
      if (!button) return;
      button.toggleAttribute("data-designing", drawing);
      button.toggleAttribute("data-unread", unread);
      paintDesignTitle(button);
    },
    resetSession(keepDesign) {
      resumeConversation = undefined;
      if (!keepDesign) layoutMode();
    },
    markRevision(path, card) {
      revision = card;
      markActive({ kind: "attachment", id: "attachment:" + path, path });
    },
    isExpanded: () => full,
    isDesign: () => layout.hasAttribute("data-design-page"),
    setExpanded(value) {
      full = value;
    },
    togglePrototype(tab) {
      full = !full;
      layoutMode("design", tab);
    },
    hide,
    describe,
    controls,
    toolbar,
    findBar,
    mount,
    leave,
    anchorConversation,
    /** A PDF is still read a page at a time. */
    changePage(page) {
      if (current) current.position.page = page;
    },
    escape() {
      if (search.close()) return true;
      if (!full || !current) return false;
      toggleFull();
      return true;
    }
  };
}
