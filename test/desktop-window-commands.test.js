import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import commands from "../desktop/window-commands.cjs";

function fixture(development = false) {
  const window = new EventEmitter();
  const contents = (window.webContents = new EventEmitter());
  const steps = [];
  commands.installWindowCommands(window, { development, navigate: (step) => steps.push(step) });
  function dispatch(target, name, value) {
    const event = {
      preventDefault() {
        this.prevented = true;
      }
    };
    target.emit(name, event, value);
    return Boolean(event.prevented);
  }
  return {
    steps,
    mouse: (type, button) => dispatch(contents, "before-mouse-event", { type, button }),
    command: (name) => dispatch(window, "app-command", name),
    key: (key, options) => dispatch(contents, "before-input-event", { type: "keyDown", key, ...options })
  };
}

test("each side click navigates once, even when Linux first sends an app command", async () => {
  const f = fixture();
  assert.ok(f.command("browser-backward"));
  assert.ok(f.mouse("mouseDown", "back"));
  assert.ok(f.mouse("mouseUp", "back"));
  assert.deepEqual(f.steps, [-1]);
  f.mouse("mouseDown", "back");
  f.mouse("mouseUp", "back");
  assert.ok(f.command("browser-forward"));
  await setImmediate();
  f.mouse("mouseDown", "forward");
  f.mouse("mouseUp", "forward");
  assert.deepEqual(f.steps, [-1, -1, 1, 1]);
  assert.equal(f.mouse("mouseDown", "middle"), false);
  assert.equal(f.command("media-play-pause"), false);
});

test("browser commands cannot refresh, repeat through conversations, or steal editing shortcuts", () => {
  const f = fixture();
  assert.ok(f.key("BrowserBack"));
  assert.ok(f.key("BrowserBack", { isAutoRepeat: true }));
  assert.ok(f.key("BrowserBack", { type: "keyUp" }));
  assert.ok(f.key("BrowserForward"));
  assert.deepEqual(f.steps, [-1, 1]);
  const modifier = process.platform === "darwin" ? { meta: true } : { control: true };
  assert.ok(f.command("browser-refresh"));
  assert.ok(f.key("F5"));
  assert.ok(f.key("BrowserRefresh"));
  assert.ok(f.key("r", modifier));
  assert.ok(f.key("R", { ...modifier, shift: true }));
  assert.ok(f.key("F12"));
  assert.equal(fixture(true).key("F12"), false);
  assert.equal(f.key("r"), false);
  assert.equal(f.key("r", { ...modifier, isComposing: true }), false);
  for (const key of ["c", "v", "x", "z", "a", "+", "p", "k", "[", "]"])
    assert.equal(f.key(key, modifier), false, key);
});

test("native menus keep editing and zoom, omit reload and only offer development tools in dev", () => {
  for (const platform of ["win32", "linux", "darwin"]) {
    for (const development of [true, false]) {
      const menu = commands.applicationMenu({ platform, development });
      assert.equal(
        menu.some((item) => item.role === "appMenu"),
        platform === "darwin"
      );
      assert.ok(menu.some((item) => item.role === "editMenu"));
      const view = menu.find((item) => item.role === "viewMenu").submenu.map((item) => item.role);
      assert.ok(view.includes("zoomIn") && view.includes("zoomOut") && view.includes("resetZoom"));
      assert.equal(view.includes("toggleDevTools"), development);
      assert.ok(!view.includes("reload") && !view.includes("forceReload"));
    }
  }
});
