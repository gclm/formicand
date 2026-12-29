import { captureConversationAnchor } from "./conversation-layout.js";
import { createPanelWidths } from "./panel-widths.js";
import { captureDesignSize, animateDesignSize } from "./design-size.js";
import { paintDesignSize, studioMark } from "../prototype/messages.js";
import { icon } from "../ui/icons.js";
import { ui } from "../ui/language.js";
import { createMotionGroup, reducedMotion } from "../ui/motion.js";

const side = (name) => name === "files" || name === "task";
const raise = (order, name) => [...order.filter((item) => item !== name), name];
const taskOpen = () => !document.body.classList.contains("output-collapsed");

/**
 * A document stays in its own host even when covered. Only the order, exposed
 * titles and occupied columns change. Full canvas has a temporary stack of its own.
 */
export function createWorkPanels({
  $,
  state,
  closeDesign,
  measureDesign,
  closeFiles,
  restoreReader,
  renderTask
}) {
  const layout = $(".app-layout");
  const desk = $("#work-entry");
  const chat = $("#work-entry > .chat-body");
  const design = $("#design-pane");
  const task = $("#agent-pane");
  const files = $("#artifact-drawer");
  const bodies = { chat, design, task, files };
  const buttons = {
    design: $("#designs-pane-toggle"),
    task: $("#output-pane-toggle"),
    files: $("#files-pane-toggle")
  };
  const labels = {
    chat: [icon("chat"), ui("会话"), ui("切换到会话"), ui("收起会话")],
    design: [studioMark, ui("设计稿"), ui("切换到设计稿"), ui("关闭设计稿")],
    task: [icon("panel-right"), ui("任务面板"), ui("切换到任务面板"), ui("收起任务面板")],
    files: [icon("folder"), ui("文件"), ui("切换到文件"), ui("收起文件")]
  };
  let order = ["chat"],
    fileMode,
    focus,
    stacked = false;
  const anchor = () => captureConversationAnchor($("#conversation"));
  const widths = createPanelWidths({ desk, scroll: $("#conversation"), resize: () => paint() });
  const flights = createMotionGroup();
  let finishSwitch, sizing;
  const managed = () => layout.hasAttribute("data-work-panels");
  const designOpen = () => !design.hidden;
  const hasSide = () => taskOpen() || Boolean(fileMode);
  const top = () => (focus ? focus.tray.at(-1) || "design" : fileMode === "full" ? "files" : order.at(-1));
  const titles = {};
  for (const [name, [glyph, label, action, close]] of Object.entries(labels)) {
    const bar = document.createElement("div");
    bar.className = "work-card-tab";
    bar.hidden = true;
    bar.innerHTML = `<button type="button" data-raise-panel="${name}" aria-label="${action}" aria-controls="${bodies[name].id || "conversation-pane"}">${glyph}<span class="work-card-label">${label}</span></button>${name === "chat" ? "" : `<button type="button" data-dismiss-panel="${name}" aria-label="${close}" title="${close}">${icon("close")}</button>`}`;
    bar.onclick = (event) => {
      if (event.target.closest("[data-dismiss-panel]")) return dismiss(name);
      const keyboard = bar.firstElementChild.matches(":focus-visible");
      select(name);
      if (keyboard)
        (desk.querySelector(".work-card-tab:not([hidden]) [data-raise-panel]") ?? buttons[name])?.focus({
          preventScroll: true
        });
    };
    titles[name] = bar;
    desk.append(bar);
  }
  const chatHead = document.createElement("div");
  chatHead.className = "work-chat-head";
  chatHead.hidden = true;
  chatHead.innerHTML = `${labels.chat[0]}${labels.chat[1]}<button type="button" aria-label="${labels.chat[3]}" title="${labels.chat[3]}">${icon("close")}</button>`;
  chatHead.querySelector("button").onclick = () => dismiss("chat");
  chat.prepend(chatHead);

  function markButtons() {
    for (const [name, button] of Object.entries(buttons)) {
      const open =
        focus && side(name)
          ? focus.tray.includes(name)
          : name === "task"
            ? taskOpen()
            : name === "files"
              ? Boolean(fileMode)
              : designOpen();
      if (button.getAttribute("aria-expanded") !== String(open))
        button.setAttribute("aria-expanded", String(open));
      if (name === "design") {
        const status = button.hasAttribute("data-designing")
          ? ui("正在设计")
          : button.hasAttribute("data-unread")
            ? ui("有新的设计稿")
            : "";
        const action = !titles.design.hidden ? labels.design[2] : open ? ui("关闭设计稿") : ui("打开设计稿");
        const title = action + (status ? " · " + status : "");
        if (button.title !== title) button.title = title;
      }
      button.toggleAttribute("data-tucked", open && !titles[name].hidden);
    }
  }

  function clearMotion() {
    finishDesignSize();
    flights.cancel();
    finishSwitch?.();
  }

  function refreshDesignTitle() {
    if (titles.design.hidden) return;
    const target = titles.design.querySelector("span");
    const title = design.querySelector(".prototype-head strong")?.textContent || labels.design[1];
    if (target.textContent !== title) target.textContent = title;
  }

  function paint() {
    const active = !state.personalAgentOpen && (designOpen() || (Boolean(fileMode) && taskOpen()));
    const prior = managed();
    if (!active && !prior) return;
    const visible = { chat: true, design: designOpen(), task: taskOpen(), files: Boolean(fileMode) };
    order = order.filter((name) => visible[name]);
    for (const name of Object.keys(bodies)) if (visible[name] && !order.includes(name)) order.push(name);
    if (active !== prior) {
      // The file host can contain a live iframe. Never move it between parents.
      if (active) desk.append(task);
      else $("#queen-pane").before(task);
    }
    if (designOpen()) {
      const page = focus ? "full" : "split";
      if (layout.dataset.designPage !== page) layout.dataset.designPage = page;
    } else delete layout.dataset.designPage;
    const reader = focus || fileMode === "full" ? "full" : designOpen() ? "design" : fileMode;
    // A resize during a sidebar fold is not a reader switch. Even writing
    // the same value wakes the layout observer and ends the fold.
    if (reader !== layout.dataset.reader) {
      if (reader) layout.dataset.reader = reader;
      else delete layout.dataset.reader;
    }
    const expanded = focus ? "design" : fileMode === "full" ? "files" : "";
    if (expanded && active) desk.dataset.panelFocus = expanded;
    else delete desk.dataset.panelFocus;
    layout.toggleAttribute("data-work-panels", active);
    const zooming = desk.hasAttribute("data-design-zoom");
    stacked = widths.layout({ active, design: designOpen(), side: hasSide(), expanded: expanded || zooming });
    desk.toggleAttribute("data-stacked", stacked);
    const normal = stacked ? order : order.filter(side);
    const stack = zooming ? normal : focus ? focus.tray : expanded ? [] : normal;
    const last = stack.at(-1);
    const offset = Math.max(0, stack.length - 1) * 44;
    for (const [name, node] of Object.entries(bodies)) {
      const index = stack.indexOf(name);
      const tucked = active && index >= 0 && name !== last;
      const covered = active && (tucked || (!zooming && expanded && name !== expanded && index < 0));
      const bar = titles[name];
      if (bar.hidden !== !tucked) bar.hidden = !tucked;
      bar.inert = zooming;
      if (tucked) {
        bar.style.setProperty("--card-top", index * 44 + "px");
        bar.style.order = index;
        if (name === "design") refreshDesignTitle();
      }
      if (active && index >= 0) node.style.setProperty("--card-top", offset + "px");
      else if (expanded && name !== expanded && normal.includes(name))
        node.style.setProperty("--card-top", (normal.length - 1) * 44 + "px");
      else node.style.removeProperty("--card-top");
      node.toggleAttribute("data-covered-panel", Boolean(covered));
      node.toggleAttribute("data-on-canvas", Boolean(focus && !zooming && index >= 0));
      node.inert = Boolean(covered || (zooming && name !== "design"));
    }
    chatHead.hidden = !active;
    desk.toggleAttribute("data-pair", active && stack.length > 1);
    markButtons();
  }

  function select(name, lowerChat = false) {
    clearMotion();
    if (!focus && taskOpen() && !order.includes("task")) order.push("task");
    if (!focus && fileMode && !order.includes("files")) order.push("files");
    const list = focus ? focus.tray : order;
    const before = stacked && !focus ? list : list.filter(side);
    const previous = before.at(-1);
    const switchCards = previous && previous !== name && !titles[name].hidden;
    const rects =
      switchCards && !reducedMotion() && !document.hidden
        ? before.map((key) => [
            key,
            (key === previous ? bodies[key] : titles[key]).getBoundingClientRect().top
          ])
        : null;
    if (focus) focus.tray = side(name) ? raise(focus.tray, name) : [];
    else if (lowerChat) order = ["chat", ...order.filter((key) => key !== "chat")];
    else order = raise(order, name);
    paint();
    if (!rects) return;
    // Move only title rows. The content and both scroll containers stay
    // at their final coordinates, even when the switch reverses mid-flight.
    const incoming = bodies[name];
    const outgoing = bodies[previous];
    const heading = incoming.querySelector(
      ".work-chat-head, .prototype-head, .requirement-panel-head, .artifact-catalog header, .artifact-drawer-head"
    );
    if (!heading) return;
    const moves = rects.map(([key, old]) => {
      const node = key === name ? incoming : titles[key];
      return [key, old - node.getBoundingClientRect().top];
    });
    incoming.toggleAttribute("data-raising-panel", true);
    outgoing.toggleAttribute("data-leaving-panel", true);
    let motion;
    for (const [key, dy] of moves) {
      if (!dy) continue;
      for (const node of key === name ? [heading] : titles[key].children) {
        const move = flights.play(node, "cardSwitch", {
          frames: [{ transform: "translateY(" + dy + "px)" }, { transform: "none" }]
        });
        if (node === heading) motion = move;
      }
    }
    flights.play(outgoing, "cardLeave");
    for (let item = heading.nextElementSibling; item; item = item.nextElementSibling) {
      if (!item.hidden) flights.play(item, "cardReveal");
    }
    const finish = () => {
      if (finishSwitch !== finish) return;
      outgoing.removeAttribute("data-leaving-panel");
      incoming.removeAttribute("data-raising-panel");
      finishSwitch = undefined;
    };
    finishSwitch = finish;
    if (motion) motion.finished.then(finish, finish);
    else finish();
  }

  function dismiss(name) {
    if (focus && side(name)) return dismissTray(name);
    if (name === "task") return toggleTask();
    if (name === "design") return closeDesign();
    if (name === "files") return closeFiles(true);
    select(order.at(-2), true);
  }

  function dismissTray(name) {
    if (!focus?.tray.includes(name)) return false;
    clearMotion();
    focus.tray = focus.tray.filter((key) => key !== name);
    paint();
    buttons[name].focus({ preventScroll: true });
    return true;
  }

  function toggleTask() {
    const open = !taskOpen();
    const restore = anchor();
    clearMotion();
    document.body.classList.toggle("output-collapsed", !open);
    if (open) select("task");
    else paint();
    renderTask();
    restore?.();
    if (!open) buttons.task.focus({ preventScroll: true });
  }

  function exitFocus() {
    const saved = focus;
    focus = undefined;
    order = saved.order;
    if (!saved.task) document.body.classList.add("output-collapsed");
    if (!saved.files && fileMode) closeFiles(false);
  }
  function finishDesignSize() {
    if (!sizing) return;
    sizing.cancel();
    sizing = undefined;
    desk.removeAttribute("data-design-zoom");
    paint();
  }
  function toggleDesignSize() {
    if (!designOpen() || design.inert) return;
    if (!sizing) clearMotion();
    const expanding = !focus;
    if (!expanding) {
      exitFocus();
      paint();
    }
    // The split columns stay underneath the canvas in both directions. No
    // conversation, sidebar or document reflow is needed on animation frames.
    const animate = !document.hidden && !reducedMotion();
    const split = animate && !sizing && captureDesignSize(design, measureDesign);
    if (expanding) focus = { order: order.slice(), task: taskOpen(), files: Boolean(fileMode), tray: [] };
    desk.toggleAttribute("data-design-zoom", animate);
    paint();
    const expand = design.querySelector('[data-studio="expand"]');
    if (expand) paintDesignSize(expand, Boolean(focus));
    if (!animate) return finishDesignSize();
    if (sizing) return sizing.reverse();
    const full = captureDesignSize(design, measureDesign);
    const motion = animateDesignSize(split, full, expanding);
    sizing = motion;
    const done = () => {
      if (sizing === motion) finishDesignSize();
    };
    motion.finished.then(done, done);
  }

  desk.addEventListener(
    "pointerdown",
    (event) => {
      if (focus?.tray.length && design.contains(event.target)) {
        clearMotion();
        focus.tray = [];
        paint();
      } else if (
        managed() &&
        !stacked &&
        !focus &&
        !event.target.closest('[data-studio="expand"], [data-studio="close"], [data-reader-full]')
      ) {
        // Escape follows the pane the user is working in. On a wide desk
        // this changes neither the exposed headers nor any column widths.
        for (const name of ["design", "task", "files"]) {
          if (bodies[name].contains(event.target) && top() !== name) order = raise(order, name);
        }
      }
    },
    true
  );

  return {
    managed,
    designOpen,
    designExpanded: () => Boolean(focus),
    captureExpandedDesign() {
      if (!focus) return;
      finishDesignSize();
      return captureDesignSize(design, measureDesign);
    },
    filesOpen: () => Boolean(fileMode),
    toggleDesignSize,
    markButtons,
    refreshDesignTitle,
    designStatus(drawing, unread) {
      buttons.design.toggleAttribute("data-designing", drawing);
      buttons.design.toggleAttribute("data-unread", unread);
      markButtons();
    },
    toggleTask,
    dismissTray,
    top,
    lowerChat: () => dismiss("chat"),
    fileVisible: () => Boolean(fileMode) && !files.hasAttribute("data-covered-panel"),
    revealFile() {
      if (fileMode && (!titles.files.hidden || focus)) select("files");
    },
    openDesign() {
      const restore = anchor();
      design.hidden = false;
      select("design");
      restore?.();
    },
    closeDesign() {
      if (!designOpen()) return;
      clearMotion();
      const restore = anchor();
      if (focus) exitFocus();
      design.hidden = true;
      paint();
      restore?.();
    },
    setFiles(mode) {
      const wasManaged = managed();
      const changing = mode !== fileMode;
      if (changing) {
        const restore = anchor();
        const opening = !fileMode && mode;
        fileMode = mode;
        if (wasManaged || (fileMode && taskOpen())) {
          clearMotion();
          files.hidden = !mode;
          if (opening) select("files");
          else paint();
          restore?.();
        }
      }
      return wasManaged || managed();
    },
    /** A title button first raises an open card. The front card of a pair stays put. */
    raise(name) {
      if (fileMode === "full" && !focus && name !== "files") {
        restoreReader();
        if (name === "design" ? !designOpen() : !taskOpen()) return false;
        select(name);
        return true;
      }
      if (!managed()) return false;
      if (focus && side(name)) {
        if (name === "task" ? !taskOpen() : !fileMode) return false;
        if (focus.tray.length === 1 && top() === name) return dismissTray(name);
        select(name);
        return true;
      }
      if (!titles[name].hidden) {
        select(name);
        return true;
      }
      if (focus?.tray.length && name === "design") {
        select(name);
        return true;
      }
      return side(name) && !stacked && taskOpen() && Boolean(fileMode) && fileMode !== "full";
    },
    reset() {
      clearMotion();
      if (focus) {
        focus.tray = [];
        focus.files = false;
        focus.order = focus.order.filter((key) => key !== "files");
      }
      order = order.filter((key) => key !== "files");
    }
  };
}
