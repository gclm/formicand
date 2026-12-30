import { linkStatus, protectLinkedBoards, updateLinks } from "./design-links.js";
import { randomBytes } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { Check } from "typebox/value";
import {
  contextParameters,
  executeParameters,
  type ContextRequest,
  type ExecuteRequest
} from "../kit/prototype/design-tools.js";
import { isUnsplashImage } from "../kit/prototype/stock.js";
import { prototypeIcons } from "../kit/prototype/icons.js";
import { buildScene, readPrototype, sameValue } from "../kit/prototype/scene.js";
import type { PrototypeDocument } from "../kit/prototype/schema.js";
import type { ReviewScope } from "../kit/prototype/review.js";
import { readIconCatalog, type Task } from "./prototype.js";
import { previewPrototype, type Preview } from "./prototype-snapshot.js";
import { DesignError, type Problem } from "./design-document.js";
import { prepareSystemFonts } from "./design-system-fonts.js";
import type { ImageDiagnostic } from "./design-image-error.js";
import { nameIndex } from "./design-query.js";
import {
  imageCatalog,
  prepareMedia,
  stockPreviews,
  linkedPhotos,
  loadImages,
  applyImages,
  mediaSummary,
  type KeptImage,
  type Selected,
  type ImageJob
} from "./design-media.js";
import { imageCapabilities, type ImageServices } from "./design-providers.js";
import { components, libraries } from "./design-library.js";
import { exportDesign } from "./design-export.js";
import { exportPlans } from "./design-export-plan.js";
import { recordEdit, lastEdit } from "./design-undo.js";
import { DesignEditor } from "./design-editor.js";
import { helperSignatures, redundantProperty } from "./design-bindings.js";
import { checkBatchSize, patch } from "./design-patch.js";
import { runDesignScript } from "./design-script.js";
import { playDesign, playRoutes, playbackBoards, checkDirectActions, type Playback } from "./design-play.js";
import { forcedDocument } from "./design-layout.js";
import {
  assertScope,
  serializeDesign,
  activate,
  persist,
  receipt,
  newDocument,
  documents,
  hash,
  scopeOf,
  selectDocument,
  withDesignStore,
  type Document,
  type Workspace
} from "./design-store.js";

