import { createHash } from "node:crypto";
import {
  childrenOf,
  linkKeys,
  mergeProps,
  object,
  pageRoot,
  record,
  type NodeEntry,
  type Props,
  type Source
} from "./design-document.js";

// Slash paths are the public editing identities. Scene IDs are compact, stable
// DOM-safe strings, including for callers that select a layer on the canvas.
export function derived(path: string) {
  return "i" + createHash("sha256").update(path).digest("hex").slice(0, 20);
}
type Instance = {
  path: string;
  ids: Map<string, string>;
  patches: Map<string, Props>;
  slots: Map<string, Attachment[]>;
};
type Attachment = { node: NodeEntry; scope?: Instance };
type Origin = { instance: string; master: string };

function axes(group: NodeEntry) {
  const axes = record(group.props.reusable, "variants.reusable");
  if (!Object.keys(axes).length) throw new Error("Declare variant axes, e.g. reusable:{size:['sm','lg']}.");
  for (const [key, values] of Object.entries(axes)) {
    if (
      !Array.isArray(values) ||
      !values.length ||
      values.some((v) => typeof v !== "string" || !v) ||
      new Set(values).size !== values.length
    )
      throw new Error(group.id + ": use a list of distinct strings for " + key + ".");
  }
  return axes;
}

function matchAxes(group: NodeEntry, requested: unknown, partial: boolean) {
  const choices = axes(group);
  const selected = record(requested ?? {}, "variant");
  const result: Props = {};
  for (const key of Object.keys(selected))
    if (!Object.hasOwn(choices, key))
      throw new Error(
        "Unknown variant axis " + key + " on " + group.id + ". Use " + Object.keys(choices).join(", ") + "."
      );
  for (const [axis, values] of Object.entries(choices)) {
    if (partial && !Object.hasOwn(selected, axis)) continue;
    if (!Array.isArray(values)) throw new Error("Invalid variant axis " + axis + ".");
    const value = selected[axis] ?? values[0];
    if (!values.includes(value))
      throw new Error(
        "Unknown " + axis + " " + String(value) + " on " + group.id + ". Choose " + values.join(", ") + "."
      );
    result[axis] = value;
  }
  return result;
}

