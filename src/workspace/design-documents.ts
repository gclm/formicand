import { Check } from "typebox/value";
import { documentParameters, type DocumentRequest } from "../kit/prototype/design-tools.js";
import type { ReviewScope } from "../kit/prototype/review.js";
import { designTitleFileName } from "../kit/prototype/reference.js";
import {
  activate,
  documents,
  hash,
  newDocument,
  receipt,
  selectDocument,
  withDesignStore
} from "./design-store.js";
import type { Task } from "./prototype.js";

/** File writes are already atomic at the end of an edit. Closing a run's
 * handle must not delete the file or another run's pending checks. */
export async function designDocument(
  task: Task,
  input: DocumentRequest,
  review?: ReviewScope,
  callId?: string
) {
  if (!Check(documentParameters, input)) throw new Error("Invalid document operation.");
  const { action, name, doc } = input;
  if (
    (name !== undefined && (action !== "new" || !designTitleFileName(name))) ||
    (doc !== undefined && (action === "new" || action === "list" || !/^[0-9a-f]{20}$/.test(doc))) ||
    (action === "open" && !doc)
  )
    throw new Error("Use new with an optional name, or open with a document ID.");
  return withDesignStore(task, async (store) => {
    const { state, active } = store;
    const sessions = state.sessions.filter((s) => s.run === task.runId && !s.closed);
    if (action === "list") {
      const open = new Set(sessions.map((s) => s.doc));
      const files = documents(store).map((d) => ({ ...d, open: open.has(d.doc), saved: true }));
      for (const s of sessions)
        if (!s.digest && s.setup)
          files.push({ doc: s.doc, title: s.setup.title, boards: 0, open: true, saved: false });
      return { active: review?.id ?? active, documents: files.filter((d) => !review || d.doc === review.id) };
    }
    if (review && (action === "new" || (doc && doc !== review.id)))
      throw new Error("Use the document under review.");
    const key =
      callId && (action === "new" || action === "close")
        ? hash(JSON.stringify([action, task.runId, callId, doc, review?.id]))
        : undefined;
    const earlier = key ? state.calls.find((c) => c.hash === key) : undefined;
    const target = earlier?.doc ?? doc ?? review?.id ?? active;
    if (action !== "new" && !target)
      throw new Error("Choose a document with design_document({action:'list'}).");
    if (action === "close") {
      if (earlier) return { doc: earlier.doc, closed: true, active };
      const session = sessions.find((s) => s.doc === target);
      if (!session) throw new Error("Document is not open in this run.");
      if (!session.digest) throw new Error("Add a board before closing this unsaved document.");
      session.closed = true;
      if (key) state.calls = [...state.calls.slice(-63), { hash: key, doc: session.doc, saved: true }];
      await store.save();
      return { doc: target, closed: true, active: sessions.filter((s) => !s.closed).at(-1)?.doc };
    }
    const file =
      action === "new" && !earlier ? newDocument(task) : await selectDocument(task, store, target, review);
    if (action === "save") {
      const saved = receipt(store, file.doc);
      if (!saved) throw new Error("Add a board first. Edits are saved automatically.");
      return { doc: file.doc, saved: true, artifactPath: saved.artifactPath, title: file.source.title };
    }
    if (name && !earlier) file.source.title = name.trim();
    activate(store, file);
    if (key && !earlier)
      state.calls = [...state.calls.slice(-63), { hash: key, doc: file.doc, saved: false }];
    await store.save();
    return {
      doc: file.doc,
      title: file.source.title,
      open: true,
      saved: Boolean(file.digest),
      pages: file.source.pages,
      artifactPath: receipt(store, file.doc)?.artifactPath
    };
  });
}
