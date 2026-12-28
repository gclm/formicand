import { createHash } from "node:crypto";
import { parseInWorker } from "./parser.js";
import type { TextRange } from "./text-range.js";

interface PageRequest {
  version?: string;
  source: string | Uint8Array;
  page: number;
  target: "preview" | "model";
}
interface TextRequest {
  source: string | Uint8Array;
  page?: number;
  offset: number;
  limit: number;
  target: "text";
}
export type PdfRequest = PageRequest | TextRequest;
export type PdfPage = { image: string; page: number; pages: number };
export type PdfText = ReturnType<TextRange["result"]> & { pages: number; page?: number };
const worker = new URL("./pdf-page-worker.js", import.meta.url);

// Cache only successful screen renders after the caller checked access.
// Model render sizes differ. A path alone never identifies immutable content.
const pending = new Map<string, Promise<PdfPage>>();
const pages = new Map<string, { page: PdfPage; expires: number }>();
let size = 0;

async function preview(request: PageRequest, key: string) {
  const kept = pages.get(key);
  if (kept && kept.expires > Date.now()) {
    pages.delete(key);
    pages.set(key, kept);
    return kept.page;
  }
  if (kept) {
    size -= kept.page.image.length * 2;
    pages.delete(key);
  }
  const current = pending.get(key);
  if (current) return current;
  const job = parseInWorker<PdfPage>(worker, request, "无法预览这个 PDF。");
  pending.set(key, job);
  try {
    const page = await job;
    pages.set(key, { page, expires: Date.now() + 60_000 });
    size += page.image.length * 2;
    for (const [id, item] of pages) {
      if (size <= 24 * 1024 ** 2 && pages.size <= 12) break;
      pages.delete(id);
      size -= item.page.image.length * 2;
    }
    return page;
  } finally {
    pending.delete(key);
  }
}

export async function renderPdfPage(
  request: PageRequest,
  version?: string
): Promise<PdfPage | { notice: string }> {
  try {
    if (request.target === "preview") {
      const digest =
        typeof request.source === "string"
          ? version
          : createHash("sha256").update(request.source).digest("hex");
      if (digest && /^[a-f0-9]{64}$/.test(digest))
        return await preview(
          typeof request.source === "string" ? { ...request, version: digest } : request,
          digest + ":" + request.page
        );
    }
    return await parseInWorker<PdfPage>(worker, request, "无法预览这个 PDF。");
  } catch (error) {
    if (error instanceof Error) return { notice: error.message };
    throw error;
  }
}

export function readPdfText(options: Omit<TextRequest, "target">) {
  const request: TextRequest = { ...options, target: "text" };
  return parseInWorker<PdfText>(worker, request, "无法提取 PDF 文字。");
}
