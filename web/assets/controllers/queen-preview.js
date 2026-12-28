import { escapeHtml as esc } from "../ui/html.js";
import { workTime, workVersion } from "../ui/queen-work.js";
import { ui } from "../ui/language.js";
import { imageSource } from "./attachment-inspector.js";
import { attachmentType, fileSymbol } from "../ui/attachment-cards.js";

/** Supply the shared image viewer and file drawer with Queen's authenticated reads. */
export function createQueenPreview({
  panes,
  draft,
  client,
  previews,
  workById,
  continueWork,
  canRead,
  canDownload,
  canDownloadFile,
  showToast
}) {
  let closeImage, closeFile, draftPath;
  const sent = (trigger) => Boolean(trigger?.closest("[data-sent-uploads]"));
  const read = (path, params, signal, trigger) =>
    client.preview(
      "/brain/preview?" + new URLSearchParams({ path, ...params, ...(sent(trigger) ? { sent: 1 } : {}) }),
      signal
    );

  function fileOf(button) {
    const { queenPreview: path, workFile: workId, workVersion: version } = button.dataset;
    return { path, name: button.title, workId, version: Number(version), trigger: button };
  }

  function originalOf({ workId, path }) {
    const allowed = () => canRead() && (workId || canDownloadFile());
    if (!allowed()) return;
    return async (signal) => {
      if (!allowed()) throw new Error(ui("当前 Queen 不支持附件预览，请升级后重试"));
      const blob = workId
        ? await client.workMedia(workId, path, signal, true)
        : await client.media(path, signal, { download: true });
      if (!allowed()) throw new Error(ui("当前 Queen 不支持附件预览，请升级后重试"));
      return blob;
    };
  }

  function download(name, original) {
    if (!original) return;
    return async (signal) => {
      try {
        const blob = await original(signal);
        if (!signal.aborted) saveFile(blob, name);
      } catch (error) {
        if (!signal.aborted) showToast(ui(error.message));
      }
    };
  }

  function picture(item) {
    const { name, path, trigger } = item;
    const selector = `img[data-queen-thumb="${CSS.escape(path)}"][src]`;
    const thumb = trigger?.querySelector(selector) ?? panes[0].querySelector(selector);
    return {
      name,
      thumbnail: thumb?.src,
      save: download(name, originalOf(item)),
      async load(signal) {
        if (/\.(heic|heif|avif)$/i.test(name)) return imageSource(await read(path, {}, signal, trigger));
        const blob = await client.media(path, signal, { sent: sent(trigger) });
        // Early readers returned the JSON representation even for a raw request.
        if (blob.type.startsWith("application/json")) return imageSource(JSON.parse(await blob.text()));
        if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(blob.type)) throw new Error(ui("图片预览失败"));
        return blob;
      }
    };
  }

  function workContext(item) {
    const { version, workId } = item;
    const work = workId && workById?.(workId);
    if (!work) return;
    const latest = work.versionCount ?? work.versions.length;
    const shown = work.compact ? work.versions.find((v) => v.number === version) : work.versions[version - 1];
    if (!shown && !(work.compact && version > 0 && version <= latest)) return;
    const bar = document.createElement("div");
    bar.className = "qw-file-bar";
    bar.innerHTML = `<span><strong>${esc(work.title)}</strong> · ${esc(workVersion(version))}${shown ? " · " + esc(workTime(shown.at)) : ""}</span>
      ${version < latest ? `<button type="button" class="app-button" data-work-latest>${esc(ui("查看最新版"))}</button>` : `<small>${esc(ui("最新"))}</small>`}
      <button type="button" class="app-button" data-work-continue>${esc(ui("继续这件事"))}</button>`;
    bar.addEventListener("click", (event) => {
      const current = workById(workId);
      if (!current) return;
      if (event.target.closest("[data-work-latest]")) {
        const number = current.versionCount ?? current.versions.length;
        const last = current.compact
          ? current.versions.find((v) => v.number === number)
          : current.versions.at(-1);
        // A different delivery can rename or replace the file. Let the owner choose in that case.
        const matches = last?.files.filter((file) => file.name === item.name) ?? [];
        if (matches.length === 1) return openFile({ ...item, path: matches[0].id, version: number });
        continueWork(workId, false);
      } else if (event.target.closest("[data-work-continue]")) continueWork(workId, true);
    });
    return bar;
  }

  function openFile(item) {
    const { name, workId, path, trigger } = item;
    const kind = attachmentType({ name }).kind;
    const original = originalOf(item);
    const readFile = (params, signal) =>
      workId
        ? client.preview(
            `/works/${encodeURIComponent(workId)}/files/${encodeURIComponent(path)}?` +
              new URLSearchParams(params),
            signal
          )
        : read(path, params, signal, trigger);
    draftPath = trigger.closest(".att-drafts") ? path : undefined;
    closeFile = previews.file({
      name,
      trigger,
      origin: "Queen",
      context: workContext(item),
      save: download(name, original),
      original,
      prefetch: Boolean(workId),
      async media(signal) {
        if (kind === "audio" || kind === "video") return client.playback(path, signal, workId, sent(trigger));
        if (kind === "image" && /\.(heic|heif|avif)$/i.test(name))
          return imageSource(await readFile({}, signal));
        return workId
          ? client.workMedia(workId, path, signal)
          : client.media(path, signal, { sent: sent(trigger) });
      },
      async read(params, signal) {
        if (kind === "pdf")
          return params.page ? readFile({ ...params, render: 1 }, signal) : { previewKind: "pdf" };
        if (Object.keys(params).length) return readFile(params, signal);
        if (["audio", "video", "image"].includes(kind)) return { previewKind: kind };
        const result = await readFile(kind === "slide" ? { page: 1 } : {}, signal);
        const inspector = result.nextOffset != null || result.pages > 1 || result.cellType ? kind : undefined;
        return {
          ...result,
          previewKind: result.file?.kind === "office" ? "office" : "text",
          content: result.text,
          inspector
        };
      }
    });
  }

  async function downloadArchive(button, signal) {
    const blob = await client.media(button.dataset.queenDownload, signal, { archive: true });
    if (signal.aborted || !canDownload()) return;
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
    const item = fileOf(button);
    if (item.workId || attachmentType(item).kind !== "image") return openFile(item);
    const message = button.closest(".att-message");
    // Only the first cards of an overflowing draft exist in the DOM.
    const files = message
      ? [...message.querySelectorAll("[data-queen-preview]")].map(fileOf)
      : button.closest(".att-drafts")
        ? draft()
        : [item];
    const images = files.filter((file) => attachmentType(file).kind === "image");
    const index = images.findIndex((file) => file.path === item.path);
    if (index < 0) return openFile(item);
    const group = images.map(picture);
    closeImage = previews.image(group[index], group);
  };
  for (const pane of panes) pane.addEventListener("click", onClick);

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
        const result = await read(path, { thumbnail: 1 }, signal, image);
        if (signal.aborted || image.dataset.queenThumb !== path) continue;
        const ready = new Image();
        ready.src = imageSource(result);
        await ready.decode();
        if (!signal.aborted && image.dataset.queenThumb === path) image.src = ready.src;
      } catch (error) {
        if (!signal.aborted && image.dataset.queenThumb === path) {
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
    syncDraft() {
      if (draftPath && !draft().some((file) => file.path === draftPath)) {
        closeFile?.();
        draftPath = undefined;
      }
    },
    close() {
      closeImage?.();
      closeFile?.();
      draftPath = closeImage = closeFile = undefined;
    },
    hydrate,
    reset() {
      generation.abort();
      generation = new AbortController();
      pending.clear();
      observer.disconnect();
    }
  };
}
