import { visualBounds } from "../../../src/kit/prototype/visual-bounds.js";
import { reducedMotion } from "../ui/motion.js";
import { ui } from "../ui/language.js";

export function envelope(boards) {
  boards = boards.filter((b) => b.visible !== false);
  if (!boards.length) return { x: 0, y: 0, width: 1, height: 1 };
  const x = Math.min(...boards.map((b) => b.x));
  const y = Math.min(...boards.map((b) => b.y));
  const right = Math.max(...boards.map((b) => b.x + b.width));
  const bottom = Math.max(...boards.map((b) => b.y + b.height));
  return { x, y, width: right - x, height: bottom - y };
}

const clamp = (v, low, high) => Math.min(high, Math.max(low, v));
const middle = (rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
const minZoom = 0.00005;
const maxZoom = 8;
export function localBox(rect, board) {
  return { x: rect.x - board.x, y: rect.y - board.y, width: rect.width, height: rect.height };
}
export function selectionBox(start, end, board) {
  const x = clamp(end.x, board.x, board.x + board.width);
  const y = clamp(end.y, board.y, board.y + board.height);
  return {
    x: Math.min(x, start.x),
    y: Math.min(y, start.y),
    width: Math.abs(x - start.x),
    height: Math.abs(y - start.y)
  };
}
export function screenBox(el, box) {
  el.style.transform = `translate(${box.x}px,${box.y}px)`;
  el.style.width = box.width + "px";
  el.style.height = box.height + "px";
}

function createMap(root, boards, all, center, signal) {
  const map = root.querySelector(".prototype-map");
  let scale, x, y;
  const px = (wx) => 54 + (wx - x) * scale;
  const py = (wy) => 48 + (wy - y) * scale;
  const rect = (board) =>
    `<rect x="${px(board.x)}" y="${py(board.y)}" width="${board.width * scale}" height="${board.height * scale}" rx="2"/>`;
  map.innerHTML = `<svg viewBox="0 0 108 96" aria-hidden="true"><rect class="prototype-map-view" rx="4"/><g></g></svg>`;
  const view = map.querySelector(".prototype-map-view");
  const spots = map.querySelector("g:last-child");
  function update() {
    scale = Math.min(92 / all.width, 78 / all.height);
    ({ x, y } = middle(all));
    while (view.previousSibling) view.previousSibling.remove();
    view.insertAdjacentHTML(
      "beforebegin",
      boards
        .filter((b) => b.visible !== false)
        .map(rect)
        .join("")
    );
  }
  update();
  function drag(event) {
    const box = map.querySelector("svg").getBoundingClientRect();
    center({
      x: x + (((event.clientX - box.left) / box.width) * 108 - 54) / scale,
      y: y + (((event.clientY - box.top) / box.height) * 96 - 48) / scale
    });
  }
  map.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0) return;
      map.setPointerCapture(event.pointerId);
      event.preventDefault();
      drag(event);
    },
    { signal }
  );
  map.addEventListener(
    "pointermove",
    (event) => {
      if (map.hasPointerCapture(event.pointerId)) drag(event);
    },
    { signal }
  );
  return {
    update,
    show(rect) {
      // On a small canvas a locator for boards already in view would cover the design.
      map.toggleAttribute(
        "data-overview",
        rect.x <= all.x &&
          rect.y <= all.y &&
          rect.x + rect.width >= all.x + all.width &&
          rect.y + rect.height >= all.y + all.height
      );
      const left = clamp(px(rect.x), 2, 106),
        top = clamp(py(rect.y), 2, 94);
      const right = clamp(px(rect.x + rect.width), 2, 106),
        bottom = clamp(py(rect.y + rect.height), 2, 94);
      view.setAttribute("x", left);
      view.setAttribute("y", top);
      view.setAttribute("width", right - left);
      view.setAttribute("height", bottom - top);
    },
    dots(boxes) {
      spots.innerHTML = boxes
        .map((box) => `<circle cx="${px(box.x + box.width / 2)}" cy="${py(box.y)}" r="2.4"/>`)
        .join("");
    }
  };
}

