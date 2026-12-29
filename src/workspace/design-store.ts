import { randomBytes, createHash } from "node:crypto";
import { readFile, realpath, mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { prototypePath } from "../kit/prototype/reference.js";
import { maxPrototypeBytes, sameValue } from "../kit/prototype/scene.js";
import type { ReviewScope } from "../kit/prototype/review.js";
import { writeJsonSnapshot } from "../storage/snapshot-file.js";
import { withFileLock } from "../storage/file-lock.js";
import { containedDirectory, containedFile, pathParts } from "./contained-path.js";
import { designFiles, readScene, type Task } from "./prototype.js";
import { publishTaskArtifact } from "./artifact-store.js";
import {
  emptySource,
  sourceSchema,
  restoreSource,
  checkData,
  encodeSource,
  DesignError,
  type Source
} from "./design-document.js";
import { type Compiled } from "./design-layout.js";
import { playbackSchema } from "./design-play.js";

const strict = { additionalProperties: false };
const id = Type.String({ pattern: "^[a-f0-9]{20}$" });
const label = Type.String({ maxLength: 8192 });
const sessionSchema = Type.Object(
  {
    doc: id,
    run: label,
    digest: label,
    scope: label,
    closed: Type.Optional(Type.Boolean()),
    setup: Type.Optional(
      Type.Pick(sourceSchema, [
        "title",
        "next",
        "pages",
        "variables",
        "refs",
        "resources",
        "images",
        "media",
        "assets",
        "fonts"
      ])
    ),
    globals: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    helpers: Type.Optional(Type.Record(Type.String(), Type.String({ maxLength: 32768 }))),
    failedPaths: Type.Optional(Type.Array(playbackSchema, { maxItems: 16 }))
  },
  strict
);
const retrySchema = Type.Object(
  {
    editId: Type.String({ pattern: "^e[a-f0-9]{16}$" }),
    doc: id,
    digest: label,
    scope: label,
    run: label,
    input: Type.String({ maxLength: 96 * 1024 }),
    line: Type.Optional(Type.Integer({ minimum: 1 })),
    applied: Type.Optional(label),
    saved: Type.Optional(Type.Boolean())
  },
  strict
);
const intentSchema = Type.Object(
  {
    session: sessionSchema,
    staging: Type.Optional(Type.String({ pattern: "^design-[0-9a-f]{32}$" })),
    background: Type.Optional(Type.Boolean()),
    call: Type.Optional(label),
    editId: Type.Optional(label),
    key: label
  },
  strict
);
const stateSchema = Type.Object(
  {
    canvas: Type.Optional(
      Type.Object(
        {
          doc: id,
          digest: label,
          owner: label,
          ids: Type.Array(Type.String({ maxLength: 64 }), { maxItems: 100 })
        },
        strict
      )
    ),
    sessions: Type.Array(sessionSchema, { maxItems: 32 }),
    retries: Type.Array(retrySchema, { maxItems: 12 }),
    calls: Type.Array(Type.Object({ hash: label, doc: id, saved: Type.Boolean() }, strict), { maxItems: 64 }),
    writing: Type.Optional(intentSchema)
  },
  strict
);

type Session = Static<typeof sessionSchema>;
type Intent = Static<typeof intentSchema>;
export type Document = Session & { id: string; source: Source; selection?: string[] };
export type State = Static<typeof stateSchema>;
type Index = Awaited<ReturnType<typeof designFiles>>;
export type Workspace = {
  state: State;
  index: Index;
  active?: string;
  save: () => Promise<void>;
};

export function scopeOf(review?: ReviewScope) {
  return review ? review.id + "/" + hash(JSON.stringify([[...review.boards].sort(), review.targets])) : "";
}
export function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
const sessionFile = "design-session.json";
const limit = 12 * 1024 * 1024;

async function loadState(runtime: string): Promise<State> {
  try {
    const { absolutePath, stat } = await containedFile(runtime, sessionFile);
    if (stat.size > limit) throw new Error("Oversized design session.");
    const data: unknown = JSON.parse(await readFile(absolutePath, "utf8"));
    checkData(data);
    if (!Check(stateSchema, data)) throw new Error("Invalid design session.");
    return data;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return { sessions: [], retries: [], calls: [] };
    throw error;
  }
}

function remember(state: State, intent: Intent) {
  const { session, call, editId, key } = intent;
  const previous = state.sessions.findIndex((s) => s.run === session.run && s.doc === session.doc);
  if (intent.background && state.sessions[previous]?.closed) session.closed = true;
  if (previous >= 0) state.sessions.splice(previous, 1);
  // An image may arrive after the user has picked another document.
  if (intent.background && previous >= 0) state.sessions.splice(previous, 0, session);
  else if (!intent.background) state.sessions.push(session);
  if (state.sessions.length > 32) state.sessions.shift();
  const saved = Boolean(intent.staging);
  if (call) {
    state.calls.push({ hash: call, doc: session.doc, saved });
    state.calls = state.calls.slice(-64);
  }
  const retry = state.retries.find((r) => r.editId === editId);
  if (retry) {
    retry.applied = key;
    retry.saved = saved;
  }
  delete state.writing;
}

export async function withDesignStore<T>(task: Task, work: (store: Workspace) => Promise<T>) {
  if (pathParts(task.taskId).length !== 1) throw new Error("Invalid design task.");
  await mkdir(task.workspaceRoot, { recursive: true });
  const runtime = await containedDirectory(
    await realpath(task.workspaceRoot),
    [task.taskId, ".runtime"],
    true
  );
  const file = join(runtime, sessionFile);
  return withFileLock(file, async () => {
    const state = await loadState(runtime);
    const index = await designFiles(task);
    const save = async () => {
      checkData(state);
      if (!Check(stateSchema, state)) throw new Error("Invalid session data.");
      let json = JSON.stringify(state);
      while (Buffer.byteLength(json) > limit && state.sessions.length > 1) {
        state.sessions.shift();
        json = JSON.stringify(state);
      }
      if (Buffer.byteLength(json) > limit) throw new Error("Design session data exceeds 12 MiB.");
      await writeJsonSnapshot(file, json, { mode: 0o600, dirMode: 0o700 });
    };
    // A stopped writer may have renamed the file before acknowledging its call.
    // Keep only the expected digest and small bindings, never a parallel scene.
    if (state.writing) {
      const { session, staging } = state.writing;
      if (staging) {
        try {
          const file = await containedFile(runtime, "artifact-staging/" + staging);
          await unlink(file.absolutePath);
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
        }
      }
      if (index.some((i) => i.id === session.doc && i.sha256 === session.digest))
        remember(state, state.writing);
      else delete state.writing;
      await save();
    }
    const active = [...state.sessions].reverse().find((s) => s.run === task.runId && !s.closed)?.doc;
    return work({ state, index, save, active });
  });
}
export function documents({ index }: Workspace) {
  return index.map(({ id, title, count }) => ({ doc: id, title, boards: count }));
}
export function newDocument(task: Task, source = emptySource()): Document {
  const doc = randomBytes(10).toString("hex");
  return { doc, id: doc, digest: "", run: task.runId, scope: "", source };
}
export function selectDocumentId(task: Task, store: Workspace, handle?: string, review?: ReviewScope) {
  const only = store.index.length === 1 ? store.index[0].id : undefined;
  return (
    review?.id ??
    handle ??
    store.active ??
    (store.state.sessions.some((s) => s.run === task.runId && s.doc === only && s.closed) ? undefined : only)
  );
}
export async function selectDocument(
  task: Task,
  store: Workspace,
  handle?: string,
  review?: ReviewScope
): Promise<Document> {
  const { state, index } = store;
  const chosen = selectDocumentId(task, store, handle, review);
  if (review && handle && handle !== review.id)
    throw new Error("Edit only the document named in the review. Call design_context().");
  if (!chosen && index.length > 0)
    throw new Error("Choose a doc from design_context(): " + JSON.stringify(documents(store).slice(0, 10)));
  if (!chosen || chosen === "new") return newDocument(task);
  const ref = index.find((i) => i.id === chosen);
  const session = state.sessions.find((s) => s.run === task.runId && s.doc === chosen);
  if (!ref && (review || session?.digest !== ""))
    throw new Error(
      "Unknown or missing document. Choose a doc from design_context(): " +
        JSON.stringify(documents(store).slice(0, 10))
    );
  const source = ref
    ? restoreSource((await readScene(task, ref.path)).doc)
    : { ...emptySource(), ...session?.setup };
  const digest = ref?.sha256 ?? "";
  // Other runs may resume outstanding interaction checks, never another run's executable helpers.
  const latest = [...state.sessions].reverse().find((s) => s.doc === chosen && s.digest === digest);
  const previous =
    session?.digest === digest
      ? session
      : latest
        ? { scope: latest.scope, failedPaths: latest.failedPaths }
        : undefined;
  return {
    ...previous,
    selection:
      !review && state.canvas?.doc === chosen && state.canvas.digest === digest
        ? state.canvas.ids
        : undefined,
    doc: chosen,
    id: chosen,
    digest,
    source,
    run: task.runId,
    scope: previous?.scope ?? ""
  };
}

function sessionData(document: Document): Session {
  const { doc, run, digest, scope, globals, helpers, failedPaths } = document;
  // Media, drawing assets and fonts can precede the first board.
  // Keep them in the session until the first file write.
  const { title, next, pages, variables, refs, resources, images, media, assets, fonts } = document.source;
  return {
    doc,
    run,
    digest,
    scope,
    globals,
    helpers,
    failedPaths,
    ...(!digest && !document.source.nodes.length
      ? { setup: { title, next, pages, variables, refs, resources, images, media, assets, fonts } }
      : {})
  };
}
export function activate(store: Workspace, document: Document) {
  remember(store.state, { session: sessionData(document), key: "" });
}
export function receipt(store: Workspace, doc: string) {
  const item = store.index.find((i) => i.id === doc);
  return item
    ? { artifactId: item.artifactId, artifactPath: item.path, sha256: item.sha256, displayName: item.title }
    : undefined;
}
export async function persist(
  task: Task,
  store: Workspace,
  document: Document,
  prepared: ReturnType<typeof serializeDesign> | undefined,
  info: Omit<Intent, "session" | "staging">,
  signal?: AbortSignal
) {
  const { state } = store;
  const session = sessionData(document);
  const intent: Intent = { session, ...info };
  if (!prepared || prepared.sha256 === session.digest) {
    remember(state, intent);
    await store.save();
    return receipt(store, document.id);
  }
  session.digest = prepared.sha256;
  delete session.setup;
  intent.staging = "design-" + randomBytes(16).toString("hex");
  state.writing = intent;
  await store.save();
  let artifact;
  try {
    signal?.throwIfAborted();
    artifact = await publishTaskArtifact({
      ...task,
      relativePath: prepared.path,
      content: prepared.content,
      designStage: intent.staging,
      displayName: prepared.doc.title,
      producerAgentId: "main",
      ...(document.digest ? { expectedSha256: document.digest } : { createOnly: true })
    });
  } catch (error) {
    // Indexing may fail after a successful atomic replace. Do not invite a replay.
    const saved = (await designFiles(task)).find((i) => i.id === document.id && i.sha256 === prepared.sha256);
    if (!saved) {
      delete state.writing;
      throw error;
    }
    artifact = { artifactId: saved.artifactId, relativePath: saved.path, sha256: saved.sha256 };
  }
  remember(state, intent);
  try {
    await store.save();
  } catch (error) {
    // The durable intent is reconciled under this lock on the next access.
    console.warn("Design saved; session acknowledgement deferred", error);
  }
  return {
    artifactId: artifact.artifactId,
    artifactPath: artifact.relativePath,
    sha256: artifact.sha256,
    displayName: prepared.doc.title
  };
}

// Compare both the requested changes and their transitive effects. A shared
// component, variable or interaction can otherwise modify an unmarked board.
export function assertScope(
  review: ReviewScope | undefined,
  before: Compiled,
  after: Compiled,
  old: Source,
  source: Source
) {
  if (!review) return;
  const ids = new Set(before.doc.boards.map((b) => b.id));
  const outside = (d: Compiled) =>
    d.doc.boards
      .filter((b) => !review.boards.has(b.id))
      .map((b) => ({ ...b, y: d.geometry.get(b.id)?.bounds.y }));
  const unmarked = (nodes: Source["nodes"], compiled: Compiled) =>
    nodes.filter((n) => !review.boards.has(compiled.geometry.get(n.id)?.board ?? ""));
  if (
    before.doc.id !== review.id ||
    before.doc.title !== after.doc.title ||
    !sameValue(old.pages, source.pages) ||
    [...review.boards].some((id) => !ids.has(id)) ||
    after.doc.boards.some((b) => !ids.has(b.id)) ||
    !sameValue(outside(before), outside(after)) ||
    !sameValue(unmarked(old.nodes, before), unmarked(source.nodes, after))
  ) {
    throw new DesignError([
      {
        phase: "validation",
        code: "review_scope",
        message:
          "Only edit boards " +
          [...review.boards].join(", ") +
          ". Check shared components, variables and unmarked boards."
      }
    ]);
  }
}

export function serializeDesign(document: Document, compiled: Compiled) {
  if (!compiled.doc.boards.length) throw new Error("Keep at least one board in the document.");
  const doc = { ...compiled.doc, authoring: encodeSource(document.source) };
  // Automatic coordinates are pinned to the source after the first layout.
  // Stable key order gives the same bytes before and after a reload.
  const content = JSON.stringify(doc, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, Reflect.get(value, key)])
        )
      : value
  );
  if (Buffer.byteLength(content) > maxPrototypeBytes)
    throw new Error("Design exceeds 40 MiB with authoring data. Split the design into documents.");
  return { doc, content, path: prototypePath(doc), sha256: hash(content) };
}
