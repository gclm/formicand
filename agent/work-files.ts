import { mediaDigest } from "../src/kit/attachments/media-range.js";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, realpath, rename, rm } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { z } from "zod";
import { attachmentFormat, validateSignature } from "../src/kit/attachments/formats.js";
import { readLocalReference, validateText } from "../src/kit/attachments/reference.js";
import { containsFilePath } from "../src/kit/file-path.js";
import { RequestInputError } from "../src/kit/request-input-error.js";
import { queenAttachment } from "./brain/attachments.js";
import { brainPaths } from "./brain/launch.js";
import { MAX_MESSAGE_FILES, MAX_UPLOAD_BYTES, type MessageFile } from "./brain/uploads.js";
import { MAIN_CONVERSATION } from "./conversation.js";
import { namedFiles } from "./outputs.js";
import { fileRecord, type WorkFile } from "./work-records.js";

const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const missing = () => new RequestInputError("找不到这一版交付的文件，或文件已被更改");

async function folder(home: string, ...parts: string[]) {
  let target = await realpath(home);
  for (const part of parts) {
    if (!part || part === "." || part === ".." || /[\\/:]/.test(part)) throw missing();
    target = join(target, part);
    // Validate each existing ancestor before creating any child under it.
    await mkdir(target, { recursive: true, mode: 0o700 });
    if ((await realpath(target)) !== target || !(await lstat(target)).isDirectory()) throw missing();
  }
  return target;
}

export function fileList(raw: unknown) {
  if (raw === undefined) return [];
  if (
    !Array.isArray(raw) ||
    raw.length > MAX_MESSAGE_FILES ||
    !raw.every((s: unknown) => typeof s === "string" && s.length > 0 && s.length <= 1024)
  )
    throw new RequestInputError("文件列表无效或文件过多");
  return [...new Set<string>(raw)];
}

/** Only verified delivery bytes cross the boundary. Never link a writable copy to the archive. */
export async function copyDelivery(home: string, topic: string, work: string, item: WorkFile) {
  const { bytes } = await deliveryFile(home, work, item);
  const key = randomUUID();
  const parts = topic === MAIN_CONVERSATION ? [] : ["conversations", topic];
  const dir = await folder(home, ...parts, "brain", "work", "inputs", key);
  const dest = join(dir, item.name);
  const handle = await open(dest, "wx", 0o600);
  try {
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
  } catch (error) {
    await discard(dir, [dest]);
    throw error;
  }
  const path = "inputs/" + key + "/" + item.name;
  return { path, input: "work/" + path };
}

/** The worker receives only copies selected in the source conversation. */
export async function copyInputs(home: string, origin: string, id: string, raw: unknown) {
  if (!z.uuid().safeParse(id).success) throw missing();
  const files: MessageFile[] = [];
  const inputs = fileList(raw);
  const root = await folder(home, "conversations", id, "brain", "work");
  const staged: string[] = [];
  try {
    for (const path of inputs) {
      const { file, bytes } = await queenAttachment(home, path, origin);
      if (file.kind === "directory") throw new RequestInputError("请指定要交给这件工作的具体文件");
      const key = randomUUID();
      const dir = await folder(home, "conversations", id, "brain", "work", "inputs", key);
      if (basename(file.name) !== file.name || /[\\/]/.test(file.name)) throw missing();
      const dest = join(dir, file.name);
      const handle = await open(dest, "wx", 0o600);
      staged.push(dest);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      files.push({ name: file.name, path: "work/inputs/" + key + "/" + file.name, size: bytes.length });
    }
    return files;
  } catch (error) {
    await discard(root, staged);
    throw error;
  }
}

/** Only fresh, uncommitted copies. Never remove a working file or an entire directory. */
async function discard(root: string, files: string[]) {
  for (const file of files) {
    if (!containsFilePath(root, file)) throw missing();
    try {
      if ((await realpath(file)) === file) await rm(file, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export async function discardDeliveries(home: string, id: string, files: WorkFile[]) {
  if (!files.length) return;
  if (!z.uuid().safeParse(id).success) throw missing();
  const root = join(await realpath(home), "deliveries", id);
  await discard(
    root,
    files.map((f) => join(root, fileRecord.parse(f).id))
  );
}

/** Freeze verified bytes outside any working folder before exposing the version. */
export async function saveDelivery(home: string, id: string, name: string, bytes: Buffer): Promise<WorkFile> {
  if (!z.uuid().safeParse(id).success) throw missing();
  const format = attachmentFormat(name);
  const file = fileRecord.safeParse({ id: randomUUID(), name, size: bytes.length, sha256: digest(bytes) });
  if (!file.success || !format) throw new RequestInputError("文件格式或大小不适合交付");
  validateSignature(format.extension, bytes);
  if (format.kind === "text") validateText(bytes);
  const dir = await folder(home, "deliveries", id);
  const dest = join(dir, file.data.id);
  const staged = dest + ".tmp";
  try {
    const handle = await open(staged, "wx", 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(staged, dest);
  } catch (error) {
    await rm(staged, { force: true });
    throw error;
  }
  return file.data;
}

export async function collectFiles(home: string, id: string, raw: unknown) {
  const list: WorkFile[] = [];
  const root = brainPaths(home, id).work;
  try {
    for (const path of fileList(raw)) {
      const file = join(root, path);
      if (
        !containsFilePath(root, file) ||
        file === root ||
        path.startsWith("/") ||
        path.split(/[\\/]/).some((p) => !p || p === "." || p === "..")
      )
        throw new RequestInputError("交付文件必须位于本次工作目录内");
      const actual = await realpath(home);
      const expected = brainPaths(actual, id).work;
      if ((await realpath(root)) !== expected) throw missing();
      const input = await queenAttachment(home, "work/" + relative(root, file).split(sep).join("/"), id);
      if (input.file.kind === "directory" || !containsFilePath(expected, input.absolutePath)) throw missing();
      list.push(await saveDelivery(home, id, input.file.name, input.bytes));
    }
    return list;
  } catch (error) {
    await discardDeliveries(home, id, list);
    throw error;
  }
}

/** Older models can still hand over a file they made and named in their reply. */
export async function filesInReply(home: string, id: string, reply: string, since: string) {
  const root = brainPaths(home, id).work;
  const paths = namedFiles(reply, root, undefined, true)
    .filter((path) => containsFilePath(root, path))
    .slice(0, MAX_MESSAGE_FILES);
  const result: WorkFile[] = [];
  for (const path of paths) {
    try {
      if ((await lstat(path)).mtimeMs < Date.parse(since) - 1000) continue;
      result.push(...(await collectFiles(home, id, [relative(root, path)])));
    } catch (error) {
      if (
        error instanceof RequestInputError ||
        ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")
      )
        continue;
      throw error;
    }
  }
  return result;
}

export async function deliveryFile(home: string, workId: string, item: WorkFile, ranged = false) {
  const format = attachmentFormat(item.name);
  if (!z.uuid().safeParse(workId).success || !format || !fileRecord.safeParse(item).success) throw missing();
  const absolutePath = join(await realpath(home), "deliveries", workId, item.id);
  try {
    if ((await realpath(absolutePath)) !== absolutePath) throw missing();
    const bytes = await readLocalReference(absolutePath, format.kind, MAX_UPLOAD_BYTES, item.name, ranged);
    if (bytes.length !== item.size || mediaDigest(bytes) !== item.sha256) throw missing();
    return {
      file: { name: item.name, path: item.id, size: item.size, kind: format.kind, mimeType: format.mimeType },
      bytes,
      absolutePath
    };
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? ""))
      throw missing();
    throw error;
  }
}
