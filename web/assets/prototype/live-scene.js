import {
  attributes,
  boardAttributes,
  nodeType,
  readPrototype,
  sameValue
} from "../../../src/kit/prototype/scene.ts";

function resizeNeedsPaint(old, next) {
  if (old.width === next.width && old.height === next.height) return false;
  const surface = (paint) => paint.type === "mesh_gradient" || paint.type === "shader";
  return next.paints?.some(surface) || next.strokePaints?.some(surface) || next.effects?.some(surface);
}

// Keep a mounted graph across saves. The document lists parents before their
// children, but inserting one child can shift every subsequent layer's index.
export function liveScene(scene, drawing, layout) {
  const { graph, page, boards, layers, specs } = scene;

  // A subtree can move to an earlier board and keep its ids. Release old
  // owners before adding anything, including descendants of a replaced frame.
  function prune(doc) {
    const kept = new Set();
    for (const board of doc.boards) {
      if (!specs.has(board.id)) continue;
      kept.add(board.id);
      for (const layer of board.layers) {
        const parent = layer.parent ?? board.id;
        if (
          kept.has(parent) &&
          layers.get(layer.id)?.type === layer.type &&
          graph.getNode(layer.id).parentId === parent
        )
          kept.add(layer.id);
      }
    }
    for (const [id, board] of specs) {
      if (!kept.has(id)) {
        for (const layer of board.layers) layers.delete(layer.id);
        graph.deleteNode(id);
        specs.delete(id);
        boards.splice(
          boards.findIndex((b) => b.id === id),
          1
        );
        drawing.dropBoard(id);
        continue;
      }
      const removed = new Map();
      for (const layer of board.layers) {
        if (kept.has(layer.id)) continue;
        graph.deleteNode(layer.id);
        layers.delete(layer.id);
        removed.set(layer.id, undefined);
      }
      if (removed.size) drawing.updateLayers(id, removed);
    }
  }

  function updateLayers(board, fresh, animate, moved) {
    const edits = new Map();
    const counts = new Map();
    const before = new Map();
    for (const layer of board.layers) {
      const { id } = layer;
      const parent = layer.parent ?? board.id;
      const old = layers.get(id);
      if (!old) {
        graph.createNode(nodeType(layer), parent, attributes(layer), id);
        edits.set(id, animate && !fresh ? "new" : undefined);
      } else if (old !== layer) {
        if (moved.has(id) && !resizeNeedsPaint(old, layer)) {
          // Geometry changes do not need to rebuild a label or control.
          const { x, y, width, height } = layer;
          graph.updateNodePreview(id, { x, y, width, height });
          edits.set(id, animate ? "move" : "geometry");
        } else {
          const props = attributes(layer);
          if (old.hidden === layer.hidden) delete props.visible;
          graph.updateNode(id, props);
          edits.set(id, animate ? "change" : undefined);
        }
      }
      if (old !== layer) layers.set(id, layer);
      // Keep hit testing and DOM stacking in the same sibling order.
      const index = counts.get(parent) ?? 0;
      counts.set(parent, index + 1);
      const sibling = graph.getNode(parent).childIds[index];
      if (sibling !== id) {
        graph.insertChildAt(id, parent, index);
        before.set(id, sibling);
      }
    }
    if (animate && (fresh || edits.size)) drawing.mark(board.id, fresh);
    if (edits.size || before.size) drawing.updateLayers(board.id, edits, before);
  }

  return function refresh(json, path, animate) {
    const moved = new Set();
    const doc = readPrototype(json, path, layers, moved);
    const assetsChanged = !sameValue(scene.doc.media, doc.media) || !sameValue(scene.doc.fonts, doc.fonts);
    scene.doc = doc;
    drawing.syncFonts?.();
    const count = boards.length;
    prune(doc);
    let changed = count !== boards.length;
    let nextX = 0;
    for (const [i, board] of doc.boards.entries()) {
      const previous = specs.get(board.id);
      const x = board.x ?? nextX;
      nextX = Math.max(nextX, x + board.width + 104);
      specs.set(board.id, board);
      if (!previous) {
        const node = graph.createNode("FRAME", page.id, boardAttributes(board, x), board.id);
        boards.splice(i, 0, node);
        if (page.childIds[i] !== board.id) graph.insertChildAt(board.id, page.id, i);
        changed = true;
      } else {
        const node = graph.getNode(board.id);
        if (boards[i] !== node) {
          boards.splice(boards.indexOf(node), 1);
          boards.splice(i, 0, node);
          graph.insertChildAt(board.id, page.id, i);
          changed = true;
        }
        // A single save can extend the board and add a section at its foot.
        const prior = { ...previous, layers: board.layers };
        if (node.x !== x || !sameValue(board, prior)) {
          graph.updateNode(board.id, boardAttributes(board, x));
          const resized = { ...prior, width: board.width, height: board.height };
          drawing.updateBoard(node, sameValue(resized, board) && !resizeNeedsPaint(previous, board));
          changed = true;
        }
      }
      updateLayers(board, !previous, animate, moved);
    }
    graph.updateNode(page.id, { name: doc.title });
    if (assetsChanged) drawing.resample?.();
    if (changed) layout(animate);
    if (!animate) drawing.halt();
  };
}
