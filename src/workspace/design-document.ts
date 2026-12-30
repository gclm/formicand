import { gzipSync, gunzipSync } from "node:zlib";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import type { PrototypeDocument } from "../kit/prototype/schema.js";
import { upgradeNodeSamplers } from "../kit/prototype/legacy.js";
import { mediaSchema, fontAssets, assetPattern, maxAssetBytes } from "../kit/prototype/schema.js";

const strict = { additionalProperties: false };
const id = Type.String({ pattern: "^[a-zA-Z][a-zA-Z0-9_-]{0,63}$" });
export const pageRoot = "$page";
export const documentRoot = "$document";
const parentId = Type.String({
  pattern: "^[A-Za-z][A-Za-z0-9_-]{0,63}(?:/[A-Za-z][A-Za-z0-9_-]{0,63}){0,24}$"
});
const props = Type.Record(Type.String(), Type.Unknown());
export const sourceSchema = Type.Object(
  {
    title: Type.String({ maxLength: 64 }),
    next: Type.Integer({ minimum: 1, maximum: 1e9 }),
    pages: Type.Array(Type.Object({ id, name: Type.String({ minLength: 1, maxLength: 100 }) }, strict), {
      minItems: 1,
      maxItems: 100
    }),
    nodes: Type.Array(
      Type.Object(
        {
          id,
          parent: Type.Union([parentId, Type.Literal(pageRoot)]),
          pageId: Type.Optional(id),
          replaces: Type.Optional(Type.Boolean()),
          props
        },
        strict
      ),
      {
        maxItems: 5000
      }
    ),
    media: Type.Optional(mediaSchema),
    fonts: Type.Optional(fontAssets),
    assets: Type.Optional(
      Type.Record(Type.String({ pattern: assetPattern }), Type.String({ maxLength: maxAssetBytes }), {
        ...strict,
        maxProperties: 64
      })
    ),
    resources: Type.Optional(
      Type.Record(
        id,
        Type.Object({ type: Type.Literal("image"), url: Type.String({ maxLength: 8192 }) }, strict)
      )
    ),
    images: Type.Optional(
      Type.Record(
        Type.String({ maxLength: 128 }),
        Type.Object(
          {
            kind: Type.Enum([
              "stock",
              "ai",
              "https",
              "artifact",
              "attachment",
              "remove-background",
              "replace-background"
            ]),
            original: Type.Optional(Type.String({ maxLength: 128 })),
            status: Type.Enum(["pending", "failed", "ready"]),
            source: Type.String({ maxLength: 8192 }),
            provider: Type.Optional(Type.String({ maxLength: 120 })),
            fallback: Type.Optional(Type.String({ maxLength: 280 })),
            credit: Type.Optional(Type.String({ maxLength: 500 })),
            href: Type.Optional(Type.String({ maxLength: 8192 })),
            error: Type.Optional(Type.String({ maxLength: 260 })),
            width: Type.Optional(Type.Integer({ minimum: 1 })),
            height: Type.Optional(Type.Integer({ minimum: 1 })),
            asset: Type.Optional(Type.String({ maxLength: 128 }))
          },
          strict
        )
      )
    ),
    links: Type.Optional(
      Type.Record(
        id,
        Type.Object(
          {
            doc: Type.String({ pattern: "^[a-f0-9]{20}$" }),
            component: id,
            nodes: Type.Array(id, { maxItems: 5000 }),
            variables: Type.Array(Type.String({ maxLength: 128 }), { maxItems: 5000 })
          },
          strict
        )
      )
    ),
    variables: props,
    refs: Type.Record(Type.String(), id)
  },
  strict
);
export type Source = Static<typeof sourceSchema>;
export type NodeEntry = Source["nodes"][number];
export type Props = NodeEntry["props"];
export type Problem = {
  phase: string;
  code: string;
  message: string;
  nodeId?: string;
  nodeType?: string;
  ref?: string;
  source?: string;
  duplicateOf?: string;
  line?: number;
  column?: number;
  path?: string;
  op?: string;
  hint?: string;
  count?: number;
  edit?: { find: string; replace: string };
};

