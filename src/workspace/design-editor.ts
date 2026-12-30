import { browserFields, browserSettings, placeWeb, readWeb, webJob, type WebJob } from "./design-web.js";
import type { BrowserUse } from "../kit/browser/browser-use.js";
import { helperSignatures, sessionBindings } from "./design-bindings.js";
import { createHash, randomBytes } from "node:crypto";
import { isStockId } from "../kit/prototype/stock.js";
import type { Generation } from "./design-media.js";
import { imageCapabilities, type ImageServices } from "./design-providers.js";
import { sameValue } from "../kit/prototype/scene.js";
import { parseExport, type ExportRequest } from "./design-export-plan.js";
import { traceImage, traceSource } from "./design-trace.js";
import { planArtwork, type Artwork } from "./design-artwork.js";
import type { Task } from "./prototype.js";
import { editAsset } from "./design-patch.js";
import { maxAssetBytes } from "../kit/prototype/schema.js";
import { assetPath, drawRecipe, readAsset } from "./design-recipes.js";
import { Variables, setVariables, themeOf, type Theme } from "./design-variables.js";
import { nameIndex, readNodes, publicId, scopedNames } from "./design-query.js";
import { components, importComponents, type Library } from "./design-library.js";
import { normalizeProperties, compileDesign, type Catalog, type Compiled } from "./design-layout.js";
import {
  pageRoot,
  documentRoot,
  DesignError,
  linkKeys,
  mergeProps,
  object,
  overrideMap,
  record,
  remap,
  treeOrder,
  remapPath,
  type NodeEntry,
  type Props,
  type Source
} from "./design-document.js";
import { parsePlayback, type Playback } from "./design-play.js";

function widthsOf(value: unknown): (number | undefined)[] {
  if (value === undefined) return [undefined];
  const widths: unknown[] = Array.isArray(value) ? value : [value];
  if (!widths.length || widths.length > 8) throw new Error("Check one to eight viewport widths.");
  return widths.map((width) => {
    if (typeof width !== "number" || !Number.isInteger(width) || width < 80 || width > 8192)
      throw new Error("Use a viewport width from 80 to 8192 pixels.");
    return width;
  });
}
export interface Capture {
  viewportWidth?: number;
  ids: string[];
  detail: boolean;
  state?: Record<string, string[]>;
}
const nodeId = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const alias = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
function text(value: unknown, field: string) {
  if (typeof value !== "string" || !value) throw new Error("Use a string for " + field + ".");
  return value;
}
function validateId(id: unknown) {
  if (typeof id !== "string" || !nodeId.test(id))
    throw new Error("Use a unique letter-led node ID up to 64 characters, or omit id.");
  return id;
}

export class DesignEditor {
  interrupted?: () => boolean;
  libraries: Library[] = [];
  assets: string[] = [];
  generations = new Map<string, Generation>();
  services: ImageServices = {};
  refreshMedia() {
    this.computed = undefined;
    this.viewports.clear();
  }
  private nodes = new Map<string, NodeEntry>();
  private lines = new Map<string, number>();
  private definitions = new Map<string, number>();
  private updates = new Map<string, Map<string, number>>();
  private computed?: Compiled;
  private cost = 0;
  private printed = 0;
  readonly output: unknown[][] = [];
  readonly notices = new Set<string>();
  readonly shots: Capture[] = [];
  readonly layouts: Props[] = [];
  private viewports = new Map<number, Compiled>();
  readonly exports: ExportRequest[] = [];
  readonly plays: Playback[] = [];
  autoPlay?: string;
  readonly touched = new Set<string>();
  readonly initial: Source;
  readonly source: Source;
  constructor(
    source: Source,
    readonly id: string,
    private icons: Catalog,
    public globals: Props = {},
    public helpers: Record<string, string> = {},
    private selection: string[] = []
  ) {
    this.initial = source;
    this.source = structuredClone(source);
    for (const node of this.source.nodes) this.nodes.set(node.id, node);
  }

  get page() {
    return this.source.pages[0].id;
  }

  pages() {
    return this.source.pages.map((page) => ({ ...page, isActive: page.id === this.page }));
  }
  private isPage(value: unknown) {
    return this.source.pages.some((p) => p.id === value);
  }
  private pageEdit(op: string, id: string, spec: unknown, index: unknown, line: number) {
    const pages = this.source.pages;
    const page = pages.find((item) => item.id === id);
    if (!page) throw new Error("Unknown page " + id + ".");
    if (op === "Update") {
      const patch = record(spec, "page");
      if (Object.keys(patch).some((k) => k !== "name")) throw new Error("Update a page with {name}.");
      page.name = text(patch.name, "page name");
      if (page.name.length > 100) throw new Error("Use up to 100 characters for a page name.");
    } else if (op === "Move") {
      if (spec !== documentRoot && spec != null) throw new Error("Move pages within document.");
      const to = index ?? pages.length - 1;
      if (typeof to !== "number" || !Number.isInteger(to) || to < 0 || to >= pages.length)
        throw new Error("Invalid page index.");
      pages.splice(pages.indexOf(page), 1);
      pages.splice(to, 0, page);
    } else if (op === "Delete") {
      if (pages.length <= 1) throw new Error("Keep at least one page.");
      for (const node of this.source.nodes.filter((n) => n.pageId === id)) this.remove(node, line);
      pages.splice(pages.indexOf(page), 1);
    } else if (op === "Copy") {
      if (spec !== documentRoot && spec != null) throw new Error("Copy pages into document.");
      const name = record(index ?? {}, "overrides").name ?? page.name + " copy";
      const target = this.add(documentRoot, { type: "page", name }, line);
      const roots = this.source.nodes.filter((n) => n.pageId === id);
      const all = roots.flatMap((n) => [n, ...treeOrder(this.source.nodes, n.id)]);
      const ids = new Map(all.map((n) => [n.id, this.nextId()]));
      for (const n of all) {
        const props = structuredClone(n.props);
        remap(props, ids);
        const fresh = this.add(
          n.pageId ? target : remapPath(n.parent, ids),
          { ...props, id: ids.get(n.id) },
          line,
          undefined,
          0,
          n.id
        );
        if (n.replaces) this.nodes.get(fresh)!.replaces = true;
      }
      return target;
    } else throw new Error("Use Update to rename a page.");
    this.touch(id, line);
    return id;
  }
  private owner(node: NodeEntry) {
    return node.pageId ?? node.parent;
  }
  private path(value: string) {
    const compiled = this.compile();
    if (compiled.paths.has(value)) return value;
    if (compiled.origins.has(value)) return publicId(compiled, value);
    if (value.includes("/")) {
      const [instance, ...parts] = value.split("/");
      let root = this.node(instance).id;
      // A public path may also include intermediate frame names. Only
      // nested instance boundaries survive in the canonical editing ID.
      const parents = new Map(compiled.expanded.map((n) => [n.id, n.parent]));
      for (const part of parts) {
        const id = compiled.paths.get(root) ?? root;
        const inside = (key: string) => {
          for (let parent = parents.get(key); parent; parent = parents.get(parent))
            if (parent === id) return true;
          return false;
        };
        this.charge(compiled.expanded.length);
        const possible = compiled.expanded.filter((n) => compiled.origins.has(n.id) && inside(n.id));
        const exact = possible.find((n) => publicId(compiled, n.id).split("/").at(-1) === part);
        const matches = exact ? [exact] : possible.filter((n) => n.props.name === part);
        if (!matches.length) {
          const resolve = compiled.selectors.get(instance);
          if (resolve) {
            const alias = instance + "/" + resolve(parts.join("/"));
            if (compiled.paths.has(alias)) return alias;
          }
        }
        if (matches.length !== 1)
          throw new Error(
            "Use a unique layer ID for " + part + " in " + root + ". Found " + matches.length + "."
          );
        root = publicId(compiled, matches[0].id);
      }
      return root;
    }
    return this.node(value).id;
  }
  private sceneId(value: unknown) {
    const key = text(value, "node");
    if (this.nodes.has(key)) return key;
    const path = this.path(key);
    return this.compile().paths.get(path) ?? path;
  }
  private charge(amount = 1) {
    this.cost += amount;
    if (this.cost > 4000000)
      throw new Error("Split this batch into smaller edits or reuse a single Get traversal.");
  }

