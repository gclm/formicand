import { colorToCSS } from "@open-pencil/scene-graph/color";
import { interactions, isChoice } from "./interactions.js";
import { insets, textStyle } from "../../../src/kit/prototype/layout.ts";
import { designIcon } from "./icons.js";
import { escapeHtml as esc } from "../ui/html.js";
import { drawPaints } from "./paints.js";
import { createDesignCursor } from "./design-cursor.js";

// Only render the allowed scene properties. All text stays text and prototype
// controls operate on this private scene, never on the host application.
const cssColor = (paint) => paint && colorToCSS({ ...paint.color, a: paint.opacity });

function place(style, node) {
  style.left = node.x + "px";
  style.top = node.y + "px";
  style.width = node.width + "px";
  style.height = node.height + "px";
}

function styleBox(el, spec) {
  const { layout, gradient, shadow } = spec;
  const style = el.style;
  if (gradient) {
    const stops = gradient.stops.map((s) => `${s.color} ${s.offset * 100}%`).join(",");
    style.backgroundImage = `linear-gradient(${gradient.angle}deg,${stops})`;
  }
  if (shadow) {
    const value =
      shadow === true
        ? "0 4px 18px rgb(18 24 40 / 12%)"
        : `${shadow.x}px ${shadow.y}px ${shadow.blur}px ${shadow.spread ?? 0}px ${shadow.color}`;
    style.boxShadow += (style.boxShadow ? ", " : "") + value;
  }
  if (layout) {
    el.dataset.layout = layout.columns ? "grid" : layout.direction;
    if (layout.columns) style.gridTemplateColumns = "repeat(" + layout.columns + ",minmax(0,1fr))";
    style.flexDirection = layout.direction;
    style.flexWrap = layout.wrap ? "wrap" : "nowrap";
    style.gap = (layout.gap ?? 0) + "px";
    style.justifyContent = layout.justify ?? "start";
    style.alignItems = layout.align ?? "start";
    style.alignContent = "start";
  }
  const padding = layout?.padding ?? spec.padding;
  if (padding !== undefined) {
    const { top, right, bottom, left } = insets(padding);
    style.padding = `${top}px ${right}px ${bottom}px ${left}px`;
  }
  if (spec.margin !== undefined) {
    const { top, right, bottom, left } = insets(spec.margin);
    el.dataset.margin = "";
    style.setProperty("--prototype-margin", [top, right, bottom, left].map((n) => n + "px").join(" "));
  }
  if (spec.position === "absolute") el.dataset.absolute = "";
  if (spec.activeFill) {
    el.dataset.themed = "";
    style.setProperty("--prototype-active", spec.activeFill);
  }
  if (spec.widthMode && spec.widthMode !== "fixed") el.dataset.widthMode = spec.widthMode;
  if (spec.heightMode && spec.heightMode !== "fixed") el.dataset.heightMode = spec.heightMode;
  if (spec.fontFamily === "mono") style.fontFamily = "var(--ui-mono)";
  if (spec.fontFamily === "text") style.fontFamily = "var(--ui-text-font)";
  if (spec.fontFamily === "serif")
    style.fontFamily = '"Noto Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif';
  if (
    spec.fontFamily ||
    spec.widthMode ||
    spec.heightMode ||
    spec.lineHeight ||
    spec.letterSpacing !== undefined
  ) {
    const { leading, weight, tracking } = textStyle(spec);
    el.dataset.typeset = "";
    style.fontWeight = spec.fontWeight ?? weight;
    style.lineHeight = leading + "px";
    style.letterSpacing = tracking + "px";
    if (spec.widthMode === "hug" && spec.type !== "text") style.whiteSpace = "pre";
  }
}