export class DesignError extends Error {
  constructor(public problems: Problem[]) {
    super(problems[0].message);
  }
}

export function object(value: unknown): value is Props {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function record(value: unknown, field: string) {
  if (!object(value)) throw new Error("Expected an object for " + field + ".");
  return value;
}

// The guest, temporary bindings and embedded authoring data all cross the same boundary.
// Never assign untrusted keys through Object.prototype or accept unbounded trees.
export function checkData(value: unknown, depth = 0) {
  if (depth > 64) throw new Error("Design data exceeds the nesting limit.");
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Use finite numeric values.");
  if (Array.isArray(value)) {
    for (const item of value) checkData(item, depth + 1);
  } else if (object(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype" || key.length > 128)
        throw new Error("Invalid design property name.");
      checkData(child, depth + 1);
    }
  }
}

type ImageInfo = NonNullable<Source["images"]>[string];
// Deduplication is by pixels. A later copy from an attachment, URL or another
// document must not replace the credited source of those pixels.
export function recordImage(source: Source, asset: string, incoming: ImageInfo) {
  source.images ??= {};
  const prior = Object.hasOwn(source.images, asset) ? source.images[asset] : undefined;
  if (prior?.kind === "stock" && prior.status === "ready" && (incoming.kind !== "stock" || prior.credit))
    return;
  source.images[asset] = incoming;
}

export function emptySource(): Source {
  return {
    title: "",
    next: 1,
    pages: [{ id: "page", name: "Page 1" }],
    nodes: [],
    refs: {},
    variables: {}
  };
}

export function encodeSource(source: Source): PrototypeDocument["authoring"] {
  const json = JSON.stringify({ ...source, media: undefined, fonts: undefined });
  if (Buffer.byteLength(json) > 2 * 1024 * 1024) throw new Error("The editable source exceeds 2 MiB.");
  return { codec: "gzip-base64", source: gzipSync(json).toString("base64") };
}

export function restoreSource(doc: PrototypeDocument): Source {
  if (!doc.authoring) throw new Error("Missing editable design source.");
  const buffer = gunzipSync(Buffer.from(doc.authoring.source, "base64"), {
    maxOutputLength: 2 * 1024 * 1024
  });
  const value: unknown = JSON.parse(buffer.toString("utf8"));
  checkData(value);
  if (!Check(sourceSchema, value)) throw new Error("Invalid authoring source.");
  if (value.assets && Object.values(value.assets).some((text) => Buffer.byteLength(text) > maxAssetBytes))
    throw new Error("Invalid authoring source. Asset exceeds 1 MiB.");
  for (const node of value.nodes) upgradeNodeSamplers(node.props);
  return { ...value, ...(doc.fonts ? { fonts: doc.fonts } : {}), ...(doc.media ? { media: doc.media } : {}) };
}

export const linkKeys = ["toggle", "alternate", "enabledBy", "focusBoard", "anchorTo", "ref"] as const;

export function remapPath(path: string, ids: Map<string, string>) {
  return path
    .split("/")
    .map((id) => ids.get(id) ?? id)
    .join("/");
}

export function remap(props: Props, ids: Map<string, string>) {
  for (const field of [...linkKeys, "group"]) {
    const value = props[field];
    if (typeof value === "string") props[field] = remapPath(value, ids);
  }
  if (Array.isArray(props.slot))
    props.slot = props.slot.map((id: unknown) => (typeof id === "string" ? remapPath(id, ids) : id));
  if (object(props.descendants)) {
    props.descendants = Object.fromEntries(
      Object.entries(props.descendants).map(([path, delta]) => {
        if (object(delta)) remap(delta, ids);
        return [remapPath(path, ids), delta];
      })
    );
  }
}
export function mergeProps(before: Props, patch: Props): Props {
  const next = { ...before };
  // A layout change replaces the previous mode's constraints. Explicitly
  // incompatible fields in the new patch still reach the validator below.
  if (patch.layout === "none" && before.layout !== "none") {
    for (const key of ["gap", "padding", "alignItems", "justifyContent", "wrap", "columns"]) delete next[key];
  } else if (Object.hasOwn(patch, "layout") && patch.layout !== "grid" && before.layout === "grid")
    delete next.columns;
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else if (key === "theme" && object(value) && object(next.theme)) next.theme = { ...next.theme, ...value };
    else if (key === "descendants" && object(value)) {
      const overrides = object(next.descendants) ? { ...next.descendants } : {};
      for (const [child, delta] of Object.entries(value)) {
        if (delta === null) delete overrides[child];
        else {
          const previous = object(overrides[child]) ? overrides[child] : {};
          overrides[child] = mergeProps(previous, record(delta, child));
        }
      }
      next.descendants = overrides;
    } else next[key] = value;
    if (key === "icon" && value === null) {
      delete next.activeIcon;
      delete next.iconPosition;
      delete next.library;
      delete next.weight;
    }
    if (key === "text") delete next.content;
    if (key === "content") delete next.text;
    if (key === "lineHeight") delete next.lineHeightPx;
    if (key === "lineHeightPx") delete next.lineHeight;
    if (key === "radius") delete next.cornerRadius;
    if (key === "cornerRadius") delete next.radius;
    if (key === "hidden" || key === "visible") delete next.enabled;
    if (key === "enabled") {
      delete next.hidden;
      delete next.visible;
    }
    if (key === "hidden") delete next.visible;
    if (key === "visible") delete next.hidden;
    if (key === "clip") delete next.overflow;
    if (key === "overflow") delete next.clip;
  }
  return next;
}

