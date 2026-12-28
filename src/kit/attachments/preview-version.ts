import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";

/** Call only after the source has checked access. Ordinary HTTP caches
 * stay disabled. Only an explicit desktop validator permits disk reuse. */
export function confirmPreview(
  response: ServerResponse,
  query: URLSearchParams,
  source: Buffer | string,
  { memory = false, disk = true } = {}
): boolean {
  if (query.has("transcribe") || (!disk && !memory)) return false;
  const options = new URLSearchParams(query);
  options.delete("ifVersion");
  options.delete("fileVersion");
  options.sort();
  const version = createHash("sha256")
    .update("preview-v2\0")
    .update(options.toString())
    .update("\0")
    .update(source)
    .digest("hex");
  if (memory) response.setHeader("etag", `"${version}"`);
  if (disk) response.setHeader("x-formicand-file-version", version);
  response.setHeader("cache-control", "private, no-store");
  if ((memory && query.get("ifVersion") === version) || (disk && query.get("fileVersion") === version)) {
    response.writeHead(304);
    response.end();
    return true;
  }
  return false;
}