export function expandInstances(source: Source) {
  const byId = new Map(source.nodes.map((node) => [node.id, node]));
  const pages = new Set(source.pages.map((page) => page.id));
  const children = childrenOf(source.nodes);
  if (pages.size !== source.pages.length || source.pages.some((p) => byId.has(p.id)))
    throw new Error("Page IDs must be unique.");
  const expanded: NodeEntry[] = [];
  const origins = new Map<string, Origin>();
  const instances = new Map<string, { component: string; variant?: Props }>();
  const paths = new Map<string, string>();
  const replacements = new Map<string, string>();
  const selectors = new Map<string, (selector: string) => string>();
  const pageIds = new Map<string, string>();
  const warnings: string[] = [];
  const descendants = new Map<string, NodeEntry[]>();
  const variants = new Map<string, { node: NodeEntry; filter: Props }[]>();
  let budget = 0;
  function spend(count: number) {
    budget += count;
    if (budget > 5_000_000)
      throw new Error("Too many component expansions. Split this design into documents.");
  }
  function subtree(id: string): NodeEntry[] {
    const cached = descendants.get(id);
    if (cached) return cached;
    const result = (children.get(id) ?? []).flatMap((child) => [child, ...subtree(child.id)]);
    descendants.set(id, result);
    return result;
  }
  for (const node of source.nodes) {
    const { type, slot, reusable } = node.props;
    if (node.parent === pageRoot && (!node.pageId || !pages.has(node.pageId)))
      throw new Error("Missing page for " + node.id + ".");
    if (node.parent.includes("/") && byId.get(node.parent.split("/")[0])?.props.type !== "ref")
      throw new Error("Insert into a frame or an instance slot. Check " + node.parent + ".");
    if (
      slot !== undefined &&
      slot !== false &&
      (type !== "frame" || !Array.isArray(slot) || slot.some((id) => typeof id !== "string"))
    )
      throw new Error(node.id + ": use slot:[] or a list of recommended component IDs on a frame.");
    if (type === "variants") {
      axes(node);
      const group: { node: NodeEntry; filter: Props }[] = [];
      function list(id: string, owner: NodeEntry) {
        for (const child of children.get(id) ?? []) {
          if (child.props.reusable)
            group.push({
              node: child,
              filter: child.props.reusable === true ? {} : matchAxes(owner, child.props.reusable, true)
            });
          else list(child.id, owner);
        }
      }
      list(node.id, node);
      variants.set(node.id, group);
    } else if (reusable !== undefined && typeof reusable !== "boolean" && !object(reusable))
      throw new Error(node.id + ": use reusable:true or a variant selector.");
  }
  const variantChildren = new Set([...variants.values()].flatMap((g) => g.map((x) => x.node.id)));
  for (const node of source.nodes)
    if (node.props.type !== "variants" && object(node.props.reusable) && !variantChildren.has(node.id))
      throw new Error(node.id + ": place this variant in a variants group or use reusable:true.");
  function component(props: Props, id: string, instance?: string) {
    const target = typeof props.ref === "string" ? byId.get(props.ref) : undefined;
    if (!target?.props.reusable) throw new Error(id + ": ref must point to an existing reusable node.");
    const name = typeof target.props.name === "string" && target.props.name ? target.props.name : target.id;
    const choices = variants.get(target.id);
    const selected = choices ? matchAxes(target, props.variant, false) : undefined;
    if (instance && !instances.has(instance)) instances.set(instance, { component: name, variant: selected });
    if (!choices || !selected) {
      if (props.variant !== undefined) throw new Error("Use variant with a variants component.");
      return target;
    }
    const choice = choices.find((c) =>
      Object.entries(c.filter).every(([axis, value]) => selected[axis] === value)
    );
    if (!choices.length)
      throw new Error("Add at least one reusable child to " + target.id + " before making an instance.");
    if (!choice) warnings.push(id + ": no matching variant, using " + choices[0].node.id + ".");
    return (choice ?? choices[0]).node;
  }

  // Resolve names once, then preserve IDs over renames. When a variant
  // changes, an old child ID is translated via its unique name.
  function locate(master: NodeEntry, selector: string, patches: Map<string, Props>) {
    const parts = selector.split("/");
    const result: string[] = [];
    let current = master;
    for (const [i, part] of parts.entries()) {
      const nodes = subtree(current.id);
      spend(nodes.length + 1);
      let child = nodes.find((n) => n.id === part);
      if (!child) {
        const name = byId.get(part)?.props.name ?? part;
        const matches = nodes.filter((n) => n.props.name === name);
        if (matches.length !== 1)
          throw new Error(
            "Use a unique descendant ID for " +
              selector +
              " in " +
              current.id +
              ". Found " +
              matches.length +
              "."
          );
        child = matches[0];
      }
      if (i === parts.length - 1 || child.props.type === "ref") result.push(child.id);
      if (i < parts.length - 1)
        current =
          child.props.type === "ref"
            ? component(mergeProps(child.props, patches.get(result.join("/")) ?? {}), child.id)
            : child;
    }
    return result.join("/");
  }
  function visit(node: NodeEntry, parent: string, pageId: string, depth: number, scope?: Instance) {
    if (depth > 25 || expanded.length >= 5000)
      throw new Error("Too many expanded layers or nested instances.");
    const path = scope ? scope.path + "/" + node.id : node.id;
    const id = scope ? scope.ids.get(node.id)! : node.id;
    const attachments = [...(scope?.slots.get(node.id) ?? [])];
    const replacement = attachments.find((a) => a.node.replaces);
    if (replacement) {
      // A replacement has its own editable subtree. Keep its original
      // slash path and all incoming links valid as well.
      const fresh = replacement.scope?.ids.get(replacement.node.id) ?? replacement.node.id;
      paths.set(path, fresh);
      replacements.set(id, fresh);
      visit(replacement.node, parent, pageId, depth, replacement.scope);
      return;
    }
    paths.set(path, id);
    if (scope) {
      const slash = path.indexOf("/");
      origins.set(id, { instance: path.slice(0, slash), master: path.slice(slash + 1) });
    }
    pageIds.set(id, pageId);
    let props = mergeProps(node.props, scope?.patches.get(node.id) ?? {});
    if (scope) {
      delete props.reusable;
      for (const field of [...linkKeys, "group"]) {
        const value = props[field];
        if (field !== "ref" && typeof value === "string" && scope.ids.has(value))
          props[field] = scope.ids.get(value);
      }
    }
    let content = node;
    let childScope = scope;
    const chain: string[] = [];
    while (props.type === "ref") {
      const master = component(props, node.id, id);
      if (chain.includes(master.id) || chain.length + depth > 25)
        throw new Error(node.id + ": cyclic component reference.");
      chain.push(master.id);
      const patches = new Map<string, Props>();
      const previous = props.descendants === undefined ? {} : record(props.descendants, "descendants");
      const canonical: Props = {};
      const entries = Object.entries(previous).sort(([a], [b]) => a.split("/").length - b.split("/").length);
      for (const [selector, value] of entries) {
        const target = locate(master, selector, patches);
        const delta = record(value, "descendants." + selector);
        if (["id", "parent", "type", "reusable"].some((k) => Object.hasOwn(delta, k)))
          throw new Error("Use Replace or Insert for new nodes at " + selector + ".");
        canonical[target] = mergeProps(object(canonical[target]) ? canonical[target] : {}, delta);
        const [top, ...rest] = target.split("/");
        const patch = rest.length ? { descendants: { [rest.join("/")]: delta } } : delta;
        patches.set(top, mergeProps(patches.get(top) ?? {}, patch));
      }
      if (!scope && content === node) {
        // Even a replaced layer that no longer appears in the scene needs
        // its master identity for later replacements and resets.
        selectors.set(node.id, (key) => locate(master, key, patches));
        if (props.descendants) node.props.descendants = canonical;
      }
      const slots = new Map<string, Attachment[]>();
      function attach(target: string, attachment: Attachment) {
        const list = slots.get(target) ?? [];
        if ((attachment.node.replaces && list.length) || list.some((a) => a.node.replaces))
          throw new Error("Replace a slot only once.");
        slots.set(target, [...list, attachment]);
      }
      for (const slot of children.get(content.id) ?? []) {
        if (slot.parent === content.id) {
          attachments.push({ node: slot, scope: childScope });
          continue;
        }
        const target = locate(master, slot.parent.split("/").slice(1).join("/"), patches);
        if (!scope && content === node) slot.parent = node.id + "/" + target;
        attach(target, { node: slot, scope: childScope });
      }
      if (childScope) {
        for (const [key, items] of childScope.slots)
          if (key.startsWith(node.id + "/"))
            for (const item of items) attach(key.slice(node.id.length + 1), item);
      }
      const ids = new Map<string, string>([[master.id, id]]);
      const nodes = subtree(master.id);
      spend(nodes.length + 1);
      for (const child of nodes) {
        ids.set(child.id, derived(path + "/" + child.id));
        if (typeof child.props.group === "string")
          ids.set(child.props.group, derived(path + "/" + child.props.group));
      }
      const overrides = { ...props };
      for (const k of ["ref", "type", "variant", "descendants", "reusable"]) delete overrides[k];
      props = mergeProps(master.props, overrides);
      for (const k of ["x", "y", "position", "layoutPosition", "placeholder"])
        if (overrides[k] === undefined) delete props[k];
      delete props.reusable;
      for (const field of linkKeys) {
        const value = props[field];
        if (field !== "ref" && typeof value === "string" && ids.has(value)) props[field] = ids.get(value);
      }
      childScope = { path, ids, patches, slots };
      content = master;
    }
    if (props.type === "variants") props.type = "frame";
    // browserUrl belongs to the compiled scene, including inside instances.
    if (Object.hasOwn(props, "browserUrl") || Object.hasOwn(props, "browserFrame"))
      throw new Error("Use a browser node with url or pageId. browserUrl is a rendered field.");
    if (props.type === "browser") {
      if (
        content.props.type !== "browser" ||
        ["url", "deviceId", "zoom", "scrollX", "scrollY"].some((key) => props[key] !== content.props[key])
      )
        throw new Error("Refresh the original browser node to change its destination.");
      props.type = "frame";
      props.layout = "none";
      props.browserUrl = props.url;
      const frame = Object.fromEntries(
        ["zoom", "scrollX", "scrollY"].filter((k) => props[k] !== undefined).map((k) => [k, props[k]])
      );
      if (Object.keys(frame).length) props.browserFrame = frame;
      for (const key of ["url", "deviceId", "zoom", "scrollX", "scrollY"]) delete props[key];
    }
    if (props.type === "script") {
      props.type = "frame";
      props.layout = "none";
      delete props.scriptUri;
      delete props.inputs;
    }
    if (props.type === "note") {
      const { content = "", color = "#FEE484" } = props;
      delete props.content;
      delete props.color;
      Object.assign(props, { type: "frame", layout: "vertical", padding: 12, fill: color, cornerRadius: 4 });
      props.width ??= 200;
      props.height ??= "fit_content";
      const label = derived(path + "/content");
      paths.set(path + "/content", label);
      expanded.push({ id, parent, props, ...(parent === pageRoot ? { pageId } : {}) });
      expanded.push({
        id: label,
        parent: id,
        props: { type: "text", name: "Note", fontSize: 14, content, width: "fill_container", fill: "#29251A" }
      });
      return;
    }
    if (props.type === "group") {
      props.type = "frame";
      props.layout ??= "none";
      if (parent !== pageRoot) props.clip ??= false;
    }
    if (object(props.reusable)) props.reusable = true;
    // An instance owns its children after its slot is filled. Future
    // additions to the master must not be mixed with that content.
    const localChildren = attachments.length > 0 || props.children !== undefined;
    if (props.children !== undefined) {
      if (!Array.isArray(props.children) || props.children.length)
        throw new Error("Use a children array for " + path + ".");
      delete props.children;
    }
    expanded.push({ id, parent, props, ...(parent === pageRoot ? { pageId } : {}) });
    if (!localChildren)
      for (const child of children.get(content.id) ?? []) visit(child, id, pageId, depth + 1, childScope);
    if (localChildren && props.type !== "frame")
      throw new Error("Insert children into a frame slot. Check " + path + ".");
    for (const child of attachments) visit(child.node, id, pageId, depth + 1, child.scope);
  }
  for (const page of source.pages) {
    for (const node of children.get(pageRoot) ?? [])
      if (node.pageId === page.id) visit(node, pageRoot, page.id, 0);
  }
  for (const node of expanded)
    for (const key of linkKeys) {
      const value = node.props[key];
      if (typeof value === "string") node.props[key] = replacements.get(value) ?? paths.get(value) ?? value;
    }
  return { expanded, origins, instances, paths, selectors, pageIds, warnings };
}
