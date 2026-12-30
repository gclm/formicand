import { colorToCSS } from "@open-pencil/scene-graph/color";
import { interactions, isChoice } from "./interactions.js";
import {
  designFonts,
  fontBaselineOffset,
  insets,
  serifStack,
  textStyle
} from "../../../src/kit/prototype/layout.ts";
import { designIcon, designIcons } from "./icons.js";
import { browserButton } from "./browser-view.js";
import { surfaceInputs } from "./surface-inputs.js";
import { liveSurfaces } from "./surfaces.js";
import { drawPaints } from "./paints.js";
import { createDesignCursor } from "./design-cursor.js";

// Saved documents above this count are prepared across frames. Complex
// documents use a tighter batch so their opening motion keeps its frame budget.
export const layersPerFrame = 480;
export const smallBatchLayers = 200;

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
    if (layout.gap < 0) {
      // CSS gap clamps negative values. Keep the same signed spacing when a
      // hidden panel changes the set of participating flex children.
      el.dataset.overlap = String(layout.gap);
    } else style.gap = (layout.gap ?? 0) + "px";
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
    style.setProperty("--prototype-leading-x", left + "px");
    style.setProperty("--prototype-leading-y", top + "px");
    style.setProperty("--prototype-margin", [top, right, bottom, left].map((n) => n + "px").join(" "));
  }
  if (spec.position === "absolute") el.dataset.absolute = "";
  if (spec.activeFill) {
    el.dataset.themed = "";
    style.setProperty("--prototype-active", spec.activeFill);
  }
  if (spec.activeColor) {
    el.dataset.activeColor = "";
    style.setProperty("--prototype-active-color", spec.activeColor);
  }
  if (spec.widthMode && spec.widthMode !== "fixed") el.dataset.widthMode = spec.widthMode;
  if (spec.heightMode && spec.heightMode !== "fixed") el.dataset.heightMode = spec.heightMode;
  if (spec.fontFamily === "mono") {
    style.fontFamily = "var(--ui-mono)";
    if (spec.type === "text") {
      style.overflowWrap = "normal";
      if (spec.widthMode === "hug") style.minWidth = "min-content";
    }
  }
  if (spec.fontFamily === "text") style.fontFamily = "var(--ui-text-font)";
  if (spec.fontFamily === "serif") style.fontFamily = serifStack;
  if (
    spec.fontFamily ||
    spec.widthMode ||
    spec.heightMode ||
    spec.lineHeight ||
    spec.letterSpacing !== undefined
  ) {
    const { leading, weight, tracking } = textStyle(spec);
    el.dataset.typeset = "";
    style.fontKerning = designFonts.includes(spec.face) ? "normal" : "none";
    style.fontWeight = spec.fontWeight ?? weight;
    style.lineHeight = leading + "px";
    style.letterSpacing = tracking + "px";
    if (spec.widthMode === "hug" && spec.type !== "text") style.whiteSpace = "pre";
  }
}

