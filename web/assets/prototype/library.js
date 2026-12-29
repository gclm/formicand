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
    <small>${boardCount(item.count)}</small>${item.id === selected ? icon("check") : ""}</button>`;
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
        if (width && height) sizeThumbnail(replica, board, width - 8, height - 8);
      });
      resize.observe(slot);
      signal.addEventListener("abort", () => resize.disconnect());
      slot.replaceChildren(replica);
      await drawing.ready();
    } finally {
      controller.abort();
    }
  } catch (error) {
    // Keep the studio mark and the link usable if this attachment is unreadable.
    if (!signal.aborted) slot.title = error.message;
  }
}

export function mountLibrary(menu, items, current, readDesign) {
  menu.innerHTML = `<header>${ui("会话设计稿")}</header><div class="design-list">${items.map((item) => row(item, current)).join("")}</div>`;
  const list = menu.lastElementChild;
  const visibleCovers = new Map();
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
  list.querySelectorAll(".design-cover").forEach((slot) => observer.observe(slot));
  return {
    disconnect() {
      observer.disconnect();
      for (const controller of visibleCovers.values()) controller.abort();
    }
  };
}
