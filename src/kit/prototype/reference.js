// The artifact index is available before the document is fetched. Keep every
// version immutable and render its card without loading the scene graph.
/** @param {{id: string, version: number, title: string, boards: unknown[]}} doc */
export function prototypePath(doc) {
  return `prototypes/${doc.id}/v${doc.version}-${doc.boards.length}/${doc.title}.prototype.json`;
}

/** @param {string} path */
export function prototypeReference(path) {
  if (typeof path !== "string" || !path.startsWith("prototypes/")) return;
  const match =
    /^prototypes\/([a-f0-9]{20})\/v([1-9]\d{0,6})-([1-9]\d{0,2})\/([^/\\:*?"<>|#%\x00-\x1f\x7f]{1,64})\.prototype\.json$/u.exec(
      path
    );
  if (!match) return;
  const [, id, version, count, title] = match;
  return { path, id, version: Number(version), count: Number(count), title };
}