  private touch(id: string, line: number) {
    for (const [master, link] of Object.entries(this.initial.links ?? {})) {
      const parent = this.nodes.get(id)?.parent;
      if (this.source.links?.[master] && (link.nodes.includes(id) || (parent && link.nodes.includes(parent))))
        throw new Error(
          "Edit the linked source or use Unlink('" + master + "') before editing its local master."
        );
    }
    this.computed = undefined;
    this.viewports.clear();
    this.touched.add(id);
    this.lines.set(id, line);
  }

  // Validation runs after the batch. A later rename or text change need not
  // be the operation that supplied an invalid field.
  problemLocation(id: string, path?: string) {
    const type = this.nodes.get(id)?.props.type;
    const writes = this.updates.get(id);
    const declaration = this.definitions.get(id);
    const ref = Object.keys(this.source.refs).find((key) => this.source.refs[key] === id);
    // Several fields can share one error. Start where the first offending
    // field was supplied, even if a later update changed another one.
    const locations = path
      ?.split(",")
      .map((key) => writes?.get(key.split(".")[0]) ?? declaration)
      .filter((line) => line !== undefined);
    return {
      ...(typeof type === "string" ? { nodeType: type.slice(0, 64) } : {}),
      ...(ref ? { ref } : {}),
      ...(locations?.length ? { line: Math.min(...locations) } : {})
    };
  }

  compile() {
    if (!this.computed) {
      this.charge(20 * this.nodes.size);
      const compiled = compileDesign(
        this.source,
        this.id,
        this.icons,
        this.lines,
        undefined,
        !!this.interrupted
      );
      if (compiled.provisional) return compiled;
      this.computed = compiled;
    }
    return this.computed;
  }

  viewport(width?: number) {
    if (width === undefined) return this.compile();
    const previous = this.viewports.get(width);
    if (previous) return previous;
    if (this.viewports.size >= 8) throw new Error("Compare up to eight viewport widths in a batch.");
    this.charge(20 * this.nodes.size);
    const result = compileDesign(
      structuredClone(this.source),
      this.id,
      this.icons,
      this.lines,
      width,
      !!this.interrupted
    );
    if (!result.provisional) this.viewports.set(width, result);
    return result;
  }

  private nextId() {
    let id;
    do {
      id = "n" + this.source.next++;
    } while (this.nodes.has(id) || this.isPage(id));
    return id;
  }

  private node(target: unknown) {
    const name = text(target, "target");
    const key = name.slice(1);
    const id = name.startsWith("@")
      ? Object.hasOwn(this.source.refs, key)
        ? this.source.refs[key]
        : key
      : name;
    const existing = this.nodes.get(id);
    if (existing) return existing;
    this.charge(this.nodes.size);
    const named = this.source.nodes.filter((n) => n.props.name === name);
    if (named.length === 1) return named[0];
    if (named.length > 1)
      throw new Error(
        "Ambiguous name " +
          name +
          ". Use " +
          named
            .slice(0, 5)
            .map((n) => n.id)
            .join(" or ") +
          "."
      );
    const candidates = Object.entries(this.source.refs).filter(([key]) => name.includes(key));
    const hint = candidates.length === 1 ? candidates[0][0] : undefined;
    throw new DesignError([
      {
        phase: "operation",
        code: "unknown_node",
        path: "target",
        message: "Unknown node " + name + ".",
        hint: hint ? "Use " + hint + " or inspect Get(page)." : "Inspect Get(page) or design_context.",
        edit: hint ? { find: JSON.stringify(name), replace: hint } : undefined
      }
    ]);
  }

  private parent(value: unknown): string {
    if (value === documentRoot) return documentRoot;
    if (value === pageRoot) return this.page;
    if (typeof value === "string" && this.isPage(value)) return value;
    if (
      typeof value === "string" &&
      (value.includes("/") ||
        (!this.nodes.has(value) && value.startsWith("i") && this.compile().origins.has(value)))
    ) {
      const path = this.path(value);
      const local = this.compile().paths.get(path);
      if (local && this.nodes.has(local)) return this.parent(local);
      this.requireEmptySlot(path);
      return path;
    }
    const node = this.node(value);
    if (node.props.type === "ref") {
      const { expanded, origins } = this.compile();
      const root = expanded.find((n) => n.id === node.id);
      if (
        root?.props.type === "frame" &&
        (Array.isArray(root.props.slot) || !expanded.some((n) => n.parent === node.id && origins.has(n.id)))
      ) {
        this.requireEmptySlot(node.id);
        return node.id;
      }
      const slots = expanded.filter(
        (item) => origins.get(item.id)?.instance === node.id && Array.isArray(item.props.slot)
      );
      if (slots.length === 1) {
        const path = publicId(this.compile(), slots[0].id);
        this.requireEmptySlot(path);
        return path;
      }
      throw new Error(
        "Insert into an instance with instanceId+'/'+slotId. Inspect Get(instanceId,{resolveInstances:true})."
      );
    }
    if (node.props.type !== "frame" && node.props.type !== "variants" && node.props.type !== "group")
      throw new Error(node.id + " is not a frame. Use a frame as parent.");
    return node.id;
  }

  private requireEmptySlot(path: string) {
    const { expanded, paths, origins } = this.compile();
    const target = paths.get(path) ?? path;
    if (
      expanded.find((n) => n.id === target)?.props.type !== "frame" ||
      expanded.some((n) => n.parent === target && origins.has(n.id))
    )
      throw new Error(
        "Insert into a frame that is empty in the master. Use Update or Replace on its existing children."
      );
  }

  // The public descendants map is also the serialization returned by Get.
  // Give each instance-owned tree real IDs so further edits, copies, and
  // selections address those layers directly.
  private materialize(node: NodeEntry, line: number, depth: number) {
    if (node.props.type !== "ref" || !object(node.props.descendants)) return;
    for (const [key, delta] of Object.entries(node.props.descendants)) {
      if (!object(delta) || (delta.type === undefined && delta.children === undefined)) continue;
      const path = node.id + "/" + key;
      const replace = delta.type !== undefined;
      const items = replace ? [delta] : delta.children;
      if (!Array.isArray(items)) throw new Error("Use a children array at " + key + ".");
      if (!replace && !items.length) continue;
      if (replace) delete node.props.descendants[key];
      else delta.children = [];
      for (const item of items) {
        const child = this.add(path, record(item, "child"), line, undefined, depth + 1);
        if (replace) this.nodes.get(child)!.replaces = true;
      }
    }
  }