// There is just one camera for all artboards. Keep annotations in screen
// space so that numbers and the editor remain readable at every zoom level.
export function createViewport(
  root,
  { boards, graph, page },
  { signal, onView, onSelect, canSelect, camera, field }
) {
  const canvas = root.querySelector(".prototype-canvas");
  const stage = canvas.parentElement;
  const cover = field?.querySelector(".work-field-cover");
  const world = root.querySelector(".prototype-world");
  const hover = root.querySelector(".prototype-hover");
  const zoomLabel = root.querySelector("[data-studio-zoom]");
  const all = envelope(boards);
  // Keep the saved camera's dimensions until the first layout. Measuring
  // during mounting would force a reflow while the split panel is moving.
  let width = camera?.width ?? 0,
    height = camera?.height ?? 0,
    measured = false;
  let x = 0,
    y = 0,
    k = 1,
    autoFit = all,
    frame,
    drag,
    space = false,
    spaceTarget;
  const touches = new Map();
  const map = createMap(root, boards, all, center, signal);
  const toWorld = (p) => ({ x: (p.x - x) / k, y: (p.y - y) / k });
  const project = (r) => ({ x: x + r.x * k, y: y + r.y * k, width: r.width * k, height: r.height * k });
  function local(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  let drawnScale, step, tween, extension, mirror;
  const visibleRect = (tx, ty, scale) => ({
    x: -tx / scale,
    y: -ty / scale,
    width: width / scale,
    height: height / scale
  });
  function paint(time) {
    frame = undefined;
    if (!measured) return;
    if (tween) {
      const t = reducedMotion() ? 1 : 1 - (1 - clamp((time - tween.start) / 180, 0, 1)) ** 3;
      x = tween.x + (tween.tx - tween.x) * t;
      y = tween.y + (tween.ty - tween.y) * t;
      k = tween.k + (tween.tk - tween.k) * t;
      if (t < 1) invalidate();
      else tween = undefined;
    }
    const rect = visibleRect(x, y, k);
    // Draw into the margin too, but keep fit, hit testing and the minimap
    // relative to the unobstructed viewport.
    const extra = (extension?.x ?? 0) / k;
    onView(
      extra ? { ...rect, x: rect.x - extra, width: rect.width + extra } : rect,
      k,
      !!tween && autoFit === all
    );
    const transform = `translate(${x}px, ${y}px) scale(${k})`;
    world.style.transform = transform;
    if (mirror) mirror.style.transform = transform;
    // Pan by moving the surface. Replacing the dock text on each pointer
    // event would lay out the toolbar again, even with an unchanged scale.
    if (drawnScale !== k) {
      drawnScale = k;
      step = 18 * 2 ** (Math.log2(k) - Math.round(Math.log2(k)));
      canvas.style.backgroundSize = `${step}px ${step}px`;
      const text = (k < 0.01 ? Number((k * 100).toPrecision(2)) : Math.round(k * 100)) + "%";
      if (zoomLabel.textContent !== text) zoomLabel.textContent = text;
    }
    canvas.style.backgroundPosition = `${x % step}px ${y % step}px`;
    map.show(rect);
  }
  function invalidate() {
    if (!hover.hidden) hover.hidden = true;
    frame ??= requestAnimationFrame(paint);
  }
  function center(point) {
    tween = undefined;
    autoFit = undefined;
    x = width / 2 - point.x * k;
    y = (height - 25) / 2 - point.y * k;
    invalidate();
  }
  function fit(box = all, smooth = false) {
    // A review or a live save may change the target before the first resize.
    if (!measured) {
      autoFit = box;
      return;
    }
    const before = { x, y, k };
    k = clamp(
      Math.min(Math.max(width - 74, 100) / box.width, Math.max(height - 150, 100) / box.height),
      minZoom,
      box === all ? 1 : 1.5
    );
    center(middle(box));
    autoFit = box;
    if (smooth && !reducedMotion() && (k !== before.k || x !== before.x || y !== before.y)) {
      tween = { ...before, tx: x, ty: y, tk: k, start: performance.now() };
      ({ x, y, k } = before);
    }
  }
  function zoom(next, anchor = { x: width / 2, y: height / 2 }) {
    tween = undefined;
    const fixed = toWorld(anchor);
    k = clamp(next, minZoom, maxZoom);
    x = anchor.x - fixed.x * k;
    y = anchor.y - fixed.y * k;
    autoFit = undefined;
    invalidate();
  }
  function pan(dx, dy) {
    tween = undefined;
    autoFit = undefined;
    x += dx;
    y += dy;
    invalidate();
  }
  function measure() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    // Keep fit and pointer coordinates relative to the unobstructed canvas.
    const prior = extension?.x;
    if (field) {
      const inset = parseFloat(getComputedStyle(root.parentElement).paddingLeft);
      const sheet = field.getBoundingClientRect();
      const view = !inset && sheet.width && canvas.getBoundingClientRect();
      if (inset) extension = { x: inset, y: 0 };
      else if (view && view.left <= sheet.right)
        extension = { x: view.left - sheet.left, y: view.top - sheet.top };
      else extension = undefined;
      if (extension) root.dataset.grid = inset ? "rail" : "directory";
      else delete root.dataset.grid;
      field.toggleAttribute("data-grid", root.dataset.grid === "directory");
      if (extension) {
        stage.style.setProperty("--canvas-left", -extension.x + "px");
        stage.style.setProperty("--canvas-top", -extension.y + "px");
      } else if (prior) {
        stage.style.removeProperty("--canvas-left");
        stage.style.removeProperty("--canvas-top");
      }
    }
    if (w && h && (!measured || w !== width || h !== height)) {
      const dx = (w - width) / 2,
        dy = (h - height) / 2;
      width = w;
      height = h;
      measured = true;
      if (autoFit) fit(autoFit);
      else pan(dx, dy);
      // The panel may already be moving. Put the camera in its final position
      // before the first visible frame, without an extra frame at the old scale.
      cancelAnimationFrame(frame);
      paint();
    } else if (prior !== extension?.x && step) invalidate();
    const directory = root.dataset.grid === "directory" && { cover, width: extension.x };
    return { world, x, y, k, directory };
  }
  const resize = new ResizeObserver(measure);
  resize.observe(canvas);
  if (field) resize.observe(field);

  // A wheel gesture inside this surface must not also scroll the conversation
  // or trigger browser zoom. The visual updates are batched in invalidate().
  canvas.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
      if (event.ctrlKey || event.metaKey) {
        // Chromium sends small continuous Ctrl+wheel deltas for trackpad pinch.
        // A conventional wheel notch can arrive as 100/120 px or a few lines.
        const delta = event.deltaY * unit;
        const discrete = event.deltaMode !== 0 || Math.abs(delta) >= 50;
        const factor = discrete ? 1.2 ** -Math.sign(delta) : Math.exp(-delta * 0.008);
        zoom(k * factor, local(event));
      } else {
        pan(
          -unit * (event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX),
          -unit * (event.shiftKey ? 0 : event.deltaY)
        );
      }
    },
    { passive: false, signal }
  );

  function hit(point) {
    const board = boards.findLast(
      (b) =>
        b.visible !== false &&
        point.x >= b.x &&
        point.y >= b.y &&
        point.x <= b.x + b.width &&
        point.y <= b.y + b.height
    );
    if (!board) return;
    const leaf = graph.hitTestDeep(point.x, point.y, page.id);
    const node = leaf && graph.isWithin(leaf.id, board.id) ? leaf : board;
    return { board, node, box: visualBounds(graph, node.id) };
  }
  function highlight(box, region) {
    hover.hidden = false;
    hover.classList.toggle("is-region", region);
    screenBox(hover, project(box));
  }
  function cursor() {
    canvas.classList.toggle("is-panning", drag?.kind === "pan");
    canvas.classList.toggle("can-pan", space);
  }
  function spaceKey(event) {
    if (event.code !== "Space" && event.key !== " ") return;
    if (event.type === "keydown") {
      if (event.target.closest?.("textarea,input,[contenteditable]")) return;
      if (!root.contains(document.activeElement) && !canvas.matches(":hover")) return;
      const control = world.contains(event.target) && event.target.matches?.("[data-layer][role]");
      if (!control && event.target.matches?.("button:focus-visible,[role]:focus-visible")) return;
      event.preventDefault();
      if (event.repeat) return;
      // Like a native button, activate once on release. A drag consumes
      // Space for panning, even if the previous click focused a switch.
      spaceTarget = control ? event.target : undefined;
      space = true;
    } else {
      const target = spaceTarget;
      spaceTarget = undefined;
      space = false;
      if (target === event.target && !world.inert) target.click();
    }
    cursor();
  }
  window.addEventListener("keydown", spaceKey, { signal });
  window.addEventListener("keyup", spaceKey, { signal });
  window.addEventListener(
    "blur",
    () => {
      space = false;
      spaceTarget = undefined;
      drag = undefined;
      touches.clear();
      cursor();
    },
    { signal }
  );
  function gesture() {
    const [a, b] = touches.values();
    return {
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    };
  }
  canvas.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button > 1) return;
      spaceTarget = undefined;
      const p = local(event);
      if (event.pointerType === "touch") {
        touches.set(event.pointerId, p);
        if (touches.size === 2) {
          for (const id of touches.keys()) canvas.setPointerCapture(id);
          drag = { kind: "pinch", ...gesture() };
          hover.hidden = true;
          return;
        }
      }
      if (drag) return;
      const pos = toWorld(p);
      const target = hit(pos);
      const mode = root.dataset.mode;
      const pan = space || event.button === 1 || mode === "pan" || mode === "history" || !target;
      if (!pan && mode === "play") return;
      event.preventDefault();
      if (!pan && !canSelect()) return;
      canvas.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, kind: pan ? "pan" : "select", pos, p, target };
      hover.hidden = true;
      cursor();
    },
    { signal }
  );
  canvas.addEventListener(
    "pointermove",
    (event) => {
      const p = local(event);
      if (touches.has(event.pointerId)) touches.set(event.pointerId, p);
      if (drag?.kind === "pinch" && touches.size === 2) {
        const next = gesture();
        zoom((k * next.distance) / drag.distance, drag.center);
        pan(next.center.x - drag.center.x, next.center.y - drag.center.y);
        drag = { kind: "pinch", ...next };
        return;
      }
      if (!drag) {
        if ((root.dataset.mode !== "comment" && root.dataset.mode !== "inspect") || space) {
          hover.hidden = true;
          return;
        }
        const target = hit(toWorld(p));
        if (target) highlight(target.box, false);
        else hover.hidden = true;
        return;
      }
      if (drag.id !== event.pointerId) return;
      const dx = p.x - drag.p.x,
        dy = p.y - drag.p.y;
      if (drag.kind === "pan") {
        if (dx || dy) pan(dx, dy);
        drag.p = p;
      } else if (root.dataset.mode === "inspect" && (Math.hypot(dx, dy) > 5 || drag.offset)) {
        drag.offset = { x: Math.round(dx / k), y: Math.round(dy / k) };
        const box = drag.target.box;
        highlight({ ...box, x: box.x + drag.offset.x, y: box.y + drag.offset.y }, false);
      } else if (root.dataset.mode === "comment" && (Math.hypot(dx, dy) > 5 || drag.box)) {
        drag.box = selectionBox(drag.pos, toWorld(p), drag.target.board);
        highlight(drag.box, true);
      }
    },
    { signal }
  );
  function finish(event) {
    touches.delete(event.pointerId);
    if (!drag || (drag.kind !== "pinch" && event.pointerId !== drag.id)) return;
    const done = drag;
    drag = undefined;
    hover.hidden = true;
    cursor();
    if (done.kind !== "select" || event.type !== "pointerup") return;
    const { board, node, box } = done.target;
    const region = done.box && done.box.width * k >= 3 && done.box.height * k >= 3;
    onSelect(
      {
        boardId: board.id,
        board: board.name,
        layerId: region ? undefined : node.id,
        target: region ? ui("框选区域") : node.name,
        bounds: localBox(region ? done.box : box, board)
      },
      { extend: event.shiftKey, offset: done.offset }
    );
  }
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
    canvas.addEventListener(event, finish, { signal });
  canvas.addEventListener(
    "pointerleave",
    () => {
      if (!drag) hover.hidden = true;
    },
    { signal }
  );
  signal.addEventListener(
    "abort",
    () => {
      resize.disconnect();
      field?.removeAttribute("data-grid");
      cancelAnimationFrame(frame);
    },
    { once: true }
  );
  if (camera && !camera.fitAll && !camera.focused) {
    ({ x, y, k } = camera);
    autoFit = undefined;
  } else if (camera?.focused) fit(boards.find((b) => b.id === camera.focused));
  return {
    fit,
    measure,
    // Position the world synchronously before a preview hands over to the
    // real canvas in the same frame.
    repaint() {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
        frame = undefined;
      }
      paint(performance.now());
    },
    mirror(element) {
      mirror = element;
      if (element && measured) element.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
    },
    // A save can start drawing before the first frame of an automatic fit.
    // Choose the tips that will be visible when the camera lands.
    drawingArea() {
      return tween
        ? { rect: visibleRect(tween.tx, tween.ty, tween.tk), scale: tween.tk }
        : { rect: visibleRect(x, y, k), scale: k };
    },
    boardsChanged(follow = false) {
      const hadBoards = all.width > 1 || all.height > 1;
      Object.assign(all, envelope(boards));
      map.update();
      // A fitted view follows an extended board or a new board. Manual pan
      // and zoom clear autoFit until the user explicitly fits again.
      if (autoFit && !drag) {
        const target = autoFit === all ? all : boards.find((b) => b.id === autoFit.id);
        fit(target, follow && hadBoards);
      } else invalidate();
    },
    snapshot: () => ({ x, y, k, width, height, fitAll: autoFit === all, focused: autoFit?.id }),
    get moving() {
      return Boolean(drag) || touches.size > 0;
    },
    focus: (id) => fit(boards.find((b) => b.id === id)),
    project,
    get focused() {
      return autoFit?.id;
    },
    zoomBy: (factor) => zoom(k * factor),
    resetZoom: () => zoom(1),
    dots: map.dots,
    clearHover: () => {
      hover.hidden = true;
    }
  };
}
