// One budget per renderer. Each owner has a private key space and can drop
// just its own entries when a connection or pairing changes.
export function createFileBudget(maxBytes = 64 * 1024 * 1024, limit = 256) {
  const sizes = new Map();
  let total = 0,
    generation = 0;
  function remove(evict) {
    total -= sizes.get(evict) ?? 0;
    sizes.delete(evict);
  }
  function touch(evict) {
    const bytes = sizes.get(evict);
    if (bytes === undefined) return;
    sizes.delete(evict);
    sizes.set(evict, bytes);
  }
  function add(evict, bytes) {
    if (bytes > maxBytes) return evict();
    remove(evict);
    sizes.set(evict, bytes);
    total += bytes;
    while (total > maxBytes || sizes.size > limit) {
      const oldest = sizes.keys().next().value;
      remove(oldest);
      oldest();
    }
  }
  function clear() {
    generation++;
    for (const evict of sizes.keys()) {
      remove(evict);
      evict();
    }
  }
  return { add, touch, remove, clear, generation: () => generation };
}

export const fileBudget = createFileBudget();

// Preview responses are JSON or a Blob. Count UTF-16 payloads without
// serializing a second copy of a large text document or a rendered PDF.
function payloadSize(value) {
  if (value instanceof Blob) return value.size;
  if (typeof value === "string") return value.length * 2;
  if (!value || typeof value !== "object") return 8;
  let size = 0;
  for (const key of Object.keys(value)) size += key.length * 2 + payloadSize(value[key]);
  return size;
}

// Cache values, never the viewer's object URL or mutable tab state. A
// conditional read may return the previous record after the source confirms
// its version. Unversioned legacy responses only share the in-flight read.
export function createFileCache(budget = fileBudget) {
  const ready = new Map();
  const pending = new Map();

  function remove(key) {
    const kept = ready.get(key);
    if (kept) budget.remove(kept.evict);
    ready.delete(key);
  }

  function start(key, load, previous) {
    const controller = new AbortController();
    const job = { controller, readers: 0 };
    const generation = budget.generation();
    pending.set(key, job);
    job.promise = (async () => {
      try {
        const record = await load(controller.signal, previous);
        controller.signal.throwIfAborted();
        remove(key);
        if (record.retain !== false && generation === budget.generation()) {
          const evict = () => ready.delete(key);
          const size = record.bytes ?? payloadSize(record.value);
          ready.set(key, { record, evict });
          budget.add(evict, size);
        }
        return record.value;
      } catch (error) {
        if (pending.get(key) === job) remove(key);
        throw error;
      } finally {
        if (pending.get(key) === job) pending.delete(key);
      }
    })();
    return job;
  }

  function cancel(key, job) {
    if (pending.get(key) !== job) return;
    pending.delete(key);
    job.controller.abort();
  }

  /** @param {{ signal?: AbortSignal, validate?: boolean }} [options] */
  async function read(key, load, options = {}) {
    const { signal, validate } = options;
    signal?.throwIfAborted();
    const kept = ready.get(key);
    if (kept && !validate) {
      budget.touch(kept.evict);
      return kept.record.value;
    }
    const job = pending.get(key) ?? start(key, load, kept?.record);
    job.readers++;
    if (!signal) return job.promise;
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (--job.readers === 0) cancel(key, job);
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      job.promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  }

  function clear() {
    for (const [key, job] of pending) cancel(key, job);
    for (const key of ready.keys()) remove(key);
  }
  return { read, clear };
}