  private traces: { target: string; url: string; options: Props; line: number }[] = [];
  readonly artwork: Artwork[] = [];
  readonly fontJobs: { family: string; path: string; weight: number }[] = [];
  private webJobs: WebJob[] = [];
  private pendingBrowser(id: string) {
    return this.webJobs
      .slice()
      .reverse()
      .find((job) => job.kind === "browser" && job.target === id);
  }
  private browserSource(node: NodeEntry, patch: Props) {
    if (patch.pageId !== undefined) return { pageId: patch.pageId };
    if (patch.url !== undefined) return { url: patch.url };
    // A Task page ID lasts only for this batch, never in the saved document.
    const pending = this.pendingBrowser(node.id)?.input;
    return pending?.pageId ? { pageId: pending.pageId } : { url: pending?.url ?? node.props.url };
  }
  readonly webResults: Props[] = [];
  readonly comparisons: { job: WebJob; capture: Awaited<ReturnType<typeof readWeb>> }[] = [];
  async finishDrawings(task: Task, signal?: AbortSignal, browser?: BrowserUse) {
    const captures = new Map<string, Awaited<ReturnType<typeof readWeb>>>();
    if (this.webJobs.length > 4) throw new Error("Use up to four page captures per batch.");
    for (const [index, job] of this.webJobs.entries()) {
      if (
        job.kind === "browser" &&
        this.webJobs.slice(index + 1).some((next) => next.kind === "browser" && next.target === job.target)
      )
        continue;
      const { target, line, kind } = job;
      if (kind !== "compare" && !this.nodes.has(target)) continue;
      if (kind === "browser") {
        const { width, height } = this.node(target).props;
        if (width !== undefined || height !== undefined)
          job.input = webJob(kind, target, { ...job.input, width, height }, line).input;
      }
      const key = JSON.stringify([job.kind, job.input]);
      const capture = captures.get(key) ?? (await readWeb(browser, job, signal));
      captures.set(key, capture);
      if (kind === "compare") {
        this.comparisons.push({ job, capture });
        continue;
      }
      const node = this.node(target);
      const stats = placeWeb(this.source, node.props, capture, job, (parent, spec) =>
        this.add(parent, spec, line)
      );
      this.touch(target, line);
      this.webResults.push({
        nodeId: target,
        pageId: capture.pageId,
        width: capture.width,
        height: capture.height,
        ...stats
      });
    }
    for (const { target, url, options, line } of this.traces) {
      signal?.throwIfAborted();
      const node = this.node(target);
      const shapes = await traceImage(task, this.source, node.props, url, options);
      signal?.throwIfAborted();
      if (node.props.layout !== "none" && this.source.nodes.some((n) => n.parent === target))
        throw new Error("Use an empty fixed-size frame or a manual frame for vector tracing.");
      this.placeArtwork(target, shapes, line);
    }
    for (const job of this.artwork) {
      for (const { id, width, height } of job.targets) {
        const node = this.node(id);
        if (
          node.props.type !== "frame" ||
          node.props.width !== width ||
          node.props.height !== height ||
          node.props.placeholder !== true ||
          this.source.nodes.some((n) => n.parent === id)
        )
          throw new Error("Keep generated frames empty and at the requested size until the artwork arrives.");
      }
    }
  }

  placeArtwork(id: string, shapes: Props[], line: number) {
    const node = this.node(id);
    node.props.layout = "none";
    node.props.placeholder = false;
    this.touch(id, line);
    return shapes.map((shape) => this.add(id, shape, line));
  }
  private theme(node: NodeEntry): Theme {
    let result: Theme = {};
    for (
      let current: NodeEntry | undefined = node;
      current;
      current = this.nodes.get(current.parent.split("/")[0])
    ) {
      if (current.props.theme !== undefined) result = { ...themeOf(current.props.theme), ...result };
    }
    return result;
  }
  private themedScript(node: NodeEntry) {
    return (
      node.props.type === "script" &&
      object(node.props.inputs) &&
      JSON.stringify(node.props.inputs).includes("$")
    );
  }
  private refreshTheme(root: NodeEntry, line: number) {
    if (!this.source.nodes.some((n) => this.themedScript(n))) return;
    for (const child of [root, ...treeOrder(this.source.nodes, root.id)])
      if (this.themedScript(child)) this.redraw(child, line);
  }

  private redraw(node: NodeEntry, line: number, depth = 0) {
    let shapes: Props[];
    try {
      shapes = drawRecipe(this.source, node.props, this.theme(node), this.interrupted);
    } catch (error) {
      if (this.interrupted?.()) throw new Error("Drawing batch cancelled or out of time.");
      throw new Error(
        "Script " +
          String(node.props.scriptUri) +
          ": " +
          (object(error) && typeof error.message === "string"
            ? error.message.slice(0, 512)
            : "could not generate layers")
      );
    }
    const previous = new Set(treeOrder(this.source.nodes, node.id).map((child) => child.id));
    for (const id of previous) {
      this.nodes.delete(id);
      this.touch(id, line);
    }
    if (previous.size) this.source.nodes = this.source.nodes.filter((n) => !previous.has(n.id));
    for (const spec of shapes) this.add(node.id, spec, line, undefined, depth + 1);
    this.touch(node.id, line);
  }

  private add(
    parent: string,
    spec: Props,
    line: number,
    keep?: string,
    depth = 0,
    snapshot?: string
  ): string {
    if (depth > 25 || this.nodes.size >= 5000)
      throw new Error("Design exceeds 5000 nodes or 24 nested layers.");
    const { id: requested, children, ...props } = spec;
    if (Object.hasOwn(props, "browserUrl")) throw new Error("Use type 'browser' with url or pageId.");
    if (props.truncated === true)
      throw new Error(
        "Get returned a truncated subtree. Use Update for a local edit or Get(id,{depth:26}) before Replace."
      );
    // Get reports computed metadata. It is recalculated after a round-trip.
    if (Object.hasOwn(props, "parentId") && (requested || object(props.bounds))) {
      delete props.parentId;
      delete props.bounds;
      delete props.childCount;
    }
    const id = keep ?? (requested === undefined ? this.nextId() : validateId(requested));
    if (keep && requested !== undefined && requested !== keep)
      throw new Error("Replace keeps the target id.");
    if (this.nodes.has(id) || this.isPage(id))
      throw new Error("Duplicate node " + id + ". Omit id for automatic IDs.");
    if (parent === documentRoot) {
      if (
        props.type !== "page" ||
        this.source.pages.length >= 100 ||
        Object.keys(props).some((k) => k !== "type" && k !== "name")
      )
        throw new Error("Insert up to 100 pages with Insert(document,{type:'page',name:'Kit'}).");
      const name = text(props.name ?? "Page " + (this.source.pages.length + 1), "page name");
      if (name.length > 100) throw new Error("Use up to 100 characters for a page name.");
      this.source.pages.push({ id, name });
      this.touch(id, line);
      if (children !== undefined) {
        if (!Array.isArray(children)) throw new Error("Use a children array.");
        for (const child of children) this.add(id, record(child, "child"), line, undefined, depth + 1);
      }
      return id;
    }
    const top = this.isPage(parent);
    if (props.type === "browser" && snapshot) {
      const pending = this.pendingBrowser(snapshot);
      const original = this.nodes.get(snapshot);
      if (props.pageId || props.url !== original?.props.url) snapshot = undefined;
      else if (browserFields.some((key) => props[key] !== original?.props[key])) {
        if (original) Object.assign(props, this.browserSource(original, {}));
        snapshot = undefined;
      } else if (pending) this.webJobs.push({ ...pending, target: id, line });
    }
    if (props.type === "browser" && !snapshot) {
      const { width, height, pageId, url } = props;
      this.webJobs.push(
        webJob(
          "browser",
          id,
          { width, height, ...browserSettings(props), ...(pageId ? { pageId } : { url }) },
          line
        )
      );
      delete props.pageId;
    }
    if (props.type === undefined) props.type = "frame";
    normalizeProperties(props, this.notices);
    if (!props.type) throw new Error("Insert needs a node type, e.g. type:'frame' or type:'text'.");
    const node: NodeEntry = { id, ...(top ? { parent: pageRoot, pageId: parent } : { parent }), props };
    this.nodes.set(id, node);
    this.source.nodes.push(node);
    this.definitions.set(id, line);
    this.updates.delete(id);
    this.touch(id, line);
    this.materialize(node, line, depth);
    if (props.type === "script" && !snapshot) {
      if (children !== undefined)
        throw new Error("Script children are generated. Use ConvertToLayers first.");
      this.redraw(node, line, depth);
    }
    if (children !== undefined) {
      if (
        (props.type !== "frame" &&
          props.type !== "variants" &&
          props.type !== "group" &&
          props.type !== "ref") ||
        !Array.isArray(children)
      )
        throw new Error("Use a children array on frames only.");
      for (const child of children) this.add(id, record(child, "child"), line, undefined, depth + 1);
    }
    return id;
  }

