import { escapeHtml as esc } from "../ui/html.js";
import { workTime, workVersion } from "../ui/queen-work.js";
import { ui } from "../ui/language.js";
import { icon } from "../ui/icons.js";
import { createModal } from "../ui/modal.js";
import { imageSource, mountInspector } from "./attachment-inspector.js";
import { attachmentType, fileSymbol } from "../ui/attachment-cards.js";

/** Previews and downloads of files Queen keeps, for the cards in `panes`. */
export function createQueenPreview({
  panes,
  client,
  workById,
  continueWork,
  canRead,
  canDownload,
  canDownloadFile,
  showToast
}) {
  const panel = document.createElement("div");
  panel.className = "modal-backdrop att-modal";
  panel.hidden = true;
  panel.innerHTML = ui`<section role="dialog" aria-modal="true" aria-labelledby="queen-preview-title">
    <header><strong id="queen-preview-title"></strong><div class="att-nav" hidden>
    <button class="app-button is-icon" type="button" data-step="-1" aria-label="上一张">${icon("chevron-left")}</button>
    <span></span><button class="app-button is-icon" type="button" data-step="1" aria-label="下一张">${icon("chevron-right")}</button></div>
    <button class="app-button" type="button" data-file-download hidden>${icon("download")}下载</button>
    <button class="app-button is-icon" type="button" data-close aria-label="关闭附件预览">${icon("close")}</button>
    </header><div class="qw-file-bar" hidden></div><div class="att-queen-content"></div></section>`;
  document.body.append(panel);
  const title = panel.querySelector("strong");
  const area = panel.querySelector(".att-queen-content");
  const versions = panel.querySelector(".qw-file-bar");
  const nav = panel.querySelector(".att-nav");
  const downloadFile = panel.querySelector("[data-file-download]");
  let current, unmount, source;
  let group = [];
  let index = 0;
  function release() {
    current?.abort();
    unmount?.();
    unmount = undefined;
    area.replaceChildren();
    if (source) URL.revokeObjectURL(source);
    source = undefined;
  }
  const modal = createModal(panel, panel.querySelector("[data-close]"), {
    onClose() {
      release();
      group = [];
    }
  });
  const read = (path, params, signal) =>
    client.request("/brain/preview?" + new URLSearchParams({ path, ...params }), { signal });
  async function open(delta) {
    release();
    index = (index + delta + group.length) % group.length;
    const { path, name, workId, version } = group[index];
    const work = workId && workById?.(workId);
    const latest = work?.versionCount ?? work?.versions.length;
    const shown = work?.compact
      ? work.versions.find((v) => v.number === version)
      : work?.versions[version - 1];
    const known = shown || (work?.compact && version > 0 && version <= latest);
    versions.hidden = !known;
    versions.innerHTML = known
      ? `<span><strong>${esc(work.title)}</strong> · ${esc(workVersion(version))}${shown ? " · " + esc(workTime(shown.at)) : ""}</span>
      ${version < latest ? `<button type="button" class="app-button" data-work-latest>${esc(ui("查看最新版"))}</button>` : `<small>${esc(ui("最新"))}</small>`}
      <button type="button" class="app-button" data-work-download>${icon("download")}${esc(ui("下载"))}</button>
      <button type="button" class="app-button" data-work-continue>${esc(ui("继续这件事"))}</button>`
      : "";
    const readFile = (params, signal) =>
      workId
        ? client.request(
            "/works/" +
              encodeURIComponent(workId) +
              "/files/" +
              encodeURIComponent(path) +
              "?" +
              new URLSearchParams(params),
            { signal }
          )
        : read(path, params, signal);
    const controller = new AbortController();
    current = controller;
    const { signal } = controller;
    title.textContent = name;
    downloadFile.hidden = true;
    nav.hidden = group.length < 2;
    nav.querySelector("span").textContent = index + 1 + " / " + group.length;
    area.textContent = ui("正在读取文件…");
    modal.open();
    const query = /\.pdf$/i.test(name) ? { page: 1, render: 1 } : /\.pptx?$/i.test(name) ? { page: 1 } : {};
    const kind = attachmentType({ name }).kind;
    try {
      let initial;
      if (kind === "video" || kind === "audio") {
        const blob = workId ? await client.workMedia(workId, path, signal) : await client.media(path, signal);
        if (signal.aborted) return;
        source = URL.createObjectURL(blob);
        initial = {};
      } else initial = await readFile(query, signal);
      if (signal.aborted) return;
      downloadFile.hidden = Boolean(workId) || !canDownloadFile() || initial.file?.kind === "directory";
      const node = document.createElement("div");
      area.replaceChildren(node);
      unmount = mountInspector(node, {
        initial,
        kind,
        source,
        query,
        read: readFile
      });
    } catch (error) {
      if (!signal.aborted) area.textContent = ui(error.message);
    }
  }
  async function downloadArchive(button, signal) {
    const blob = await client.media(button.dataset.queenDownload, signal);
    if (signal.aborted) return;
    // Older Queen versions send the listing as JSON even for a raw request.
    if (!["application/zip", "application/gzip"].includes(blob.type))
      throw new Error(ui("当前 Queen 不支持下载压缩包，请升级后重试"));
    saveFile(blob, button.title);
  }
  function saveFile(blob, name) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  }
  downloadFile.addEventListener("click", async () => {
    const { path, name } = group[index];
    const { signal } = current;
    try {
      const blob = await client.media(path, signal, { download: true });
      if (!signal.aborted) saveFile(blob, name);
    } catch (error) {
      if (!signal.aborted) showToast(ui(error.message));
    }
  });
  versions.addEventListener("click", (event) => {
    const item = group[index];
    const work = item && workById?.(item.workId);
    if (!work) return;
    if (event.target.closest("[data-work-latest]")) {
      const number = work.versionCount ?? work.versions.length;
      const latest = work.compact ? work.versions.find((v) => v.number === number) : work.versions.at(-1);
      // A new delivery can have a different set of files. Only switch the
      // reader in place when the same name still identifies one file.
      const matches = latest?.files.filter((file) => file.name === item.name) ?? [];
      if (matches.length === 1) {
        const [file] = matches;
        group[index] = { ...item, path: file.id, name: file.name, version: number };
        void open(0);
      } else {
        modal.close({ restoreFocus: false });
        continueWork(work.id, false);
      }
    } else if (event.target.closest("[data-work-continue]")) {
      modal.close({ restoreFocus: false });
      continueWork(work.id, true);
    } else if (event.target.closest("[data-work-download]")) {
      const { signal } = current;
      client
        .workMedia(work.id, item.path, signal)
        .then((blob) => {
          if (!signal.aborted) saveFile(blob, item.name);
        })
        .catch((error) => {
          if (!signal.aborted) showToast(error.message);
        });
    }
  });
  const onClick = (event) => {
    const download = event.target.closest("[data-queen-download]");
    if (download) {
      if (!canDownload()) return;
      const { signal } = generation;
      void downloadArchive(download, signal).catch((error) => {
        if (!signal.aborted) showToast(ui(error.message));
      });
      return;
    }
    const button = event.target.closest("[data-queen-preview]");
    if (!button) return;
    if (!canRead()) {
      showToast(ui("当前 Queen 不支持附件预览，请升级后重试"));
      return;
    }
    const pictures = button.closest(".att-pictures");
    const buttons = pictures ? [...pictures.querySelectorAll("[data-queen-preview]")] : [button];
    group = buttons.map((item) => ({
      name: item.title,
      path: item.dataset.queenPreview,
      workId: item.dataset.workFile,
      version: Number(item.dataset.workVersion)
    }));
    index = buttons.indexOf(button);
    void open(0);
  };
  for (const pane of panes) pane.addEventListener("click", onClick);
  nav.addEventListener("click", (event) => {
    const delta = event.target.closest("[data-step]")?.dataset.step;
    if (delta) void open(Number(delta));
  });
  panel.addEventListener("keydown", (event) => {
    if (nav.hidden || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    void open(event.key === "ArrowLeft" ? -1 : 1);
  });

  // Reading old images over a device link is lazy and bounded. A thumbnail never includes a local path.
  let generation = new AbortController();
  let active = 0;
  const pending = new Set();
  async function drain() {
    while (active < 2 && pending.size) {
      const [image] = pending;
      pending.delete(image);
      if (!image.isConnected) continue;
      const path = image.dataset.queenThumb;
      const { signal } = generation;
      active++;
      try {
        const result = await read(path, { thumbnail: 1 }, signal);
        if (!signal.aborted && image.dataset.queenThumb === path) image.src = imageSource(result);
      } catch (error) {
        if (!signal.aborted) {
          console.warn("Queen 附件缩略图读取失败", error);
          image.outerHTML = fileSymbol({ name: "image.png" });
        }
      } finally {
        active--;
      }
    }
  }
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      pending.add(entry.target);
    }
    void drain();
  });
  const seen = new WeakSet();
  function hydrate(root) {
    for (const button of root.querySelectorAll("button[data-queen-download]")) {
      button.disabled = !canDownload();
      button.setAttribute("aria-label", button.disabled ? button.title : ui`下载 ${button.title}`);
    }
    if (!canRead()) return;
    for (const image of root.querySelectorAll("img[data-queen-thumb]")) {
      if (seen.has(image)) continue;
      seen.add(image);
      observer.observe(image);
    }
  }
  return {
    close: () => modal.close({ restoreFocus: false }),
    hydrate,
    reset() {
      generation.abort();
      generation = new AbortController();
      pending.clear();
      observer.disconnect();
    }
  };
}
