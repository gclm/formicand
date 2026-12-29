import { sameValue } from "../kit/prototype/scene.js";
import type { Document } from "./design-store.js";
import type { Task } from "./prototype.js";
import type { Source } from "./design-document.js";

// Process-local deltas. Version and scope must match before either stack can
// be used. Bound large embedded images separately from the number of edits.
type Direction = "undo" | "redo";
type Inverse = {
  bytes: number;
  apply: (current: Document) => Document;
};
type History = Record<Direction, Inverse[]> & { digest: string; scope: string };
const recent = new Map<string, History>();
function key(task: Task, id: string) {
  return JSON.stringify([task.workspaceRoot, task.taskId, task.runId, id]);
}
export function forgetEdit(task: Task, id?: string) {
  if (id) recent.delete(key(task, id));
  else {
    const prefix = key(task, "").slice(0, -3);
    for (const item of recent.keys()) if (item.startsWith(prefix)) recent.delete(item);
  }
}
function delta<T>(cost: { bytes: number }, old: Record<string, T>, current: Record<string, T>) {
  const removed = Object.keys(current).filter((k) => !Object.hasOwn(old, k));
  const restore = Object.entries(old).filter(([k, v]) => !sameValue(v, current[k]));
  cost.bytes += Buffer.byteLength(JSON.stringify([removed, restore]));
  return (now: Record<string, T>) => {
    const result = { ...now };
    for (const k of removed) delete result[k];
    for (const [k, v] of restore) result[k] = v;
    return result;
  };
}

export function recordEdit(
  task: Task,
  old: Document,
  next: Source,
  digest: string,
  scope: string,
  direction?: Direction,
  provisional?: string
) {
  const { nodes, media, variables, refs, fonts, ...attributes } = old.source;
  const keepFonts = sameValue(fonts, next.fonts);
  const restoreFonts = keepFonts ? undefined : fonts;
  const { globals, helpers, failedPaths } = old;
  const order = nodes.map((n) => n.id);
  const byId = (items: Source["nodes"]) => Object.fromEntries(items.map((n) => [n.id, n]));
  const cost = {
    bytes: Buffer.byteLength(JSON.stringify([attributes, order, globals, helpers, failedPaths, restoreFonts]))
  };
  const restoreNodes = delta(cost, byId(nodes), byId(next.nodes));
  const restoreMedia = delta(cost, media ?? {}, next.media ?? {});
  const restoreVariables = delta(cost, variables, next.variables);
  const restoreRefs = delta(cost, refs, next.refs);
  const name = key(task, old.id);
  const prior = recent.get(name);
  const h: History =
    prior && prior.scope === scope && prior.digest === (provisional ?? old.digest)
      ? prior
      : { undo: [], redo: [], scope, digest };
  // A completed image job replaces the placeholder of the same user action.
  if (provisional && provisional !== old.digest) h.undo.pop();
  if (direction) h[direction].pop();
  else h.redo.length = 0;
  const target = direction === "undo" ? h.redo : h.undo;
  h.digest = digest;
  recent.delete(name);
  while (recent.size >= 8) recent.delete(recent.keys().next().value!);
  target.push({
    bytes: cost.bytes,
    apply(current) {
      const now = current.source;
      const previous = restoreNodes(byId(now.nodes));
      const images = restoreMedia(now.media ?? {});
      const priorFonts = keepFonts ? now.fonts : restoreFonts;
      const source = {
        ...(priorFonts ? { fonts: priorFonts } : {}),
        ...attributes,
        next: Math.max(now.next, attributes.next),
        nodes: order.map((id) => previous[id]),
        variables: restoreVariables(now.variables),
        refs: restoreRefs(now.refs),
        ...(Object.keys(images).length ? { media: images } : {})
      };
      return { ...current, source, globals, helpers, failedPaths };
    }
  });
  let size = h.undo.concat(h.redo).reduce((sum, x) => sum + x.bytes, 0);
  while (target.length > 50 || (target.length && size > 12 * 1024 * 1024)) size -= target.shift()!.bytes;
  recent.set(name, h);
}
export function lastEdit(task: Task, current: Document, scope: string, direction: Direction = "undo") {
  const h = recent.get(key(task, current.id));
  return h?.digest === current.digest && h.scope === scope ? h[direction].at(-1) : undefined;
}