interface Options extends Preview {
  expectedDigest?: string;
  canvas?: (editor: DesignEditor) => void;
  webBrowser?: import("../kit/browser/browser-use.js").BrowserUse;
  review?: ReviewScope;
  callId?: string;
  services?: ImageServices;
  onSaved?: (doc: PrototypeDocument, saved: NonNullable<ReturnType<typeof receipt>>) => void;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
function rollback(
  error: unknown,
  document?: Document,
  editId?: string,
  input?: string,
  editor?: DesignEditor
) {
  const problems: Problem[] =
    error instanceof DesignError
      ? error.problems
      : [{ phase: "validation", code: "invalid_batch", message: errorMessage(error) }];
  const errors: Problem[] = [];
  const rows = input?.split("\n");
  for (const p of problems.slice(0, 6)) {
    const item: Problem = {
      ...p,
      ...(p.nodeId ? editor?.problemLocation(p.nodeId, p.path) : {}),
      message: p.message.slice(0, 240),
      hint: p.hint?.slice(0, 140),
      path: p.path?.slice(0, 100)
    };
    const row = item.line ? rows?.[item.line - 1] : undefined;
    if (row) {
      const start = item.ref ? Math.max(0, row.indexOf(item.ref)) : 0;
      const field = item.path?.split(/[,.]/)[0];
      const at = item.column ? item.column - 1 : field ? Math.max(start, row.indexOf(field, start)) : start;
      if (!item.column && at > 0) item.column = at + 1;
      const from = Math.max(0, Math.min(row.length - 480, at - 220));
      item.source = row.slice(from, from + 480).trim();
    }
    if (input && item.path && item.duplicateOf)
      item.edit = redundantProperty(input, item.path, item.duplicateOf);
    if (item.edit) {
      // A hint is actionable only when it matches the exact submitted
      // script, including its quotes, and the replacement is unambiguous.
      const { find, replace } = item.edit;
      const choices = [find];
      if (/^"[\w@-]+"$/.test(find)) choices.push("'" + find.slice(1, -1) + "'");
      const literal = choices.find(
        (s) => s.length <= 120 && input?.includes(s) && input.indexOf(s) === input.lastIndexOf(s)
      );
      if (literal) item.edit = { find: literal, replace };
      else delete item.edit;
    }
    if (errors.length && Buffer.byteLength(JSON.stringify([...errors, item])) > 1600) break;
    errors.push(item);
  }
  const line = errors[0]?.line;
  const at = Math.max(0, (errors[0]?.column ?? 1) - 1);
  const row = line ? rows?.[line - 1] : undefined;
  const near =
    input && row && (Buffer.byteLength(input) > 3000 || row.length > 160) ? errors[0].source : undefined;
  return {
    status: "rolled_back",
    doc: document?.doc,
    editId,
    ...(near ? { near } : {}),
    errors,
    ...(editId
      ? {
          message:
            "Patch this batch with design_execute({editId,edits:[{find,replace}]}). Use next.arguments directly in next.tool.",
          next: {
            tool: "design_context",
            arguments: { editId, line: line || 1, count: 8, offset: Math.max(0, at - 250) }
          }
        }
      : {}),
    ...(errors.length < problems.length ? { total: problems.length } : {})
  };
}
function invalid(code: string, message: string) {
  return new DesignError([{ phase: "input", code, message }]);
}
function required(plan: Playback) {
  return plan.required ?? plan.steps.some((step) => !!step.expect);
}

function pathId(plan: Playback) {
  const { start, viewportWidth, viewportHeight, steps } = plan;
  const stepsToPlay = steps.map((s) => [s.click, s.input, s.value, s.press, s.scroll, s.expect]);
  return "p" + hash(JSON.stringify([start, viewportWidth, viewportHeight, stepsToPlay])).slice(0, 12);
}

function remainingChecks(paths: Playback[]) {
  return {
    checksPending:
      "Repair failed or interrupted Play checks. Edits retry them. To correct a test, Play with {replaces:pathId} and expect.",
    failedPaths: paths.map((plan) => ({
      pathId: pathId(plan),
      start: plan.start,
      ...(plan.viewportWidth ? { viewportWidth: plan.viewportWidth } : {}),
      steps: plan.steps.length,
      targets: plan.steps.flatMap((s) => s.click ?? s.input ?? []).slice(0, 8)
    }))
  };
}

// Persist the checks with the edit, before opening a browser. A stop, a crash
// or a simultaneous delivery must never mistake an untested change for a pass.
function queueChecks(earlier: Playback[], added: Playback[]) {
  const checks = new Map(earlier.map((p) => [pathId(p), p]));
  for (const plan of added) {
    if (plan.replaces) {
      if (!required(plan) || !checks.delete(plan.replaces))
        throw invalid(
          "unknown_path",
          "Use a failed pathId from design_context and provide a new Play expectation."
        );
      delete plan.replaces;
    }
    if (required(plan)) checks.set(pathId(plan), plan);
  }
  if (checks.size > 16) throw invalid("pending_checks", "Fix the pending Play checks before adding more.");
  return [...checks.values()];
}

async function editorFor(document: Document, review?: ReviewScope) {
  return new DesignEditor(
    document.source,
    document.id,
    prototypeIcons(await readIconCatalog()),
    structuredClone(document.globals),
    structuredClone(document.helpers),
    review?.targets?.map((target) => target.layerId ?? target.boardId) ?? document.selection
  );
}

function status(editor: DesignEditor, before?: ReturnType<DesignEditor["compile"]>, jobs?: ImageJob[]) {
  const { doc, pending, warnings, issues, notes, expanded, origins } = editor.compile();
  const previousNotes = new Set(before?.notes);
  const layoutNotes = notes.filter((note) => !previousNotes.has(note)).slice(0, 5);
  const previousIssues = new Set(before?.issues);
  const issueKey = (value: string) => value.replace(/\d+(?:\.\d+)?px/g, "*");
  const magnitude = (value: string) => [...value.matchAll(/(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
  const previousSizes = new Map((before?.issues ?? []).map((i) => [issueKey(i), magnitude(i)]));
  const recent = issues.filter((i) => {
    if (previousIssues.has(i)) return false;
    const old = previousSizes.get(issueKey(i));
    return !old || magnitude(i).some((n, index) => n > (old[index] ?? 0));
  });
  const previousWarnings = new Set(before?.warnings);
  const extra = warnings.filter((w) => !previousWarnings.has(w));
  const flow = extra.filter((w) => w.includes(" uses flow."));
  const messages = [...new Set([...extra.filter((w) => !w.includes(" uses flow.")), ...editor.notices])];
  if (flow.length)
    messages.push(
      flow
        .slice(0, 6)
        .map((w) => w.split(" ")[0])
        .join(", ") +
        (flow.length > 6 ? " +" + (flow.length - 6) : "") +
        ": flow ignores x/y. Use position:'absolute' or clear with {x:null,y:null}."
    );
  const refs = new Map(Object.entries(editor.source.refs).map(([name, id]) => [id, name]));
  const key = (id: string) => {
    const origin = origins.get(id);
    return refs.get(id) ?? JSON.stringify(origin ? origin.instance + "/" + origin.master : id);
  };
  // Two distinct tab labels can accidentally carry the same toggle. Both
  // buttons accept clicks, but pressing the active tab then hides its panel.
  for (const board of doc.boards) {
    const seen = new Map<string, string>();
    for (const layer of board.layers) {
      if (layer.type !== "button" || !layer.toggle || !layer.alternate || layer.focusBoard || layer.enabledBy)
        continue;
      const pair = [layer.parent, layer.toggle, layer.alternate].join("/");
      const sibling = seen.get(pair);
      if (!sibling) seen.set(pair, layer.id);
      else if (
        !before ||
        editor.autoPlay === board.id ||
        editor.touched.has(sibling) ||
        editor.touched.has(layer.id)
      ) {
        messages.push(
          key(sibling) +
            " and " +
            key(layer.id) +
            " toggle the same way. For separate tabs, reverse one pair, e.g. Update(" +
            key(layer.id) +
            ",{toggle:" +
            key(layer.alternate) +
            ",alternate:" +
            key(layer.toggle) +
            "})."
        );
      }
    }
  }
  const named = [...new Set(pending.map((item) => item.target.slice(1)))];
  const notices: string[] = [];
  const slots = editor.source.nodes.filter((node) => node.props.placeholder === true);
  if (slots.length)
    notices.push(
      "Finish and clear " +
        slots
          .slice(0, 5)
          .map((n) => key(n.id))
          .join(", ") +
        " with Update(id,{placeholder:false})."
    );
  const targets = new Set(
    expanded
      .flatMap((n) => [n.props.toggle, n.props.alternate, n.props.focusBoard])
      .filter((v) => typeof v === "string")
  );
  const branches = new Set(expanded.map((n) => n.parent));
  for (const board of doc.boards) {
    if (board.paints?.some((p) => p.type === "image" && p.enabled !== false)) branches.add(board.id);
    for (const layer of board.layers)
      if (layer.type === "frame" && layer.paints?.some((p) => p.type === "image" && p.enabled !== false))
        branches.add(layer.id);
  }
  const blank = expanded.filter(
    (n) =>
      n.pageId &&
      n.props.type === "frame" &&
      !n.props.slot &&
      !n.props.reusable &&
      !n.props.placeholder &&
      !branches.has(n.id)
  );
  const emptyBoards = blank.map((n) => n.id);
  const nextScreen = emptyBoards.length
    ? "Draw " +
      emptyBoards.slice(0, 8).map(key).join(", ") +
      " next. Give each empty board its main content and navigation before refining images. Reuse a helper or Copy for repeated layouts."
    : undefined;
  for (const node of expanded) {
    if (
      !targets.has(node.id) ||
      node.pageId ||
      node.props.type !== "frame" ||
      branches.has(node.id) ||
      node.props.placeholder ||
      node.props.slot
    )
      continue;
    notices.push(
      "Empty interaction target " +
        key(node.id) +
        (node.props.name ? " (" + String(node.props.name) + ")" : "") +
        ". Add its contents with Insert(" +
        key(node.id) +
        ", …)."
    );
  }
  if (named.length) {
    const missing = pending.find((p) => p.field === "focusBoard" && /^@[a-zA-Z_]\w*$/.test(p.target));
    if (missing) {
      const next = missing.target.slice(1);
      const width =
        doc.boards.find((b) => b.id === editor.compile().geometry.get(missing.from)?.board)?.width ?? 1200;
      notices.push(
        "Continue in this document. Create " +
          next +
          "=Insert(page,{name:'" +
          next +
          "',layout:'vertical',width:" +
          Math.round(width) +
          "}) and add its content. Existing links connect automatically."
      );
    }
  }
  const incomplete = !doc.boards.length
    ? "Insert a frame on page."
    : pending.length
      ? "Bind the pending names to complete the interaction."
      : editor.source.nodes.some((n) => n.props.placeholder === true)
        ? "Clear placeholder:true with Update."
        : nextScreen;
  return {
    incomplete,
    ...(emptyBoards.length ? { emptyBoards } : {}),
    ...mediaSummary(editor.source, before ? editor.initial : undefined, jobs),
    layoutIssues: recent.slice(0, 10),
    ...(layoutNotes.length ? { layoutNotes } : {}),
    ...(issues.length > recent.length || issues.length > 10 ? { issueCount: issues.length } : {}),
    ...(before && before.warnings.length ? { existingWarnings: warnings.length - extra.length } : {}),
    warnings: messages.slice(0, 10),
    ...(notices.length ? { suggestions: notices.slice(0, 5) } : {}),
    ...(named.length ? { unbound: named.slice(0, 16) } : {}),
    pending: pending.slice(0, 20),
    ...(pending.length > 20 ? { pendingCount: pending.length } : {})
  };
}

export async function designContext(task: Task, params: ContextRequest = {}, options: Options = {}) {
  if (!Check(contextParameters, params))
    throw new Error("Use design_context({}) or design_context({editId,line,count,offset}).");
  return withDesignStore(task, async (store) => {
    if (params.editId !== undefined) {
      const failed = store.state.retries.find(
        (r) => r.editId === params.editId && !r.applied && r.scope === scopeOf(options.review)
      );
      if (
        !failed ||
        failed.run !== task.runId ||
        (store.index.find((i) => i.id === failed.doc)?.sha256 ?? "") !== failed.digest ||
        (params.doc && params.doc !== failed.doc) ||
        (options.review && options.review.id !== failed.doc)
      )
        return { error: "missing_edit", message: "Use an active editId from design_context().retries." };
      const line = params.line ?? failed.line ?? 1,
        offset = params.offset ?? 0;
      const rows = failed.input.split("\n"),
        row = rows.at(line - 1);
      if (row === undefined || offset > row.length)
        return {
          error: "invalid_line",
          lines: rows.length,
          message: "Lines start at 1 and character offsets at 0."
        };
      const count = params.count ?? 1;
      const excerpt = rows
        .slice(line - 1, line - 1 + count)
        .join("\n")
        .slice(offset);
      const text = excerpt.slice(0, count === 1 ? 1200 : 8192);
      const parts = text.split("\n");
      const endLine = line + parts.length - 1;
      const next = (endLine === line ? offset : 0) + parts[parts.length - 1].length;
      const more = next < rows[endLine - 1].length;
      return {
        editId: failed.editId,
        doc: failed.doc,
        line,
        lines: rows.length,
        offset,
        text,
        ...(count > 1 ? { endLine } : {}),
        ...(more
          ? { nextLine: endLine, nextOffset: next }
          : endLine < rows.length
            ? { nextLine: endLine + 1 }
            : {})
      };
    }
    if (params.line !== undefined || params.offset !== undefined || params.count !== undefined)
      throw new Error("Provide the failed batch editId to inspect a line.");
    const list = documents(store);
    const selected = store.state.canvas;
    const selectionHint =
      !options.review &&
      selected &&
      store.index.some((d) => d.id === selected.doc && d.sha256 === selected.digest)
        ? { selectedDoc: selected.doc }
        : {};
    if (
      !params.doc &&
      !options.review &&
      !store.active &&
      (list.length > 1 ||
        store.state.sessions.some((s) => s.run === task.runId && s.closed && s.doc === list[0]?.doc))
    )
      return { documents: list, ...selectionHint, select: "Pass doc to open one of these designs." };
    const target = options.review?.id ?? params.doc ?? store.active;
    if (
      target &&
      target !== "new" &&
      !list.some((x) => x.doc === target) &&
      (options.review ||
        !store.state.sessions.some((s) => s.run === task.runId && s.doc === target && !s.digest))
    )
      return {
        error: "missing_document",
        documents: list,
        select: "This file is unavailable. Choose its replacement explicitly."
      };
    const document = await selectDocument(task, store, params.doc, options.review);
    if (
      !store.active ||
      params.doc ||
      options.review ||
      store.state.sessions.some(
        (s) => s.run === task.runId && s.doc === document.id && s.digest !== document.digest
      )
    ) {
      activate(store, document);
      await store.save();
    }
    await prepareSystemFonts(task, document.source, [], options);
    const editor = await editorFor(document, options.review);
    const { doc, geometry } = editor.compile();
    const { refs } = document.source;
    return {
      doc: document.doc,
      page: editor.page,
      pages: editor.pages(),
      components: components(document.source).slice(0, 50),
      links: await linkStatus(task, store, document.source),
      title: doc.title,
      imageServices: imageCapabilities(options.services),
      saved: !!document.digest,
      canUndo: !!lastEdit(task, document, scopeOf(options.review)),
      ...selectionHint,
      ...(document.selection?.length ? { selection: editor.run("Selection", [], 1) } : {}),
      canRedo: !!lastEdit(task, document, scopeOf(options.review), "redo"),
      documents: list,
      refs: Object.fromEntries(Object.entries(refs).slice(0, 80)),
      ...nameIndex(document.source.nodes, { limit: 32 }),
      globals: Object.keys(editor.globals),
      helpers: helperSignatures(editor.helpers),
      ...(document.source.fonts
        ? { fonts: document.source.fonts.map(({ family, weight }) => ({ family, weight })) }
        : {}),
      ...(document.source.assets ? { assets: Object.keys(document.source.assets) } : {}),
      boards: doc.boards.map(({ id, name, width, height, layers, pageId }) => ({
        pageId,
        id,
        name,
        width,
        height,
        layers: layers.length
      })),
      ...(options.review
        ? {
            editableBoards: [...options.review.boards],
            selection: options.review.targets?.slice(0, 20).map((target) => ({
              ...target,
              exists: geometry.get(target.layerId ?? target.boardId)?.board === target.boardId
            }))
          }
        : {}),
      ...status(editor),
      ...(document.failedPaths?.length ? remainingChecks(document.failedPaths) : {}),
      retries: store.state.retries
        .filter(
          (r) =>
            r.doc === document.doc &&
            !r.applied &&
            r.scope === scopeOf(options.review) &&
            r.run === task.runId &&
            r.digest === document.digest
        )
        .map((r) => r.editId)
    };
  });
}

// Only return a ready-to-send edit after running the exact replacement in a
// fresh guest. No persistence, asset requests, exports or browser calls here.
async function suggestFix(
  error: unknown,
  document: Document,
  editId: string,
  input: string,
  editor: DesignEditor,
  options: Options
) {
  const result = rollback(error, document, editId, input, editor);
  let problems = result.errors;
  const edits: NonNullable<ExecuteRequest["edits"]> = [];
  let code = input;
  const deadline = performance.now() + 800;
  for (let attempt = 0; attempt < 5 && performance.now() < deadline; attempt++) {
    const problem = problems[0];
    let edit = problem.edit;
    const missing = /^'(n[0-9]+)' is not defined/.exec(problem.message)?.[1];
    if (!edit && missing && document.source.nodes.some((n) => n.id === missing)) {
      const found = new RegExp(
        "\\b(?:Update|Replace|Delete|Move|Get|Children|Copy|Bounds)\\(\\s*" + missing + "\\s*(?:,|\\))"
      ).exec(code)?.[0];
      if (found && code.indexOf(found) === code.lastIndexOf(found))
        edit = { find: found, replace: found.replace(missing, "'" + missing + "'") };
    }
    if (!edit || edit.find === edit.replace) break;
    const test = await editorFor(document, options.review);
    test.services = editor.services;
    test.assets = editor.assets;
    test.libraries = editor.libraries;
    try {
      code = patch(code, [edit]);
      edits.push(edit);
      runDesignScript(test, code, options.signal);
      if (test.touched.size && prepareMedia(test.source, test.touched, test.generations).length)
        test.refreshMedia();
      const after = test.compile();
      if (options.review)
        assertScope(
          options.review,
          (await editorFor(document)).compile(),
          after,
          document.source,
          test.source
        );
      if (!after.doc.boards.length && document.digest) break;
      return {
        ...result,
        message: "Verified a local fix. Pass next.arguments directly to design_execute.",
        next: { tool: "design_execute", arguments: { editId, edits } }
      };
    } catch (next) {
      options.signal?.throwIfAborted();
      if (!(next instanceof DesignError)) break;
      problems = rollback(next, document, editId, code, test).errors;
      if (result.errors.length < 6 && !result.errors.some((p) => p.message === problems[0].message))
        result.errors.push(problems[0]);
    }
  }
  return result;
}

type Batch = {
  editor: DesignEditor;
  before: ReturnType<DesignEditor["compile"]>;
  jobs: ImageJob[];
  artwork?: {
    kind: string;
    nodes: string[];
    status: string;
    method?: string;
    error?: string;
    diagnostic?: ImageDiagnostic;
    paths?: string[][];
  }[];
  original: Document;
  sync: boolean;
  doc: string;
  changed: boolean;
  changedBoards: string[];
  failedPaths: Playback[];
  saved: ReturnType<typeof receipt>;
  kept?: KeptImage[];
  mergedMedia?: ReturnType<typeof mediaSummary>;
  selected?: Map<string, Selected>;
  removed?: ReturnType<typeof removedContent>;
};

function removedContent(editor: DesignEditor, before: Batch["before"]) {
  const now = new Map(editor.source.nodes.map((n) => [n.id, n]));
  const removed = editor.initial.nodes.filter((n) => {
    const item = now.get(n.id);
    const a = n.props,
      b = item?.props;
    return (
      (a.type === "text" && !!a.content && !b?.content) ||
      (!!a.reusable && !b?.reusable) ||
      ["focusBoard", "toggle", "alternate", "ref"].some((field) => !!a[field] && !b?.[field])
    );
  });
  if (!removed.length) return;
  const preview =
    removed.map((n) => n.parent).find((id) => now.has(id)) ??
    removed.map((n) => before.geometry.get(n.id)?.board).find((id) => id && now.has(id)) ??
    editor.compile().doc.boards[0]?.id;
  if (preview && !editor.shots.length) editor.shots.push({ ids: [preview], detail: true });
  return {
    count: removed.length,
    items: removed.slice(0, 8).map((n) => ({
      id: n.id,
      content: String(n.props.content ?? n.props.name ?? n.props.type).slice(0, 80)
    })),
    preview
  };
}

async function saveBatch(task: Task, store: Workspace, request: ExecuteRequest, options: Options) {
  const { state } = store;
  const scope = scopeOf(options.review);
  const failed = state.retries.find((r) => r.editId === request.editId && r.run === task.runId);
  const call = options.callId
    ? hash(JSON.stringify([task.runId, options.callId, scope, request]))
    : undefined;
  const succeeded = call && state.calls.find((c) => c.hash === call);
  function replay(doc: string, saved?: boolean) {
    const entry = receipt(store, doc);
    return { status: "replayed", doc, ...(saved && entry ? { saved: true, ...entry } : {}) };
  }
  if (succeeded) return replay(succeeded.doc, succeeded.saved);
  if (
    request.editId !== undefined &&
    (!failed || failed.scope !== scope || (request.doc && request.doc !== failed.doc))
  )
    return rollback(invalid("missing_edit", "Use an editId for this session, document and review."));
  let document = await selectDocument(task, store, failed?.doc ?? request.doc, options.review);
  const key = hash(JSON.stringify(request.edits ?? []));
  if (failed?.applied === key) return replay(document.doc, failed.saved);
  if (failed && (failed.applied || failed.digest !== document.digest))
    return rollback(
      invalid("stale_edit", "File changed. Use design_context and Get before reapplying."),
      document
    );
  const seen = state.sessions.find((s) => s.run === task.runId && s.doc === document.id);
  if ((options.expectedDigest ?? seen?.digest ?? document.digest) !== document.digest)
    return {
      ...rollback(
        invalid(
          "file_changed",
          "This file changed in another session. Refresh and inspect the target before editing."
        ),
        document
      ),
      next: { tool: "design_context", arguments: { doc: document.id } }
    };
  if (request.duplicate) {
    if (options.review || !document.digest)
      return rollback(invalid("duplicate", "Choose an existing document outside a review."));
    const source = structuredClone(document.source);
    source.title = source.title.slice(0, 57) + " Copy";
    document = newDocument(task, source);
  }
  const direction = request.undo ? "undo" : request.redo ? "redo" : undefined;
  const inverse = direction && lastEdit(task, document, scope, direction);
  if (direction && !inverse)
    return rollback(
      invalid(direction + "_unavailable", "No matching edit in this session and scope."),
      document
    );
  let input = "";
  try {
    if (!options.canvas && !inverse && (request.input !== undefined || !request.duplicate)) {
      input = failed ? patch(failed.input, request.edits!) : request.input!;
      checkBatchSize(input);
    }
  } catch (error) {
    return rollback(error, document, failed?.editId, failed?.input);
  }
  const initial = inverse ? inverse.apply(document) : document;
  const editor = await editorFor(initial, options.review);
  let batch: Batch;
  editor.services = options.services ?? {};
  try {
    options.canvas?.(editor);
    const code = [input, ...Object.values(editor.helpers)];
    const checkedFonts = await prepareSystemFonts(task, editor.source, code, options);
    if (!options.review && code.some((s) => /\b(?:Libraries|Import|Link)\b/.test(s)))
      editor.libraries = await libraries(task, store, document.id);
    if (code.some((s) => /\bAssets\b/.test(s))) editor.assets = await imageCatalog(task);
    if (input) {
      const fonts = editor.source.fonts;
      const finishQuery =
        fonts?.length && code.some((s) => /\b(?:Bounds|Get|FindEmptySpace)\b/.test(s))
          ? await (await import("./design-fonts.js")).prepareFontQueries(task, editor.source, code, options)
          : undefined;
      runDesignScript(editor, input, options.signal);
      finishQuery?.(!!editor.touched.size);
    }
    await editor.finishDrawings(task, options.signal, options.webBrowser);
    const { source } = editor;
    // Generated layers and computed property names can introduce a family
    // only after the script has run. Invalidate any earlier bounds in that case.
    if (!checkedFonts && editor.touched.size && (await prepareSystemFonts(task, source, [], options)))
      editor.refreshMedia();
    if (editor.fontJobs.length || (source.fonts && editor.touched.size)) {
      const { prepareFonts } = await import("./design-fonts.js");
      if (await prepareFonts(task, source, editor.fontJobs, options)) editor.refreshMedia();
    }
    const jobs = editor.touched.size ? prepareMedia(source, editor.touched, editor.generations) : [];
    for (const artwork of editor.artwork) {
      jobs.push({
        kind: "ai",
        key: "artwork_" + randomBytes(12).toString("hex"),
        request: artwork.prompt,
        nodes: new Set(artwork.targets.map((t) => t.id)),
        artwork
      });
    }
    if (options.expectedDigest && jobs.length)
      throw invalid("canvas_media", "Use design_execute to fetch new media.");
    if (jobs.length || !sameValue(editor.initial.media, source.media)) editor.refreshMedia();
    const compiled = editor.compile();
    if (
      options.review &&
      editor.artwork.some((a) =>
        a.targets.some((t) => !options.review?.boards.has(compiled.geometry.get(t.id)?.board ?? ""))
      )
    )
      throw invalid("review_scope", "Only generate artwork inside a reviewed board.");
    const changed = !!request.duplicate || !!inverse || !sameValue(document.source, source);
    const before = changed ? (await editorFor(document)).compile() : compiled;
    if (changed) {
      assertScope(options.review, before, compiled, document.source, source);
      if (options.review) await protectLinkedBoards(task, store, document.id, source);
      if (compiled.doc.boards.length) source.title = compiled.doc.title;
      const nodes = new Map(source.nodes.map((n) => [n.id, n]));
      for (const board of compiled.doc.boards) {
        const node = nodes.get(board.id)!;
        node.props.x ??= board.x;
        node.props.y ??= compiled.geometry.get(board.id)!.bounds.y;
      }
    }
    const oldBoards = new Map(before.doc.boards.map((b) => [b.id, b]));
    const changedBoards = compiled.doc.boards
      .filter((b) => !sameValue(b, oldBoards.get(b.id)))
      .map((b) => b.id);
    const waiting = queueChecks(initial.scope === scope ? (initial.failedPaths ?? []) : [], editor.plays);
    const next = {
      ...initial,
      source,
      scope,
      globals: editor.globals,
      helpers: editor.helpers,
      failedPaths: waiting
    };
    const prepared =
      changed && (compiled.doc.boards.length || document.digest)
        ? serializeDesign(next, compiled)
        : undefined;
    if (prepared) {
      readPrototype(prepared.content, prepared.path);
      if (source.assets) {
        const { validateShaders } = await import("./design-recipes.js");
        await validateShaders(compiled.doc, before.doc, task, options);
      }
    }
    const savedEdit = !!prepared && prepared.sha256 !== document.digest;
    const removed = savedEdit && !inverse && document.digest ? removedContent(editor, before) : undefined;
    await setImmediate();
    options.signal?.throwIfAborted();
    // Probing an empty document should not displace an active design.
    const probe =
      request.doc === "new" &&
      !changed &&
      !Object.keys(next.helpers).length &&
      !Object.keys(next.globals).length;
    const saved = probe
      ? undefined
      : await persist(task, store, next, prepared, { call, editId: failed?.editId, key }, options.signal);
    batch = {
      editor,
      doc: document.doc,
      before,
      jobs,
      original: document,
      sync: store.index.length > 1,
      changed: savedEdit,
      changedBoards,
      failedPaths: waiting,
      saved,
      removed
    };
  } catch (error) {
    options.signal?.throwIfAborted();
    if (
      !input ||
      request.duplicate ||
      (error instanceof DesignError && error.problems[0].code === "empty_batch")
    )
      return rollback(error, document);
    const retry: Workspace["state"]["retries"][number] = failed ?? {
      doc: document.doc,
      run: task.runId,
      scope,
      input,
      digest: document.digest,
      editId: "e" + randomBytes(8).toString("hex")
    };
    if (!failed) state.retries = [...state.retries.slice(-11), retry];
    retry.input = input;
    const reported = error instanceof DesignError ? error.problems[0].line : undefined;
    retry.line = reported && reported > 0 && reported <= input.split("\n").length ? reported : undefined;
    if (!state.sessions.some((s) => s.doc === document.doc && s.run === task.runId))
      activate(store, document);
    await store.save();
    return suggestFix(error, document, retry.editId, input, editor, options);
  }
  if (batch.changed && batch.saved) {
    if (document.digest) recordEdit(task, document, editor.source, batch.saved.sha256, scope, direction);
    options.onSaved?.(editor.compile().doc, batch.saved);
  }
  return batch;
}

async function finishImages(task: Task, batch: Batch, options: Options) {
  const results = await loadImages(task, batch.jobs, options.services ?? {}, options.signal);
  options.signal?.throwIfAborted();
  const selected = new Map<string, Selected>();
  const status = await withDesignStore(task, async (store) => {
    if (
      !store.index.some((item) => item.id === batch.doc) &&
      (batch.saved || !store.state.sessions.some((s) => s.doc === batch.doc && s.run === task.runId))
    )
      return false;
    const current = await selectDocument(task, store, batch.doc, options.review);
    const same = current.digest === (batch.saved?.sha256 ?? "");
    const editor = same ? batch.editor : await editorFor(current, options.review);
    const kept: KeptImage[] = [];
    const touched = applyImages(editor.source, results, batch.original.source, kept, selected);
    editor.refreshMedia();
    // A vector replacement inserts a subtree, so require the complete
    // validated snapshot. A stale response cannot cover a user's new layers.
    for (const { job, vector, error, diagnostic } of results) {
      if (!job.artwork) continue;
      const { kind, targets, line } = job.artwork;
      const nodes = [...job.nodes];
      batch.artwork ??= [];
      if (!same || !vector) {
        batch.artwork.push({ kind, nodes, status: same ? "failed" : "superseded", error, diagnostic });
        continue;
      }
      const paths = targets.map((t, i) => editor.placeArtwork(t.id, vector.layers[i], line));
      batch.artwork.push({ kind, nodes, status: "ready", method: vector.method, paths });
      for (const id of nodes) touched.add(id);
    }
    if (kept.length) batch.kept = kept.slice(0, 12);
    if (!touched.size) return same && batch.artwork ? "current" : false;
    if (!same) batch.mergedMedia = mediaSummary(editor.source, current.source, batch.jobs);
    const after = editor.compile();
    if (options.review)
      assertScope(options.review, (await editorFor(current)).compile(), after, current.source, editor.source);
    const next = { ...current, source: editor.source };
    const prepared = after.doc.boards.length ? serializeDesign(next, after) : undefined;
    if (prepared) readPrototype(prepared.content, prepared.path);
    const saved = await persist(task, store, next, prepared, { key: "", background: true }, options.signal);
    if (saved) {
      if (same && current.digest !== saved.sha256) batch.changed = true;
      batch.saved = saved;
      options.onSaved?.(after.doc, saved);
      if (same && batch.original.digest)
        recordEdit(
          task,
          batch.original,
          editor.source,
          saved.sha256,
          scopeOf(options.review),
          undefined,
          current.digest
        );
    }
    return same ? "current" : "merged";
  });
  if (status && selected.size) {
    batch.selected = selected;
    const timeout = AbortSignal.timeout(3500);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    // Network notifications must not hold the document lock. Replaced and
    // rejected fills are never reported as selections.
    await Promise.all(
      [...selected.values()].map(async ({ onUse }) => {
        if (!onUse) return;
        try {
          await onUse(signal);
        } catch (error) {
          options.signal?.throwIfAborted();
          if (!(error instanceof Error)) throw error;
          batch.editor.notices.add(
            "Unsplash could not record this selection. Check the gallery key or quota."
          );
        }
      })
    );
  }
  return status;
}
async function checkDesign(task: Task, batch: Batch, options: Options) {
  const { editor, doc, changed, changedBoards, saved } = batch;
  const compiled = editor.compile();
  const feedback = status(editor, batch.before, batch.jobs);
  const result: Record<string, unknown> = {
    doc,
    status: changed ? "saved" : "read",
    ...feedback,
    ...(batch.artwork ? { artwork: batch.artwork } : {}),
    ...(batch.kept ? { failedReplacements: batch.kept } : {}),
    ...(changed ? { saved: true, ...saved } : {}),
    ...(batch.removed
      ? { removed: batch.removed, undo: { tool: "design_execute", arguments: { doc, undo: true } } }
      : {}),
    ...editor.changes(),
    ...(changed && compiled.doc.boards.length > 1
      ? {
          screens: compiled.doc.boards
            .filter((b) => !compiled.resolved.get(b.id)?.reusable)
            .slice(0, 12)
            .map((b) => [b.id, b.name, b.layers.length])
        }
      : {}),
    ...(editor.webResults.length ? { web: editor.webResults } : {}),
    output: editor.output,
    ...(editor.layouts.length ? { viewports: editor.layouts } : {}),
    visualCheck: "not_run",
    play: "not_run"
  };
  if (!compiled.doc.boards.length) return result;
  if (
    !changed &&
    !editor.comparisons.length &&
    !editor.autoPlay &&
    !editor.plays.length &&
    !editor.shots.length &&
    !editor.exports.length &&
    !batch.failedPaths.length
  )
    return result;
  const scene = buildScene(compiled.doc);
  if (compiled.doc.media && Object.values(compiled.doc.media).some(isUnsplashImage)) {
    const targets = new Set<string>();
    const exports = new Set<string>();
    for (const plan of editor.exports) {
      const html = plan.format.startsWith("html");
      const external = plan.format === "svg" || html ? new Set<string>() : undefined;
      for (const url of linkedPhotos(scene, plan.ids, false, { external, includeHidden: html }))
        exports.add(url);
      if (external?.size)
        result.linkedImages = "Unsplash images in SVG and HTML need an internet connection.";
    }
    for (const url of exports) targets.add(url);
    for (const { job } of editor.comparisons)
      for (const url of linkedPhotos(scene, [job.target], true)) targets.add(url);
    if (options.onImage) {
      for (const shot of editor.shots) {
        const view = shot.viewportWidth ? buildScene(editor.viewport(shot.viewportWidth).doc) : scene;
        for (const url of linkedPhotos(view, shot.ids, true)) targets.add(url);
      }
      const playIds = playbackBoards(scene, [...editor.plays, ...batch.failedPaths], editor.autoPlay);
      if (playIds.length) for (const url of linkedPhotos(scene, playIds)) targets.add(url);
    }
    if (targets.size) {
      const { images, warning } = await stockPreviews(
        targets,
        batch.selected,
        options.services,
        options.signal
      );
      options = { ...options, stockPreviews: images };
      if (warning) {
        result.previewWarning = warning;
        if ([...exports].some((url) => !images.has(url))) result.exportError = warning;
      }
    }
  }
  // The image stream is in capture order, not script order. Give every
  // attached image one number, including automatic failure screenshots.
  const screens: Record<string, unknown>[] = [];
  for (const shot of editor.shots) {
    try {
      const request = { nodeIds: shot.ids.length ? shot.ids : undefined, detail: shot.detail };
      const doc = editor.viewport(shot.viewportWidth).doc;
      const view = shot.state
        ? buildScene(forcedDocument(doc, shot.state))
        : shot.viewportWidth
          ? buildScene(doc)
          : scene;
      const info = await previewPrototype(task.workspaceRoot, view, options, request);
      if ("screenshots" in info)
        screens.push(
          ...info.screenshots.map((item, i) => ({
            ...item,
            image: screens.length + i + 1,
            ...(shot.viewportWidth ? { viewportWidth: shot.viewportWidth } : {}),
            mode: shot.state ? "forced" : "initial"
          }))
        );
      else result.visualCheck = "unavailable";
    } catch (error) {
      options.signal?.throwIfAborted();
      result.visualCheck = "unavailable";
      result.screenshotError = errorMessage(error).slice(0, 220);
    }
  }
  if (editor.comparisons.length) {
    const { compareWeb } = await import("./design-web.js");
    const comparisons = [];
    for (const { job, capture } of editor.comparisons) {
      try {
        const view = job.state ? buildScene(forcedDocument(compiled.doc, job.state)) : scene;
        let index = 0;
        const labels = ["design", "web", "diff"];
        if ([...linkedPhotos(view, [job.target], true)].some((url) => !options.stockPreviews?.has(url)))
          throw new Error("Some reference photos are unavailable. Retry before comparing.");
        const info = await compareWeb(task.workspaceRoot, view, job, capture, {
          ...options,
          onImage: options.onImage
            ? (png) => {
                options.onImage?.(png);
                screens.push({ image: screens.length + 1, nodeId: job.target, mode: labels[index++] });
              }
            : undefined
        });
        comparisons.push({ ...info, pageId: capture.pageId });
      } catch (error) {
        options.signal?.throwIfAborted();
        comparisons.push({
          nodeId: job.target,
          status: "unavailable",
          message: errorMessage(error).slice(0, 240)
        });
      }
    }
    result.comparisons = comparisons;
  }
  if (screens.length && result.visualCheck !== "unavailable")
    result.visualCheck = result.previewWarning ? "partial" : "rendered";
  function recordPlayed(steps: Record<string, unknown>[], play?: number) {
    for (const step of steps) {
      if (typeof step.imageNode !== "string") continue;
      const image = screens.length + 1;
      step.image = image;
      screens.push({
        image,
        mode: "played",
        ...(play ? { play } : { automatic: true }),
        step: step.step,
        nodeId: step.imageNode,
        boardId: step.board,
        ...(step.ok !== true ? { failed: true } : {})
      });
    }
  }
  const plays = [];
  const plans = [...editor.plays];
  // A passing check on an unrelated path of the same board cannot erase a
  // failed interaction. Retest only the paths the caller has not repeated.
  const requested = new Set(plans.filter(required).map(pathId));
  const retry = batch.failedPaths.filter((plan) => !requested.has(pathId(plan)));
  if (changed) plans.push(...retry.slice(0, Math.max(0, 4 - plans.length)));
  const passed = new Set<string>();
  for (const plan of plans) {
    try {
      const view = plan.viewportWidth ? buildScene(editor.viewport(plan.viewportWidth).doc) : scene;
      const outcome = await playDesign(task.workspaceRoot, view, plan, options);
      plays.push(outcome);
      recordPlayed(outcome.steps, plays.length);
      if (outcome.status === "needs_changes") {
        if (plan.required !== false) result.status = "needs_changes";
      } else if (required(plan)) passed.add(pathId(plan));
    } catch (error) {
      options.signal?.throwIfAborted();
      plays.push({ status: "unavailable", message: errorMessage(error).slice(0, 240) });
      if (required(plan)) result.status = "needs_changes";
    }
  }
  if (plays.length) result.play = plays;
  if (editor.autoPlay) {
    try {
      const routes = await playRoutes(task.workspaceRoot, scene, editor.autoPlay, options);
      recordPlayed(routes.failed);
      const pending = [
        ...new Set(
          compiled.pending
            .filter((p) => compiled.geometry.get(p.from)?.board === editor.autoPlay)
            .map((p) => p.from)
        )
      ];
      // A successful pointer event can still land on a blank board. Keep the
      // click trace, but don't present an unfinished destination as complete.
      const home = compiled.doc.boards.find((b) => b.id === editor.autoPlay);
      const emptyTargets = [
        ...new Set(
          home?.layers.flatMap((layer) => {
            const id = layer.focusBoard;
            return id && (feedback.emptyBoards?.includes(id) || compiled.resolved.get(id)?.placeholder)
              ? [id]
              : [];
          })
        )
      ];
      const incomplete =
        emptyTargets.length ||
        pending.length ||
        routes.uncheckedCount ||
        routes.remaining ||
        routes.omittedViews;
      result.routes = {
        ...routes,
        ...(emptyTargets.length ? { emptyTargets: emptyTargets.slice(0, 24) } : {}),
        pending: pending.slice(0, 24),
        pendingCount: pending.length,
        ...(incomplete && routes.status === "passed" ? { status: "incomplete" } : {})
      };
      if (routes.status === "needs_changes") result.status = "needs_changes";
    } catch (error) {
      options.signal?.throwIfAborted();
      result.routes = { status: "unavailable", message: errorMessage(error).slice(0, 220) };
    }
  }
  if (screens.length) result.screenshots = screens;
  if (changed) {
    try {
      const direct = await checkDirectActions(
        scene,
        changedBoards.filter((id) => id !== editor.autoPlay),
        editor.touched,
        options
      );
      if (direct) result.directChecks = direct;
    } catch (error) {
      options.signal?.throwIfAborted();
      result.directChecks = { status: "unavailable", message: errorMessage(error).slice(0, 220) };
    }
  }
  const outstanding = batch.failedPaths.filter((plan) => !passed.has(pathId(plan)));
  if (outstanding.length) Object.assign(result, remainingChecks(outstanding));
  if (outstanding.length < batch.failedPaths.length) {
    options.signal?.throwIfAborted();
    await withDesignStore(task, async (store) => {
      const current = store.state.sessions.find((s) => s.run === task.runId && s.doc === doc);
      if (!current || current.digest !== saved?.sha256 || current.scope !== scopeOf(options.review)) return;
      current.failedPaths = current.failedPaths?.filter((plan) => !passed.has(pathId(plan)));
      await store.save();
    });
  }
  if (editor.exports.length && !result.exportError) {
    try {
      if (outstanding.length || result.status === "needs_changes" || result.incomplete || result.mediaPending)
        result.exportWarning = "Includes unfinished content. Review pending checks and assets.";
      Object.assign(result, await exportDesign(task, scene, exportPlans(scene, editor.exports), options));
    } catch (error) {
      options.signal?.throwIfAborted();
      result.exportError = errorMessage(error).slice(0, 240);
    }
  }
  return result;
}

/** The canvas uses the same version lock, compilation, history, and atomic
 * artifact write as scripted edits. It never accepts JS or runs a preview. */
export async function editCanvas(
  task: Task,
  doc: string,
  digest: string,
  edit: "undo" | "redo" | ((editor: DesignEditor) => void),
  signal?: AbortSignal
) {
  const batch = await withDesignStore(task, (store) =>
    saveBatch(
      task,
      store,
      { doc, undo: edit === "undo", redo: edit === "redo" },
      { expectedDigest: digest, canvas: typeof edit === "function" ? edit : undefined, signal }
    )
  );
  if (!("editor" in batch)) {
    const problem = "errors" in batch ? batch.errors[0] : undefined;
    return { error: problem?.code ?? "canvas_edit", message: problem?.message };
  }
  let notices: string[] = [];
  if (batch.changed && batch.sync) {
    try {
      notices = await updateLinks(task, doc, signal);
    } catch (error) {
      console.warn(
        "Design saved, linked copies need a refresh",
        error instanceof Error ? error.name : "unknown"
      );
      notices.push("Check linked copies.");
    }
  }
  return { saved: batch.changed, notices };
}

export async function executeDesign(task: Task, request: unknown, options: Options = {}) {
  if (
    !Check(executeParameters, request) ||
    !(request.undo || request.redo
      ? !(request.undo && request.redo) &&
        request.input === undefined &&
        !request.editId &&
        !request.edits &&
        !request.duplicate
      : request.input !== undefined || request.duplicate
        ? request.editId === undefined && request.edits === undefined
        : !!request.editId && !!request.edits?.length && !request.duplicate)
  )
    return rollback(
      invalid("arguments", "Supply {input:'...'} OR {editId:'...',edits:[{find:'...',replace:'...'}]}.")
    );
  options.signal?.throwIfAborted();
  let batch;
  try {
    batch = await withDesignStore(task, (store) => saveBatch(task, store, request, options));
  } catch (error) {
    options.signal?.throwIfAborted();
    return rollback(error);
  }
  if (!("editor" in batch)) return batch;
  let imagesMerged = false;
  if (batch.jobs.length) {
    try {
      const media = await finishImages(task, batch, options);
      imagesMerged = media === "merged";
      if (!media)
        return {
          doc: batch.doc,
          status: "superseded",
          saved: Boolean(batch.saved),
          ...batch.saved,
          message:
            "Another edit changed the target. Inspect design_context before checking the latest design."
        };
    } catch (error) {
      options.signal?.throwIfAborted();
      return {
        doc: batch.doc,
        status: batch.saved ? "saved" : "read",
        saved: Boolean(batch.saved),
        ...batch.saved,
        mediaPending: batch.jobs.length,
        mediaError: errorMessage(error).slice(0, 240)
      };
    }
  }
  if (batch.changed && batch.sync && !options.review) {
    try {
      const notes = await updateLinks(task, batch.doc, options.signal);
      for (const note of notes) batch.editor.notices.add(note);
    } catch (error) {
      options.signal?.throwIfAborted();
      batch.editor.notices.add("Check linked documents. " + errorMessage(error).slice(0, 120));
    }
  }
  if (imagesMerged)
    return {
      doc: batch.doc,
      status: "saved",
      saved: Boolean(batch.saved),
      ...batch.saved,
      ...(batch.artwork ? { artwork: batch.artwork } : {}),
      ...(batch.kept ? { failedReplacements: batch.kept } : {}),
      ...batch.mergedMedia,
      message: "Updated image results on the latest canvas. Use design_context to check the saved content."
    };
  return checkDesign(task, batch, options);
}
