/** Each host owns a single page. Back must never revisit a previous port or setup step. */
async function loadWindowPage(contents, url) {
  await contents.loadURL(url);
  if (!contents.isDestroyed()) contents.navigationHistory.clear();
}

/** Load the selected backend's bundled UI into the main window. */
async function connectRenderer(backend, getWindow) {
  const window = getWindow();
  if (window && !window.isDestroyed()) await loadWindowPage(window.webContents, backend.url);
}

module.exports = { connectRenderer, loadWindowPage };
