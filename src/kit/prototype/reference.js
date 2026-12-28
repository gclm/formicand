export const designFormat = "formicand.design/2";
export const maxPrototypeBytes = 40 * 1024 * 1024;

/** @param {{id: string}} doc */
export function prototypePath(doc) {
  return `prototypes/${doc.id}.prototype.json`;
}

/** @param {string} path */
export function prototypeReference(path) {
  if (typeof path !== "string") return;
  const match = /^prototypes\/([a-f0-9]{20})\.prototype\.json$/.exec(path);
  if (match) return { path, id: match[1] };
}
