import { captureConversationAnchor, trackConversationResize } from "./conversation-layout.js";
import { columnFrame, createPanelWidths, splitColumns, targetColumns } from "./panel-widths.js";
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
 * titles and occupied columns change. The expanded canvas shows the same side
 * panels in the same order, floating over the drawing instead of beside it.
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
    task: [icon("panel-right"), ui("交付视图"), ui("切换到交付视图"), ui("收起交付视图")],
    files: [icon("folder"), ui("文件"), ui("切换到文件"), ui("收起文件")]
  };
  let order = ["chat"],
    fileMode,
    fullCanvas = false,
    stacked = false;
  const anchor = () => captureConversationAnchor($("#conversation"));
  const widths = createPanelWidths({
    desk,
    delivery: task,
    scroll: $("#conversation"),
    resize: () => paint()
  });
  const flights = createMotionGroup();
  let finishSwitch, sizing, sideMotion;
  const managed = () => layout.hasAttribute("data-work-panels");
  const designOpen = () => !design.hidden;
  const hasSide = () => taskOpen() || Boolean(fileMode);
  const top = () =>
    fullCanvas ? (order.findLast(side) ?? "design") : fileMode === "full" ? "files" : order.at(-1);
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
        name === "task"
          ? taskOpen()
          : name === "files"
            ? Boolean(fileMode)
            : designOpen() && !design.hasAttribute("data-closing");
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
    }
  }

  function clearMotion() {
    finishDesignSize();
    flights.cancel();
    sideMotion?.finish();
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
      const page = fullCanvas ? "full" : "split";
      if (layout.dataset.designPage !== page) layout.dataset.designPage = page;
    } else delete layout.dataset.designPage;
    const reader = fullCanvas || fileMode === "full" ? "full" : designOpen() ? "design" : fileMode;
    // A resize during a sidebar fold is not a reader switch. Even writing
    // the same value wakes the layout observer and ends the fold.
    if (reader !== layout.dataset.reader) {
      if (reader) layout.dataset.reader = reader;
      else delete layout.dataset.reader;
    }
    const expanded = fullCanvas ? "design" : fileMode === "full" ? "files" : "";
    if (expanded && active) desk.dataset.panelFocus = expanded;
    else delete desk.dataset.panelFocus;
    layout.toggleAttribute("data-work-panels", active);
    const zooming = desk.hasAttribute("data-design-zoom");
    stacked = widths.layout({
      active,
      design: designOpen(),
      side: hasSide(),
      expanded: expanded || zooming,
      floating: fullCanvas && !zooming && hasSide()
    });
    desk.toggleAttribute("data-stacked", stacked);
    const right = order.filter(side);
    const normal = stacked ? order : right;
    const stack = zooming ? normal : fullCanvas ? right : expanded ? [] : normal;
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
      node.toggleAttribute("data-on-canvas", (zooming ? !stacked : fullCanvas) && index >= 0);
      node.inert = Boolean(covered || (zooming && name !== "design") || node.hasAttribute("data-closing"));
    }
    chatHead.hidden = !active;
    desk.toggleAttribute("data-pair", active && stack.length > 1);
    markButtons();
  }

  function select(name, lowerChat = false) {
    clearMotion();
    // A single side panel may already be open outside the shared grid.
    if (taskOpen() && !order.includes("task")) order.push("task");
    if (fileMode && !order.includes("files")) order.push("files");
    const before = stacked && !fullCanvas ? order : order.filter(side);
    const previous = before.at(-1);
    const switchCards = previous && previous !== name && !titles[name].hidden;
    const rects =
      switchCards && !reducedMotion() && !document.hidden
        ? before.map((key) => [
            key,
            (key === previous ? bodies[key] : titles[key]).getBoundingClientRect().top
          ])
        : null;
    if (lowerChat) order = ["chat", ...order.filter((key) => key !== "chat")];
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
    if (name === "task") return toggleTask();
    if (name === "design") return closeDesign();
    if (name === "files") return closeFiles(true);
    select(order.at(-2), true);
  }

  // Only the first and last side cards move the divider. Keep the live panel
  // at its reading width and let the grid uncover it from the right edge.
  function changeSide(node, opening, change) {
    const restore = anchor();
    const animate =
      designOpen() &&
      !stacked &&
      !fullCanvas &&
      fileMode !== "full" &&
      !document.hidden &&
      !reducedMotion() &&
      !design.hasAttribute("data-closing");
    const start = animate && splitColumns(desk);
    const play = animate && flights.prepare(opening ? "designIn" : "designOut");
    const previous = sideMotion?.node === node ? sideMotion : undefined;
    const opacity = previous ? Number(getComputedStyle(node).opacity) : Number(!opening);
    clearMotion();
    change();
    if (!start || stacked || fileMode === "full" || desk.hasAttribute("data-design-reveal")) {
      restore?.();
      return;
    }
    const end = targetColumns(desk);
    if (Math.abs(start.side - end.side) < 1) {
      restore?.();
      return;
    }
    // On reversal the visible portion is narrower than the document behind
    // the clip. Preserve the document width until the motion has settled.
    const width = Math.max(previous?.width ?? 0, start.side, end.side);
    if (node === files) files.hidden = false;
    node.style.setProperty("--reveal-column", width + "px");
    node.toggleAttribute("data-side-reveal", true);
    node.inert = !opening;
    const grid = play(desk, [start, end].map(columnFrame));
    const frames = [start, end].map(({ side }, index) => ({
      clipPath: `inset(0 ${width - side}px 0 0 round var(--radius-panel))`,
      opacity: index ? Number(opening) : opacity
    }));
    play(node, frames);
    const reading = trackConversationResize($("#conversation"), restore);
    const finish = () => {
      if (sideMotion?.finish !== finish) return;
      const { clearFile } = sideMotion;
      sideMotion = undefined;
      reading?.disconnect();
      node.removeAttribute("data-side-reveal");
      node.style.removeProperty("--reveal-column");
      if (node === files) files.hidden = !fileMode;
      node.inert = node.hasAttribute("data-covered-panel");
      reading?.restore();
      clearFile?.();
    };
    sideMotion = { node, width, finish };
    grid.finished.then(finish, finish);
  }

  function toggleTask(restoreFocus = true) {
    const open = !taskOpen();
    changeSide(task, open, () => {
      document.body.classList.toggle("output-collapsed", !open);
      if (open) select("task");
      else paint();
      renderTask();
    });
    if (!open && restoreFocus) buttons.task.focus({ preventScroll: true });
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
    const expanding = !fullCanvas;
    if (!expanding) {
      fullCanvas = false;
      // On a narrow desk the drawing becomes the front card again. Keep
      // the file and task titles in the order chosen while it was expanded.
      if (stacked) order = raise(order, "design");
      paint();
    }
    // The split columns stay underneath the canvas in both directions. No
    // conversation, sidebar or document reflow is needed on animation frames.
    const animate = !document.hidden && !reducedMotion();
    const split = animate && !sizing && captureDesignSize(design, measureDesign);
    fullCanvas = expanding;
    desk.toggleAttribute("data-design-zoom", animate);
    paint();
    const expand = design.querySelector('[data-studio="expand"]');
    if (expand) paintDesignSize(expand, fullCanvas);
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
      if (fullCanvas && event.target.closest("#design-pane :is(.prototype-canvas, .design-empty)")) {
        if (fileMode) closeFiles(false);
        if (taskOpen()) toggleTask(false);
      } else if (
        managed() &&
        !stacked &&
        !fullCanvas &&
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
    designOpen: () => designOpen() && !design.hasAttribute("data-closing"),
    designExpanded: () => fullCanvas,
    designTransition: () => sizing,
    captureFold() {
      if (!managed() || design.hasAttribute("data-closing") || fileMode === "full") return;
      clearMotion();
      if (fullCanvas) return { design: captureDesignSize(design, measureDesign) };
      if (!desk.hasAttribute("data-design-reveal")) return { split: widths.forFold(designOpen(), hasSide()) };
    },
    filesOpen: () => Boolean(fileMode),
    toggleDesignSize,
    finishDesignSize,
    clearMotion,
    markButtons,
    refreshDesignTitle,
    designStatus(drawing, unread) {
      buttons.design.toggleAttribute("data-designing", drawing);
      buttons.design.toggleAttribute("data-unread", unread);
      markButtons();
    },
    toggleTask,
    top,
    lowerChat: () => dismiss("chat"),
    fileVisible: () => Boolean(fileMode) && !files.hasAttribute("data-covered-panel"),
    revealFile() {
      if (fileMode && (!titles.files.hidden || fullCanvas)) select("files");
    },
    prepareDesign() {
      // Pick a line that will still be visible below the incoming title.
      const head = parseFloat(getComputedStyle(desk).getPropertyValue("--work-head-height"));
      const restore = captureConversationAnchor($("#conversation"), desk.getBoundingClientRect().top + head);
      widths.prepareDesign();
      return restore;
    },
    openDesign() {
      design.hidden = false;
      select("design");
    },
    closeDesign(restore) {
      if (!designOpen()) return;
      clearMotion();
      restore ??= anchor();
      fullCanvas = false;
      design.hidden = true;
      paint();
      restore?.();
    },
    setFiles(mode) {
      const wasManaged = managed();
      if (mode !== fileMode) {
        const opening = !fileMode && Boolean(mode);
        if (wasManaged || (mode && taskOpen())) {
          changeSide(files, opening, () => {
            fileMode = mode;
            files.hidden = !mode;
            if (opening) select("files");
            else paint();
          });
        } else fileMode = mode;
      }
      return wasManaged || managed();
    },
    afterFileClose(clear) {
      if (sideMotion?.node === files && !fileMode) sideMotion.clearFile ??= clear;
      else clear();
    },
    /** A title button first raises an open card. The front card of a pair stays put. */
    raise(name) {
      if (fileMode === "full" && !fullCanvas && name !== "files") {
        restoreReader();
        if (name === "design" ? !designOpen() : !taskOpen()) return false;
        select(name);
        return true;
      }
      if (!managed()) return false;
      if (!titles[name].hidden) {
        select(name);
        return true;
      }
      return side(name) && (fullCanvas || !stacked) && taskOpen() && Boolean(fileMode) && fileMode !== "full";
    },
    reset() {
      clearMotion();
      order = order.filter((key) => key !== "files");
    }
  };
}
