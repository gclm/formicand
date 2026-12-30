// A small subset preview of a complex saved design stays in the renderer while
// the real layers are prepared. Reuse is strict: the same digest, backend,
// session, artifact, viewport size and camera must all match.
export const previewLimit = 3;
export const complexLayers = 2000;
export const lightPreviewLayers = 240;

// A live graph has one owner. Hand it back once, only after the file reader
// has confirmed this exact revision. Never retain a view or its event handlers.
export function createRecentScene(budget) {
  const keys = ["backend", "taskId", "path", "id", "digest"];
  let kept, timer;
  let generation = budget.generation();
  function clear() {
    if (!kept) return;
    clearTimeout(timer);
    budget.remove(clear);
    kept = undefined;
  }
  function store(identity, prepared, bytes) {
    clear();
    if (generation !== budget.generation() || !keys.every((key) => identity[key]) || bytes > 32 * 1024 * 1024)
      return;
    kept = { identity, prepared };
    timer = setTimeout(clear, 30000);
    budget.add(clear, bytes);
  }
  function take(identity) {
    // Clearing local data while the view is open must also prevent it
    // from returning its old document to the cache on close.
    generation = budget.generation();
    const entry = kept;
    clear();
    if (entry && keys.every((key) => entry.identity[key] === identity[key])) return entry.prepared;
  }
  function sync(latest) {
    if (kept && latest.get(kept.identity.path) !== kept.identity.digest) clear();
  }
  function has(ref) {
    return kept?.identity.path === ref.path && kept?.identity.digest === ref.digest;
  }
  return { store, take, sync, clear, has };
}

function cameraValue(camera) {
  if (!camera || !["x", "y", "k", "width", "height"].every((key) => Number.isFinite(camera[key]))) return;
  return {
    x: camera.x,
    y: camera.y,
    k: camera.k,
    width: camera.width,
    height: camera.height,
    fitAll: Boolean(camera.fitAll),
    focused: typeof camera.focused === "string" ? camera.focused : undefined
  };
}

export function previewKey({ backend, taskId, path, id, digest, width, height, camera, layout }) {
  const view = cameraValue(camera);
  if (!backend || !taskId || !path || !id || !digest || !view) return;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return;
  return JSON.stringify([
    backend,
    taskId,
    path,
    id,
    digest,
    width,
    height,
    view.x,
    view.y,
    view.k,
    view.width,
    view.height,
    view.fitAll,
    view.focused ?? null,
    layout ?? null
  ]);
}

export function createPreviewCache(limit = previewLimit) {
  const entries = new Map();
  return {
    get size() {
      return entries.size;
    },
    match(identity) {
      const key = previewKey(identity);
      if (!key || !entries.has(key)) return;
      const entry = entries.get(key);
      entries.delete(key);
      entries.set(key, entry);
      return entry;
    },
    set(entry) {
      const key = previewKey(entry);
      if (!key) return false;
      entries.delete(key);
      entries.set(key, entry);
      while (entries.size > limit) entries.delete(entries.keys().next().value);
      return true;
    },
    remove(identity) {
      const key = previewKey(identity);
      if (key) entries.delete(key);
    },
    removeArtifact({ backend, taskId, path, id }) {
      for (const [key, entry] of entries)
        if (entry.backend === backend && entry.taskId === taskId && entry.path === path && entry.id === id)
          entries.delete(key);
    },
    clear() {
      entries.clear();
    }
  };
}

export function isComplexDesign(doc, { saved = true } = {}) {
  if (!saved) return false;
  const layers = (doc?.boards ?? []).reduce((total, board) => total + board.layers.length, 0);
  return layers > complexLayers;
}

// Live browser pages and input fields show content that is not part of the
// saved document. Keep them out of the reusable preview.
export function previewCacheable(doc) {
  for (const board of doc?.boards ?? []) {
    if (board.browserUrl || board.browserFrame || board.type === "input") return false;
    for (const layer of board.layers) {
      if (layer.browserUrl || layer.browserFrame || layer.type === "input") return false;
    }
  }
  return true;
}

function liveSurface(paint) {
  const list = Array.isArray(paint) ? paint : paint && typeof paint === "object" ? [paint] : [];
  return list.some((item) => item?.type === "mesh_gradient" || item?.type === "shader");
}

function heavyLayer(layer) {
  if (liveSurface(layer.fill) || liveSurface(layer.paints) || liveSurface(layer.strokePaints)) return true;
  return (layer.effects ?? []).some(
    (effect) =>
      effect?.enabled !== false && ["shader", "blur", "background_blur", "glass"].includes(effect?.type)
  );
}

const intersects = (a, b) =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

function boardGeometry(doc) {
  let nextX = 0;
  return (doc?.boards ?? []).map((board) => {
    const x = board.x ?? nextX;
    nextX = Math.max(nextX, x + board.width + 104);
    return { board, x, y: board.y ?? 0, width: board.width, height: board.height };
  });
}

function sample(list, count) {
  if (list.length <= count) return list;
  const picked = [];
  for (let i = 0; i < count; i++) picked.push(list[Math.floor((i * list.length) / count)]);
  return picked;
}

// Keep the largest visible shapes when the whole document is on screen, and
// every layer inside the camera rectangle once the viewer zooms in.
export function selectPreviewLayers(doc, { rect, budget = lightPreviewLayers } = {}) {
  const selected = new Set();
  const boards = boardGeometry(doc);
  const visible = rect ? boards.filter((box) => intersects(rect, box)) : boards;
  if (!visible.length) return selected;
  const quota = Math.max(1, Math.floor(budget / visible.length));
  for (const { board, x: bx, y: by, width: bw, height: bh } of visible) {
    if (board.hidden) continue;
    // A visible board keeps its background even when no layer is selected.
    selected.add(board.id);
    if (board.browserUrl || board.browserFrame || heavyLayer(board)) continue;
    const parents = new Map([[board.id, { hidden: false, x: bx, y: by, width: bw, height: bh }]]);
    const buckets = new Map();
    for (const layer of board.layers) {
      const parent = parents.get(layer.parent ?? board.id);
      if (!parent) continue;
      const box = {
        x: parent.x + (layer.x ?? 0),
        y: parent.y + (layer.y ?? 0),
        width: layer.width,
        height: layer.height
      };
      const hidden = parent.hidden || Boolean(layer.hidden) || heavyLayer(layer);
      parents.set(layer.id, { hidden, ...box });
      if (hidden) continue;
      if (layer.browserUrl || layer.browserFrame || layer.type === "input") continue;
      if (rect && !intersects(rect, box)) continue;
      const area = Math.max(0, box.width) * Math.max(0, box.height);
      const list = buckets.get(area);
      if (list) list.push(layer.id);
      else buckets.set(area, [layer.id]);
    }
    let remaining = quota;
    for (const area of [...buckets.keys()].sort((a, b) => b - a)) {
      if (remaining <= 0) break;
      const list = buckets.get(area);
      if (list.length <= remaining) {
        for (const id of list) selected.add(id);
        remaining -= list.length;
      } else {
        for (const id of sample(list, remaining)) selected.add(id);
        remaining = 0;
      }
    }
  }
  return selected;
}
