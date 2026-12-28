import { parseInWorker } from "./parser.js";

export function needsImageConversion(mimeType: string) {
  return /^image\/(heic|heif|avif)$/.test(mimeType);
}

export interface ImageRequest {
  source: string | Uint8Array;
  mimeType: string;
  thumbnail: boolean;
  design?: boolean;
}

/** The same PNG representation for attachment cards, file previews and read_image. */
export async function convertToPng(source: ImageRequest["source"], mimeType: string, thumbnail = false) {
  const request: ImageRequest = { source, mimeType, thumbnail };
  const data = await parseInWorker<Uint8Array>(
    new URL("./image-worker.js", import.meta.url),
    request,
    "无法处理图片。"
  );
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

/** Validate and decode a single raster before making it part of a long-lived design. */
export async function designRaster(bytes: Uint8Array, mimeType: string) {
  const request: ImageRequest = { source: bytes, mimeType, thumbnail: false, design: true };
  const result = await parseInWorker<{ data: Uint8Array; mimeType: string; width: number; height: number }>(
    new URL("./image-worker.js", import.meta.url),
    request,
    "无法处理设计图片。"
  );
  return { ...result, data: Buffer.from(result.data) };
}
