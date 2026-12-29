import { Check } from "typebox/value";
import { Type } from "typebox";
import {
  documentRoot,
  linkKeys,
  object,
  pageRoot,
  type NodeEntry,
  type Props,
  type Source
} from "./design-document.js";
import type { Compiled } from "./design-layout.js";

const optionsSchema = Type.Object(
  {
    fields: Type.Optional(Type.Array(Type.String({ maxLength: 64 }), { maxItems: 60 })),
    depth: Type.Optional(Type.Integer({ minimum: 0, maximum: 26 })),
    resolveVariables: Type.Optional(Type.Boolean()),
    viewportWidth: Type.Optional(Type.Integer({ minimum: 80, maximum: 8192 })),
    resolveInstances: Type.Optional(Type.Boolean()),
    includePathGeometry: Type.Optional(Type.Boolean())
  },
  { additionalProperties: false }
);

export function publicId(compiled: Compiled, id: string) {
  const origin = compiled.origins.get(id);
  return origin ? origin.instance + "/" + origin.master : id;
}

// Receipts and context describe source nodes. A scoped Names() query also
// includes inherited layers, using editable paths instead of scene IDs.
export function nameIndex(
  nodes: Iterable<NodeEntry>,
  { names, limit, compiled }: { names?: ReadonlySet<string>; limit?: number; compiled?: Compiled } = {}
) {
  const groups = new Map<string, string[]>();
  for (const node of nodes) {
    const name = node.props.name;
    if (typeof name !== "string" || !name.trim() || (names && !names.has(name))) continue;
    const ids = groups.get(name) ?? [];
    ids.push(compiled ? publicId(compiled, node.id) : node.id);
    groups.set(name, ids);
  }
  const named: Record<string, string> = Object.create(null);
  const ambiguousNames: Record<string, string[]> = Object.create(null);
  let count = 0;
  let truncated = false;
  for (const [name, ids] of groups) {
    if (limit && count++ >= limit) {
      truncated = true;
      break;
    }
    if (ids.length === 1) named[name] = ids[0];
    else {
      if (limit && ids.length > 6) truncated = true;
      ambiguousNames[name] = limit ? ids.slice(0, 6) : ids;
    }
  }
  return {
    ...(!limit || Object.keys(named).length ? { named } : {}),
    ...(!limit || Object.keys(ambiguousNames).length ? { ambiguousNames } : {}),
    ...(truncated ? { moreNames: "Inspect Names(board) or Names(instance) for all IDs in that scope." } : {})
  };
}
function makeIndex(source: Source, { expanded }: Compiled, unwrap: boolean) {
  const nodes = unwrap ? expanded : source.nodes;
  const lookup = new Map(nodes.map((n) => [n.id, n]));
  const pages = new Map(source.pages.map((page) => [page.id, page]));
  const groups = new Map<string, string[]>();
  const slots = new Map<string, string[]>();
  for (const node of nodes) {
    const key = node.parent === pageRoot ? node.pageId! : node.parent;
    const list = groups.get(key) ?? [];
    list.push(node.id);
    groups.set(key, list);
    if (!unwrap && key.includes("/") && list.length === 1) {
      const owner = key.split("/")[0];
      const keys = slots.get(owner) ?? [];
      keys.push(key);
      slots.set(owner, keys);
    }
  }
  return { lookup, pages, groups, slots };
}
const indexes = new WeakMap<Compiled, Map<boolean, ReturnType<typeof makeIndex>>>();
function queryIndex(source: Source, compiled: Compiled, unwrap: boolean) {
  let cached = indexes.get(compiled);
  if (!cached) {
    cached = new Map();
    indexes.set(compiled, cached);
  }
  const old = cached.get(unwrap);
  if (old) return old;
  const next = makeIndex(source, compiled, unwrap);
  cached.set(unwrap, next);
  return next;
}

export function scopedNames(source: Source, compiled: Compiled, id: string) {
  const { lookup, groups } = queryIndex(source, compiled, true);
  function* visit(key: string): Generator<NodeEntry> {
    const node = lookup.get(key);
    if (node) yield node;
    for (const child of groups.get(key) ?? []) yield* visit(child);
  }
  return nameIndex(id === documentRoot ? compiled.expanded : visit(id), { compiled });
}