export function childrenOf(nodes: NodeEntry[]) {
  const groups = new Map<string, NodeEntry[]>();
  for (const n of nodes) {
    const parent = n.parent.split("/")[0];
    const row = groups.get(parent) ?? [];
    row.push(n);
    groups.set(parent, row);
  }
  return groups;
}

export function treeOrder(nodes: NodeEntry[], root: string = pageRoot) {
  const groups = childrenOf(nodes);
  const ordered: NodeEntry[] = [];
  const seen = new Set([root]);
  function visit(id: string, depth: number) {
    if (depth > 26) throw new Error("A frame tree cannot exceed 24 nested layers.");
    for (const child of groups.get(id) ?? []) {
      if (seen.has(child.id)) throw new Error("Duplicate or cyclic node " + child.id);
      ordered.push(child);
      seen.add(child.id);
      visit(child.id, depth + 1);
    }
  }
  visit(root, 0);
  if (root === pageRoot && ordered.length !== nodes.length)
    throw new Error("Missing parent or cyclic frame.");
  return ordered;
}

// Resolve descendant selectors to identities before persisting them. Renaming a
// child on the master must not detach a previously applied instance override.
export function overrideMap(children: NodeEntry[], overrides: unknown) {
  const result = new Map<string, Props>();
  if (overrides === undefined) return result;
  for (const [path, value] of Object.entries(record(overrides, "descendants"))) {
    const patch = record(value, "descendants." + path);
    if (["id", "parent", "type", "children", "ref", "reusable"].some((k) => Object.hasOwn(patch, k)))
      throw new Error("Override properties only at " + path + ".");
    const parts = path.split("/");
    let pool = children;
    for (const [index, part] of parts.entries()) {
      const exact = pool.find((c) => c.id === part);
      const matches = exact ? [exact] : pool.filter((c) => c.props.name === part);
      if (matches.length !== 1)
        throw new Error("Use a unique descendant ID for " + path + ". Found " + matches.length + ".");
      const child = matches[0];
      const tail = parts.slice(index + 1).join("/");
      if (index === parts.length - 1 || child.props.type === "ref") {
        const delta = tail ? { descendants: { [tail]: patch } } : patch;
        // Apply directly to the source layer. Merging into an empty patch
        // would discard explicit removals such as toggle:null.
        result.set(child.id, mergeProps(result.get(child.id) ?? child.props, delta));
        break;
      }
      pool = children.filter((c) => c.parent === child.id);
    }
  }
  return result;
}
