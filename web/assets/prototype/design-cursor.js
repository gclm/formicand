import { createMotionGroup, onMotionPreferenceChange, reducedMotion } from "../ui/motion.js";

// Maestro's cursor draws what the stream has already added to the board: it
// taps small layers into place and paints large ones in strokes. The document
// never waits for it. Layers that arrive during a stroke are drawn together
// in the next one, and boards it cannot keep up with simply appear.
const LARGE = 180;
const MAX_TARGETS = 24;
const POINTER =
  '<svg viewBox="0 0 25 25" aria-hidden="true"><defs><linearGradient id="prototype-cursor-fill" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#ff9158"/><stop offset="1" stop-color="#f25918"/></linearGradient></defs><path d="M7 3.5C4.8 2.6 2.6 4.8 3.5 7L8.6 19.6C9.6 22 13 21.9 13.8 19.4L14.7 16.7C15 15.7 15.7 15 16.7 14.7L19.4 13.8C21.9 13 22 9.6 19.6 8.6Z" fill="url(#prototype-cursor-fill)" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>';

const clamp = (v, low, high) => Math.min(high, Math.max(low, v));
const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
const translate = (p) => `${p.x}px ${p.y}px`;
const place = (el) => ({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
// clear() cancels what is playing, which rejects `finished`.
const settled = (motion) => Promise.allSettled([motion.finished]);
function after(motion, done) {
  motion.finished.then(done, done);
}

// Judged by what draw() wrote: a frame that just arranges its children has nothing to show.
function painted(el) {
  const { background, backgroundImage, boxShadow, outlineStyle } = el.style;
  return Boolean(
    background ||
    backgroundImage ||
    boxShadow ||
    outlineStyle ||
    el.querySelector(":scope > :not([data-layer], [data-design-effect])")
  );
}
function inkOf({ style }) {
  return style.backgroundColor || style.backgroundImage.match(/#\w+|rgba?\([^)]*\)/)?.[0] || style.color;
}

// A hand moves in a shallow arc, quick in the middle.
function arc(from, to, bend) {
  const dx = to.x - from.x,
    dy = to.y - from.y,
    d = Math.hypot(dx, dy) || 1;
  const h = Math.min(bend, d * 0.36) * (dx < 0 ? 1 : -1);
  const mx = (from.x + to.x) / 2 - (dy / d) * h,
    my = (from.y + to.y) / 2 + (dx / d) * h;
  return Array.from({ length: 15 }, (_, i) => {
    const u = ease(i / 14),
      v = 1 - u;
    return {
      translate: translate({
        x: v * v * from.x + 2 * u * v * mx + u * u * to.x,
        y: v * v * from.y + 2 * u * v * my + u * u * to.y
      })
    };
  });
}

// Rows alternate direction like a brush. `cover` is the painted part, `rest`
// what the brush has not reached; the margins keep the layer's shadow.
function strokes(rows, slant) {
  const cover = [],
    rest = [];
  for (let i = 0; i < rows; i++) {
    const [a, b] = i % 2 ? [125, -25] : [-25, 125];
    const y0 = i ? (100 * i) / rows : -25,
      y1 = i === rows - 1 ? 140 : (100 * (i + 1)) / rows;
    const ends = i % 2 ? [100 + slant, -slant] : [-slant, 100 + slant];
    for (const [j, x] of ends.entries()) {
      const top = `${x + slant}% ${y0}%`,
        bottom = `${x - slant}% ${y1}%`,
        offset = (i + j) / rows;
      cover.push({
        offset,
        clipPath: `polygon(${a}% -25%,${b}% -25%,${b}% ${y0}%,${top},${bottom},${a}% ${y1}%)`
      });
      rest.push({
        offset,
        clipPath: `polygon(${top},${b}% ${y0}%,${b}% 140%,${a}% 140%,${a}% ${y1}%,${bottom})`
      });
    }
  }
  return { cover, rest };
}

export function createDesignCursor(world, rootOf, signal) {
  const tasks = [],
    held = new Map(),
    painting = new Set(),
    motions = createMotionGroup();
  const { play } = motions;
  let el, arrow, dab, ring, at;
  let k = 1,
    epoch = 0,
    running = false;

  const active = () => !reducedMotion() && !document.hidden;
  function box(node) {
    const rect = place(node);
    for (let p = node.offsetParent; p && p !== world; p = p.offsetParent) {
      rect.x += p.offsetLeft;
      rect.y += p.offsetTop;
    }
    return rect;
  }
  function release(item) {
    if (held.get(item.id) === item) held.delete(item.id);
    delete item.el.dataset.arrival;
    item.el.style.translate = "";
  }
  function drop(item) {
    release(item);
    item.ghost?.remove();
  }
  function skipPending() {
    for (const { items } of tasks.splice(0)) {
      for (const item of items?.values() ?? []) if (held.get(item.id) === item) drop(item);
    }
  }

  function show(point) {
    if (el) return;
    at = point;
    el = document.createElement("div");
    el.className = "prototype-cursor";
    el.setAttribute("aria-hidden", "true");
    el.innerHTML = `<i></i>${POINTER}<b data-loop-host>Maestro<u></u><u></u><u></u></b>`;
    dab = el.firstChild;
    arrow = dab.nextSibling;
    el.style.translate = translate(at);
    el.style.scale = String(k);
    // Inserting or removing any element re-evaluates the page's :has() rules.
    // One ripple serves every tap.
    ring = document.createElement("div");
    ring.className = "prototype-ripple";
    world.append(ring, el);
    play(el, "fade");
  }
  function travel(to) {
    const distance = clamp(Math.hypot(to.x - at.x, to.y - at.y) / (260 * k), 0.6, 1.4);
    const motion = play(el, "designMove", { frames: arc(at, to, 70 * k), distance });
    at = to;
    el.style.translate = translate(to);
    return settled(motion);
  }
  function remove() {
    el?.remove();
    ring?.remove();
    el = undefined;
  }
  async function hide(_, live) {
    if (!el || tasks.length) return;
    await settled(play(el, "fade", { frames: [{ opacity: 1 }, { opacity: 0 }], fill: "forwards" }));
    if (live()) remove();
  }

  function pop({ item: { el: node, ghost, shell }, r }, order) {
    const base = node.style.opacity || "1";
    if (ghost)
      after(
        play(ghost, "fade", {
          frames: [{ opacity: ghost.style.opacity || "1" }, { opacity: 0 }],
          fill: "forwards"
        }),
        () => ghost.remove()
      );
    const from = shell ? 0.96 : r.w > 90 ? 0.7 : 0.3;
    const frames = [{ transform: `scale(${from})` }, { transform: "none" }];
    if (!shell) {
      frames[0].opacity = 0;
      frames.splice(1, 0, { opacity: base, offset: 0.3 });
    }
    after(play(node, "designPop", { frames, order }), () => {
      node.style.transformOrigin = "";
    });
  }
  function rowsOf({ el: node }, r) {
    const line = node.dataset.shape === "text" ? Number.parseFloat(getComputedStyle(node).lineHeight) : 92;
    return clamp(Math.round(r.h / line), 1, 4);
  }
  function stroke({ item: { el: node, ghost, shell }, r, rows }) {
    const { cover, rest } = strokes(rows, Math.min(16, (900 * k) / r.w));
    const distance = 0.8 + rows * 0.2;
    if (!shell) {
      painting.add(node);
      after(play(node, "designStroke", { frames: cover, distance }), () => painting.delete(node));
    }
    if (ghost)
      after(play(ghost, "designStroke", { frames: rest, distance, fill: "forwards" }), () => ghost.remove());
    return distance;
  }

  async function drawBatch({ items }, live) {
    const fresh = [],
      skipped = [];
    for (const item of items.values()) {
      if (held.get(item.id) !== item) continue;
      const { el: node, ghost, shift } = item;
      const visible = shift || painted(node) || (ghost && painted(ghost));
      (visible && node.isConnected && !node.closest("[hidden]") ? fresh : skipped).push(item);
    }
    // A painted parent brings the children that arrived with it.
    const parents = new Set(fresh.filter((item) => !item.shell && !item.shift).map((item) => item.el));
    let targets = [];
    for (const item of fresh) {
      let p = item.el.parentElement;
      while (p !== world && !parents.has(p)) p = p.parentElement;
      const r = p === world && targets.length < MAX_TARGETS && box(item.el);
      if (r && r.w && r.h) {
        const paint = !item.shift && Math.max(r.w, r.h) >= LARGE;
        const point = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
        targets.push({ item, r, point, rows: paint ? rowsOf(item, r) : 0 });
      } else skipped.push(item);
    }
    for (const item of skipped) drop(item);
    if (!targets.length) return;
    const lead = targets.reduce((a, b) => (b.r.w * b.r.h > a.r.w * a.r.h ? b : a));
    const { r, rows } = lead;
    show({ x: r.x + r.w + 40 * k, y: r.y + r.h + 40 * k });
    const text = lead.item.el.dataset.shape === "text";
    if (rows) lead.point = { x: r.x, y: r.y + r.h / rows / 2 };
    else if (text) lead.point.x = r.x + Math.min(r.w / 2, 70);
    await travel(lead.point);
    if (!live()) return;
    // A layer that changed again on the way belongs to a later stroke.
    for (const { item } of targets) if (!item.el.isConnected) drop(item);
    targets = targets.filter(({ item }) => held.get(item.id) === item);
    if (!targets.includes(lead)) {
      for (const { item } of targets) drop(item);
      return;
    }
    // Starting a motion reads the timing tokens, so write every element first.
    for (const { item, r: rect, point, rows: strokes } of targets) {
      release(item);
      if (!strokes && !item.shift)
        item.el.style.transformOrigin = `${point.x - rect.x}px ${point.y - rect.y}px`;
    }
    let distance = 1;
    for (const [i, target] of targets.entries()) {
      const { el: node, shift } = target.item;
      if (shift) play(node, "move", { frames: [{ translate: translate(shift) }, { translate: "0 0" }] });
      else if (target.rows) {
        const d = stroke(target);
        if (target === lead) distance = d;
      } else pop(target, Math.min(i, 4) / 2);
    }
    if (!rows) {
      ring.style.translate = translate(lead.point);
      ring.style.scale = String(k);
      play(ring, "designRipple");
      await settled(play(arrow, "designPress"));
      return;
    }
    const size = text ? 15 : clamp(r.h / rows / k, 12, 40);
    Object.assign(dab.style, { width: size + "px", height: size + "px", background: inkOf(lead.item.el) });
    play(dab, "designDab", { distance });
    const frames = Array.from({ length: rows + 1 }, (_, i) => ({
      translate: translate({ x: i % 2 ? r.x + r.w : r.x, y: r.y + (r.h / rows) * (Math.max(0, i - 1) + 0.5) })
    }));
    at = { x: rows % 2 ? r.x + r.w : r.x, y: r.y + r.h - r.h / rows / 2 };
    el.style.translate = translate(at);
    await settled(play(el, "designStroke", { frames, distance }));
  }

  async function openBoards({ items }, live) {
    const boards = [];
    for (const item of items.values()) {
      if (item.el.isConnected) boards.push({ item, rect: place(item.el) });
      else drop(item);
    }
    if (!boards.length) return;
    const r = boards[0].rect;
    show({ x: r.x + r.w + 26 * k, y: r.y + r.h / 2 });
    await travel({ x: r.x + 4 * k, y: r.y + 4 * k });
    if (!live()) return;
    for (const { item } of boards) release(item);
    for (const [i, { item, rect }] of boards.entries()) {
      play(item.el, "designOpen", {
        frames: [
          { clipPath: "circle(0 at 0 0)" },
          { clipPath: `circle(${Math.hypot(rect.w, rect.h)}px at 0 0)` }
        ],
        order: Math.min(i, 4),
        fill: "backwards"
      });
    }
    if (!tasks.length) await travel({ x: r.x + r.w * 0.6, y: r.y + r.h / 2 });
  }

  async function finishBoard({ board }, live) {
    const root = rootOf(board);
    if (!root) return;
    const r = place(root);
    show({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
    const from = { x: r.x + r.w * 0.04, y: r.y + r.h * 0.3 },
      to = { x: r.x + r.w, y: r.y + r.h * 0.56 };
    await travel(from);
    if (!live()) return;
    if (root.isConnected) {
      const sheen = document.createElement("div");
      sheen.className = "prototype-sheen";
      sheen.dataset.designEffect = "";
      root.append(sheen);
      after(play(sheen, "designSweep"), () => sheen.remove());
    }
    at = to;
    el.style.translate = translate(to);
    await settled(
      play(el, "designSweep", { frames: [{ translate: translate(from) }, { translate: translate(to) }] })
    );
    if (live() && !tasks.length) await travel({ x: r.x + r.w + 26 * k, y: r.y + r.h / 2 });
  }

  async function run() {
    if (running) return;
    running = true;
    const turn = epoch;
    const live = () => turn === epoch;
    // Let the frame that delivered these layers finish its own writes first.
    await undefined;
    while (live() && tasks.length) {
      const task = tasks.shift();
      await task.play(task, live);
    }
    if (live()) running = false;
  }
  function clear() {
    epoch++;
    running = false;
    tasks.length = 0;
    for (const item of [...held.values()]) drop(item);
    motions.cancel();
    remove();
  }

  const still = () => world.toggleAttribute("data-still", reducedMotion());
  still();
  const unsubscribe = onMotionPreferenceChange((reduce) => {
    still();
    if (reduce) clear();
  });
  signal.addEventListener(
    "abort",
    () => {
      unsubscribe();
      clear();
    },
    { once: true }
  );

  // Read every old position before the board changes and every new one after,
  // so a frame with many layers still measures the page only twice.
  function capture(board, elements, edits, parentOf) {
    if (!active() || ![...edits.values()].some((kind) => kind && kind !== "geometry")) return;
    const root = elements.get(board),
      before = new Map(),
      parents = new Set(),
      moved = new Map(),
      grown = new Map(),
      items = [];
    for (const [id, kind] of edits) {
      const old = elements.get(id);
      if (kind === "change" && old) before.set(id, place(old));
      if (kind === "move" && old && moved.size < MAX_TARGETS) moved.set(old, place(old));
      if (kind !== "new") continue;
      const parent = parentOf(id);
      if (!parent || parents.has(parent)) continue;
      parents.add(parent);
      if (parent.dataset.layout && parent.childElementCount <= 40)
        for (const child of parent.children) if (child.dataset.layer) moved.set(child, place(child));
      for (let p = parent; p !== root; p = p.parentElement) if (painted(p)) grown.set(p, place(p));
    }
    return {
      add(id, node, old) {
        items.push({ id, el: node, old });
      },
      commit() {
        for (const item of items) if (before.has(item.id)) item.now = place(item.el);
        const slides = [];
        for (const [node, was] of moved) {
          if (!node.isConnected) continue;
          const x = was.x - node.offsetLeft,
            y = was.y - node.offsetTop;
          if (x || y) slides.push([node, { x, y }]);
        }
        const growth = [];
        for (const [node, was] of grown) {
          const x = node.offsetWidth - was.w,
            y = node.offsetHeight - was.h;
          if (node.isConnected && !node.dataset.arrival && !painting.has(node) && (x > 0 || y > 0))
            growth.push([node, x, y]);
        }
        for (const [node, by] of slides)
          play(node, "move", { frames: [{ translate: translate(by) }, { translate: "0 0" }] });
        for (const [node, x, y] of growth) {
          const pad = node.style.boxShadow ? -80 : 0;
          const inset = (right, bottom) =>
            `inset(${pad}px ${right || pad}px ${bottom || pad}px ${pad}px round ${pad ? 0 : node.style.borderRadius})`;
          play(node, "move", { frames: [{ clipPath: inset(x, y) }, { clipPath: inset(0, 0) }] });
        }
        if (!items.length) return;
        let task = tasks.at(-1);
        if (task?.play !== drawBatch) {
          task = { items: new Map(), play: drawBatch };
          tasks.push(task);
        }
        for (const item of items) {
          hold(item, before.get(item.id));
          held.set(item.id, item);
          task.items.set(item.id, item);
        }
        run();
      }
    };
  }
  // Keep the previous look on screen until the cursor gets there.
  function hold(item, was) {
    const { id, el: node, old, now } = item;
    const waiting = held.get(id);
    delete item.old;
    if (!old || (waiting && !waiting.ghost && !waiting.shift)) {
      waiting?.ghost?.remove();
      node.dataset.arrival = "wait";
      return;
    }
    // A layer still waiting to slide is on screen where it started.
    const { x: dx, y: dy } = waiting?.shift ?? { x: 0, y: 0 };
    if (was && now) {
      const x = was.x + dx - now.x,
        y = was.y + dy - now.y;
      if (x || y) {
        item.shift = { x, y };
        node.style.translate = translate(item.shift);
        waiting?.ghost?.remove();
        return;
      }
    }
    const ghost = (item.ghost = waiting?.ghost ?? old);
    if (waiting) waiting.ghost = undefined;
    item.shell = Boolean(node.querySelector(":scope > [data-layer]"));
    if (ghost === old) {
      for (const name of [
        "data-layer",
        "data-width-mode",
        "data-height-mode",
        "data-arrival",
        "role",
        "tabindex"
      ])
        ghost.removeAttribute(name);
      ghost.dataset.designEffect = ghost.dataset.absolute = "";
      ghost.inert = true;
      ghost.style.translate = "";
    }
    // Reused after another change, it may move between inside and beside the layer.
    if (ghost === old || waiting.shell !== item.shell) {
      const [left, top, width, height] = item.shell
        ? ["0", "0", "100%", "100%"]
        : [was.x + dx + "px", was.y + dy + "px", was.w + "px", was.h + "px"];
      Object.assign(ghost.style, { left, top, width, height });
    }
    if (item.shell) node.prepend(ghost);
    else {
      node.before(ghost);
      node.dataset.arrival = "wait";
    }
  }

  return {
    capture,
    zoom(scale) {
      k = 1 / scale;
      if (el) el.style.scale = String(k);
    },
    open(entries) {
      if (!entries.length || !active()) return;
      if (tasks.some((task) => task.play === openBoards)) skipPending();
      // A whole file can arrive in one save. Share one stroke budget across
      // the new boards, and let a painted group bring its own children.
      const boards = new Map(),
        layers = new Map();
      const limit = Math.max(1, Math.floor(MAX_TARGETS / entries.length));
      for (const { root, elements } of entries.slice(0, MAX_TARGETS)) {
        const board = { id: root.dataset.layer, el: root };
        hold(board);
        held.set(board.id, board);
        boards.set(board.id, board);
        let count = 0;
        for (const [id, el] of elements) {
          if (
            el === root ||
            el.closest("[hidden]") ||
            el.parentElement.closest("[data-arrival]") !== root ||
            !painted(el)
          )
            continue;
          const item = { id, el };
          hold(item);
          held.set(id, item);
          layers.set(id, item);
          if (++count >= limit) break;
        }
      }
      tasks.push({ items: boards, play: openBoards });
      if (layers.size) tasks.push({ items: layers, play: drawBatch });
      run();
    },
    finish(board) {
      if (!active()) return;
      tasks.push({ board, play: finishBoard });
      run();
    },
    leave() {
      if (!el && !tasks.length && !running) return;
      tasks.push({ play: hide });
      run();
    },
    clear
  };
}
