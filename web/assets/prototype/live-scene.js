import {
  attributes,
  boardAttributes,
  nodeType,
  readPrototype,
  sameValue
} from "../../../src/kit/prototype/scene.ts";

// Update a mounted graph from a validated file, preserving unchanged controls,
// selection identities and the viewport even when other boards change.
export function liveScene(scene, drawing, layout) {
  const { graph, page, boards, layers, specs } = scene;
  const edits = new Map();
  let changed = false;
  function edit(board, id, kind) {
    if (!edits.has(board)) edits.set(board, new Map());
    edits.get(board).set(id, kind);
  }
  function flush(follow) {
    for (const [id, changes] of edits) drawing.updateLayers(id, changes);
    if (changed) layout(follow);
    changed = false;
    edits.clear();
  }
  function clearBoard(id) {
    const spec = specs.get(id);
    if (!spec) return;
    for (const layer of spec.layers) {
      layers.delete(layer.id);
    }
    graph.deleteNode(id);
    specs.delete(id);
  }
  function removeBoard(id) {
    const i = boards.findIndex((b) => b.id === id);
    if (i < 0) return;
    clearBoard(id);
    boards.splice(i, 1);
    drawing.dropBoard(id);
    changed = true;
  }
  function putBoard(spec, index = boards.length) {
    const node = graph.createNode("FRAME", page.id, boardAttributes(spec, spec.x), spec.id);
    if (index < boards.length) graph.insertChildAt(spec.id, page.id, index);
    boards.splice(index, 0, node);
    specs.set(spec.id, spec);
    changed = true;
  }
  function add(spec, layer, kind) {
    graph.createNode(nodeType(layer), layer.parent ?? spec.id, attributes(layer), layer.id);
    layers.set(layer.id, layer);
    spec.layers.push(layer);
    edit(spec.id, layer.id, kind);
  }
  return function refresh(json, path, animate) {
    const moved = new Set();
    const doc = readPrototype(json, path, layers, moved);
    const latest =
      animate &&
      doc.boards.find((board) => {
        const previous = specs.get(board.id);
        return !previous || previous.layers.length < board.layers.length;
      })?.id;
    const wanted = new Set(doc.boards.map((b) => b.id));
    for (const id of specs.keys()) if (!wanted.has(id)) removeBoard(id);
    // A node may move to an earlier board and keep its id. Free every old
    // owner first, before extending a destination or rebuilding its subtree.
    const replacements = [];
    const additions = [];
    for (const [i, board] of doc.boards.entries()) {
      const spec = specs.get(board.id);
      if (spec === board) continue;
      const { layers: next, ...head } = board;
      const { layers: current, ...prior } = spec ?? {};
      if (
        current &&
        sameValue(head, prior) &&
        current.length <= next.length &&
        current.every((l, j) => l.id === next[j].id && l.type === next[j].type && l.parent === next[j].parent)
      ) {
        for (let j = 0; j < current.length; j++) {
          const layer = next[j];
          if (current[j] === layer) continue;
          layers.set(layer.id, layer);
          if (moved?.has(layer.id)) {
            // Only geometry changed. Update OpenPencil's positional cache
            // without invalidating paint or rebuilding any label or control.
            const { x, y, width, height } = layer;
            graph.updateNodePreview(layer.id, { x, y, width, height });
            edit(board.id, layer.id, "geometry");
          } else {
            graph.updateNode(layer.id, attributes(layer));
            edit(board.id, layer.id, animate ? "change" : undefined);
            if (animate) drawing.mark(board.id);
          }
        }
        if (current.length < next.length) additions.push([spec, next.slice(current.length)]);
      } else {
        if (spec) removeBoard(board.id);
        replacements.push([i, board]);
      }
    }
    if (latest) drawing.mark(latest, !specs.has(latest));
    for (const [spec, layers] of additions) {
      const extended = { ...spec, layers: spec.layers.slice() };
      for (const layer of layers) add(extended, layer, latest === spec.id ? "new" : undefined);
    }
    for (const [i, board] of replacements) {
      const spec = { ...board, layers: [] };
      putBoard(spec, i);
      for (const layer of board.layers) add(spec, layer);
    }
    for (const board of doc.boards) specs.set(board.id, board);
    scene.doc = doc;
    graph.updateNode(page.id, { name: doc.title });
    const order = new Map(doc.boards.map((b, i) => [b.id, i]));
    if (boards.some((b, i) => order.get(b.id) !== i)) {
      boards.sort((a, b) => order.get(a.id) - order.get(b.id));
      boards.forEach((b, i) => graph.insertChildAt(b.id, page.id, i));
      changed = true;
    }
    flush(false);
    if (!animate) drawing.halt();
  };
}
