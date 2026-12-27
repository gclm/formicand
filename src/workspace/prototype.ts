import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { Check, Errors } from "typebox/value";
import { prototypePath, prototypeReference } from "../kit/prototype/reference.js";
import {
  boardSchema,
  designParameters,
  iconCatalog,
  type DesignRequest,
  type IconCatalog,
  type IconLibrary,
  type PrototypeDocument
} from "../kit/prototype/schema.js";
import { prototypeIcons, searchIcons } from "../kit/prototype/icons.js";
import { boxedLayer, paintError } from "../kit/prototype/layout.js";
import {
  maxPrototypeBytes,
  parsePrototype,
  validateElementCount,
  validateStructure
} from "../kit/prototype/scene.js";
import type { ReviewScope } from "../kit/prototype/review.js";
import type { Preview } from "./prototype-snapshot.js";
import { withFileLock } from "../storage/file-lock.js";
import { listTaskArtifacts, publishTaskArtifact, resolveTaskArtifact } from "./artifact-store.js";

interface Task {
  workspaceRoot: string;
  taskId: string;
  runId: string;
}

let loadedIcons: IconCatalog | undefined;

async function readIconCatalog() {
  if (loadedIcons) return loadedIcons;
  const names: unknown = JSON.parse(
    await readFile(new URL("./prototype-icons.json", import.meta.url), "utf8")
  );
  if (!Check(iconCatalog, names)) throw new Error("Invalid prototype icon catalog.");
  loadedIcons = names;
  return names;
}

async function versions(task: Task) {
  const entries = await listTaskArtifacts(task);
  return entries
    .flatMap((entry) => {
      const ref = prototypeReference(entry.relativePath);
      return ref ? [ref] : [];
    })
    .sort((a, b) => b.version - a.version);
}

async function readScene(task: Task, relativePath: string) {
  const { absolutePath, stat } = await resolveTaskArtifact({ ...task, relativePath });
  if (stat.size > maxPrototypeBytes) throw new Error("Prototype exceeds 1 MiB.");
  const file = await open(absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const buffer = Buffer.alloc(stat.size);
    const read = await file.read(buffer, 0, stat.size, 0);
    if (read.bytesRead !== stat.size || (await file.stat()).size !== stat.size)
      throw new Error("Prototype changed while reading.");
    return parsePrototype(buffer.toString("utf8"), relativePath);
  } finally {
    await file.close();
  }
}

type InputBoard = NonNullable<DesignRequest["boards"]>[number];
type InputDocument = Omit<PrototypeDocument, "boards"> & { boards: InputBoard[] };

// The caller derives the boundary from the user's message, never from tool
// arguments. Keep valid parts of mixed batches, including visual-check fixes.
function scopeRevision(doc: PrototypeDocument, request: DesignRequest, review: ReviewScope) {
  if (review.id !== doc.id)
    throw new Error(
      "These comments belong to a different prototype. Inspect the referenced prototype and revise its latest version."
    );
  const owners = new Map<string, string>();
  for (const board of doc.boards) {
    owners.set(board.id, board.id);
    for (const layer of board.layers) owners.set(layer.id, board.id);
  }
  const skipped = new Set<string>();
  const keep = (id: string) => {
    const board = owners.get(id);
    if (board && review.boards.has(board)) return true;
    // A follow-up repair may address a layer on a skipped replacement.
    skipped.add(board ?? id);
    return false;
  };
  request.remove = request.remove?.filter(keep);
  request.boards = request.boards?.filter((board) => {
    if (!review.boards.has(board.id) || owners.get(board.id) !== board.id) {
      skipped.add(board.id);
      return false;
    }
    // revise applies patches after whole-board replacements.
    for (const layer of board.layers) owners.set(layer.id, board.id);
    return true;
  });
  request.changes = request.changes?.filter((change) => keep(change.id));
  if (request.title && request.title !== doc.title) skipped.add("prototype title");
  delete request.title;
  if (!request.changes?.length && !request.boards?.length && !request.remove?.length)
    throw new Error(
      `This review only covers boards ${[...review.boards].join(", ")}. Inspect their IDs and revise only those boards.`
    );
  if (skipped.size)
    return `Skipped unmarked boards or missing IDs: ${[...skipped].slice(0, 10).join(", ")}. Do not retry those edits.`;
}

