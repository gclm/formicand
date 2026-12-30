import { createHash } from "node:crypto";
import { id } from "../domain/types.js";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { displayPath } from "../runtime/display-path.js";
import { resolve } from "node:path";
import type { LocalProgram } from "../local-agents/selection.js";
import { importMainConversation } from "../runtime/conversation-fork.js";
import type { CatalogEvents } from "./catalog-events.js";
import { publishProject, publishTask } from "./catalog-publication.js";
import { HttpError } from "./http.js";
import { createOmnisession } from "./omnisession.js";
import { projectResolver, type ImportProject } from "./session-import-projects.js";
import type { createWorkspaceDirectory } from "./workspace-directory.js";

type Source = Awaited<ReturnType<ReturnType<typeof createOmnisession>["list"]>>["items"][number];
type Candidate = Source & { project: ImportProject };
type Workspaces = ReturnType<typeof createWorkspaceDirectory>;

// A concurrent scan must not silently retarget a choice made in another window.
function revision(item: Candidate) {
  return createHash("sha256")
    .update(JSON.stringify([item.session, item.directory, item.project]))
    .digest("hex");
}
const stale = () => new HttpError(409, "会话或项目目录已更改，请重新打开导入窗口。");

export function createSessionImportService({
  home,
  workspaces,
  events,
  contextWindow
}: {
  home: string;
  workspaces: Workspaces;
  events: CatalogEvents;
  contextWindow: (cwd: string) => number;
}) {
  const reader = createOmnisession(home);
  const catalogs = new Map<LocalProgram, Map<string, Candidate>>();
  async function list(provider: LocalProgram, signal: AbortSignal) {
    const { items, partial } = await reader.list(provider, signal);
    const projects = await workspaces.projectCatalog.list();
    const identify = await projectResolver(projects);
    const places = { userHome: homedir() };
    const stored = await workspaces.importedSessions();
    const catalog = new Map<string, Candidate>();
    for (const item of items) {
      signal.throwIfAborted();
      catalog.set(item.session, { ...item, project: await identify(item.directory) });
    }
    catalogs.set(provider, catalog);
    return {
      sessions: [...catalog.values()].map((item) => ({
        ...item,
        displayDirectory: displayPath(item.directory, places),
        project: { ...item.project, displayDirectory: displayPath(item.project.directory, places) },
        revision: revision(item),
        imported: stored.has(item.session)
      })),
      partial,
      projects: projects
        .filter((p) => !p.removedAt)
        .map(({ projectId, projectName, projectDirectory }) => ({ projectId, projectName, projectDirectory }))
    };
  }

  function find(session: string, expected: string) {
    for (const catalog of catalogs.values()) {
      const item = catalog.get(session);
      if (item && revision(item) === expected) return item;
    }
    throw stale();
  }

  async function preview(session: string, expected: string, signal: AbortSignal) {
    const { messages, incomplete } = await reader.read(find(session, expected), signal);
    const recent = messages
      .slice(-20)
      .map(({ role, text }) => ({ role, text: text.length > 4000 ? text.slice(0, 4000) + "…" : text }));
    return { messages: recent, incomplete, total: messages.length };
  }

  async function destination(item: Candidate, requested?: string) {
    if (item.project.action === "choose") {
      const manual = requested && (await workspaces.projectForId(requested));
      if (!manual || manual.removedAt) throw new HttpError(409, "请选择可用的目标项目。");
      return { projectId: manual.projectId, directory: await realpath(manual.projectDirectory) };
    }
    if (requested !== undefined) throw stale();
    const projects = await workspaces.projectCatalog.list();
    const identify = await projectResolver(projects, item.project.directory);
    const current = await identify(item.directory);
    if (
      current.directory !== item.project.directory ||
      current.action === "choose" ||
      (item.project.projectId && current.projectId !== item.project.projectId) ||
      (current.action === "restore" && item.project.action !== "restore")
    )
      throw stale();
    if (current.action === "existing" && current.projectId)
      return { projectId: current.projectId, directory: current.directory };
    const original = current.projectId
      ? projects.find((record) => record.projectId === current.projectId)
      : undefined;
    const { replacedProjectId, ...project } = await workspaces.createProject({
      projectName: current.name,
      projectDirectory: original?.projectDirectory ?? current.directory
    });
    if (replacedProjectId) await events.projectDeleted(replacedProjectId);
    await publishProject(events, project);
    for (const task of project.tasks) await publishTask(events, task);
    return { projectId: project.projectId, directory: current.directory };
  }

  async function apply(
    session: string,
    expected: string,
    projectId: string | undefined,
    signal: AbortSignal
  ) {
    const item = find(session, expected);
    const existing = (await workspaces.importedSessions(session)).get(session);
    if (existing)
      return {
        taskId: existing,
        projectId: (await workspaces.locateTask(existing)).projectId,
        duplicate: true
      };
    const taskId = id("task");
    const { messages, incomplete, directory } = await reader.read(item, signal);
    if (item.directory && directory && resolve(item.directory) !== resolve(directory)) throw stale();
    signal.throwIfAborted();
    const target = await destination(item, projectId);
    const goal = messages.find((row) => row.role === "user")?.text.slice(0, 2000) ?? item.title;
    await workspaces.persistProjectTask(
      taskId,
      target.projectId,
      { title: item.title, goal },
      {
        source: session,
        initialize: async (project) => {
          if (project.removedAt || (await realpath(project.projectDirectory)) !== target.directory)
            throw stale();
          await importMainConversation(
            { workspaceRoot: workspaces.root, taskId, projectDirectory: target.directory },
            item.provider,
            messages,
            contextWindow(project.projectDirectory)
          );
        }
      }
    );
    await publishTask(events, await workspaces.taskListItem(await workspaces.locateTask(taskId)));
    return { taskId, projectId: target.projectId, incomplete, duplicate: false };
  }

  // Serializing the project lookup and creation also covers two settings windows importing the same folder.
  let pending = Promise.resolve();
  function importSession(
    session: string,
    expected: string,
    projectId: string | undefined,
    signal: AbortSignal
  ) {
    const job = pending.then(() => apply(session, expected, projectId, signal));
    pending = job.then(
      () => undefined,
      () => undefined
    );
    return job;
  }
  return {
    list,
    preview,
    importSession,
    async stop() {
      await reader.stop();
      await pending;
    }
  };
}