  private remove(node: NodeEntry, line: number) {
    this.charge(this.nodes.size);
    for (const child of [node, ...treeOrder(this.source.nodes, node.id)]) {
      this.nodes.delete(child.id);
      this.webJobs = this.webJobs.filter((job) => job.target !== child.id);
      this.traces = this.traces.filter((job) => job.target !== child.id);
      this.touch(child.id, line);
    }
    this.source.nodes = this.source.nodes.filter((child) => this.nodes.has(child.id));
  }

  private move(node: NodeEntry, parent: string, index: unknown, line: number) {
    this.charge(this.nodes.size);
    let ancestor = this.nodes.get(parent.split("/")[0]);
    while (ancestor) {
      if (ancestor.id === node.id) throw new Error("Move would create a cycle at " + node.id + ".");
      ancestor = this.nodes.get(ancestor.parent.split("/")[0]);
    }
    const previousTheme = this.theme(node);
    const nodes = this.source.nodes.filter((n) => n !== node);
    const siblings = nodes.filter((n) => this.owner(n) === parent);
    if (
      index !== undefined &&
      index !== null &&
      (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > siblings.length)
    )
      throw new Error("Move index must be between 0 and " + siblings.length + ".");
    const before = typeof index === "number" ? siblings[index] : undefined;
    if (parent === documentRoot) throw new Error("Move nodes into a page or frame.");
    if (this.isPage(parent)) {
      node.pageId = parent;
      node.parent = pageRoot;
    } else {
      delete node.pageId;
      node.parent = parent;
    }
    delete node.replaces;
    nodes.splice(before ? nodes.indexOf(before) : nodes.length, 0, node);
    this.source.nodes = nodes;
    if (!sameValue(previousTheme, this.theme(node))) this.refreshTheme(node, line);
    this.touch(node.id, line);
    return node.id;
  }

  private copy(node: NodeEntry, parent: string, overrides: Props, line: number, nodes = this.source.nodes) {
    if (["id", "parent", "type", "ref", "children"].some((k) => Object.hasOwn(overrides, k)))
      throw new Error("Copy assigns its own identities. Use overrides for properties.");
    normalizeProperties(overrides, this.notices, true, node.props.type);
    this.charge(nodes.length);
    const descendants = treeOrder(nodes, node.id);
    const container = parent.split("/")[0];
    const within = node.id === container || descendants.some((d) => d.id === container);
    const variantCopy =
      object(node.props.reusable) &&
      this.nodes.get(container)?.props.type === "variants" &&
      node.props.type !== "variants";
    if (node.props.reusable && !within && !variantCopy)
      return this.add(parent, { ...overrides, type: "ref", ref: node.id }, line);
    const patches = overrideMap(descendants, node.props.type === "ref" ? undefined : overrides.descendants);
    const instanceOverrides = node.props.type === "ref" ? overrides.descendants : undefined;
    delete overrides.descendants;
    if (node.props.type === "script") return this.add(parent, mergeProps(node.props, overrides), line);
    const all = [node, ...descendants];
    const ids = new Map<string, string>();
    for (const child of all) {
      ids.set(child.id, this.nextId());
      if (typeof child.props.group === "string" && !ids.has(child.props.group))
        ids.set(child.props.group, this.nextId());
    }
    for (const child of all) {
      const props = structuredClone(
        child === node ? mergeProps(child.props, overrides) : (patches.get(child.id) ?? child.props)
      );
      if (child === node && within) delete props.reusable;
      remap(props, ids);
      const id = ids.get(child.id)!;
      if (this.isPage(parent) && child === node) {
        if (!Object.hasOwn(overrides, "x")) delete props.x;
        if (!Object.hasOwn(overrides, "y")) delete props.y;
      }
      this.add(
        child === node ? parent : remapPath(child.parent, ids),
        { ...props, id },
        line,
        undefined,
        0,
        child.id
      );
      if (child !== node && child.replaces) this.nodes.get(id)!.replaces = true;
    }
    // Preserve snapshots for unchanged scripts. Redraw only after the full subtree exists.
    for (const child of descendants) {
      if (child.props.type !== "script") continue;
      const clone = this.node(ids.get(child.id)!);
      if (
        ["inputs", "scriptUri", "width", "height"].some((k) => !sameValue(child.props[k], clone.props[k])) ||
        (this.themedScript(clone) && !sameValue(this.theme(child), this.theme(clone)))
      )
        this.redraw(clone, line);
    }
    const target = ids.get(node.id)!;
    if (instanceOverrides !== undefined) this.update(target, { descendants: instanceOverrides }, line);
    return target;
  }

  private manualLayout(node: NodeEntry, line: number) {
    // Preserve the geometry seen by the designer. In a manual layout 'fill'
    // no longer has a parent axis to resolve it against.
    const { geometry } = this.compile();
    const measured = geometry.get(node.id)!.bounds;
    for (const axis of ["width", "height"] as const)
      if (node.props[axis] === undefined || node.props[axis] === "fit_content")
        node.props[axis] = measured[axis];
    for (const child of this.source.nodes) {
      if (
        child.parent !== node.id ||
        child.props.position === "absolute" ||
        child.props.layoutPosition === "absolute" ||
        child.props.anchorTo
      )
        continue;
      const box = geometry.get(child.id)!.bounds;
      for (const k of ["margin", "marginTop", "marginRight", "marginBottom", "marginLeft"])
        delete child.props[k];
      child.props.x = box.x;
      child.props.y = box.y;
      for (const axis of ["width", "height"] as const)
        if (child.props[axis] === "fill_container") child.props[axis] = box[axis];
      this.touch(child.id, line);
    }
  }

