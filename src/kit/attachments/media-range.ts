import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { RequestInputError } from "../request-input-error.js";

// Only range reads use these immutable snapshots. Authorization, containment,
// signature and declared digest checks still run on every request.
const snapshots = new Map<string, { bytes: Buffer; timer: NodeJS.Timeout }>();
const digests = new WeakMap<Buffer, string>();
let total = 0;

export function mediaDigest(bytes: Buffer) {
  const digest = digests.get(bytes) ?? createHash("sha256").update(bytes).digest("hex");
  digests.set(bytes, digest);
  return digest;
}

async function identity(handle: FileHandle, path: string) {
  const { dev, ino, size, mtimeNs, ctimeNs } = await handle.stat({ bigint: true });
  return [dev, ino, size, mtimeNs, ctimeNs, path].join(":");
}

export async function mediaSnapshot(handle: FileHandle, path: string, size: number) {
  const key = await identity(handle, path);
  const kept = snapshots.get(key)?.bytes;
  if (kept && kept.length === size) return kept;
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
    if (!bytesRead) throw new RequestInputError("读取期间文件发生变化，请重试");
    offset += bytesRead;
  }
  if ((await identity(handle, path)) !== key || (await handle.stat()).size !== size)
    throw new RequestInputError("读取期间文件发生变化，请重试");
  if (!snapshots.has(key)) {
    snapshots.set(key, { bytes, timer: setTimeout(dropSnapshot, 30_000, key).unref() });
    total += bytes.length;
    for (const id of snapshots.keys()) {
      if (total <= 48 * 1024 ** 2 && snapshots.size <= 16) break;
      dropSnapshot(id);
    }
  }
  return bytes;
}

function dropSnapshot(id: string) {
  const data = snapshots.get(id);
  if (!data) return;
  clearTimeout(data.timer);
  snapshots.delete(id);
  total -= data.bytes.length;
}

export function sendMediaRange(
  response: ServerResponse,
  range: string,
  type: string,
  bytes: Buffer,
  disk: boolean
) {
  const version = mediaDigest(bytes);
  const size = bytes.length;
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const start = match?.[1] ? Number(match[1]) : Math.max(0, size - Number(match?.[2]));
  const end = match?.[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  response.setHeader("cache-control", "private, no-store");
  response.setHeader("accept-ranges", "bytes");
  if (!Number.isSafeInteger(start) || start > end || start >= size) {
    response.writeHead(416, { "content-range": "bytes */" + size });
    response.end();
    return;
  }
  if (disk) response.setHeader("x-formicand-file-version", version);
  response.writeHead(206, {
    "content-type": type,
    "content-range": `bytes ${start}-${end}/${size}`,
    "content-length": end - start + 1,
    "content-security-policy": "sandbox; default-src 'none'",
    "x-content-type-options": "nosniff",
    etag: `"${version}"`
  });
  response.end(bytes.subarray(start, end + 1));
}
