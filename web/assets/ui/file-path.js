import { escapeHtml as esc } from "./html.js";
import { remoteComputer } from "./remote-computer.js";

/** Match local drive paths independently of the system hosting the renderer. */
export const isDrivePath = (path) => /^[a-z]:[\\/]/i.test(path);

export function normalizeDrivePath(path) {
  return isDrivePath(path) ? path[0].toUpperCase() + path.slice(1).replaceAll("\\", "/") : path;
}

/** Whether this window runs on Windows. */
export function isWindowsHost(doc = globalThis.document) {
  const view = doc?.defaultView;
  const platform =
    doc?.documentElement?.dataset?.desktopPlatform ||
    view?.formicandDesktop?.capabilities?.platform ||
    view?.navigator?.userAgentData?.platform ||
    // eslint-disable-next-line no-restricted-syntax -- browsers on Windows without UA Client Hints report the system only through navigator.platform.
    view?.navigator?.platform ||
    "";
  return /^win/i.test(platform);
}

/** Whether the computer the page works in runs Windows, whose files have drive paths. */
export function isWindowsBackend(doc) {
  const remote = remoteComputer();
  return remote ? remote.system === "windows" : isWindowsHost(doc);
}

// The directory yields first. On very narrow rows the end of a long file
// name (including its extension) remains alongside its first characters.
export function pathParts(path) {
  const start = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
  const dir = path.slice(0, start);
  const name = Array.from(path.slice(start));
  const end = name.length > 9 ? name.splice(-Math.min(12, Math.floor(name.length / 2))).join("") : "";
  const prefix = dir ? `<span class="path-directory"><bdi dir="ltr">${esc(dir)}</bdi></span>` : "";
  return `<span class="path-parts">${prefix}<span class="path-leaf"><span>${esc(name.join(""))}</span>${end ? `<span class="path-suffix"><bdi dir="ltr">${esc(end)}</bdi></span>` : ""}</span></span>`;
}
