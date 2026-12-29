import { ui } from "../ui/language.js";
import { icon } from "../ui/icons.js";

export function browserButton(url) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.live = "";
  button.className = "prototype-open-web";
  const label = document.createElement("span");
  label.textContent = ui("体验网页") + " · " + new URL(url).host;
  button.append(label);
  return button;
}

// Only one layer in the viewer owns input. Remote DOM never enters the app.
// The request stream is sequenced and an uncertain click is never retried.
export function browserView(root, ref, options, signal) {
  let active;
  const header = root.querySelector(".prototype-head");
  const keys = new Set([
    "Backspace",
    "Delete",
    "Enter",
    "Tab",
    "ArrowLeft",
    "ArrowRight",
    "ArrowUp",
    "ArrowDown",
    "Home",
    "End"
  ]);
  function release(session) {
    void Promise.resolve()
      .then(() => options.browserRequest({ action: "close", session }))
      .catch((error) => {
        if (!signal.aborted) console.warn("design-browser close", error.name);
      });
  }
  function close() {
    if (!active) return false;
    const state = active;
    active = undefined;
    // An open response can already be buffered when the user closes the UI.
    // Let it deliver its session id so send() can release that viewer too.
    if (state.session) state.controller.abort();
    state.observer.disconnect();
    clearTimeout(state.timer);
    state.controls.remove();
    state.frame.remove();
    state.field.remove();
    state.button.hidden = false;
    if (state.session) release(state.session);
    return true;
  }
  function start(button) {
    close();
    const el = button.parentElement;
    const controls = document.createElement("div");
    controls.className = "prototype-web-tools";
    const host = document.createElement("span");
    host.textContent = ui("加载中…");
    const frame = document.createElement("img");
    frame.className = "prototype-web-frame";
    frame.dataset.live = "";
    frame.draggable = false;
    frame.alt = ui("网页预览");
    const field = document.createElement("textarea");
    field.setAttribute("aria-label", ui("网页输入"));
    field.dataset.live = "";
    field.className = "prototype-web-field";
    field.autocomplete = "off";
    field.spellcheck = false;
    const observer = new MutationObserver(() => {
      if (!root.contains(button)) close();
    });
    const state = { button, controls, frame, field, controller: new AbortController(), observer };
    const local = state.controller.signal;
    active = state;
    observer.observe(root.querySelector(".prototype-world"), { childList: true, subtree: true });
    const pending = [];
    let busy = false;
    async function send(input) {
      if (active !== state) return;
      clearTimeout(state.timer);
      if (busy) {
        const last = pending.at(-1);
        if (
          input.action === "scroll" &&
          last?.action === "scroll" &&
          last.x === input.x &&
          last.y === input.y
        ) {
          for (const k of ["deltaX", "deltaY"]) last[k] = Math.max(-4096, Math.min(4096, last[k] + input[k]));
        } else if (
          input.action === "text" &&
          last?.action === "text" &&
          last.text.length + input.text.length <= 1024
        )
          last.text += input.text;
        else if (pending.length < 24) pending.push(input);
        return;
      }
      busy = true;
      try {
        const data = await options.browserRequest(
          state.session
            ? { action: "input", session: state.session, sequence: state.sequence + 1, input }
            : { action: "open", path: ref.path, digest: ref.digest, nodeId: el.dataset.layer },
          local
        );
        if (active !== state) {
          if (!input && data.session) release(data.session);
          return;
        }
        if (data.navigated || data.stale) {
          if (pending.length || data.stale) options.showToast(ui("页面已跳转，请重新操作"));
          pending.length = 0;
        }
        Object.assign(state, {
          session: data.session,
          sequence: data.sequence,
          width: data.width,
          height: data.height
        });
        host.textContent = host.title = data.host;
        frame.src = "data:image/png;base64," + data.image;
        await frame.decode();
        if (active !== state) return;
        button.hidden = true;
        if (!frame.isConnected) {
          el.append(frame, field);
          field.focus({ preventScroll: true });
        }
        busy = false;
        if (pending.length) void send(pending.shift());
        else if (input?.action !== "refresh")
          state.timer = setTimeout(() => void send({ action: "refresh" }), 650);
      } catch (error) {
        if (active !== state) return;
        close();
        options.showToast(
          error.code === "design_browser_interrupted" || error.status === 502
            ? ui("网页预览已中断")
            : ui("网页预览已中断") + " · " + error.message
        );
      }
    }
    function point(event) {
      // Click and wheel both target the image. Its local coordinates undo
      // the entire transform chain, including rotated and reflected parents.
      const { clientWidth, clientHeight } = frame;
      if (!clientWidth || !clientHeight) return;
      const pixel = (offset, length, extent) =>
        Math.max(0, Math.min(extent - 1, Math.floor((offset * extent) / length)));
      return {
        x: pixel(event.offsetX, clientWidth, state.width),
        y: pixel(event.offsetY, clientHeight, state.height)
      };
    }
    function tool(name, glyph, action) {
      const b = document.createElement("button");
      b.type = "button";
      b.title = name;
      b.setAttribute("aria-label", name);
      b.innerHTML = icon(glyph);
      b.addEventListener("click", action, { signal: local });
      return b;
    }
    controls.append(
      host,
      tool(ui("刷新"), "rotate-ccw", () => void send({ action: "refresh" })),
      tool(ui("退出网页"), "close", close)
    );
    header.querySelector(".prototype-spacer").after(controls);
    frame.addEventListener(
      "click",
      (event) => {
        event.stopPropagation();
        const target = point(event);
        if (!target) return;
        field.focus({ preventScroll: true });
        void send({ action: "click", ...target });
      },
      { signal: local }
    );
    frame.addEventListener(
      "wheel",
      (event) => {
        if (event.ctrlKey || event.metaKey) return;
        event.stopPropagation();
        event.preventDefault();
        const target = point(event);
        if (!target) return;
        const delta = (v) => Math.max(-4096, Math.min(4096, v * (event.deltaMode === 1 ? 16 : 1)));
        void send({
          action: "scroll",
          ...target,
          deltaX: delta(event.deltaX),
          deltaY: delta(event.deltaY)
        });
      },
      { passive: false, signal: local }
    );
    field.addEventListener(
      "keydown",
      (event) => {
        event.stopPropagation();
        if (event.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          close();
          button.focus({ preventScroll: true });
          return;
        }
        if (keys.has(event.key)) {
          event.preventDefault();
          void send({ action: "key", key: event.key });
        }
      },
      { signal: local }
    );
    const type = () => {
      const text = field.value;
      field.value = "";
      if (text.length > 1024) {
        options.showToast(ui("请分段输入"));
        return;
      }
      if (text) void send({ action: "text", text });
    };
    field.addEventListener(
      "input",
      (event) => {
        if (!event.isComposing) type();
      },
      { signal: local }
    );
    field.addEventListener("compositionend", type, { signal: local });
    void send();
  }
  root.addEventListener(
    "click",
    (event) => {
      const button = event.target.closest(".prototype-open-web");
      if (!button || !event.isTrusted || root.dataset.mode !== "play" || button === active?.button) return;
      event.stopPropagation();
      start(button);
    },
    { capture: true, signal }
  );
  signal.addEventListener("abort", close, { once: true });
  return { close };
}
