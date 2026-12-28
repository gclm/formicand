export const designFormat = "formicand.design/2";
export const designExtension = ".formicand";
export const maxPrototypeBytes = 40 * 1024 * 1024;

/** @param {{id: string}} doc */
export function prototypePath(doc) {
  return `prototypes/${doc.id}${designExtension}`;
}

/** @param {string} path */
export function prototypeReference(path) {
  if (typeof path !== "string" || !path.endsWith(designExtension)) return;
  const match = /^prototypes\/([a-f0-9]{20})$/.exec(path.slice(0, -designExtension.length));
  if (match) return { path, id: match[1] };
}

/** @param {string} title */
export function designTitleFileName(title) {
  const trimmed = title.trim();
  const stem = trimmed.toLowerCase().endsWith(designExtension)
    ? trimmed.slice(0, -designExtension.length).trimEnd()
    : trimmed;
  // In Unicode mode the surrogate range matches unpaired code units only.
  if (
    !stem ||
    /^[. ]+$/.test(stem) ||
    /[/\\:*?"<>|#%\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(stem) ||
    /^(?:con|prn|aux|nul|com\d|lpt\d) *(?:\.|$)/i.test(stem)
  )
    return;
  const name = stem + designExtension;
  if (new TextEncoder().encode(name).length <= 255) return name;
}

/**
 * Give indexed designs a readable filename even if an external writer used an unsafe title.
 * @param {{relativePath: string, displayName?: string, boardCount?: number}} artifact
 */
export function designFileName({ relativePath, displayName, boardCount }) {
  if (boardCount === undefined) return;
  const ref = prototypeReference(relativePath);
  if (ref) return designTitleFileName(displayName ?? "") ?? ref.id + designExtension;
}