export function readNodes(
  source: Source,
  compiled: Compiled,
  id: string,
  options: unknown,
  visitor: boolean
) {
  const opts = options ?? {};
  if (!Check(optionsSchema, opts))
    throw new Error("Get accepts fields, depth, resolveVariables, resolveInstances and includePathGeometry.");
  if (id === documentRoot && !visitor)
    throw new Error("Use Pages() or Get((n,c)=>...) to inspect the whole document.");
  const { geometry, resolved, origins, pageIds } = compiled;
  const unwrap = opts.resolveInstances || origins.has(id);
  const { lookup, pages, groups, slots } = queryIndex(source, compiled, unwrap);
  const depth = opts.depth ?? (visitor ? 26 : 1);
  const result: Props[] = [];
  const variables = opts.resolveVariables ? compiled.variables : undefined;
  const data = (key: string): Props => {
    const page = pages.get(key);
    if (page) return { ...page, type: "page" };
    const entry = lookup.get(key);
    if (!entry) throw new Error("No such node " + key + ".");
    const props = entry.props;
    const resolvedProps = resolved.get(key);
    const read = variables
      ? props.type === "ref" || props.type === "variants"
        ? variables.resolve(props, variables.inherited.get(key) ?? variables.defaults)
        : resolvedProps
      : props;
    const node: Props = {
      ...read,
      id: publicId(compiled, key),
      parentId: entry.parent === pageRoot ? entry.pageId : publicId(compiled, entry.parent)
    };
    if (node.type === "frame") node.layout ??= resolvedProps?.layout ?? "horizontal";
    if (geometry.has(key)) node.bounds = geometry.get(key)!.bounds;
    if (node.type === "text")
      node.textGrowth ??=
        node.width === undefined || node.width === "fit_content"
          ? "auto"
          : node.height === undefined || node.height === "fit_content"
            ? "fixed-width"
            : "fixed-width-height";
    if (opts.fields) {
      // Project the requested alias before removing the canonical field.
      if (opts.fields.includes("text") && node.content !== undefined) node.text = node.content;
      for (const field of Object.keys(node))
        if (!["id", "type", "parentId"].includes(field) && !opts.fields.includes(field)) delete node[field];
    }
    for (const field of linkKeys)
      if (typeof node[field] === "string") node[field] = publicId(compiled, node[field]);
    if (node.type === "path" && !opts.includePathGeometry) {
      delete node.geometry;
      delete node.path;
    }
    return node;
  };
  const ctx = (key: string) => ({ node: data(key), page: pageIds.get(key) ?? key, ...geometry.get(key) });
  function visit(key: string, level: number): Props {
    const info = ctx(key);
    const node = info.node;
    if (visitor) result.push({ ...info, depth: level });
    const list = groups.get(key) ?? [];
    if (list.length) {
      if (level >= depth) {
        node.children = [];
        node.truncated = true;
        node.childCount = list.length;
      } else {
        const children = list.map((child) => visit(child, level + 1));
        if (!visitor) node.children = children;
      }
    }
    if (!visitor && !list.length && ["frame", "page", "group", "variants", "ref"].includes(String(node.type)))
      node.children = [];
    if (!unwrap && node.type === "ref") {
      const descendants = object(node.descendants) ? { ...node.descendants } : {};
      for (const target of slots.get(key) ?? []) {
        const ids = groups.get(target)!;
        const path = target.slice(key.length + 1);
        const previous = object(descendants[path]) ? descendants[path] : {};
        if (lookup.get(ids[0])?.replaces)
          descendants[path] = level < depth ? visit(ids[0], level + 1) : "...";
        else
          descendants[path] = {
            ...previous,
            children: level < depth ? ids.map((child) => visit(child, level + 1)) : "..."
          };
      }
      if (Object.keys(descendants).length) node.descendants = descendants;
    }
    return node;
  }
  if (id === documentRoot) {
    for (const page of pages.keys()) visit(page, 0);
    return { result };
  }
  const tree = visit(id, 0);
  if (!visitor) return tree;
  const node = lookup.get(id);
  const parent = node?.parent === pageRoot ? node.pageId : node?.parent.split("/")[0];
  return { result, parent: parent ? ctx(parent) : undefined };
}