function revise(doc: PrototypeDocument, request: DesignRequest) {
  if (!request.boards && !request.changes && !request.remove?.length && !request.title)
    throw new Error("Specify changes, boards, remove or a new title.");
  const remove = new Set(request.remove);
  const known = new Set(doc.boards.flatMap((b) => [b.id, ...b.layers.map((l) => l.id)]));
  for (const id of remove) if (!known.has(id)) throw new Error(`Unknown id: ${id}`);
  const boards: InputBoard[] = doc.boards.filter((b) => !remove.has(b.id));
  const changed = new Set(request.changes?.map((patch) => patch.id));
  const affected = new Set<string>();
  for (const board of boards) {
    if (changed.has(board.id)) affected.add(board.id);
    board.layers = board.layers.filter((l) => {
      if (l.parent && remove.has(l.parent)) remove.add(l.id);
      if (changed.has(l.id) || remove.has(l.id)) affected.add(board.id);
      return !remove.has(l.id);
    });
  }
  const replacements = new Set<string>();
  for (const next of request.boards ?? []) {
    if (replacements.has(next.id)) throw new Error(`Duplicate board: ${next.id}`);
    replacements.add(next.id);
    affected.add(next.id);
    const index = boards.findIndex((b) => b.id === next.id);
    if (index < 0) boards.push(next);
    else boards[index] = { x: boards[index].x, y: boards[index].y, ...next };
  }
  // Leave all other glyphs alone, including old files with no library.
  const changedIcons = new Set(
    request.boards?.flatMap((b) => b.layers.filter((l) => l.type === "icon").map((l) => l.id))
  );
  const nodes = new Map(boards.flatMap((b) => [b, ...b.layers]).map((n) => [n.id, n]));
  for (const patch of request.changes ?? []) {
    const node = nodes.get(patch.id);
    if (!node) throw new Error(`Unknown id: ${patch.id}`);
    if ("layers" in node) {
      const invalid = Object.keys(patch).find((key) => !Object.hasOwn(boardSchema.properties, key));
      if (invalid)
        throw new Error(`Board ${node.id} does not support ${invalid}. Apply it to a layer instead.`);
    }
    if (patch.icon || patch.library || patch.weight !== undefined) changedIcons.add(node.id);
    Object.assign(node, patch);
  }
  return {
    draft: { ...doc, version: doc.version + 1, title: request.title ?? doc.title, boards },
    affected,
    changedIcons
  };
}

function prepareBoard(board: InputBoard) {
  const problem = paintError(board);
  if (problem) throw new Error(problem);
  const layouts = new Map([[board.id, board.layout]]);
  const layers = board.layers.map((input) => {
    const parent = input.parent ?? board.id;
    if (!layouts.has(parent))
      throw new Error(
        `Layer ${input.id}: parent ${parent} not found. Use an earlier frame on the same board.`
      );
    const layer = boxedLayer(input, layouts.get(parent));
    if (typeof layer === "string") throw new Error(layer);
    if (layer.type === "frame") layouts.set(layer.id, layer.layout);
    return layer;
  });
  return { ...board, layers };
}

async function publish(
  task: Task,
  draft: InputDocument,
  affected?: ReadonlySet<string>,
  changedIcons?: ReadonlySet<string>
) {
  validateElementCount(draft.boards);
  const doc: PrototypeDocument = { ...draft, boards: draft.boards.map(prepareBoard) };
  doc.title = doc.title.trim();
  if (
    !doc.title ||
    Buffer.byteLength(doc.title + ".prototype.json") > 255 ||
    /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(doc.title)
  )
    throw new Error("Choose a short, non-empty title suitable for a filename.");
  const relativePath = prototypePath(doc);
  const flexible = doc.boards.filter(
    (b) =>
      (!affected || affected.has(b.id)) &&
      (b.layout || b.layers.some((l) => l.layout || l.widthMode === "hug" || l.heightMode === "hug"))
  );
  const { layoutBoards, layoutIssues } = await import("./prototype-layout.js");
  if (flexible.length) {
    if (Buffer.byteLength(JSON.stringify(draft)) > maxPrototypeBytes)
      throw new Error("Prototype exceeds 1 MiB.");
    // Bound size, nesting, references and ids before entering the layout engine.
    validateStructure(doc);
    await layoutBoards(flexible);
  }
  const iconSubstitutions: {
    id: string;
    requested: string;
    requestedLibrary?: IconLibrary;
    used: string;
    library: IconLibrary;
  }[] = [];
  const icons = doc.boards.flatMap((board) =>
    board.layers.filter((l) => l.type === "icon" && (!changedIcons || changedIcons.has(l.id)))
  );
  if (icons.length) {
    const catalog = prototypeIcons(await readIconCatalog());
    for (const layer of icons) {
      if (!layer.icon) continue; // validateStructure reports missing required fields.
      const { icon: requested, library: requestedLibrary } = layer;
      const { icon: used, library } = catalog.resolve(requested, requestedLibrary);
      if (
        (used !== requested || (requestedLibrary && requestedLibrary !== library)) &&
        iconSubstitutions.length < 10
      )
        iconSubstitutions.push({ id: layer.id, requested, requestedLibrary, used, library });
      layer.library = library;
      layer.icon = used;
    }
  }
  const scene = parsePrototype(JSON.stringify(doc), relativePath);
  // Pin automatically positioned boards so later edits cannot shift their neighbours.
  const boards = scene.boards.map(({ id, x, y, name, width, height }, i) => {
    const board = doc.boards[i];
    board.x = x;
    board.y = y;
    return { id, x, y, name, width, height, layers: board.layers.length };
  });
  const content = JSON.stringify(doc);
  if (Buffer.byteLength(content) > maxPrototypeBytes) throw new Error("Prototype exceeds 1 MiB.");
  const issues = layoutIssues(doc.boards);
  const artifact = await publishTaskArtifact({
    ...task,
    relativePath,
    content,
    displayName: doc.title,
    producerAgentId: "main"
  });
  return {
    scene,
    affected,
    receipt: {
      id: doc.id,
      version: doc.version,
      displayName: doc.title,
      artifactId: artifact.artifactId,
      artifactPath: relativePath,
      absolutePath: join(task.workspaceRoot, task.taskId, "artifacts", artifact.relativePath),
      ...(issues.length ? { layoutIssues: issues } : {}),
      ...(iconSubstitutions.length ? { iconSubstitutions } : {}),
      boards,
      size: artifact.size,
      sha256: artifact.sha256
    }
  };
}