function draw(node, layer, board, media) {
  const el = document.createElement("div");
  const type = layer?.type ?? "board";
  el.className = "prototype-layer";
  el.dataset.layer = node.id;
  el.dataset.shape = type;
  el.hidden = !node.visible;
  const fill = cssColor(node.fills[0]);
  const stroke = cssColor(node.strokes[0]);
  const style = el.style;
  place(style, node);
  if (node.rotation) {
    style.transformOrigin = "center";
    style.rotate = node.rotation + "deg";
  }
  if (type === "board" && board.standalone) style.boxShadow = "none";
  if (type === "frame" && !node.clipsContent) style.overflow = "visible";
  Object.assign(style, {
    borderRadius: type === "ellipse" ? "50%" : node.cornerRadius + "px",
    opacity: String(node.opacity),
    color: type === "text" ? fill : (layer?.color ?? (type === "button" ? "#fff" : "#1c2028")),
    fontSize: node.fontSize + "px",
    fontWeight: node.fontWeight,
    textAlign: node.textAlignHorizontal.toLowerCase()
  });
  const spec = layer ?? board;
  const isVector =
    type === "path" ||
    type === "polygon" ||
    (type === "ellipse" && (layer.innerRadius !== undefined || layer.sweepAngle !== undefined));
  if (!isVector) {
    if (type === "icon" && layer.library && !layer.color && fill) style.color = fill;
    else if (type !== "text" && fill && !spec.paints) style.background = fill;
    const simpleStroke = stroke && !spec.paints && !spec.edges && !spec.strokeDash && !spec.strokeAlignment;
    if (simpleStroke && type === "board") {
      // Keep the canvas shadow and the board's content origin intact.
      style.outline = `${node.strokes[0].weight}px solid ${stroke}`;
      style.outlineOffset = -node.strokes[0].weight + "px";
    } else if (simpleStroke) style.boxShadow = `inset 0 0 0 ${node.strokes[0].weight}px ${stroke}`;
    if (type === "icon") {
      el.append(designIcon(layer));
    } else if (type === "button" && layer.icon && layer.iconPosition && layer.library) {
      el.dataset.buttonIcon = layer.iconPosition;
      style.justifyContent =
        node.textAlignHorizontal === "LEFT"
          ? "flex-start"
          : node.textAlignHorizontal === "RIGHT"
            ? "flex-end"
            : "center";
      const glyph = designIcon(layer);
      if (node.text) {
        const label = document.createElement("span");
        label.textContent = node.text;
        el.append(label);
      }
      if (layer.iconPosition === "left") el.prepend(glyph);
      else el.append(glyph);
    } else if (type === "input") {
      const input = document.createElement("input");
      input.autocomplete = "off";
      input.setAttribute("aria-label", node.name);
      input.placeholder = node.text;
      el.append(input);
    } else if (layer && isChoice(layer)) {
      const tick = document.createElement("span");
      tick.className = "prototype-tick";
      if (type === "checkbox") tick.append(designIcon({ library: "lucide", icon: "check" }));
      el.append(tick, document.createTextNode(node.text));
    } else if (node.text) {
      const label = document.createElement("span");
      label.textContent = node.text;
      el.append(label);
    }
  }
  styleBox(el, spec);
  drawPaints(el, spec, media);
  if (layer && (isChoice(layer) || layer.toggle || layer.focusBoard || type === "button")) {
    el.setAttribute("role", isChoice(layer) ? type : "button");
    el.setAttribute("aria-label", node.name);
    el.tabIndex = 0;
  }
  return el;
}

export function sizeThumbnail(replica, board, width, height) {
  const k = Math.min(width / board.width, height / board.height);
  Object.assign(replica.style, { left: "50%", top: "50%", transform: `translate(-50%,-50%) scale(${k})` });
}

