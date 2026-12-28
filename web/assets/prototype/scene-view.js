import { colorToCSS } from "@open-pencil/scene-graph/color";
import { insets, textStyle } from "../../../src/kit/prototype/layout.ts";
import { icon as legacyIcon } from "../ui/icons.js";
import { designIcon } from "./icons.js";
import { escapeHtml as esc } from "../ui/html.js";
import { createDesignCursor } from "./design-cursor.js";

// Only render the allowed scene properties. All text stays text and prototype
// controls operate on this private scene, never on the host application.
const cssColor = (paint) => paint && colorToCSS({ ...paint.color, a: paint.opacity });
const choices = ["radio", "checkbox", "switch"];
const isChoice = (layer) => choices.includes(layer.type);
const svgNS = "http://www.w3.org/2000/svg";

function vector(node, layer, fill, stroke) {
  const svg = document.createElementNS(svgNS, "svg");
  // In fluid boxes the SVG viewport already uses local CSS pixels.
  if ((layer.widthMode ?? "fixed") === "fixed" && (layer.heightMode ?? "fixed") === "fixed")
    svg.setAttribute("viewBox", `0 0 ${node.width} ${node.height}`);
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svgNS, "path");
  path.setAttribute("d", layer.path);
  path.setAttribute("fill", fill || "none");
  path.setAttribute("stroke", stroke || "none");
  path.setAttribute("stroke-width", String(node.strokes[0]?.weight ?? 1));
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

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
    el.dataset.layout = layout.direction;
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
  if (spec.position === "absolute") el.dataset.absolute = "";
  if (spec.widthMode && spec.widthMode !== "fixed") el.dataset.widthMode = spec.widthMode;
  if (spec.heightMode && spec.heightMode !== "fixed") el.dataset.heightMode = spec.heightMode;
  if (spec.fontFamily === "mono") style.fontFamily = "var(--ui-mono)";
  if (spec.fontFamily === "text") style.fontFamily = "var(--ui-text-font)";
  if (
    spec.fontFamily ||
    spec.widthMode ||
    spec.heightMode ||
    spec.lineHeight ||
    spec.letterSpacing !== undefined
  ) {
    const { leading, weight, tracking } = textStyle(spec);
    el.dataset.typeset = "";
    style.fontWeight = weight;
    style.lineHeight = leading + "px";
    style.letterSpacing = tracking + "px";
    if (spec.widthMode === "hug" && spec.type !== "text") style.whiteSpace = "pre";
  }
}

