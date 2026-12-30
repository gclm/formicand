export const largeDocument = 1024 * 1024;

function startReader() {
  return new Worker("/assets/markdown/generated/shell/design-reader-worker.js", { type: "module" });
}

// Speculation only loads local code. A reader handles at most one actual
// document, and a hover without an open leaves no worker behind indefinitely.
export function createDesignReader(start = startReader) {
  let spare, timer;
  function clear() {
    clearTimeout(timer);
    spare?.terminate();
    spare = undefined;
  }
  function prepare(size) {
    if (spare || !Number.isFinite(size) || size < largeDocument) return;
    try {
      spare = start();
      spare.onerror = clear;
      timer = setTimeout(clear, 10000);
    } catch (error) {
      console.warn("Could not prepare the design reader", error);
    }
  }
  async function read(json, path, signal) {
    signal.throwIfAborted();
    const { promise, resolve, reject } = Promise.withResolvers();
    const abort = () => reject(signal.reason);
    const worker = spare ?? start();
    spare = undefined;
    clearTimeout(timer);
    try {
      signal.addEventListener("abort", abort);
      worker.onmessage = ({ data }) => resolve(data);
      worker.onmessageerror = worker.onerror = reject;
      worker.postMessage({ json, path });
      return await promise;
    } finally {
      signal.removeEventListener("abort", abort);
      worker.terminate();
    }
  }
  return { prepare, read, clear };
}
