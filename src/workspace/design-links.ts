import { prototypeIcons } from "../kit/prototype/icons.js";
import { sameValue, readPrototype } from "../kit/prototype/scene.js";
import { publishTaskArtifact } from "./artifact-store.js";
import { type Source, restoreSource, DesignError } from "./design-document.js";
import { type Workspace, serializeDesign, withDesignStore, selectDocument } from "./design-store.js";
import { importComponents, releaseLinkedResources } from "./design-library.js";
import { readIconCatalog, readScene, type Task } from "./prototype.js";
import { compileDesign } from "./design-layout.js";
import { prepareMedia } from "./design-media.js";

function refreshMaster(source: Source, master: string, remote: Source) {
  const link = source.links![master];
  const owned = new Set(link.nodes);
  const at = source.nodes.findIndex((n) => owned.has(n.id));
  if (at < 0 || !owned.has(master) || [...owned].some((id) => !/^lib[0-9a-f]{18}$/.test(id)))
    throw new Error("Invalid local component cache.");
  const previous = source.nodes[at];
  const replaced = source.nodes.filter((n) => owned.has(n.id));
  source.nodes = source.nodes.filter((n) => !owned.has(n.id));
  releaseLinkedResources(source, replaced);
  for (const name of link.variables) if (/^lib[0-9a-f]{18}_/.test(name)) delete source.variables[name];
  const { additions, result } = importComponents(
    { doc: link.doc, id: link.doc, source: remote },
    link.component,
    source,
    true
  );
  if (result !== master || additions[0]?.id !== previous.id)
    throw new Error("Linked component identity changed.");
  for (const field of ["x", "y"])
    if (previous.props[field] !== undefined) additions[0].props[field] = previous.props[field];
  source.nodes.splice(at, 0, ...additions);
  prepareMedia(source, new Set(), new Map());
}

export async function protectLinkedBoards(task: Task, store: Workspace, doc: string, next: Source) {
  for (const item of store.index) {
    if (item.id === doc) continue;
    const other = restoreSource((await readScene(task, item.path)).doc);
    for (const [key, link] of Object.entries(other.links ?? {})) {
      if (link.doc !== doc) continue;
      const proposed = structuredClone(other);
      let changes = true;
      try {
        refreshMaster(proposed, key, next);
        changes = !sameValue(proposed, other);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
      }
      if (changes)
        throw new DesignError([
          {
            phase: "validation",
            code: "review_scope",
            message: "This shared component affects an unmarked design. Edit only the reviewed instance."
          }
        ]);
    }
  }
}

export async function linkStatus(task: Task, store: Workspace, source: Source) {
  const links = [];
  for (const [master, link] of Object.entries(source.links ?? {})) {
    const item = store.index.find((s) => s.id === link.doc);
    try {
      if (!item) throw new Error("Missing source");
      const remote = restoreSource((await readScene(task, item.path)).doc);
      const proposed = structuredClone(source);
      refreshMaster(proposed, master, remote);
      links.push({
        master,
        doc: link.doc,
        component: link.component,
        status: sameValue(proposed, source) ? "current" : "changed"
      });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      links.push({
        master,
        doc: link.doc,
        component: link.component,
        status: "unavailable",
        hint: "Showing embedded content. Repair the source or use Unlink('" + master + "')."
      });
    }
  }
  return links;
}

// Synchronize only files that explicitly opted in. A missing master, invalidated
// override or concurrently changed destination leaves the embedded copy intact.
export async function updateLinks(task: Task, root: string, signal?: AbortSignal) {
  return withDesignStore(task, async (store) => {
    const notices: string[] = [];
    if (store.index.length < 2) return notices;
    const documents = new Map<string, Awaited<ReturnType<typeof selectDocument>>>();
    for (const item of store.index) {
      try {
        documents.set(item.id, await selectDocument(task, store, item.id));
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        notices.push("Cannot load linked document " + item.id + ".");
      }
    }
    const visited = new Set<string>(),
      active = new Set<string>();
    const changed = new Set([root]);
    const icons = prototypeIcons(await readIconCatalog());
    async function refresh(id: string) {
      if (visited.has(id) || id === root) return;
      if (active.has(id)) throw new Error("Circular component links.");
      const target = documents.get(id);
      if (!target) return;
      active.add(id);
      const source = structuredClone(target.source);
      try {
        for (const [key, link] of Object.entries(source.links ?? {})) {
          await refresh(link.doc);
          if (!changed.has(link.doc)) continue;
          const remote = documents.get(link.doc);
          if (!remote) throw new Error("Linked document unavailable.");
          refreshMaster(source, key, remote.source);
        }
        if (sameValue(target.source, source)) return;
        const compiled = compileDesign(source, id, icons, new Map());
        const prepared = serializeDesign({ ...target, source }, compiled);
        readPrototype(prepared.content, prepared.path);
        signal?.throwIfAborted();
        const artifact = await publishTaskArtifact({
          ...task,
          producerAgentId: "main",
          relativePath: prepared.path,
          displayName: source.title,
          content: prepared.content,
          expectedSha256: target.digest
        });
        // Keep this session's selected document and helper bindings in place.
        for (const session of store.state.sessions)
          if (session.run === task.runId && session.doc === id && session.digest === target.digest)
            session.digest = artifact.sha256;
        documents.set(id, { ...target, digest: artifact.sha256, source });
        changed.add(id);
      } catch (error) {
        signal?.throwIfAborted();
        if (!(error instanceof Error)) throw error;
        notices.push(
          "Kept embedded component in " +
            id +
            ". Inspect links in design_context or Unlink(master). " +
            error.message.slice(0, 130)
        );
      } finally {
        active.delete(id);
        visited.add(id);
      }
    }
    for (const id of documents.keys()) await refresh(id);
    if (changed.size > 1) await store.save();
    return notices;
  });
}