  private update(target: unknown, patch: Props, line: number): string {
    if (Object.hasOwn(patch, "browserUrl")) throw new Error("Use RefreshBrowser to update the website.");
    if (["type", "parent", "children", "id"].some((k) => Object.hasOwn(patch, k)))
      throw new Error("Use Move for parent changes or Replace for type and children.");
    if (
      typeof target === "string" &&
      !this.nodes.has(target) &&
      (target.includes("/") || target.startsWith("i"))
    ) {
      const id = this.sceneId(target);
      if (this.nodes.has(id)) return this.update(id, patch, line);
      const origin = this.compile().origins.get(id);
      if (origin) return this.updateInstance(origin.instance, origin.master, patch, line);
    }
    const node = this.node(target);
    normalizeProperties(patch, this.notices, true, node.props.type);
    if (patch.layout === "none" && node.props.type === "frame" && node.props.layout !== "none")
      this.manualLayout(node, line);
    if (node.props.type === "ref" && (object(patch.descendants) || patch.descendants === null)) {
      const entries = Object.entries(patch.descendants ?? {});
      const changing = patch.variant !== undefined || patch.ref !== undefined;
      const clear = (key: string) => {
        const path = node.id + "/" + key;
        for (const child of this.source.nodes.filter((n) => n.parent === path)) this.remove(child, line);
        if (object(node.props.descendants)) delete node.props.descendants[key];
      };
      // Resolve removals against the outgoing master. Otherwise a stale override
      // can make it impossible even to compile the requested target variant.
      if (patch.descendants === null) {
        for (const child of this.source.nodes.filter((n) => n.parent.startsWith(node.id + "/")))
          this.remove(child, line);
        delete node.props.descendants;
      } else {
        if (entries.some(([, v]) => v === null)) {
          const old = this.compile().selectors.get(node.id);
          for (const [key, delta] of entries) if (delta === null) clear(old ? old(key) : key);
        }
        if (changing) {
          node.props = mergeProps(
            node.props,
            Object.fromEntries(Object.entries(patch).filter(([key]) => key === "variant" || key === "ref"))
          );
          this.touch(node.id, line);
        }
        const remaining = entries.filter(([, delta]) => delta !== null);
        const canonical = remaining.length ? this.compile().selectors.get(node.id) : undefined;
        const overrides: Props = {};
        for (const [name, delta] of remaining) {
          const key = canonical ? canonical(name) : name;
          if (object(delta) && (delta.type !== undefined || delta.children !== undefined)) clear(key);
          overrides[key] = delta;
        }
        patch.descendants = overrides;
      }
    }
    if (
      node.props.type === "browser" &&
      (patch.pageId !== undefined ||
        patch.url !== undefined ||
        browserFields.some((key) => Object.hasOwn(patch, key)))
    ) {
      const merged = mergeProps(node.props, patch);
      const changing =
        patch.deviceId && patch.deviceId !== "responsive" && patch.deviceId !== node.props.deviceId;
      const { width, height } = changing ? patch : merged;
      const job = webJob(
        "browser",
        node.id,
        { width, height, ...browserSettings(merged), ...this.browserSource(node, patch) },
        line
      );
      if (changing) Object.assign(patch, { width: job.input.width, height: job.input.height });
      this.webJobs.push(job);
      delete patch.pageId;
    }
    node.props = mergeProps(node.props, patch);
    const writes = this.updates.get(node.id) ?? new Map<string, number>();
    for (const key of Object.keys(patch)) writes.set(key, line);
    this.updates.set(node.id, writes);
    this.materialize(node, line, 0);
    if (
      node.props.type === "script" &&
      ["inputs", "scriptUri", "width", "height"].some((key) => Object.hasOwn(patch, key))
    )
      this.redraw(node, line);
    else if (Object.hasOwn(patch, "theme")) this.refreshTheme(node, line);
    if (node.props.type === "button" && patch.icon) {
      node.props.iconPosition ??= "left";
    }
    this.touch(node.id, line);
    return node.id;
  }

  private updateInstance(instance: string, master: string, patch: Props, line: number) {
    const node = this.node(instance);
    this.update(node.id, { descendants: { [master]: patch } }, line);
    return instance;
  }

  // Keep style/data globals in the session. Only node references are
  // part of the artifact. A failed batch changes neither set of bindings.
  bindings(values: Props, final: boolean, functions: Props, available: unknown, skipped: unknown) {
    const refs: Record<string, string> = {};
    const data: Props = {};
    for (const [key, id] of Object.entries(values)) {
      if (!alias.test(key) || key === "page") continue;
      if (
        typeof id === "string" &&
        (this.nodes.has(id) || this.isPage(id) || Object.hasOwn(this.source.resources ?? {}, id))
      )
        refs[key] = id;
      else if (final && !(typeof id === "string" && (this.touched.has(id) || this.initial.refs[key] === id)))
        data[key] = id;
    }
    if (final) {
      const helpers: Record<string, string> = {};
      for (const [k, code] of Object.entries(functions)) {
        if (alias.test(k) && typeof code === "string" && k !== "page") helpers[k] = code;
      }
      const saved = sessionBindings(data, helpers, refs, available, skipped, this.notices);
      this.globals = saved.globals;
      this.helpers = saved.helpers;
    }
    if (Object.keys(refs).length > 500)
      throw new Error("Keep at most 500 named IDs. Use a local array for loops.");
    this.source.refs = refs;
    const bind = (props: Props, id: string) => {
      for (const field of linkKeys) {
        const ref = props[field];
        if (typeof ref === "string" && ref.startsWith("@")) {
          const key = ref.slice(1);
          const target = Object.hasOwn(refs, key) ? refs[key] : key;
          if (!this.nodes.has(target)) continue;
          props[field] = target;
          this.touch(id, this.lines.get(id) ?? 0);
        }
      }
    };
    this.charge(this.nodes.size);
    for (const node of this.source.nodes) {
      bind(node.props, node.id);
      if (object(node.props.descendants))
        for (const props of Object.values(node.props.descendants)) if (object(props)) bind(props, node.id);
    }
  }

  private queryTarget(target: unknown) {
    return typeof target === "string" && (target === documentRoot || this.isPage(target))
      ? target
      : this.sceneId(target);
  }

  private query(target: unknown, options: unknown, visitor: boolean) {
    const compiled = this.viewport(
      object(options) && typeof options.viewportWidth === "number"
        ? widthsOf(options.viewportWidth)[0]
        : undefined
    );
    const id = this.queryTarget(target);
    this.charge(compiled.expanded.length);
    return readNodes(this.source, compiled, id, options, visitor);
  }

  private findSpace(page: unknown, options: unknown) {
    const anchor = this.isPage(page) ? undefined : this.compile().geometry.get(this.sceneId(page));
    const pageId = anchor ? this.compile().pageIds.get(anchor.board) : page;
    const { width, height, padding = 0, direction = "right" } = record(options ?? {}, "space");
    if (
      typeof width !== "number" ||
      typeof height !== "number" ||
      typeof padding !== "number" ||
      width <= 0 ||
      height <= 0 ||
      padding < 0
    )
      throw new Error("Use positive dimensions and padding.");
    if (!["right", "left", "top", "bottom", "up", "down"].includes(String(direction)))
      throw new Error("Use right, bottom, left or top for direction.");
    const { doc, geometry } = this.compile();
    const boards = doc.boards
      .filter((board) => board.pageId === pageId)
      .map((board) => geometry.get(board.id)!.bounds);
    const pos = { x: anchor?.worldBounds.x ?? 0, y: anchor?.worldBounds.y ?? 0, parentId: pageId };
    if (!boards.length) return pos;
    this.charge(boards.length);
    // Scan along one axis from the selected board. Unrelated rows and
    // columns must not push a new neighbor to the far edge of the page.
    const horizontal = direction === "right" || direction === "left";
    const forward = direction === "right" || direction === "bottom" || direction === "down";
    const axis = horizontal ? "x" : "y",
      cross = horizontal ? "y" : "x";
    const length = horizontal ? "width" : "height",
      breadth = horizontal ? "height" : "width";
    const size = horizontal ? width : height,
      span = horizontal ? height : width;
    const origins = anchor ? [anchor.worldBounds] : boards;
    pos[axis] = forward
      ? Math.max(...origins.map((b) => b[axis] + b[length])) + padding
      : Math.min(...origins.map((b) => b[axis])) - padding - size;
    if (!anchor) return pos;
    boards.sort((a, b) => (forward ? a[axis] - b[axis] : b[axis] + b[length] - a[axis] - a[length]));
    for (const box of boards) {
      if (pos[cross] + span + padding <= box[cross] || pos[cross] >= box[cross] + box[breadth] + padding)
        continue;
      if (pos[axis] + size + padding <= box[axis] || pos[axis] >= box[axis] + box[length] + padding) continue;
      pos[axis] = forward ? box[axis] + box[length] + padding : box[axis] - padding - size;
    }
    return pos;
  }

