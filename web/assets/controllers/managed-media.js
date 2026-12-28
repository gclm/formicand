import { fileBudget } from "./file-cache.js";

/** Session-bound object URLs. A viewer holds its URL until its signal aborts.
 * Only idle URLs compete for space with the rest of the preview cache. */
export function createManagedMedia({
  read,
  createObjectURL,
  revokeObjectURL,
  limit = 64,
  budget = fileBudget
}) {
  const cache = new Map();
  let generation = 0;

  function idle(entry) {
    if (!entry.href || cache.get(entry.path) !== entry || entry.owners.size) return;
    if (entry.generation !== budget.generation()) return entry.evict();
    budget.add(entry.evict, entry.size);
    if (cache.size > limit) {
      for (const candidate of cache.values()) {
        if (!candidate.owners.size) candidate.evict();
        if (cache.size <= limit) break;
      }
    }
  }

  function get(path, signal) {
    signal?.throwIfAborted();
    let entry = cache.get(path);
    if (!entry) {
      const at = generation;
      entry = { path, owners: new Set(), generation: budget.generation() };
      entry.evict = () => {
        budget.remove(entry.evict);
        cache.delete(path);
        if (entry.href) revokeObjectURL(entry.href);
        for (const owner of entry.owners) owner.removeEventListener("abort", release);
        entry.owners.clear();
      };
      function release(event) {
        entry.owners.delete(event.target);
        idle(entry);
      }
      entry.release = release;
      cache.set(path, entry);
      entry.promise = read(path)
        .then(({ blob }) => {
          if (at !== generation) throw new Error("已切换后端，文件读取已取消");
          if (cache.get(path) !== entry) throw new Error("文件预览已取消");
          entry.href = createObjectURL(blob);
          entry.size = blob.size ?? 0;
          idle(entry);
          return entry.href;
        })
        .catch((error) => {
          if (cache.get(path) === entry) entry.evict();
          throw error;
        });
    } else {
      cache.delete(path);
      cache.set(path, entry);
      budget.touch(entry.evict);
    }
    if (signal && !entry.owners.has(signal)) {
      budget.remove(entry.evict);
      entry.owners.add(signal);
      signal.addEventListener("abort", entry.release, { once: true });
    }
    return entry.promise;
  }

  function clear() {
    generation++;
    for (const entry of cache.values()) entry.evict();
  }
  return { get, clear, has: (path) => cache.has(path) };
}
