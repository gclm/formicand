import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { attachmentFormat } from "../kit/attachments/formats.js";
import {
  JOB_CHUNK,
  JOB_FILES,
  JOB_FILE_BYTES,
  jobOutput,
  jobOutputs,
  type JobOutput
} from "../kit/link/job-outputs.js";
import { listTaskArtifacts, resolveTaskArtifact } from "../workspace/artifact-store.js";
import { atomicWriteDurable } from "../storage/atomic-file.js";
import { containedDirectory, containedFile, UnsafePath } from "../workspace/contained-path.js";
import type { JobRecord } from "./node-job-board.js";
import { HttpError } from "./http.js";

export interface JobResult {
  workspaceRoot: string;
  taskId: string;
  base: NonNullable<JobRecord["outputBase"]>;
  ending?: string;
  ended: string;
  reply: string;
}

/** Queue time says nothing about ownership. A previous job may have written more files meanwhile. */
export async function outputBaseline(workspaceRoot: string, taskId: string) {
  const artifacts = await listTaskArtifacts({ workspaceRoot, taskId });
  return { at: new Date().toISOString(), taskId, files: artifacts.map((f) => f.artifactId + ":" + f.sha256) };
}

/** A resident conversation can do several jobs. Use just the named files in this reply and time range. */
async function namedOutputs(result: JobResult) {
  const { workspaceRoot, taskId, reply, base, ended } = result;
  const before = new Set(base.files);
  const names = new Set<string>();
  // Markdown destinations are URLs. A path in code or prose is a literal file name.
  const pattern =
    /\[[^\]\r\n]*\]\(([^)\r\n]*)\)|[\x60'"](?:\.\/)?artifacts\/([^\x60"'\r\n]+)[\x60'"]|(?:^|[\s(（\[<：])(?:\.\/)?artifacts\/([^\s\x60"'<>)）\]，。！？,;]+)/gu;
  for (const match of reply.matchAll(pattern)) {
    // Consume the label with the link, even if it also looks like a path.
    const link = match.at(1);
    if (link !== undefined) {
      const target =
        /^\s*(?:<(?:\.\/)?artifacts\/([^>]+)>|(?:\.\/)?artifacts\/([^\s]+))(?:\s+["'][^"']*["'])?\s*$/u.exec(
          link
        );
      if (!target) continue;
      try {
        names.add(decodeURIComponent(target[1] || target[2]));
      } catch (error) {
        if (!(error instanceof URIError)) throw error;
      }
    } else names.add(match[2] || match[3]);
  }
  const items: { file: JobOutput; relativePath: string }[] = [];
  if (!names.size) return items;
  for (const artifact of await listTaskArtifacts({ workspaceRoot, taskId })) {
    const { relativePath, artifactId: key, size, sha256, mtimeMs } = artifact;
    if (
      !names.has(relativePath) ||
      mtimeMs === undefined ||
      before.has(key + ":" + sha256) ||
      mtimeMs < Date.parse(base.at) ||
      Math.floor(mtimeMs) > Date.parse(ended)
    )
      continue;
    const name = basename(relativePath);
    const parsed = jobOutput.safeParse({ key, name, size, sha256 });
    if (parsed.success && attachmentFormat(name)) items.push({ file: parsed.data, relativePath });
    if (items.length >= JOB_FILES) break;
  }
  return items;
}

const changed = () => new HttpError(409, "文件已经变更，请重新查看结果", "job_file_changed");
const missing = () => new HttpError(404, "找不到这次回复中的文件", "job_file_missing");
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

async function directory(board: string, id: string, create: boolean) {
  return containedDirectory(await realpath(dirname(board)), ["node-deliveries", id], create);
}

/** Save the bytes before advertising the first manifest. A different task can
 * take this resident, or the next run can overwrite a name, at any time. */
export async function pinOutputs(board: string, id: string, result: JobResult): Promise<JobOutput[]> {
  if (!result.reply.includes("artifacts/")) return [];
  const dir = await directory(board, id, true);
  const version =
    sha(JSON.stringify([result.taskId, result.base.at, result.ending ?? result.ended, result.reply])) +
    ".json";
  try {
    const manifest = await containedFile(dir, version);
    return jobOutputs.parse(JSON.parse(await readFile(manifest.absolutePath, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const listed = await namedOutputs(result);
  const files: JobOutput[] = [];
  for (const { file, relativePath } of listed) {
    const { absolutePath, artifact, stat } = await resolveTaskArtifact({
      workspaceRoot: result.workspaceRoot,
      taskId: result.taskId,
      relativePath
    });
    if (artifact.sha256 !== file.sha256 || artifact.artifactId !== file.key || artifact.size !== file.size)
      throw changed();
    const handle = await open(absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const now = await handle.stat();
      if (
        !now.isFile() ||
        now.dev !== stat.dev ||
        now.ino !== stat.ino ||
        now.mtimeMs !== stat.mtimeMs ||
        now.size !== file.size
      )
        throw changed();
      const bytes = Buffer.alloc(file.size);
      let at = 0;
      while (at < bytes.length) {
        const n = (await handle.read(bytes, at, bytes.length - at, at)).bytesRead;
        if (!n) throw changed();
        at += n;
      }
      if (sha(bytes) !== file.sha256 || (await handle.stat()).ctimeMs !== stat.ctimeMs) throw changed();
      await atomicWriteDurable(join(dir, file.key + "-" + file.sha256), [bytes], { mode: 0o600 });
    } finally {
      await handle.close();
    }
    files.push(file);
  }
  await atomicWriteDurable(join(dir, version), JSON.stringify(files), { mode: 0o600 });
  return files;
}

/** The caller names an opaque key and digest. Only copies frozen for this job are accessible. */
export async function jobChunk(board: string, id: string, key: string, sha256: string, offset: number) {
  if (!jobOutput.shape.key.safeParse(key).success || !jobOutput.shape.sha256.safeParse(sha256).success)
    throw missing();
  try {
    const dir = await directory(board, id, false);
    const { absolutePath, stat } = await containedFile(dir, key + "-" + sha256);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= stat.size || offset % JOB_CHUNK !== 0)
      throw new HttpError(400, "文件分段位置无效", "job_file_offset");
    const handle = await open(absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const now = await handle.stat();
      if (
        !now.isFile() ||
        now.dev !== stat.dev ||
        now.ino !== stat.ino ||
        now.size > JOB_FILE_BYTES ||
        now.ctimeMs !== stat.ctimeMs
      )
        throw changed();
      const bytes = Buffer.alloc(Math.min(JOB_CHUNK, now.size - offset));
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
      if (bytesRead !== bytes.length || (await handle.stat()).ctimeMs !== stat.ctimeMs) throw changed();
      return { offset, data: bytes.toString("base64") };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (
      error instanceof UnsafePath ||
      ["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")
    )
      throw missing();
    throw error;
  }
}
