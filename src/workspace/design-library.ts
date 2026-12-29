import { requireLocalSamplers } from "./design-samplers.js";
import { createHash } from "node:crypto";
import { type Workspace } from "./design-store.js";
import { readScene, type Task } from "./prototype.js";
import {
  linkKeys,
  recordImage,
  object,
  restoreSource,
  treeOrder,
  remapPath,
  type NodeEntry,
  type Source
} from "./design-document.js";

export type Library = { doc: string; id: string; source: Source; canLink?: boolean };
export async function libraries(task: Task, store: Workspace, active: string) {
  const result: Library[] = [];
  for (const item of store.index) {
    if (item.id === active) continue;
    const source = restoreSource((await readScene(task, item.path)).doc);
    if (source.nodes.some((n) => n.props.reusable)) result.push({ doc: item.id, id: item.id, source });
  }
  const ancestors = new Set([active]);
  for (let i = 0; i < result.length; i++) {
    let added = false;
    for (const item of result) {
      if (
        !ancestors.has(item.id) &&
        Object.values(item.source.links ?? {}).some((link) => ancestors.has(link.doc))
      ) {
        ancestors.add(item.id);
        added = true;
      }
    }
    if (!added) break;
  }
  for (const item of result) item.canLink = !ancestors.has(item.id);
  return result;
}
function isMaster(node: NodeEntry) {
  return node.props.reusable === true || node.props.type === "variants";
}

export function components(source: Source) {
  const slots = new Map<string, NodeEntry[]>();
  if (source.nodes.some((n) => Array.isArray(n.props.slot))) {
    const owners = new Map<string, string>();
    for (const node of treeOrder(source.nodes)) {
      const owner = isMaster(node) ? node.id : owners.get(node.parent);
      if (!owner) continue;
      owners.set(node.id, owner);
      if (!Array.isArray(node.props.slot)) continue;
      const list = slots.get(owner) ?? [];
      list.push(node);
      slots.set(owner, list);
    }
  }
  return source.nodes.filter(isMaster).map(({ id, props }) => {
    const list = slots.get(id) ?? [];
    return {
      id,
      name: props.name,
      type: props.type,
      ...(props.type === "variants" ? { axes: props.reusable } : {}),
      ...(list.length ? { slots: list.slice(0, 12).map((n) => ({ id: n.id, name: n.props.name })) } : {}),
      ...(list.length > 12 ? { slotCount: list.length } : {})
    };
  });
}

// Only release generated library resources owned by the replaced master.
// Other components and detached copies can still share those names.
export function releaseLinkedResources(source: Source, replaced: NodeEntry[]) {
  function references(nodes: NodeEntry[], includeVariables: boolean) {
    const refs = new Set<string>();
    function collect(value: unknown) {
      if (Array.isArray(value)) value.forEach(collect);
      else if (object(value)) Object.values(value).forEach(collect);
      else if (
        typeof value === "string" &&
        /^(?:lib[0-9a-f]{18}|scripts\/lib[0-9a-f]{18}\.js|shaders\/lib[0-9a-f]{18}\.glsl)$/.test(value)
      )
        refs.add(value);
    }
    for (const n of nodes) collect(n.props);
    if (includeVariables) collect(source.variables);
    return refs;
  }
  const obsolete = references(replaced, false);
  if (!obsolete.size) return;
  for (const name of references(source.nodes, true)) obsolete.delete(name);
  if (source.assets) for (const path of obsolete) delete source.assets[path];
  if (source.fonts) source.fonts = source.fonts.filter((font) => !obsolete.has(font.family));
}