function draw(node, layer, board) {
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
  if (type === "frame" && !node.clipsContent) style.overflow = "visible";
  Object.assign(style, {
    borderRadius: type === "ellipse" ? "50%" : node.cornerRadius + "px",
    opacity: String(node.opacity),
    color: type === "text" ? fill : (layer?.color ?? (type === "button" ? "#fff" : "#1c2028")),
    fontSize: node.fontSize + "px",
    fontWeight: node.fontWeight,
    textAlign: node.textAlignHorizontal.toLowerCase()
  });
  if (type === "path") {
    el.append(vector(node, layer, fill, stroke));
  } else {
    if (type === "icon" && layer.library && !layer.color && fill) style.color = fill;
    else if (type !== "text" && fill) style.background = fill;
    if (stroke && type === "board") {
      // Keep the canvas shadow and the board's content origin intact.
      style.outline = `${node.strokes[0].weight}px solid ${stroke}`;
      style.outlineOffset = -node.strokes[0].weight + "px";
    } else if (stroke) style.boxShadow = `inset 0 0 0 ${node.strokes[0].weight}px ${stroke}`;
    if (type === "icon") {
      if (layer.library) el.append(designIcon(layer));
      else el.innerHTML = legacyIcon(layer.icon);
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
  styleBox(el, layer ?? board);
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

export function mountScene(world, scene, focus, signal) {
  const { graph, boards, layers, specs } = scene;
  const previews = new Set();
  function preview(id, active) {
    if (previews.has(id) === active) return;
    if (active) previews.add(id);
    else previews.delete(id);
    mounted.get(id)?.root.toggleAttribute("data-preview", active);
  }
  const mounted = new Map();
  const checked = new Set();
  const fields = new Map();
  const revealed = new Set();
  const cursor = createDesignCursor(world, (id) => mounted.get(id)?.root, signal);
  let interacted = false,
    restoreFocus,
    lastView,
    lastScale,
    designing,
    opening;

  // Controls only refer to siblings on their own board. Their values and
  // graph visibility outlive the DOM, including while a board is off screen.
  function refresh(controls) {
    const enabled = new Set();
    for (const { layer } of controls) {
      if (!checked.has(layer.id)) continue;
      enabled.add(layer.id);
      if (layer.group) enabled.add(layer.group);
    }
    for (const { layer, el } of controls) {
      if (isChoice(layer)) el.setAttribute("aria-checked", String(checked.has(layer.id)));
      if (layer.enabledBy) {
        const blocked = !enabled.has(layer.enabledBy);
        el.setAttribute("aria-disabled", String(blocked));
        if (el.firstChild instanceof HTMLInputElement) el.firstChild.disabled = blocked;
      }
      if (layer.toggle)
        el.setAttribute("aria-expanded", String(graph.getNode(layer.toggle)?.visible === true));
    }
  }

  function build(board) {
    const elements = new Map(),
      controls = [];
    function drawTree(node) {
      const layer = layers.get(node.id);
      const el = draw(node, layer, specs.get(board.id));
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
    if (previews.has(board.id)) root.dataset.preview = "";
    refresh(controls);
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
    caption.innerHTML = `<span>${String(index + 1).padStart(2, "0")}</span><b>${esc(board.name)}</b>`;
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

  // The scene graph owns the geometry. Redrawing one changed board leaves
  // every other board (including its inputs and focus) untouched.
  function replaceBoard(id) {
    const entry = mounted.get(id);
    const index = boards.findIndex((board) => board.id === id);
    if (!entry || index < 0) return;
    const next = entry.root.nextSibling;
    unmount(id);
    mount(boards[index], index, next, lastScale);
  }
  // Only the board's own look changed, so its layers keep their elements and
  // the cursor can still see where each of them was.
  function updateBoard(id) {
    const entry = mounted.get(id);
    const board = boards.find((item) => item.id === id);
    if (!entry || !board) return;
    const { root, caption } = entry;
    const next = draw(board, undefined, specs.get(id));
    root.style.cssText = next.style.cssText;
    for (const name of ["data-layout", "data-typeset"]) {
      const value = next.getAttribute(name);
      if (value === null) root.removeAttribute(name);
      else root.setAttribute(name, value);
    }
    caption.style.left = board.x + "px";
    caption.style.top = board.y + "px";
    caption.lastChild.textContent = board.name;
    sizeCaption(caption, board, lastScale);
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
      const el = draw(node, layer);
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
    for (const { elements, controls } of mounted.values()) {
      for (const [id, el] of elements) {
        el.hidden = !graph.getNode(id).visible;
        if (el.firstChild instanceof HTMLInputElement) el.firstChild.value = "";
      }
      refresh(controls);
    }
  }
  for (const layer of layers.values()) if (layer.checked && isChoice(layer)) checked.add(layer.id);

  function activate(event) {
    if (world.inert) return;
    if (event.target instanceof HTMLInputElement) {
      if (event.type === "click" && !event.target.disabled) interacted = true;
      return;
    }
    const el = event.target.closest("[data-layer][role]");
    if (!el || el.getAttribute("aria-disabled") === "true") return;
    const layer = layers.get(el.dataset.layer);
    if (!layer) return;
    event.preventDefault();
    interacted = true;
    const { controls, elements } = mounted.get(el.closest('[data-shape="board"]').dataset.layer);
    if (isChoice(layer)) {
      if (layer.type === "radio") {
        for (const item of controls) {
          if (item.layer.type === "radio" && item.layer.group === layer.group) checked.delete(item.layer.id);
        }
        checked.add(layer.id);
      } else if (!checked.delete(layer.id)) checked.add(layer.id);
    }
    if (layer.toggle && elements.has(layer.toggle)) {
      const target = elements.get(layer.toggle);
      target.hidden = !target.hidden;
      graph.updateNode(layer.toggle, { visible: !target.hidden });
    }
    refresh(controls);
    if (layer.focusBoard) focus(layer.focusBoard);
  }
  world.addEventListener("input", () => {
    interacted = true;
  });
  world.addEventListener("click", activate);
  world.addEventListener("keydown", (event) => {
    if (!event.repeat && event.key === "Enter") activate(event);
  });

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
    preview,
    updateBoard,
    replaceBoard,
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
