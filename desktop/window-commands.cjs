/** Keep native editing, accessibility and window commands without Chromium's reload actions. */
function applicationMenu({ development, platform = process.platform }) {
  return [
    ...(platform === "darwin" ? [{ role: "appMenu" }] : []),
    { role: "fileMenu" },
    { role: "editMenu" },
    {
      role: "viewMenu",
      submenu: [
        ...(development ? [{ role: "toggleDevTools" }, { type: "separator" }] : []),
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" }
      ]
    },
    { role: "windowMenu" }
  ];
}

/** Only the main window has a conversation history. Setup windows consume these commands too. */
function installWindowCommands(window, { development, navigate }) {
  // Linux emits app-command before delivering the same press to Chromium. Consume the
  // matching press in this dispatch only, so two rapid presses still advance twice.
  let nativeStep;
  window.on("app-command", (event, command) => {
    if (command === "browser-refresh") return event.preventDefault();
    if (command !== "browser-backward" && command !== "browser-forward") return;
    event.preventDefault();
    nativeStep = command === "browser-backward" ? -1 : 1;
    setImmediate(() => {
      nativeStep = undefined;
    });
    navigate?.(nativeStep);
  });
  installPageCommands(window.webContents, {
    development,
    navigate(step) {
      if (nativeStep !== step) navigate?.(step);
      nativeStep = undefined;
    }
  });
}

function installPageCommands(contents, { development = false, navigate } = {}) {
  contents.on("before-mouse-event", (event, mouse) => {
    if (mouse.button !== "back" && mouse.button !== "forward") return;
    event.preventDefault();
    if (mouse.type === "mouseDown") navigate?.(mouse.button === "back" ? -1 : 1);
  });
  contents.on("before-input-event", (event, input) => {
    if (input.isComposing) return;
    const key = input.key.toLowerCase();
    if (key === "browserback" || key === "browserforward") {
      event.preventDefault();
      if (input.type === "keyDown" && !input.isAutoRepeat) navigate?.(key === "browserback" ? -1 : 1);
      return;
    }
    const primary = process.platform === "darwin" ? input.meta : input.control;
    if (
      key === "f5" ||
      key === "browserrefresh" ||
      (primary && !input.alt && (key === "r" || input.code === "KeyR")) ||
      (!development && key === "f12")
    )
      event.preventDefault();
  });
}

module.exports = { applicationMenu, installWindowCommands, installPageCommands };
