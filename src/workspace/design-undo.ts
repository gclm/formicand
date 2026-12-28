import { sameValue } from "../kit/prototype/scene.js";
import type { Document } from "./design-store.js";
import type { Task } from "./prototype.js";
import type { Source } from "./design-document.js";

// One inverse in the owning process. No timeline, snapshot file or redo chain.
type Inverse = {
  digest: string;
  scope: string;
  apply: (current: Document) => Document;
};
const recent = new Map<string, Inverse>();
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
function delta<T>(old: Record<string, T>, current: Record<string, T>) {
  const removed = Object.keys(current).filter((k) => !Object.hasOwn(old, k));
  const restore = Object.entries(old).filter(([k, v]) => !sameValue(v, current[k]));
  return (now: Record<string, T>) => {
    const result = { ...now };
    for (const k of removed) delete result[k];
    for (const [k, v] of restore) result[k] = v;
    return result;
  };
}

export function recordEdit(task: Task, old: Document, next: Source, digest: string, scope: string) {
  const { nodes, media, variables, refs, ...attributes } = old.source;
  const { globals, helpers, failedPaths } = old;
  const order = nodes.map((n) => n.id);
  const byId = (items: Source["nodes"]) => Object.fromEntries(items.map((n) => [n.id, n]));
  const restoreNodes = delta(byId(nodes), byId(next.nodes));
  const restoreMedia = delta(media ?? {}, next.media ?? {});
  const restoreVariables = delta(variables, next.variables);
  const restoreRefs = delta(refs, next.refs);
  const name = key(task, old.id);
  recent.delete(name);
  while (recent.size >= 8) recent.delete(recent.keys().next().value!);
  recent.set(name, {
    digest,
    scope,
    apply(current) {
      const now = current.source;
      const previous = restoreNodes(byId(now.nodes));
      const images = restoreMedia(now.media ?? {});
      const source = {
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
}
export function lastEdit(task: Task, current: Document, scope: string) {
  const edit = recent.get(key(task, current.id));
  return edit?.digest === current.digest && edit.scope === scope ? edit : undefined;
}
