import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { Check } from "typebox/value";
import { prototypeReference } from "../kit/prototype/reference.js";
import { iconCatalog, type IconCatalog } from "../kit/prototype/schema.js";
import { maxPrototypeBytes, parsePrototype } from "../kit/prototype/scene.js";
import { listTaskArtifacts, resolveTaskArtifact } from "./artifact-store.js";

export interface Task {
  workspaceRoot: string;
  taskId: string;
  runId: string;
}

let loadedIcons: IconCatalog | undefined;

export async function readIconCatalog() {
  if (loadedIcons) return loadedIcons;
  const names: unknown = JSON.parse(
    await readFile(new URL("./prototype-icons.json", import.meta.url), "utf8")
  );
  if (!Check(iconCatalog, names)) throw new Error("Invalid prototype icon catalog.");
  loadedIcons = names;
  return names;
}

export async function designFiles(task: Task) {
  const entries = await listTaskArtifacts(task);
  return entries.flatMap((entry) => {
    const ref = prototypeReference(entry.relativePath);
    return ref && entry.boardCount !== undefined
      ? [
          {
            ...ref,
            title: entry.displayName,
            count: entry.boardCount,
            sha256: entry.sha256,
            artifactId: entry.artifactId
          }
        ]
      : [];
  });
}

export async function readScene(task: Task, relativePath: string, expectedDigest?: string) {
  const { absolutePath, stat } = await resolveTaskArtifact({ ...task, relativePath });
  if (stat.size > maxPrototypeBytes) throw new Error("Prototype exceeds 40 MiB.");
  const file = await open(absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const buffer = Buffer.alloc(stat.size);
    const read = await file.read(buffer, 0, stat.size, 0);
    if (read.bytesRead !== stat.size || (await file.stat()).size !== stat.size)
      throw new Error("Prototype changed while reading.");
    if (expectedDigest && createHash("sha256").update(buffer).digest("hex") !== expectedDigest)
      throw new Error("Design version changed.");
    return parsePrototype(buffer.toString("utf8"), relativePath);
  } finally {
    await file.close();
  }
}