function draw(node, layer, board, media, live) {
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
  if (node.flipX || node.flipY || node.rotation) {
    style.transformOrigin = "center";
    // SceneGraph reflects the rotated axes. CSS individual transforms
    // rotate the reflected axes, so a single reflection reverses the angle.
    if (node.flipX || node.flipY) style.scale = (node.flipX ? -1 : 1) + " " + (node.flipY ? -1 : 1);
    if (node.rotation) style.rotate = (node.flipX !== node.flipY ? -node.rotation : node.rotation) + "deg";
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
      const glyphs = [designIcon(layer)];
      if (layer.activeIcon) {
        const active = designIcon({
          ...designIcons.resolve(layer.activeIcon, layer.library),
          weight: layer.weight
        });
        glyphs[0].dataset.expanded = "false";
        active.dataset.expanded = "true";
        active.setAttribute("hidden", "");
        glyphs.push(active);
      }
      if (node.text) {
        const label = document.createElement("span");
        label.textContent = node.text;
        el.append(label);
      }
      if (layer.iconPosition === "left") el.prepend(...glyphs);
      else el.append(...glyphs);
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
  if (type === "text" || type === "button") {
    const baseline = fontBaselineOffset(spec);
    if (baseline)
      for (const label of el.children)
        if (label.tagName === "SPAN") label.style.transform = `translateY(${baseline}px)`;
  }
  drawPaints(el, spec, media, live);
  if (live && spec.browserUrl) el.append(browserButton(spec.browserUrl));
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
  if (board.flipX || board.flipY) {
    // Apply the reflection inside the translation, keeping its center fixed.
    replica.style.scale = "none";
    replica.style.transform += ` scale(${board.flipX ? -1 : 1},${board.flipY ? -1 : 1})`;
  }
}

// A tiny subset of the scene drawn with the normal layer renderer. Ancestor
// frames stay in place so nesting, clipping, rotation and saved layout
// coordinates behave like the real canvas.
export function createLightPreview(scene, selected) {
  const { graph, specs } = scene;
  const container = document.createElement("div");
  container.className = "prototype-preview";
  container.setAttribute("aria-hidden", "true");
  container.inert = true;
  const media = scene.doc.media;
  for (const board of scene.doc.boards) {
    const boardNode = graph.getNode(board.id);
    if (!boardNode || !boardNode.visible) continue;
    if (!selected.has(board.id) && !board.layers.some((layer) => selected.has(layer.id))) continue;
    const byId = new Map(board.layers.map((layer) => [layer.id, layer]));
    const included = new Set();
    for (const id of selected) {
      if (!byId.has(id)) continue;
      for (let layer = byId.get(id); layer; layer = byId.get(layer.parent)) {
        if (included.has(layer.id)) break;
        included.add(layer.id);
      }
    }
    const spec = specs.get(board.id);
    const root = draw(boardNode, undefined, spec, media);
    root.removeAttribute("data-layer");
    root.hidden = false;
    container.append(root);
    const elements = new Map([[board.id, root]]);
    for (const layer of board.layers) {
      if (!included.has(layer.id)) continue;
      const node = graph.getNode(layer.id);
      const parent = elements.get(layer.parent ?? board.id);
      if (!node || !parent) continue;
      const el = draw(node, layer, spec, media);
      el.removeAttribute("data-layer");
      el.hidden = false;
      elements.set(layer.id, el);
      parent.append(el);
    }
  }
  return container;
}

// The parsed asset belongs to one saved revision. Reuse its decoded face
// while that document is kept, but register it only while a view is open.
const embeddedFonts = new WeakMap();
function embeddedFont(asset) {
  const cached = embeddedFonts.get(asset);
  if (cached) return cached;
  const { face, data, weight } = asset;
  const encoded = data.slice(data.indexOf(",") + 1);
  const bytes = Uint8Array.fromBase64
    ? Uint8Array.fromBase64(encoded)
    : Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  const font = new FontFace(face, bytes, { weight: String(weight) });
  embeddedFonts.set(asset, font);
  font.loaded.catch((error) => {
    embeddedFonts.delete(asset);
    console.warn("Invalid embedded font", error.name);
  });
  return font;
}

export function mountScene(
  world,
  scene,
  focus,
  signal,
  { panWithSpace = false, drawingArea, preparing = false } = {}
) {
  const { graph, boards, layers, specs } = scene;
  let preparingLayers = Boolean(preparing);
  let queuedPaint;
  const fonts = new Map();
  function syncFonts() {
    const active = new Set();
    for (const asset of scene.doc.fonts ?? []) {
      const { face } = asset;
      active.add(face);
      if (fonts.has(face)) continue;
      const loaded = embeddedFont(asset);
      fonts.set(face, loaded);
      document.fonts.add(loaded);
    }
    for (const [name, font] of fonts)
      if (!active.has(name)) {
        document.fonts.delete(font);
        fonts.delete(name);
      }
  }
  syncFonts();
  signal.addEventListener(
    "abort",
    () => {
      for (const font of fonts.values()) document.fonts.delete(font);
      fonts.clear();
    },
    { once: true }
  );
  const mounted = new Map();
  const live = drawingArea ? liveSurfaces(world, signal) : undefined;
  const inputs = surfaceInputs(scene, live, signal);
  function resample() {
    for (const { root } of mounted.values()) inputs.schedule(root);
  }
  const opening = new Set();
  const fields = new Map();
  const revealed = new Set();
  const cursor = createDesignCursor(world, (id) => mounted.get(id)?.root, signal, drawingArea);
  let finishing = false,
    restoreFocus,
    lastView,
    lastScale,
    designing;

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
    onInteract() {
      halt();
      resample();
    }
  });

  function startBoard(board, animations) {
    const elements = new Map(),
      controls = [];
    const spec = specs.get(board.id);
    const root = draw(board, undefined, spec, scene.doc.media, animations);
    elements.set(board.id, root);
    if (revealed.has(board.id)) root.hidden = false;
    function append(layer) {
      const node = graph.getNode(layer.id);
      const parent = elements.get(node.parentId);
      const el = draw(node, layer, spec, scene.doc.media, animations);
      elements.set(node.id, el);
      if (revealed.has(node.id)) el.hidden = false;
      if (isChoice(layer) || layer.enabledBy || layer.toggle) controls.push({ layer, el });
      if (layer.type === "input") {
        const value = fields.get(node.id);
        if (value) {
          el.firstChild.value = value.text;
          el.firstChild.setSelectionRange(value.start, value.end, value.direction);
        }
      }
      if (parent.hasAttribute("data-overlap"))
        el.style.setProperty("--prototype-gap", parent.dataset.overlap + "px");
      parent.append(el);
    }
    function finish() {
      refresh(controls);
      reflow(root, elements);
      return { root, elements, controls };
    }
    return { root, append, finish };
  }

  function build(board, animations) {
    const entry = startBoard(board, animations);
    // Validated documents list parents before children, in stacking order.
    for (const layer of specs.get(board.id).layers) entry.append(layer);
    return entry.finish();
  }

  // Let layout run between batches, even for a single very long artboard.
  // The normal first paint will position the captions and fit the camera.
  async function prepare(nextFrame, batch = layersPerFrame) {
    let count = 0;
    let start = performance.now();
    for (const board of boards) {
      const entry = startBoard(board, live);
      const caption = createCaption();
      world.append(caption, entry.root);
      for (const layer of specs.get(board.id).layers) {
        entry.append(layer);
        if (++count >= batch || performance.now() - start > 3) {
          await nextFrame();
          count = 0;
          start = performance.now();
        }
      }
      mounted.set(board.id, { ...entry.finish(), caption });
      inputs.schedule(entry.root);
    }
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
    if (live) for (const el of entry.elements.values()) live.remove(el);
    inputs.cancel(entry.root);
    entry.caption.remove();
    entry.root.remove();
    mounted.delete(id);
  }

  function sizeCaption(caption, board, scale) {
    const width = Math.floor(board.width * scale);
    const hide = !board.visible || width < 64;
    if (caption.hidden !== hide) caption.hidden = hide;
    if (!caption.hidden) {
      caption.style.maxWidth = width + "px";
      caption.style.scale = String(1 / scale);
    }
  }
  function mark(id, fresh) {
    if (fresh) {
      opening.add(id);
      if (opening.size > 1) return;
    }
    if (id === designing) return;
    mounted.get(designing)?.root.removeAttribute("data-designing");
    designing = id;
    mounted.get(id)?.root.setAttribute("data-designing", "");
  }
  function complete() {
    // Initial fit and a change in board count both mount on the next paint.
    finishing = opening.size > 0;
    if (finishing) return;
    if (mounted.has(designing)) cursor.finish(designing);
    cursor.leave();
    mark();
  }
  // An interrupted design shows its current state at once. A delivered one
  // lets the cursor finish what it holds before it goes.
  function halt() {
    finishing = false;
    opening.clear();
    cursor.clear();
    mark();
  }
  let layoutChanged = true,
    multiplePages;
  function labelBoard(caption, board, index, scale) {
    caption.style.left = board.x + "px";
    caption.style.top = board.y + "px";
    sizeCaption(caption, board, scale);
    const number = String(index + 1).padStart(2, "0");
    const label = multiplePages ? specs.get(board.id)?.pageName + " / " + board.name : board.name;
    if (caption.firstChild.textContent !== number) caption.firstChild.textContent = number;
    if (caption.lastChild.textContent !== label) caption.lastChild.textContent = label;
  }
  function updateBoard(board, resizeOnly) {
    const entry = mounted.get(board.id);
    if (!entry) return;
    if (resizeOnly) place(entry.root.style, board);
    else {
      live?.remove(entry.root);
      const root = draw(board, undefined, specs.get(board.id), scene.doc.media, live);
      for (const child of [...entry.root.children]) if (child.dataset.layer) root.append(child);
      if (board.id === designing) root.setAttribute("data-designing", "");
      inputs.cancel(entry.root);
      entry.root.replaceWith(root);
      entry.root = root;
      entry.elements.set(board.id, root);
    }
    inputs.schedule(entry.root);
  }
  function createCaption() {
    const caption = document.createElement("div");
    caption.className = "prototype-caption";
    caption.innerHTML = "<span></span><b></b>";
    return caption;
  }
  function mount(board, index, next, scale) {
    const entry = build(board, live);
    const caption = createCaption();
    labelBoard(caption, board, index, scale);
    if (board.id === designing) entry.root.setAttribute("data-designing", "");
    world.insertBefore(caption, next);
    world.insertBefore(entry.root, next);
    mounted.set(board.id, { ...entry, caption });
    inputs.schedule(entry.root);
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
  function paint(rect, scale, fittingAll = false) {
    // While the lightweight preview is on screen the real layers prepare in
    // batches. The viewport still positions the world; mounting waits for the
    // single switch after the panel motion has settled.
    if (preparingLayers) {
      queuedPaint = [rect, scale, fittingAll];
      return;
    }
    // During a fit, every board will be in view. Mount the new ones now so
    // their opening stroke isn't consumed before they reach the viewport.
    const virtual = boards.length > 8 && !fittingAll;
    cursor.zoom(scale);
    if (!virtual && scale === lastScale && !layoutChanged) return;
    if (layoutChanged) multiplePages = new Set(boards.map((b) => specs.get(b.id)?.pageId)).size > 1;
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
      const next = previous ? previous.nextSibling : world.firstChild;
      if (!entry) {
        previous = mount(board, index, next, scale);
      } else {
        if (layoutChanged) {
          if (entry.caption !== next) {
            world.insertBefore(entry.caption, next);
            world.insertBefore(entry.root, next);
          }
          labelBoard(entry.caption, board, index, scale);
        } else if (lastScale !== scale) sizeCaption(entry.caption, board, scale);
        previous = entry.root;
      }
    }
    layoutChanged = false;
    // Only the boards mounted for this save participate. Panning back later
    // or reopening a saved camera must not replay the original drawing.
    if (opening.size) {
      cursor.open(Array.from(opening, (id) => mounted.get(id)).filter(Boolean));
      opening.clear();
      if (finishing) complete();
    }
    lastView = rect;
    lastScale = scale;
  }

  // The graph has already accepted these layers. A frame can collect many
  // tokens; insert just its new elements and refresh controls once per board.
  function updateLayers(board, edits, before = new Map()) {
    const entry = mounted.get(board);
    const motion =
      entry &&
      cursor.capture(board, entry.elements, edits, (id) => entry.elements.get(graph.getNode(id)?.parentId));
    for (const [id, kind] of edits) {
      const layer = layers.get(id);
      if (kind === "geometry" || kind === "move") {
        const el = entry?.elements.get(id);
        if (el) place(el.style, graph.getNode(id));
        continue;
      }
      const old = entry?.elements.get(id);
      const index = old ? entry.controls.findIndex((item) => item.layer.id === id) : -1;
      const previous = index >= 0 ? entry.controls[index].layer : undefined;
      if (!layer || !isChoice(layer)) checked.delete(id);
      else if (!previous || previous.checked !== layer.checked) {
        if (layer.checked) checked.add(id);
        else checked.delete(id);
      }
      if (!layer) fields.delete(id);
      if (!entry) continue;
      const { elements, controls } = entry;
      if (old) {
        if (index >= 0) controls.splice(index, 1);
        live?.remove(old);
        elements.delete(id);
      }
      const node = graph.getNode(id);
      if (!node || !layer) {
        old?.remove();
        continue;
      }
      const parent = elements.get(node.parentId);
      if (!parent) continue;
      const el = draw(node, layer, undefined, scene.doc.media, live);
      elements.set(id, el);
      if (isChoice(layer) || layer.enabledBy || layer.toggle) controls.push({ layer, el });
      if (old) {
        if (layer.type === "input") el.firstChild.value = old.firstChild.value;
        for (const child of [...old.children]) if (child.dataset.layer) el.append(child);
        old.replaceWith(el);
      } else parent.append(el);
      if (kind) motion?.add(id, el, kind === "change" ? old : undefined);
    }
    if (!entry) return;
    for (const [id, sibling] of before) {
      const next = entry.elements.get(sibling);
      next.parentElement.insertBefore(entry.elements.get(id), next);
    }
    motion?.commit();
    refresh(entry.controls);
    inputs.schedule(entry.root);
  }

  function reset() {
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
      inputs.schedule(root);
    }
  }
  function reveal(id) {
    const wasRevealed = revealed.size;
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
    if (wasRevealed || revealed.size) resample();
  }

  function thumbnail(board) {
    const current = mounted.get(board.id)?.root;
    // cloneNode does not copy a pending symbol's load callback.
    const ready =
      current && !current.hasAttribute("data-sampling") && !current.querySelector("[data-pending-icon]");
    const replica = ready ? current.cloneNode(true) : build(board).root;
    if (!ready) inputs.schedule(replica);
    replica.inert = true;
    replica.removeAttribute("data-layer");
    replica.removeAttribute("data-arrival");
    for (const node of replica.querySelectorAll("[data-still]")) node.style.display = "";
    for (const node of replica.querySelectorAll("[data-design-effect],[data-live]")) node.remove();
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
    prepare,
    finishPreparation() {
      if (!preparingLayers) return;
      preparingLayers = false;
      const queued = queuedPaint;
      queuedPaint = undefined;
      if (queued) paint(...queued);
    },
    ready: inputs.ready,
    async prepareHidden() {
      for (const { root } of mounted.values())
        if (root.querySelector("[hidden][data-sampler], [hidden] [data-sampler]"))
          inputs.schedule(root, true);
      await inputs.ready();
    },
    resample,
    syncFonts,
    updateBoard,
    updateLayers,
    dropBoard: unmount,
    boardsChanged() {
      layoutChanged = true;
    },
    mark,
    complete,
    halt,
    reset,
    thumbnail,
    reveal,
    get virtual() {
      return boards.length > 8;
    }
  };
}
