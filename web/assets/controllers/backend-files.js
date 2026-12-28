import { createFileCache } from "./file-cache.js";
import { hydrateToolImage } from "./tool-images.js";
import { fileSymbol } from "../ui/attachment-cards.js";
import { createManagedMedia } from "./managed-media.js";

export function createBackendFiles(management, showToast) {
  /**
   * Backend files shown as images or iframes.
   *
   * A page may be managing another local backend, where a bare `<img src="/api/…">`
   * would reach the wrong origin without the session. Fetch the bytes through the
   * shared client and hand the DOM one object URL per path.
   */
  const managedMedia = createManagedMedia({
    read: (path) => management.blob(path),
    createObjectURL: (blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url) => URL.revokeObjectURL(url)
  });
  const previews = createFileCache();
  function mediaObjectUrl(path, signal, playable = false) {
    if (playable)
      return management.blob(path, { signal, playback: true }).then(({ href, blob }) => {
        signal.throwIfAborted();
        if (href) return href;
        const url = URL.createObjectURL(blob);
        signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
        return url;
      });
    return managedMedia.get(path, signal);
  }
  function clear() {
    visibleArtifacts?.disconnect();
    managedMedia.clear();
    previews.clear();
  }

  function taskToolImagePath(image) {
    const { toolTask, toolImage } = image.dataset;
    if (toolTask) return `/api/tasks/${encodeURIComponent(toolTask)}/tool-call/image?${toolImage}`;
  }

  // An artifact may be a large original in a long conversation.
  let visibleArtifacts;
  function observeArtifact(image) {
    visibleArtifacts ??= new IntersectionObserver((entries, observer) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        observer.unobserve(target);
        if (target.isConnected) loadImage(target);
      }
    });
    visibleArtifacts.observe(image);
  }

  function loadImage(image) {
    const { uploadSrc, artifactSrc } = image.dataset;
    const id = artifactSrc || uploadSrc;
    if (!id || image.dataset.uploadLoaded === id) return;
    image.dataset.uploadLoaded = id;
    const params = new URLSearchParams();
    if (image.closest("[data-sent-uploads]")) params.set("sent", "1");
    if (image.hasAttribute("data-convert")) params.set("display", "1");
    const path =
      artifactSrc || `/api/uploads/${encodeURIComponent(uploadSrc)}${params.size ? "?" + params : ""}`;
    const owner = new AbortController();
    void mediaObjectUrl(path, owner.signal)
      .then(async (href) => {
        if (image.dataset.uploadLoaded !== id) return;
        if (image.decode) {
          const ready = new Image();
          ready.src = href;
          await ready.decode();
        }
        if (image.dataset.uploadLoaded === id) image.src = href;
      })
      .catch((error) => {
        if (image.dataset.uploadLoaded !== id || !image.isConnected) return;
        const button = image.closest("[data-upload-preview],[data-message-artifact]");
        if (button) {
          image.outerHTML = fileSymbol({ name: button.title });
          button.setAttribute("aria-description", error.message);
        }
      })
      .finally(() => owner.abort());
  }

  function hydrateImages(root, toolImagePath = taskToolImagePath) {
    const roots = Array.isArray(root) ? root : [root];
    for (const scope of roots) {
      if (!scope || scope.nodeType !== 1) continue;
      const selector = "img[data-upload-src],img[data-tool-image],img[data-artifact-src]";
      const images = scope.matches?.(selector) ? [scope] : scope.querySelectorAll(selector);
      for (const image of images) {
        if (image.dataset.toolImage) {
          const path = toolImagePath(image);
          hydrateToolImage(image, path ? () => mediaObjectUrl(path) : null);
          continue;
        }
        if (image.dataset.artifactSrc) {
          if (!image.dataset.uploadLoaded) observeArtifact(image);
        } else loadImage(image);
      }
    }
  }

  /**
   * A download that needs the management client addresses one backend file.
   *
   * Only root-relative `/api/` paths are backend files. A `blob:`/`data:` URL or
   * any other link was produced locally (the Markdown export builds a blob) or
   * belongs to someone else; rerouting it would ask the backend for a path it
   * never served. The client marks its own synthetic anchor so this listener
   * never intercepts the click it just created.
   */
  function isBackendDownload(href) {
    return typeof href === "string" && href.startsWith("/api/");
  }

  document.addEventListener(
    "click",
    (event) => {
      const link = event.target.closest?.("a[download]");
      if (!link || link.dataset.managedDownload) return;
      const href = link.getAttribute("href");
      if (!isBackendDownload(href)) return;
      // The bytes belong to the bound backend; a plain navigation would carry
      // neither the session nor the right origin.
      event.preventDefault();
      void management.download(href, link.getAttribute("download") || undefined).catch((error) => {
        showToast(error.message);
      });
    },
    true
  );

  /*
   * A backend link the browser opens itself (a ⌘, Ctrl or Shift click, or the
   * middle button, opens a new window) would ask the backend without the
   * session and show its refusal. The page's own handler still gets a left
   * click: a file link opens as on a plain click.
   */
  const keepInPage = (event) => {
    const newWindow = event.type === "auxclick" || event.metaKey || event.ctrlKey || event.shiftKey;
    if (!newWindow || event.button > 1) return;
    const link = event.target.closest?.("a[href]:not([download])");
    if (link && isBackendDownload(link.getAttribute("href"))) event.preventDefault();
  };
  document.addEventListener("click", keepInPage, true);
  document.addEventListener("auxclick", keepInPage, true);

  return { previews, mediaUrl: mediaObjectUrl, hasMedia: managedMedia.has, clear, hydrateImages };
}
