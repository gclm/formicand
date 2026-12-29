import { escapeHtml as esc } from "../ui/html.js";
import { icon } from "../ui/icons.js";
import { language, ui } from "../ui/language.js";

const filters = () => ({ open: ui("未解决"), resolved: ui("已解决"), all: ui("全部") });
const author = (message) => (message.author === "user" ? ui("你") : "Maestro · AI");
const target = (thread) => (thread.deleted ? ui("原目标已删除") + " · " : "") + thread.target;
const time = (value) => new Date(value).toLocaleString(language, { dateStyle: "short", timeStyle: "short" });

export function createThreadList({ ref, signal, commentRequest, changed, showToast }) {
  let status = "open",
    threads = [],
    next,
    loading,
    failed;
  const request = (params) => commentRequest({ doc: ref.id, ...params }, signal);

  async function refresh(filter = status, offset) {
    const token = {};
    loading = token;
    failed = false;
    if (filter !== status) threads = [];
    status = filter;
    changed();
    try {
      const page = await request({ action: "list", status, offset });
      if (loading !== token || signal.aborted) return;
      threads = offset ? threads.concat(page.threads) : page.threads;
      next = page.nextOffset;
    } catch (error) {
      if (loading !== token || signal.aborted) return;
      failed = true;
      showToast(ui("未能读取评论"), { detail: error.message });
    } finally {
      if (loading === token && !signal.aborted) {
        loading = undefined;
        changed();
      }
    }
  }

  function listMarkup() {
    const tabs = Object.entries(filters())
      .map(
        ([key, label]) =>
          `<button type="button" data-note="filter" data-thread="${key}" aria-pressed="${status === key}">${label}</button>`
      )
      .join("");
    const rows = threads
      .map((t) => {
        const last = t.messages.at(-1);
        return `<button type="button" data-note="thread" data-thread="${esc(t.threadId)}">
        <strong>${t.status === "resolved" ? icon("check") : ""}${esc(target(t))}</strong>
        <span>${esc(last.body.slice(0, 140))}</span><small>${author(last)} · ${esc(time(last.createdAt))}</small>
        </button>`;
      })
      .join("");
    const tail = loading
      ? `<p role="status">${ui("正在读取评论…")}</p>`
      : failed
        ? `<button type="button" data-note="filter" data-thread="${status}">${ui("重试")}</button>`
        : next
          ? `<button type="button" data-note="more">${ui("加载更多评论")}</button>`
          : !threads.length
            ? `<p>${ui("暂无评论")}</p>`
            : "";
    return `<header>${tabs}</header><div>${rows}${tail}</div>`;
  }

  return {
    refresh,
    request,
    listMarkup,
    more: () => refresh(status, next),
    get threads() {
      return threads;
    }
  };
}

export function threadMarkup(thread, images) {
  const resolved = thread.status === "resolved";
  const messages = thread.messages
    .map((m) => {
      const image = images[m.image - 1];
      return `<li><small>${author(m)} · ${esc(time(m.createdAt))}</small><p>${esc(m.body)}</p>
      ${image ? `<img src="data:${esc(image.mimeType)};base64,${esc(image.data)}" alt="${ui("评论图片")}">` : m.hasImage ? ui("评论图片") : ""}</li>`;
    })
    .join("");
  return `<header><strong>${esc(target(thread))}</strong>
    <button type="button" data-note="${resolved ? "reopen" : "resolve"}">${resolved ? icon("rotate-ccw") + ui("重新打开") : icon("check") + ui("解决")}</button>
    <button type="button" data-note="cancel" aria-label="${ui("关闭")}">${icon("close")}</button></header>
    <ol class="prototype-thread">${messages}</ol>
    <textarea rows="2" maxlength="4995" aria-label="${ui("回复评论")}" placeholder="${ui("写下回复…")}"></textarea>
    <footer>${imageControl()}<button type="button" data-note="reply" class="prototype-primary" disabled>${ui("回复")}</button></footer>`;
}

export function imageControl() {
  return `<input type="file" accept="image/png,image/jpeg,image/webp" hidden>
    <button type="button" data-note="image" title="${ui("添加评论图片")}" aria-label="${ui("添加评论图片")}">${icon("image-plus")}</button>`;
}

export function bindImage(editor, validate, showToast) {
  const file = editor.querySelector('input[type="file"]');
  const button = editor.querySelector('[data-note="image"]');
  const update = () => {
    const selected = file.files[0];
    if (selected && (!/^image\/(png|jpeg|webp)$/.test(selected.type) || selected.size > 2 * 1024 * 1024)) {
      showToast(ui("请选择 2 MiB 以内的 PNG、JPEG 或 WebP 图片"));
      file.value = "";
    }
    const attached = file.files[0];
    const label = attached ? ui("移除附件") + " · " + attached.name : ui("添加评论图片");
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = attached ? icon("close") + esc(attached.name) : icon("image-plus");
    validate();
  };
  file.onchange = update;
  button.onclick = () => {
    if (!file.files[0]) return file.click();
    file.value = "";
    update();
  };
}

export function readCommentImage(editor) {
  const file = editor.querySelector('input[type="file"]')?.files[0];
  if (!file) return;
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