// Rendering is read-only and runs after releasing the publication lock.
async function delivered(
  workspaceRoot: string,
  { receipt, scene, affected }: Awaited<ReturnType<typeof publish>>,
  output?: Preview
) {
  if (!output) return receipt;
  const { artifactId, artifactPath, sha256 } = receipt;
  if (output.onImage) output.onPublished?.({ artifactId, artifactPath, sha256 });
  const { previewPrototype } = await import("./prototype-snapshot.js");
  return { ...receipt, ...(await previewPrototype(workspaceRoot, scene, output, undefined, affected)) };
}

export async function designPrototype(
  task: Task,
  request: unknown,
  output?: Preview & { review?: ReviewScope }
) {
  if (!Check(designParameters, request)) {
    const error = Errors(designParameters, request)[0];
    let item = request,
      element = "";
    for (const part of error.instancePath.split("/").slice(1)) {
      if (!item || typeof item !== "object") break;
      item = Reflect.get(item, part);
      if (item && typeof item === "object" && "id" in item && typeof item.id === "string")
        element = " (" + item.id.slice(0, 64) + ")";
    }
    throw new Error(
      `Invalid prototype parameters${element} at ${error.instancePath}: ${error.message}. Check the field and allowed values in design_prototype.`
    );
  }
  output?.signal?.throwIfAborted();
  const args = structuredClone(request);
  if (args.action === "guide") {
    const { designGuides } = await import("./prototype-guides.js");
    return { guides: designGuides(args.topics) };
  }
  if (args.action === "style") {
    const { prototypeStyle } = await import("./prototype-style.js");
    return prototypeStyle(args);
  }
  if (args.action === "icons") return searchIcons(await readIconCatalog(), args);
  if (args.action === "list") {
    const entries = await versions(task);
    return { prototypes: entries.map(({ path, ...ref }) => ({ ...ref, artifactPath: path })) };
  }
  if (args.action === "create") {
    if (output?.review)
      throw new Error("For this comment batch use revise on the referenced prototype, not create.");
    if (!args.title?.trim() || !args.boards) throw new Error("create requires a title and boards.");
    return delivered(
      task.workspaceRoot,
      await publish(task, {
        format: "formicand.open-pencil/1",
        id: randomBytes(10).toString("hex"),
        version: 1,
        title: args.title.trim(),
        boards: args.boards
      }),
      output
    );
  }
  const path = args.artifactPath;
  if (!path || !prototypeReference(path))
    throw new Error("Use the exact task-relative artifactPath from design_prototype.");
  const scene = await readScene(task, path);
  const { doc } = scene;
  if (args.action === "screenshot") {
    const { previewPrototype } = await import("./prototype-snapshot.js");
    return {
      displayName: doc.title,
      version: doc.version,
      artifactPath: path,
      ...(await previewPrototype(task.workspaceRoot, scene, output ?? {}, args))
    };
  }
  if (args.action === "inspect") {
    const boards = doc.boards.filter((b) => !args.boardId || b.id === args.boardId);
    if (!boards.length) throw new Error("Unknown board.");
    return { ...doc, boards, artifactPath: path };
  }
  // Task containment (including .runtime) was checked by resolveTaskArtifact above.
  // Serialize the version check and publish across windows/resumed turns.
  const result = await withFileLock(
    join(task.workspaceRoot, task.taskId, ".runtime", `prototype-${doc.id}`),
    async () => {
      const newer = (await versions(task)).find((v) => v.id === doc.id && v.version > doc.version);
      if (newer)
        throw new Error(`A newer version exists. Inspect the latest version before revising: ${newer.path}`);
      const notice = output?.review && scopeRevision(doc, args, output.review);
      const { draft, affected, changedIcons } = revise(doc, args);
      const published = await publish(task, draft, affected, changedIcons);
      if (notice) return { ...published, receipt: { ...published.receipt, reviewNotice: notice } };
      return published;
    }
  );
  return delivered(task.workspaceRoot, result, output);
}