  private views(value: unknown) {
    const list: unknown[] = Array.isArray(value) ? value : [value ?? this.page];
    return list.flatMap((item) => {
      if (this.isPage(item)) {
        const boards = this.source.nodes.filter((n) => n.pageId === item);
        const resolved = boards.some((n) => typeof n.props.enabled === "string" || n.props.type === "ref")
          ? this.compile().resolved
          : undefined;
        const visible = boards.filter((n) => (resolved?.get(n.id) ?? n.props).enabled !== false);
        if (boards.length && !visible.length) throw new Error("Enable a board before viewing the page.");
        return visible.map((n) => n.id);
      }
      return [this.sceneId(item)];
    });
  }
  private playTargets(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((v) => this.playTargets(v));
    if (object(value))
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key.includes("/") ? this.sceneId(key) : key,
          key === "value" && typeof item === "string" ? item : this.playTargets(item)
        ])
      );
    return typeof value === "string" && value.includes("/") ? this.sceneId(value) : value;
  }
  run(op: string, args: unknown[], line: number): unknown {
    this.charge();
    const unwrap = (v: unknown) => (object(v) && typeof v.id === "string" ? v.id : v);
    const [target, second, c] = args;
    const a = [
      "Get",
      "Names",
      "Insert",
      "Update",
      "Delete",
      "Replace",
      "Copy",
      "Move",
      "Children",
      "Bounds",
      "Play",
      "Generate",
      "ImportWeb",
      "ScreenshotWeb",
      "CompareWeb",
      "RefreshBrowser",
      "TakeScreenshot"
    ].includes(op)
      ? unwrap(target)
      : target;
    const b = ["Move", "Copy", "Generate"].includes(op) ? unwrap(second) : second;
    if (
      typeof a === "string" &&
      this.isPage(a) &&
      ["Move", "Copy", "Update", "Delete", "Replace"].includes(op)
    )
      return this.pageEdit(op, a, b, c, line);
    switch (op) {
      case "ScreenshotWeb":
      case "ImportWeb": {
        const { x, y, name, ...input } = record(b, "page import");
        const target = this.add(
          this.parent(a),
          {
            type: "frame",
            layout: "none",
            name: name ?? "Web",
            width: input.width ?? 1280,
            height: input.height ?? 800,
            ...(x !== undefined ? { x } : {}),
            ...(y !== undefined ? { y } : {})
          },
          line
        );
        this.webJobs.push(webJob(op === "ImportWeb" ? "import" : "screenshot", target, input, line));
        return target;
      }
      case "RefreshBrowser": {
        const node = this.node(a);
        if (node.props.type !== "browser") throw new Error("Select a browser node.");
        const { width, height } = node.props;
        const source = typeof b === "string" ? { pageId: b } : b === undefined ? {} : record(b, "browser");
        const fallback = this.browserSource(node, source);
        const changing =
          source.deviceId && source.deviceId !== "responsive" && source.deviceId !== node.props.deviceId;
        const job = webJob(
          "browser",
          node.id,
          { ...(changing ? {} : { width, height }), ...browserSettings(node.props), ...fallback, ...source },
          line
        );
        Object.assign(node.props, browserSettings(job.input));
        if (job.input.width !== undefined) {
          node.props.width = job.input.width;
          node.props.height = job.input.height;
          this.touch(node.id, line);
        }
        this.webJobs.push(job);
        return node.id;
      }
      case "CompareWeb": {
        const { state, ...input } = record(b, "comparison");
        const resolved = state
          ? Object.fromEntries(
              Object.entries(record(state, "state")).map(([name, values]) => {
                if (!["show", "hide", "check", "uncheck"].includes(name))
                  throw new Error("Use show, hide, check or uncheck.");
                return [name, (Array.isArray(values) ? values : [values]).map((id) => this.sceneId(id))];
              })
            )
          : undefined;
        const target = this.sceneId(a);
        this.webJobs.push(webJob("compare", target, input, line, resolved));
        return target;
      }
      case "LoadFont": {
        const family = text(a, "family").trim(),
          path = text(b, "file");
        const weight = c ?? 400;
        if (
          !/^[A-Za-z0-9 ._-]{1,64}$/.test(family) ||
          typeof weight !== "number" ||
          !Number.isInteger(weight) ||
          weight < 100 ||
          weight > 900 ||
          this.fontJobs.length >= 8
        )
          throw new Error(
            "LoadFont(family, taskPath or 'google', weight=400) supports eight faces, simple family names and weights 100–900."
          );
        this.fontJobs.push({ family, path, weight });
        return family;
      }
      case "ReadAsset":
        return readAsset(this.source, a);
      case "EditAsset":
      case "WriteAsset": {
        const path = assetPath(a);
        const content = op === "EditAsset" ? editAsset(readAsset(this.source, path), b, this.interrupted) : b;
        if (typeof content !== "string" || Buffer.byteLength(content) > maxAssetBytes)
          throw new Error("WriteAsset expects up to 1 MiB of text.");
        const assets = (this.source.assets ??= {});
        if (assets[path] === content) return path;
        if (!Object.hasOwn(assets, path) && Object.keys(assets).length >= 64)
          throw new Error("Use at most 64 drawing assets.");
        assets[path] = content;
        for (const node of this.source.nodes.filter(
          (n) => n.props.type === "script" && n.props.scriptUri === path
        ))
          this.redraw(node, line);
        this.refreshMedia();
        return path;
      }
      case "ConvertToLayers": {
        const node = this.node(unwrap(a));
        if (node.props.type !== "script") throw new Error("Select a script node.");
        delete node.props.inputs;
        delete node.props.scriptUri;
        node.props.type = "frame";
        node.props.layout = "none";
        this.touch(node.id, line);
        return node.id;
      }
      case "Generate": {
        const url = "generation:" + randomBytes(12).toString("hex");
        if (a === "svg" || a === "icons") {
          if (args.length !== 3 || this.artwork.length >= 12)
            throw new Error(
              "Generate vector artwork with a target and style prompt. Use at most 12 requests per batch."
            );
          const plan = planArtwork(a, b, c, line, (id) => this.node(id));
          for (const item of plan.targets) {
            if (this.artwork.some((j) => j.targets.some((t) => t.id === item.id)))
              throw new Error("Use one generation per frame.");
            this.update(item.id, { placeholder: true }, line);
          }
          this.artwork.push(plan);
          return;
        }
        if (a === "remove-background" || a === "replace-background") {
          if (args.length !== (a === "remove-background" ? 2 : 3))
            throw new Error(
              "Use Generate('remove-background',sourceUrl) or Generate('replace-background',sourceUrl,prompt)."
            );
          const query = a === "remove-background" ? a : text(c, "background").trim();
          if (!query || query.length > 4096)
            throw new Error("Describe the new background in 1–4096 characters.");
          const source = traceSource(this.source, b);
          if (/^(generation:|pending_)/.test(source))
            throw new Error(
              "Wait until the source image is ready and read its resolved fill URL in the next batch."
            );
          this.generations.set(url, { kind: a, source, query });
          return url;
        }
        if (a === "vectorize-image") {
          if (this.traces.length >= 4) throw new Error("Trace at most four images per batch.");
          const target = this.parent(b);
          if (this.node(target).props.type !== "frame")
            throw new Error("Use a fixed-size frame for vector tracing.");
          this.traces.push({
            target,
            url: traceSource(this.source, unwrap(c)),
            options: record(args[3] ?? {}, "trace options"),
            line
          });
          return target;
        }
        if (
          (a !== "stock" && a !== "ai") ||
          typeof c !== "string" ||
          !c.trim() ||
          c.length > (a === "stock" ? 500 : 4096)
        )
          throw new Error(
            "See design_help({topic:'generate'}) for stock, ai, svg, icons, vectorize-image, remove-background and replace-background."
          );
        const options = args[3];
        if (
          args.length > 4 ||
          (options !== undefined &&
            (a !== "stock" || !object(options) || Object.keys(options).some((k) => k !== "provider")))
        )
          throw new Error(
            "Use Generate('stock',id,'subject',{provider:'unsplash'}) or Generate('ai',id,'prompt')."
          );
        const choice: unknown = object(options) ? options.provider : undefined;
        const id =
          typeof choice === "string"
            ? choice
                .trim()
                .toLowerCase()
                .replace(/^wikimedia commons$|^commons$/, "wikimedia")
            : choice;
        const provider = id === "auto" ? undefined : id;
        if (provider !== undefined && !isStockId(provider))
          throw new Error(
            "Choose a stock provider from Assets('info').services.stock: pexels, unsplash, pixabay, wikimedia or auto."
          );
        // The saved document may predate both the target and its chosen fill.
        // Preserve the paint immediately before the first Generate in this batch.
        const fill = typeof b === "string" ? this.nodes.get(b)?.props.fill : undefined;
        const prior =
          object(fill) && fill.type === "image" && typeof fill.url === "string"
            ? (this.generations.get(fill.url)?.prior ?? fill)
            : fill;
        this.generations.set(url, { kind: a, query: c.trim(), provider, prior });
        return this.update(b, { fill: { type: "image", url, mode: "cover" } }, line);
      }
      case "Assets":
        if (a === "info")
          return { services: imageCapabilities(this.services), assets: this.source.images ?? {} };
        return [...new Set([...this.assets, ...Object.keys(this.source.media ?? {})])].slice(0, 100);
      case "Libraries":
        return this.libraries.map(({ doc, source }) => ({
          doc,
          title: source.title,
          components: components(source)
        }));
      case "Unlink": {
        if (typeof a !== "string" || !this.source.links?.[a])
          throw new Error("Use Unlink(localMasterId) with a link listed by design_context.");
        delete this.source.links[a];
        if (!Object.keys(this.source.links).length) delete this.source.links;
        return a;
      }
      case "Link":
      case "Import": {
        const url = object(a) ? a.url : a;
        if (op === "Import" && typeof url === "string" && /^https:\/\//i.test(url)) {
          if (b !== undefined || (object(a) && Object.keys(a).length !== 1))
            throw new Error("Import(url) takes one public HTTPS image.");
          const id = "image" + createHash("sha256").update(url).digest("hex").slice(0, 20);
          this.source.resources ??= {};
          const old = Object.hasOwn(this.source.resources, id) ? this.source.resources[id] : undefined;
          if (!old || this.source.images?.[old.url]?.status !== "ready") {
            this.source.resources[id] = { type: "image", url };
            this.touch(id, line);
          }
          return id;
        }
        const lib = this.libraries.find((item) => item.doc === a || item.id === a);
        if (!lib) throw new Error("Choose a saved document in this task with Libraries().");
        const { additions, result } = importComponents(lib, b, this.source, op === "Link");
        for (const node of additions) {
          if (this.nodes.has(node.id))
            throw new Error("That component is already embedded inside an imported component.");
          this.source.nodes.push(node);
          this.nodes.set(node.id, node);
          this.touch(node.id, line);
        }
        return result;
      }
      case "Pages":
        return this.pages();
      case "Selection": {
        if (!this.selection.length) return [];
        const compiled = this.compile();
        return this.selection.flatMap((id) => {
          const art = compiled.doc.boards.find((b) => b.standalone && b.layers[0]?.id === id);
          const node = this.nodes.get(art?.id ?? id) ?? compiled.expanded.find((n) => n.id === id);
          return node
            ? [{ id: publicId(compiled, node.id), type: node.props.type, name: node.props.name }]
            : [];
        });
      }
      case "Insert":
        return this.add(this.parent(a), record(b, "spec"), line);
      case "Delete":
        if (typeof a === "string" && a.includes("/"))
          throw new Error(
            "Hide one instance layer with Update(path,{enabled:false}). Delete its master layer to remove it everywhere."
          );
        this.remove(this.node(a), line);
        return;
      case "Update":
        if (object(b) && !Object.keys(b).length) {
          this.notices.add("Empty Update ignored. Use Update(id,{property:value}). Children returns IDs.");
          if (a === null || a === undefined) return;
          return this.sceneId(a);
        }
        return this.update(a, record(b, "patch"), line);
      case "Copy": {
        const props = record(c ?? {}, "overrides");
        if (typeof a === "string" && !this.nodes.has(a) && (a.includes("/") || a.startsWith("i"))) {
          const id = this.sceneId(a);
          const { expanded, origins } = this.compile();
          const local = this.nodes.get(id);
          if (local)
            return this.copy(
              local,
              this.parent(b ?? this.owner(this.node(local.parent.split("/")[0]))),
              props,
              line
            );
          const owner = origins.get(id);
          if (owner)
            return this.copy(
              expanded.find((n) => n.id === id)!,
              this.parent(b ?? this.owner(this.node(owner.instance))),
              props,
              line,
              expanded
            );
        }
        const node = this.node(a);
        return this.copy(node, this.parent(b ?? this.owner(node)), props, line);
      }
      case "Move": {
        if (typeof a === "string" && a.includes("/"))
          throw new Error(
            "Move the master layer, or Copy the layer and hide the original with Update(path,{enabled:false})."
          );
        const node = this.node(a);
        return this.move(node, this.parent(b ?? this.owner(node)), c, line);
      }
      case "Replace": {
        if (typeof a === "string" && !this.nodes.has(a) && (a.includes("/") || a.startsWith("i"))) {
          const path = this.path(a);
          if (path.includes("/")) {
            const replacement = record(b, "spec");
            if (replacement.id === path || replacement.id === a) delete replacement.id;
            const local = this.compile().paths.get(path);
            if (local && this.nodes.has(local)) return this.run("Replace", [local, replacement], line);
            for (const child of this.source.nodes.filter((n) => n.parent === path)) this.remove(child, line);
            const id = this.add(path, replacement, line);
            this.node(id).replaces = true;
            return id;
          }
        }
        const node = this.node(a);
        const parent = this.owner(node);
        const index = this.source.nodes.filter((n) => this.owner(n) === parent).indexOf(node);
        this.remove(node, line);
        this.add(parent, record(b, "spec"), line, node.id);
        const id = this.move(this.node(node.id), parent, index, line);
        if (node.replaces) this.node(id).replaces = true;
        return id;
      }
      case "Title":
        this.source.title = text(a, "title").trim();
        this.computed = undefined;
        this.viewports.clear();
        return;
      case "Get":
        return this.query(a ?? this.page, b, c === true);
      case "Names": {
        const compiled = this.compile();
        this.charge(compiled.expanded.length);
        return scopedNames(this.source, compiled, this.queryTarget(a ?? this.page));
      }
      case "Children": {
        const target = a ?? this.page;
        if (target === documentRoot) return this.source.pages.map((p) => p.id);
        this.charge(this.nodes.size);
        if (this.isPage(target)) return this.source.nodes.filter((n) => n.pageId === target).map((n) => n.id);
        const id = this.sceneId(target);
        if (this.nodes.has(id) && this.nodes.get(id)?.props.type !== "ref")
          return this.source.nodes.filter((n) => n.parent === id).map((n) => n.id);
        const compiled = this.compile();
        return compiled.expanded.filter((n) => n.parent === id).map((n) => publicId(compiled, n.id));
      }
      case "GetVariables":
        return { variables: this.source.variables, themes: new Variables(this.source.variables).themes };
      case "SetVariables":
        this.source.variables = setVariables(this.source.variables, record(a, "variables"), b);
        for (const node of this.source.nodes.filter((n) => this.themedScript(n))) this.redraw(node, line);
        this.refreshMedia();
        return;
      case "FindEmptySpace":
        return this.findSpace(a, b);
      case "Bounds": {
        if (b !== undefined && b !== "parent" && b !== "board" && b !== "world")
          throw new Error("Use Bounds(id), Bounds(id,'board') or Bounds(id,'world').");
        const { geometry } = this.compile();
        const id = this.sceneId(a);
        const g = geometry.get(id)!;
        const box = b === "board" ? g.boardBounds : b === "world" ? g.worldBounds : g.bounds;
        return { ...box, centerX: box.x + box.width / 2, centerY: box.y + box.height / 2 };
      }
      case "Print":
        {
          const size = Buffer.byteLength(JSON.stringify(args));
          if (this.printed + size > 24576 || this.output.length >= 100) {
            this.notices.add(
              "Print reached 24 KiB or 100 rows. Inspect a subtree with Get(id,{depth:1}) or return selected fields in a Get visitor."
            );
            if (this.printed < 23000 && this.output.length < 100) {
              const preview = JSON.stringify(args).slice(0, 320);
              this.output.push([{ truncated: true, bytes: size, preview }]);
              this.printed += Buffer.byteLength(preview) + 128;
            }
          } else {
            this.output.push(args);
            this.printed += size;
          }
        }
        return;
      case "Export": {
        const request = parseExport(this.views(a), b, c, args[3]);
        if (this.exports.reduce((count, r) => count + r.ids.length, request.ids.length) > 100)
          throw new Error("Use at most 100 export targets per batch.");
        this.exports.push(request);
        return;
      }
      case "CheckLayout": {
        const ids = this.views(a);
        const widths = widthsOf(object(b) ? (b.widths ?? b.viewportWidth) : b);
        if (this.layouts.length + ids.length * widths.length > 32)
          throw new Error("Check up to 32 board and viewport pairs.");
        const views = widths.flatMap((viewportWidth) => {
          const compiled = this.viewport(viewportWidth);
          return ids.map((id) => {
            const board = compiled.doc.boards.find((board) => board.id === id);
            if (!board) throw new Error("CheckLayout expects board IDs or a page.");
            const onBoard = (message: string) => compiled.geometry.get(message.split(" ")[0])?.board === id;
            const issues = compiled.issues.filter(onBoard);
            const notes = compiled.notes.filter(onBoard).slice(0, 5);
            return {
              id,
              width: board.width,
              height: board.height,
              issues: issues.slice(0, 6),
              ...(notes.length ? { notes } : {}),
              issueCount: issues.length
            };
          });
        });
        this.layouts.push(...views);
        return views;
      }
      case "TakeScreenshot": {
        const ids = a === undefined || a === null ? [] : this.views(a);
        const spec = object(b) ? b : c === undefined ? {} : record(c, "state");
        const { widths, viewportWidth, detail, ...fields } = spec;
        const sizes = widthsOf(widths ?? viewportWidth);
        if (
          this.shots.reduce((n, s) => n + Math.max(1, s.ids.length), 0) +
            Math.max(ids.length, 1) * sizes.length >
          8
        )
          throw new Error("Request up to eight views per batch.");
        const state = Object.fromEntries(
          Object.entries(fields).map(([key, value]) => {
            if (!["show", "hide", "check", "uncheck"].includes(key))
              throw new Error("Use show, hide, check, uncheck, detail or widths in TakeScreenshot.");
            const list: unknown[] = Array.isArray(value) ? value : [value];
            return [key, list.map((item) => this.sceneId(item))];
          })
        );
        for (const width of sizes)
          this.shots.push({
            ids,
            viewportWidth: width,
            detail: b === "detail" || b === true || detail === true,
            ...(Object.keys(state).length ? { state } : {})
          });
        return;
      }
      case "Play":
        if (args.length === 1) {
          const node = this.node(a);
          if (node.parent !== pageRoot) throw new Error("Use Play(board) with a top-level frame.");
          if (this.autoPlay) throw new Error("Use one automatic Play(board) per batch.");
          this.autoPlay = node.id;
          return;
        }
        if (this.plays.length >= 4) throw new Error("Use at most four Play runs per batch.");
        this.plays.push(parsePlayback(a, this.playTargets(b), c));
        return;
      case "bindings":
        return this.bindings(record(a, "bindings"), b === true, record(c, "helpers"), args[3], args[4]);
      default:
        throw new Error("Unknown design operation.");
    }
  }

  changes() {
    const before = new Map(this.initial.nodes.map((n) => [n.id, n]));
    const created = this.source.nodes.filter((n) => !before.has(n.id));
    const deleted = this.initial.nodes.filter((n) => !this.nodes.has(n.id));
    const updated = this.source.nodes.filter((n) => before.has(n.id) && !sameValue(n, before.get(n.id)));
    const refs = Object.fromEntries(
      Object.entries(this.source.refs)
        .filter(([k, v]) => this.initial.refs[k] !== v)
        .slice(0, 32)
    );
    const names = new Set<string>();
    for (const { id, props } of [...created, ...updated])
      if (typeof props.name === "string" && props.name !== before.get(id)?.props.name) names.add(props.name);
    const helpers = helperSignatures(this.helpers);
    const globals = Object.keys(this.globals);
    return {
      created: created.length,
      ...(names.size ? nameIndex(this.source.nodes, { names, limit: 20 }) : {}),
      updated: updated.length,
      deleted: deleted.length,
      refs,
      ...(globals.length ? { globals: globals.slice(0, 32) } : {}),
      ...(helpers.length ? { helpers } : {})
    };
  }
}
