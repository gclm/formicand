import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { ProjectRecord } from "../workspace/project-catalog.js";

export type ImportProject = {
  name: string;
  directory: string;
  projectId?: string;
  action: "existing" | "create" | "restore" | "choose";
};

async function available<T>(request: Promise<T>) {
  return request.catch((error: NodeJS.ErrnoException) => {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(error.code ?? "")) return undefined;
    throw error;
  });
}

async function folder(path: string) {
  if (!isAbsolute(path) || path.includes("\0")) return;
  if (!(await available(stat(path)))?.isDirectory()) return;
  return available(realpath(path));
}

/** Match the closest project directory, without crossing a nested Git root or a linked worktree. */
export async function projectResolver(projects: ProjectRecord[], selectedRoot?: string) {
  const known = new Map<string, ProjectRecord[]>();
  for (const project of projects) {
    const path = await folder(project.projectDirectory);
    if (!path) continue;
    const matches = known.get(path) ?? [];
    matches.push(project);
    known.set(path, matches);
  }
  const resolutions = new Map<string, Promise<ImportProject>>();
  async function identify(path: string): Promise<ImportProject> {
    const start = await folder(path);
    const choose: ImportProject = { name: basename(path), directory: path, action: "choose" };
    if (!start) return choose;
    let root = start;
    for (let dir = start; ; dir = dirname(dir)) {
      const matches = known.get(dir);
      if (matches) {
        const found =
          matches.length === 1
            ? matches[0]
            : matches.find((project) => resolve(project.projectDirectory) === resolve(path));
        if (!found) return choose;
        return {
          name: found.projectName,
          directory: dir,
          projectId: found.projectId,
          action: found.removedAt ? "restore" : "existing"
        };
      }
      // A parent imported earlier in the same batch cannot absorb this selected subdirectory.
      if (dir === selectedRoot || (await available(stat(join(dir, ".git"))))) {
        root = dir;
        break;
      }
      if (dir === dirname(dir)) break;
    }
    const name = basename(root).trim().slice(0, 120);
    if (!name || /[\u0000-\u001f\u007f]/u.test(name)) return choose;
    return { name, directory: root, action: "create" };
  }
  return (path: string) => {
    let value = resolutions.get(path);
    if (!value) {
      value = identify(path);
      resolutions.set(path, value);
    }
    return value;
  };
}
