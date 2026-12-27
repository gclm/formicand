import { designIcons } from "./icons.js";
import { Check } from "typebox/value";
import { boxedLayer, paintError } from "../../../src/kit/prototype/layout.ts";
import { boardSchema, designParameters, inputLayerSchema } from "../../../src/kit/prototype/schema.ts";
import {
  attributes,
  boardAttributes,
  nodeType,
  readPrototype,
  sameValue
} from "../../../src/kit/prototype/scene.ts";

// Keep the published document immutable. The graph is the working copy, so a
// rollback needs only the boards touched by this call. Loose fragments never
// reach the graph or a DOM attribute.
export function liveScene(scene, drawing, layout, card) {
  const { graph, page, boards, layers, specs } = scene;
  const owner = new Map();
  for (const b of specs.values()) for (const layer of b.layers) owner.set(layer.id, b.id);
  const edits = new Map(),
    replaced = new Set(),
    restyled = new Set(),
    touched = new Set();
  const slots = [],
    waiting = [];
  const ops = card.ops;
  let cursor = 0,
    frame,
    changed = false;
  function edit(board, id, kind) {
    if (!edits.has(board)) edits.set(board, new Map());
    edits.get(board).set(id, kind);
    touched.add(board);
  }
  function flush(follow, live = true) {
    // Boards first, so the cursor draws on the elements that stay.
    for (const id of replaced) {
      if (live) drawing.preview(id, true);
      drawing.replaceBoard(id);
    }
    for (const id of restyled) {
      if (live) drawing.preview(id, true);
      drawing.updateBoard(id);
    }
    for (const [id, changes] of edits) {
      if (live) drawing.preview(id, true);
      drawing.updateLayers(id, changes);
    }
    if (changed) layout(follow);
    changed = false;
    edits.clear();
    replaced.clear();
    restyled.clear();
  }
  function clearBoard(id) {
    const spec = specs.get(id);
    if (!spec) return;
    for (const layer of spec.layers) {
      owner.delete(layer.id);
      layers.delete(layer.id);
      edit(id, layer.id);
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
    touched.add(id);
    changed = true;
  }
  function putBoard(spec, index = boards.length) {
    const exists = specs.has(spec.id);
    if (exists) {
      clearBoard(spec.id);
      replaced.add(spec.id);
    }
    const node = graph.createNode("FRAME", page.id, boardAttributes(spec, spec.x), spec.id);
    if (index < boards.length) graph.insertChildAt(spec.id, page.id, index);
    boards.splice(index, exists ? 1 : 0, node);
    specs.set(spec.id, spec);
    touched.add(spec.id);
    changed = true;
  }
  function writable(id) {
    let spec = specs.get(id);
    if (!touched.has(id)) {
      spec = { ...spec, layers: spec.layers.slice() };
      specs.set(id, spec);
      touched.add(id);
    }
    return spec;
  }
  function add(spec, layer, kind) {
    graph.createNode(nodeType(layer), layer.parent ?? spec.id, attributes(layer), layer.id);
    layers.set(layer.id, layer);
    owner.set(layer.id, spec.id);
    spec.layers.push(layer);
    edit(spec.id, layer.id, kind);
  }
  function prepare(layer, board, patch) {
    if (!Check(inputLayerSchema, layer)) return false;
    if (
      (layer.type === "radio" && !layer.group) ||
      (layer.type === "path" && !layer.path) ||
      (layer.type === "icon" && !layer.icon)
    )
      return false;
    let depth = 0;
    for (let p = layer.parent; p && p !== board; p = layers.get(p).parent)
      if (++depth >= 24 || owner.get(p) !== board || layers.get(p)?.type !== "frame") return false;
    const parent = layer.parent && layer.parent !== board ? layers.get(layer.parent) : specs.get(board);
    const boxed = boxedLayer(layer, parent?.layout);
    if (typeof boxed === "string") return false;
    // A color or position edit on an old document preserves its original glyph.
    if (boxed.type === "icon" && (!patch || patch.icon || patch.library || patch.weight !== undefined))
      Object.assign(boxed, designIcons.resolve(boxed.icon, boxed.library));
    return boxed;
  }
  // A single model chunk can span several frame budgets. Paint earlier
  // boards immediately, reserving the cursor for the newest known board.
  function currentBoard(index) {
    return card.action !== "create" || index >= (card.current?.index ?? index);
  }
  function append(index, input) {
    const spec = slots[index];
    if (!spec) {
      (waiting[index] ??= []).push(input);
      return;
    }
    if (spec.layers.length >= 1500 || layers.size + boards.length >= 5000) return;
    const layer = prepare(input, spec.id);
    if (!layer || graph.getNode(layer.id)) return;
    add(spec, layer, currentBoard(index) ? "new" : undefined);
  }
  function header(index, value) {
    const previous = slots[index];
    const id = value.id;
    const original = specs.get(id);
    if (card.review && (!original || !card.review.boards.has(id))) return;
    const x = value.x ?? original?.x ?? boards.reduce((v, b) => Math.max(v, b.x + b.width + 104), 0);
    const spec = { ...value, x, y: value.y ?? original?.y ?? 0, layers: [] };
    if (!Check(boardSchema, spec) || !spec.name.trim() || paintError(spec)) return;
    if (previous) {
      if (previous.id === id) patchBoard(previous, spec);
      return;
    }
    if (
      original
        ? card.action !== "revise" || slots.some((b) => b?.id === id)
        : graph.getNode(id) || boards.length >= 100 || layers.size + boards.length >= 5000
    )
      return;
    putBoard(spec, original ? boards.findIndex((b) => b.id === id) : boards.length);
    slots[index] = spec;
    if (currentBoard(index)) drawing.mark(id, true);
    for (const layer of waiting[index] ?? []) append(index, layer);
    waiting[index] = undefined;
  }
  function patchBoard(spec, patch) {
    const next = { ...spec, ...patch, layers: [] };
    if (!Check(boardSchema, next) || !next.name.trim() || paintError(next)) return;
    const board = writable(spec.id);
    Object.assign(board, { ...next, layers: board.layers });
    graph.updateNode(board.id, boardAttributes(board, board.x));
    restyled.add(board.id);
    changed = true;
  }
  function revise(kind, value) {
    const id = kind === "remove" ? value : value?.id;
    if (typeof id !== "string") return;
    if (card.review && !card.review.boards.has(specs.has(id) ? id : owner.get(id))) return;
    if (kind === "changes" && !Check(designParameters.properties.changes.items, value)) return;
    if (specs.has(id)) {
      if (kind === "remove") removeBoard(id);
      else patchBoard(specs.get(id), value);
      drawing.mark(id);
      return;
    }
    const board = owner.get(id);
    if (!board) return;
    if (kind === "remove") {
      const spec = writable(board);
      spec.layers = spec.layers.filter((layer) => {
        if (layer.id !== id && !graph.isWithin(layer.id, id)) return true;
        layers.delete(layer.id);
        owner.delete(layer.id);
        edit(board, layer.id);
        return false;
      });
      graph.deleteNode(id);
    } else {
      const old = layers.get(id),
        layer = prepare({ ...old, ...value }, board, value);
      if (!layer) return;
      const spec = writable(board);
      spec.layers[spec.layers.indexOf(old)] = layer;
      graph.updateNode(id, attributes(layer));
      layers.set(id, layer);
      edit(board, id, "change");
    }
    drawing.mark(board);
  }
  function pump() {
    frame = undefined;
    const until = performance.now() + 4;
    while (cursor < ops.length) {
      const { kind, index, value } = ops[cursor++];
      if (kind === "board") header(index, value);
      else if (kind === "layers") append(index, value);
      else if (kind === "endBoard") {
        // The closing bracket often shares a frame with the last layer.
        flush(card.action === "create");
        drawing.complete();
      } else if (card.action === "revise") revise(kind, value);
      if (performance.now() >= until) break;
    }
    flush(card.action === "create");
    if (cursor < ops.length) schedule();
  }
  function schedule() {
    if (cursor < ops.length) frame ??= requestAnimationFrame(pump);
  }
  function stop() {
    cancelAnimationFrame(frame);
    drawing.halt();
  }
  // The last tokens may be coalesced into a tool result before the SSE tick.
  // Compare with the actual, validated attachment. Reuse a matching prefix,
  // including its DOM and camera, and only fill gaps or replace changed boards.
  function settle(doc, moved) {
    cancelAnimationFrame(frame);
    const wanted = new Set(doc.boards.map((b) => b.id));
    for (const id of specs.keys()) if (!wanted.has(id)) removeBoard(id);
    const replacements = [];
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
            const fresh = doc !== scene.doc;
            edit(board.id, layer.id, fresh ? "change" : undefined);
            if (fresh) drawing.mark(board.id);
          }
        }
        for (let j = current.length; j < next.length; j++) add(spec, next[j]);
      } else {
        if (spec) removeBoard(board.id);
        replacements.push([i, board]);
      }
    }
    for (const [i, board] of replacements) {
      const spec = { ...board, layers: [] };
      putBoard(spec, i);
      for (const layer of board.layers) add(spec, layer);
    }
    for (const id of touched) drawing.preview(id, false);
    for (const board of doc.boards) specs.set(board.id, board);
    scene.doc = doc;
    graph.updateNode(page.id, { name: doc.title });
    flush(false, false);
  }
  return {
    card,
    schedule,
    stop,
    rollback() {
      stop();
      settle(scene.doc);
    },
    publish(json, path) {
      const moved = new Set();
      settle(readPrototype(json, path, layers, moved), moved);
      drawing.complete();
      drawing.leave();
    }
  };
}
