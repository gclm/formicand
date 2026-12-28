import { normalizeArtifactPreview } from "../artifacts.js";

// Individual text previews and rendered PDF pages can each be several MB.
// The tab list and saved reading positions outlive these short-lived caches.
const CACHE_LIMIT = 6;

export function createPreviewRequests({ api, render }) {
  const pages = new Map();
  let active;
  let viewing;
  let ahead;
  function stopPrefetch() {
    if (!ahead) return;
    clearTimeout(ahead.timer);
    ahead.controller.abort();
    ahead = undefined;
  }

  function pageUrl(file, page) {
    const base = file.urls.previewUrl;
    return base + (base.includes("?") ? "&" : "?") + "page=" + page;
  }

  function schedule(file, page) {
    const controller = new AbortController();
    const next = { page, controller, key: file.read ? file.key : pageUrl(file, page) };
    ahead = next;
    next.timer = setTimeout(() => {
      const { signal } = controller;
      const load = file.read
        ? file.read({ page }, signal)
        : api(pageUrl(file, page), { signal, cache: "no-store", reusable: file.reusable });
      // A failed speculation must not turn into a visible error on navigation.
      next.result = load.then(
        (value) => (value.image && !value.notice ? value : undefined),
        () => undefined
      );
    }, 400);
  }

  // Keep only the mounted document pinned. The shared budget is the sole
  // owner of reusable content after a tab change or drawer close.
  function leave() {
    cancel();
    stopPrefetch();
    if (viewing) viewing.cache.delete(viewing.key);
    viewing = undefined;
    pages.clear();
  }

  function cancel() {
    if (!active) return;
    const { cache, key, pending, controller } = active;
    active = undefined;
    if (cache.get(key) === pending) cache.delete(key);
    controller.abort();
  }

  function read(cache, key, source, signature, decode, reusable) {
    const kept = cache.get(key);
    if (active && active.pending !== kept) cancel();
    if (kept) {
      cache.delete(key);
      cache.set(key, kept);
      return kept;
    }
    const pending = { status: "loading", signature };
    cache.set(key, pending);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
    const controller = new AbortController();
    active = { cache, key, pending, controller };
    function finish(entry) {
      if (active?.pending !== pending) return;
      active = undefined;
      if (cache.get(key) !== pending) return;
      cache.set(key, entry);
      render();
    }
    const { signal } = controller;
    const request =
      typeof source === "function" ? source(signal) : api(source, { cache: "no-store", signal, reusable });
    void request.then(
      (result) => finish({ ...decode(result), signature: signature ?? result.version, status: "ready" }),
      (error) => finish({ status: "error", signature, error: error.message })
    );
    return pending;
  }

  return {
    preview(file) {
      if (!file) return leave();
      if (viewing?.cache !== file.cache || viewing.key !== file.key || viewing.signature !== file.signature) {
        leave();
        viewing = { cache: file.cache, key: file.key, signature: file.signature };
      }
      // When reading a page, keep the in-flight page request until page() sees the desired number.
      if (file.cached?.previewKind === "pdf") return file.cached;
      const source = file.read ? (signal) => file.read({}, signal) : file.urls.previewUrl;
      return read(file.cache, file.key, source, file.signature, normalizeArtifactPreview, file.reusable);
    },
    page(file, page) {
      const decode = ({ image, pages, notice }) => ({ image, pages, notice });
      const url = file.read ? undefined : pageUrl(file, page);
      const cache = file.read ? file.pages : pages;
      const key = url ?? page;
      if (file.reusable && !pages.has(url)) pages.clear();
      const load = (signal) =>
        file.read
          ? file.read({ page }, signal)
          : api(url, { signal, cache: "no-store", reusable: file.reusable });
      let source = load;
      if (ahead?.page === page && ahead.key === (url ?? file.key) && ahead.result && !cache.has(key)) {
        const job = ahead;
        ahead = undefined;
        source = async (signal) => {
          signal.addEventListener("abort", () => job.controller.abort(), { once: true });
          const value = await job.result;
          signal.throwIfAborted();
          return value ?? load(signal);
        };
      }
      if (ahead && ahead.page !== page + 1) stopPrefetch();
      const result = read(cache, key, source, undefined, decode);
      if (!ahead && file.prefetch && result.image && result.pages > page) schedule(file, page + 1);
      return result;
    },
    cancel: leave,
    clear: leave
  };
}