export function importComponents(library: Library, selection: unknown, destination: Source, linked = false) {
  const { source, id } = library;
  const catalog = components(source);
  const list: unknown[] =
    selection === undefined ? catalog.map((n) => n.id) : Array.isArray(selection) ? selection : [selection];
  if (!list.length || list.length > 100) throw new Error("Choose 1–100 components from Libraries().");
  const requested = list.map((name) => {
    const item = catalog.find((n) => n.id === name);
    if (item) return item.id;
    const matches = catalog.filter((n) => n.name === name);
    if (typeof name !== "string" || matches.length !== 1)
      throw new Error("Use a unique component ID from Libraries(). Check " + String(name) + ".");
    return matches[0].id;
  });
  if (linked && (library.canLink === false || requested.length !== 1 || typeof selection !== "string"))
    throw new Error("Link one component by name or ID. Circular document links are not allowed.");
  const prefix = linked ? "link/" + requested[0] : "import";
  const hash = (key: string) =>
    "lib" + createHash("sha256").update([id, prefix, key].join("/")).digest("hex").slice(0, 18);
  const ids = new Map(source.nodes.map((n) => [n.id, hash("id/" + n.id)]));
  const lookup = new Map(source.nodes.map((n) => [n.id, n]));
  const present = new Set(destination.nodes.map((n) => n.id));
  const needed = new Set<string>();
  const variables = new Map<string, string>();
  function include(key: string) {
    const root = lookup.get(key);
    if (!root) throw new Error("Missing library component " + key);
    if (needed.has(key) || present.has(ids.get(key)!)) return;
    const nodes = [root, ...treeOrder(source.nodes, root.id)];
    for (const node of nodes) {
      needed.add(node.id);
      if (typeof node.props.group === "string" && !ids.has(node.props.group))
        ids.set(node.props.group, hash("group/" + node.props.group));
    }
    for (const node of nodes) {
      if (typeof node.props.ref === "string") include(node.props.ref);
      if (Array.isArray(node.props.slot)) {
        for (const id of node.props.slot)
          if (typeof id === "string" && lookup.get(id)?.props.reusable) include(id);
      }
    }
  }
  for (const key of requested) include(key);
  function mapValue(value: unknown, field?: string): unknown {
    if (typeof value === "string") {
      // Sampler keys can occur in overrides, script inputs and themed
      // variables too. Copy only media already owned by the source file.
      if (source.media && Object.hasOwn(source.media, value)) {
        if (["__proto__", "constructor", "prototype"].includes(value))
          throw new Error("Invalid imported media key.");
        destination.media ??= {};
        if (Object.hasOwn(destination.media, value) && destination.media[value] !== source.media[value])
          throw new Error("The imported image conflicts with an existing media key.");
        destination.media[value] = source.media[value];
        if (source.images?.[value]) recordImage(destination, value, structuredClone(source.images[value]));
        return value;
      }
      if (
        (field === "scriptUri" || field === "url") &&
        source.assets?.[value] &&
        Object.hasOwn(source.assets, value)
      ) {
        const path =
          (field === "scriptUri" ? "scripts/" : "shaders/") +
          hash(value) +
          (field === "scriptUri" ? ".js" : ".glsl");
        (destination.assets ??= {})[path] = source.assets[value];
        return path;
      }
      if (field === "fontFamily" && source.fonts?.some((f) => f.family === value)) {
        const family = hash("font/" + value);
        const fonts = (destination.fonts ??= []);
        for (const font of source.fonts.filter((f) => f.family === value)) {
          const existing = fonts.findIndex((f) => f.family === family && f.weight === font.weight);
          if (existing >= 0) fonts.splice(existing, 1);
          fonts.push({ ...structuredClone(font), family });
        }
        return family;
      }
      const token = value.slice(1);
      if (value.startsWith("$") && Object.hasOwn(source.variables, token)) {
        const local = hash("var/" + token) + "_" + token.slice(0, 90);
        variables.set(token, local);
        return "$" + local;
      }
      if (field && [...linkKeys, "slot", "group"].some((k) => k === field)) {
        const top = value.split("/")[0];
        if (lookup.has(top) && !needed.has(top) && !present.has(ids.get(top)!))
          throw new Error(
            "Library link " +
              value +
              " leaves the component. Import its target too or move the interaction to the instance."
          );
        return remapPath(value, ids);
      }
      return value;
    }
    if (Array.isArray(value)) return value.map((item) => mapValue(item, field));
    if (object(value) && value.type === "shader") requireLocalSamplers(source, value);
    if (object(value))
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [
          field === "descendants" ? remapPath(k, ids) : k,
          mapValue(v, k)
        ])
      );
    return value;
  }
  const page = hash("page"),
    gallery = hash("gallery");
  const additions: NodeEntry[] = [];
  if (needed.size && !present.has(gallery)) {
    if (!destination.pages.some((p) => p.id === page))
      destination.pages.push({ id: page, name: source.title });
    additions.push({
      id: gallery,
      parent: "$page",
      pageId: page,
      props: { type: "frame", name: source.title, layout: "vertical", gap: 32, padding: 32 }
    });
  }
  for (const n of treeOrder(source.nodes)) {
    if (!needed.has(n.id)) continue;
    const parent = needed.has(n.parent.split("/")[0]) ? remapPath(n.parent, ids) : gallery;
    const props = mapValue(n.props);
    if (!object(props)) throw new Error("Invalid library properties.");
    if (parent === gallery) {
      for (const field of ["x", "y", "position", "layoutPosition"]) delete props[field];
      if (props.width === "fill_container" || props.height === "fill_container")
        throw new Error("Give the master an intrinsic size before importing " + n.id + ".");
    }
    additions.push({ id: ids.get(n.id)!, parent, props, ...(n.replaces ? { replaces: true } : {}) });
  }
  for (const [original, local] of variables) {
    if (!Object.hasOwn(destination.variables, local))
      destination.variables[local] = mapValue(source.variables[original]);
  }
  if (Object.keys(destination.assets ?? {}).length > 64)
    throw new Error("Import exceeds 64 drawing assets. Choose fewer components.");
  if ((destination.fonts?.length ?? 0) > 8)
    throw new Error("Import exceeds eight custom font faces. Choose fewer components.");
  if (destination.pages.length > 100 || destination.nodes.length + additions.length > 5000)
    throw new Error("Import fewer components.");
  if (linked && needed.size) {
    destination.links ??= {};
    destination.links[ids.get(requested[0])!] = {
      doc: id,
      component: requested[0],
      nodes: additions.map((n) => n.id),
      variables: [...variables.values()]
    };
  }
  return {
    additions,
    result:
      typeof selection === "string"
        ? ids.get(requested[0])
        : Object.fromEntries(requested.map((original, index) => [String(list[index]), ids.get(original)]))
  };
}