export function mountScene(world, scene, focus, signal, { panWithSpace = false } = {}) {
  const { graph, boards, layers, specs } = scene;
  const mounted = new Map();
  const fields = new Map();
  const revealed = new Set();
  const cursor = createDesignCursor(world, (id) => mounted.get(id)?.root, signal);
  let interacted = false,
    restoreFocus,
    lastView,
    lastScale,
    designing,
    opening;

  const { checked, refresh, reflow } = interactions({
    world,
    signal,
    panWithSpace,
    layers,
    specs,
    mounted,
    focus,
    visible: (id) => graph.getNode(id)?.visible === true,
    setVisible: (id, visible) => graph.updateNode(id, { visible }),
    onInteract: () => {
      interacted = true;
    }
  });

  function build(board) {
    const elements = new Map(),
      controls = [];
    function drawTree(node) {
      const layer = layers.get(node.id);
      const el = draw(node, layer, specs.get(board.id), scene.doc.media);
      elements.set(node.id, el);
      if (revealed.has(node.id)) el.hidden = false;
      if (layer && (isChoice(layer) || layer.enabledBy || layer.toggle)) controls.push({ layer, el });
      if (layer?.type === "input") {
        const value = fields.get(node.id);
        if (value) {
          el.firstChild.value = value.text;
          el.firstChild.setSelectionRange(value.start, value.end, value.direction);
        }
      }
      for (const child of graph.getChildren(node.id)) el.append(drawTree(child));
      return el;
    }
    const root = drawTree(board);
    refresh(controls);
    reflow(root, elements);
    return { root, elements, controls };
  }

  function unmount(id) {
    const entry = mounted.get(id);
    if (!entry) return;
    const active = document.activeElement;
    if (entry.root.contains(active)) restoreFocus = active.closest("[data-layer]")?.dataset.layer;
    for (const input of entry.root.querySelectorAll("input")) {
      fields.set(input.parentElement.dataset.layer, {
        text: input.value,
        start: input.selectionStart,
        end: input.selectionEnd,
        direction: input.selectionDirection
      });
    }
    entry.caption.remove();
    entry.root.remove();
    mounted.delete(id);
  }

  function sizeCaption(caption, board, scale) {
    const width = Math.floor(board.width * scale);
    if (caption.hidden !== width < 64) caption.hidden = width < 64;
    if (!caption.hidden) {
      caption.style.maxWidth = width + "px";
      caption.style.scale = String(1 / scale);
    }
  }
  function mark(id, fresh) {
    if (fresh) opening = id;
    if (id === designing) return;
    mounted.get(designing)?.root.removeAttribute("data-designing");
    designing = id;
    mounted.get(id)?.root.setAttribute("data-designing", "");
  }
  function complete() {
    // A board that came and went before it was on screen simply appears.
    if (mounted.has(designing)) cursor.finish(designing);
    opening = undefined;
    mark();
  }
  // An interrupted design shows its current state at once. A delivered one
  // lets the cursor finish what it holds before it goes.
  function halt() {
    opening = undefined;
    cursor.clear();
    mark();
  }
  function mount(board, index, next, scale) {
    const entry = build(board);
    const caption = document.createElement("div");
    caption.className = "prototype-caption";
    caption.style.left = board.x + "px";
    caption.style.top = board.y + "px";
    sizeCaption(caption, board, scale);
    const label =
      new Set(boards.map((b) => specs.get(b.id)?.pageId)).size > 1
        ? specs.get(board.id)?.pageName + " / " + board.name
        : board.name;
    caption.innerHTML = `<span>${String(index + 1).padStart(2, "0")}</span><b>${esc(label)}</b>`;
    if (board.id === designing) entry.root.setAttribute("data-designing", "");
    world.insertBefore(caption, next);
    world.insertBefore(entry.root, next);
    mounted.set(board.id, { ...entry, caption });
    if (board.id === opening) {
      opening = undefined;
      cursor.open(board.id);
    }
    if (restoreFocus && entry.elements.has(restoreFocus)) {
      const el = entry.elements.get(restoreFocus);
      if (!world.inert && document.activeElement === document.body)
        (el.querySelector("input") ?? el).focus({ preventScroll: true });
      restoreFocus = undefined;
    }
    return entry.root;
  }

  // Keep small documents mounted. For a fast pan, build ahead in the direction
  // of travel. Commit the boards and transform in the very same animation frame.
  let boardCount = 0;
  function paint(rect, scale) {
    const virtual = boards.length > 8;
    if (!virtual && scale === lastScale && boards.length === boardCount) return;
    boardCount = boards.length;
    if (scale !== lastScale) cursor.zoom(scale);
    const margin = 96 / scale;
    // A zoom or a jump to another board is not a pan velocity.
    const lookAhead = (delta, size) => (Math.abs(delta) < size / 2 ? delta * 2 : 0);
    const dx = scale === lastScale ? lookAhead(rect.x - lastView.x, rect.width) : 0;
    const dy = scale === lastScale ? lookAhead(rect.y - lastView.y, rect.height) : 0;
    const left = rect.x - margin + Math.min(0, dx);
    const top = rect.y - margin + Math.min(0, dy);
    const right = rect.x + rect.width + margin + Math.max(0, dx);
    const bottom = rect.y + rect.height + margin + Math.max(0, dy);
    let previous;
    for (let index = 0; index < boards.length; index++) {
      const board = boards[index];
      const entry = mounted.get(board.id);
      if (
        virtual &&
        (board.x > right || board.y > bottom || board.x + board.width < left || board.y + board.height < top)
      ) {
        if (entry) unmount(board.id);
        continue;
      }
      if (!entry) {
        previous = mount(board, index, previous ? previous.nextSibling : world.firstChild, scale);
      } else {
        if (lastScale !== scale) sizeCaption(entry.caption, board, scale);
        previous = entry.root;
      }
    }
    lastView = rect;
    lastScale = scale;
  }

  // The graph has already accepted these layers. A frame can collect many
  // tokens; insert just its new elements and refresh controls once per board.
  function updateLayers(board, edits) {
    const entry = mounted.get(board);
    const motion =
      entry &&
      cursor.capture(board, entry.elements, edits, (id) => entry.elements.get(graph.getNode(id)?.parentId));
    for (const [id, kind] of edits) {
      const layer = layers.get(id);
      if (kind === "geometry") {
        const el = entry?.elements.get(id);
        if (el) place(el.style, graph.getNode(id));
        continue;
      }
      if (layer?.checked && isChoice(layer)) checked.add(id);
      else checked.delete(id);
      if (!entry) continue;
      const { elements, controls } = entry;
      const old = elements.get(id);
      if (old) {
        const i = controls.findIndex((item) => item.layer.id === id);
        if (i >= 0) controls.splice(i, 1);
        elements.delete(id);
      }
      const node = graph.getNode(id);
      if (!node || !layer) {
        old?.remove();
        continue;
      }
      const parent = elements.get(node.parentId);
      if (!parent) continue;
      const el = draw(node, layer, undefined, scene.doc.media);
      elements.set(id, el);
      if (isChoice(layer) || layer.enabledBy || layer.toggle) controls.push({ layer, el });
      if (old) {
        for (const child of [...old.children]) if (child.dataset.layer) el.append(child);
        old.replaceWith(el);
      } else parent.append(el);
      if (kind) motion?.add(id, el, kind === "change" ? old : undefined);
    }
    motion?.commit();
    if (entry) refresh(entry.controls);
  }
  function dropBoard(id) {
    unmount(id);
    boardCount = -1;
    for (const [index, board] of boards.entries()) {
      const item = mounted.get(board.id);
      if (item) item.caption.firstChild.textContent = String(index + 1).padStart(2, "0");
    }
  }

  function reset() {
    interacted = false;
    restoreFocus = undefined;
    fields.clear();
    checked.clear();
    for (const layer of layers.values()) {
      if (layer.checked && isChoice(layer)) checked.add(layer.id);
      if (graph.getNode(layer.id).visible === Boolean(layer.hidden))
        graph.updateNode(layer.id, { visible: !layer.hidden });
    }
    for (const { elements, controls, root } of mounted.values()) {
      for (const [id, el] of elements) {
        el.hidden = !graph.getNode(id).visible;
        if (el.firstChild instanceof HTMLInputElement) el.firstChild.value = "";
      }
      refresh(controls);
      reflow(root, elements);
    }
  }
  function reveal(id) {
    for (const key of revealed) {
      const el = world.querySelector(`[data-layer="${key}"]`);
      if (el) el.hidden = !graph.getNode(key).visible;
    }
    revealed.clear();
    // A jump can target a board that has not mounted yet.
    for (
      let node = id && graph.getNode(id);
      node && node.id !== scene.page.id;
      node = graph.getNode(node.parentId)
    ) {
      if (node.visible) continue;
      revealed.add(node.id);
      const el = world.querySelector(`[data-layer="${node.id}"]`);
      if (el) el.hidden = false;
    }
  }

  function thumbnail(board) {
    const current = mounted.get(board.id)?.root;
    // cloneNode does not copy a pending symbol's load callback.
    const replica =
      current && !current.querySelector("[data-pending-icon]") ? current.cloneNode(true) : build(board).root;
    replica.inert = true;
    replica.removeAttribute("data-layer");
    replica.removeAttribute("data-arrival");
    for (const node of replica.querySelectorAll("[data-design-effect]")) node.remove();
    for (const node of replica.querySelectorAll("[data-layer]")) {
      node.removeAttribute("data-layer");
      node.removeAttribute("data-arrival");
      node.style.translate = "";
    }
    sizeThumbnail(replica, board, 50, 38);
    return replica;
  }
  return {
    paint,
    updateLayers,
    dropBoard,
    mark,
    complete,
    halt,
    leave: cursor.leave,
    reset,
    thumbnail,
    reveal,
    get virtual() {
      return boards.length > 8;
    },
    get interacted() {
      return interacted;
    }
  };
}
