import { parsePrototype } from "../../../src/kit/prototype/scene.ts";
import { escapeHtml as esc } from "../ui/html.js";
import { icon } from "../ui/icons.js";
import { ui } from "../ui/language.js";
import { boardCount, studioMark } from "./messages.js";
import { mountScene, sizeThumbnail } from "./scene-view.js";

function row(item, selected) {
  const time = item.time ? new Date(item.time).toTimeString().slice(0, 5) : "";
  return `<button type="button" data-design-path="${esc(item.path)}" aria-current="${item.id === selected}">
    <span class="design-cover" aria-hidden="true">${studioMark}</span>
    <strong title="${esc(item.title)}">${esc(item.title)}</strong><time>${time}</time>
    <small>V${item.version} · ${boardCount(item.count)}</small></button>`;
}

// The index is cheap. Fetch and render just the covers in the visible part of
// the list, independently of the selected file's foreground preview request.
async function cover(slot, readDesign, signal) {
  const path = slot.parentElement.dataset.designPath;
  try {
    const json = await readDesign(path, signal);
    if (!json || signal.aborted || !slot.isConnected) return;
    const scene = parsePrototype(json, path);
    const controller = new AbortController();
    try {
      const drawing = mountScene(document.createElement("div"), scene, () => {}, controller.signal);
      const board = scene.boards[0];
      const replica = drawing.thumbnail(board);
      const resize = new ResizeObserver(([entry]) => {
        const { width, height } = entry.contentRect;
        if (width && height) sizeThumbnail(replica, board, width - 20, height - 18);
      });
      resize.observe(slot);
      signal.addEventListener("abort", () => resize.disconnect());
      slot.replaceChildren(replica);
    } finally {
      controller.abort();
    }
  } catch (error) {
    // Keep the studio mark and the link usable if this attachment is unreadable.
    if (!signal.aborted) slot.title = error.message;
  }
}

export function mountLibrary(root, options, signal) {
  const { navigation, readDesign } = options;
  const narrow = window.matchMedia("(max-width: 900px)");
  const head = root.querySelector(".prototype-head");
  head.insertAdjacentHTML(
    "afterbegin",
    `<button type="button" data-studio="designs" aria-label="${ui("设计稿")}" aria-expanded="false" title="${ui("展开设计稿列表")}">
    ${icon("panel-left")}<span>${ui("设计稿")}</span></button>`
  );
  const show = head.firstElementChild;
  const nav = document.createElement("nav");
  nav.className = "design-library";
  nav.setAttribute("aria-label", ui("设计稿"));
  nav.innerHTML = `<header><strong>${ui("设计稿")}</strong><small></small>
    <button type="button" title="${ui("收起设计稿列表")}" aria-label="${ui("收起设计稿列表")}">${icon("panel-left")}</button></header>
    <div class="design-list"></div>`;
  root.prepend(nav);
  const list = nav.lastElementChild;
  const hide = nav.querySelector("button");
  let current, items, covers;
  function paint() {
    const visible = navigation.visible ?? (navigation.full && !narrow.matches);
    show.hidden = visible;
    nav.hidden = !visible;
    root.classList.toggle("has-library", visible);
    if (!visible || covers) return;
    const visibleCovers = new Map();
    covers = new AbortController();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!target.isConnected) continue;
          if (isIntersecting) {
            const controller = new AbortController();
            visibleCovers.set(target, controller);
            void cover(target, readDesign, controller.signal);
          } else if (visibleCovers.has(target)) {
            visibleCovers.get(target).abort();
            visibleCovers.delete(target);
            target.innerHTML = studioMark;
          }
        }
      },
      { root: list }
    );
    covers.signal.addEventListener("abort", () => {
      observer.disconnect();
      for (const controller of visibleCovers.values()) controller.abort();
    });
    nav.querySelector("small").textContent = String(items.length);
    list.innerHTML = items.map((item) => row(item, current)).join("");
    list.scrollTop = navigation.scroll ?? 0;
    list.querySelectorAll(".design-cover").forEach((slot) => observer.observe(slot));
  }
  function update(ref, next = items, full) {
    const changed = navigation.full !== full;
    if (changed) {
      navigation.full = full;
      navigation.visible = undefined;
    }
    const id = ref.version ? ref.id : options.draft?.scriptId;
    if (
      current !== id ||
      items?.length !== next.length ||
      items.some((item, i) => item.path !== next[i].path)
    ) {
      covers?.abort();
      covers = undefined;
      items = next;
      current = id;
    } else if (!changed) return false;
    paint();
    return changed;
  }
  list.addEventListener(
    "scroll",
    () => {
      navigation.scroll = list.scrollTop;
    },
    { signal }
  );
  show.addEventListener(
    "click",
    () => {
      navigation.visible = true;
      paint();
      hide.focus({ preventScroll: true });
    },
    { signal }
  );
  hide.addEventListener(
    "click",
    () => {
      navigation.visible = false;
      paint();
      show.focus({ preventScroll: true });
    },
    { signal }
  );
  narrow.addEventListener(
    "change",
    () => {
      navigation.visible = undefined;
      paint();
    },
    { signal }
  );
  signal.addEventListener("abort", () => covers?.abort());
  update(options.ref, options.items, options.expanded());
  return { update };
}
