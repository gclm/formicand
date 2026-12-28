import { isRecord } from "../../src/kit/is-record.js";
import {
  clipText as clipLabel,
  extractTextContent,
  toolDisplaySummary,
  unwrapArchivedOutput,
  withoutSearchImageData
} from "../../src/kit/tool-display-summary.js";
import { fileListing, readExcerpt } from "../../src/kit/tool-text.js";
import type { PiRecord } from "./pi-rpc.js";

const TOOL_CHARS = 4_000;
const CLIP_ITEMS = 100;
const CLIP_DEPTH = 6;

export function clipText(text: string, limit = TOOL_CHARS): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** A tool's arguments or output, with long strings, long lists and deep nesting cut short. */
export function clip(value: unknown, depth = 0): unknown {
  if (depth === 0) value = withoutSearchImageData(value);
  if (typeof value === "string") return clipText(value);
  if (typeof value !== "object" || value === null) return value;
  if (depth >= CLIP_DEPTH) return "…";
  if (Array.isArray(value)) return value.slice(0, CLIP_ITEMS).map((item) => clip(item, depth + 1));
  if ("type" in value && (value.type === "image" || value.type === "audio")) {
    return { type: value.type, ...("mimeType" in value ? { mimeType: value.mimeType } : {}) };
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clip(item, depth + 1)]));
}

/** Writes carry the body in the arguments. The ending may have only a short receipt. */
export function argumentSummary(name: unknown, args: unknown) {
  const summary = toolDisplaySummary({ toolName: name, args });
  if ((name === "write" || name === "write_file") && isRecord(args)) {
    const body = args.content ?? args.text;
    if (typeof body === "string" && body.length > TOOL_CHARS)
      return { toolSummary: { ...summary.toolSummary, clipped: true } };
  }
  return summary;
}

/** Keep display fields only. Charge the entire serialized list against one
 * budget, including keys and escaping. Never turn a cut-off URL into a link. */
function listResult(key: "jobs" | "works" | "sources", items: unknown[]) {
  const rows: Record<string, unknown>[] = [];
  let remaining = TOOL_CHARS - 20;
  let clipped = false;
  for (const item of items) {
    if (!isRecord(item)) continue;
    const row: Record<string, unknown> = {};
    const add = (field: string, value: unknown, limit: number) => {
      if (typeof value !== "string" || !value) return;
      const text = clipLabel(value, limit);
      if (text !== value) clipped = true;
      if (field !== "url" || text === value) row[field] = text;
    };
    add("title", item.title, 160);
    if (key === "jobs" || key === "works") {
      if (key === "works") add("kind", item.kind, 20);
      add("state", item.state, 40);
      add("computerName", item.computerName, 80);
      add("projectName", item.projectName, 80);
    } else {
      add("url", item.url ?? item.link, 1024);
      add("date", item.date ?? item.publishedDate, 50);
      const image = isRecord(item.image) ? item.image : undefined;
      add("snippet", image?.alt ?? item.snippet ?? item.text ?? item.description, 300);
      if (image) {
        // Keep one intact image link alongside the page within the same transcript budget.
        const links = [image.url, image.originalUrl, image.thumbnailUrl];
        const url = links.find((link) => typeof link === "string" && link && link.length <= 1024);
        if (url) row.image = { url };
        else if (links.some(Boolean)) clipped = true;
      }
    }
    remaining -= JSON.stringify(row).length + 1;
    if (remaining < 0 || rows.length === CLIP_ITEMS) {
      clipped = true;
      break;
    }
    rows.push(row);
  }
  return { details: { [key]: rows }, clipped };
}

function structuredResult(name: unknown, details: Record<string, unknown>) {
  if (name === "edit" || name === "apply_patch") {
    const key = typeof details.patch === "string" ? "patch" : "diff";
    const patch = details[key];
    if (typeof patch === "string" && patch)
      return { details: { [key]: clipText(patch, TOOL_CHARS) }, clipped: patch.length > TOOL_CHARS };
  }
  if (name === "read_jobs" && Array.isArray(details.jobs)) return listResult("jobs", details.jobs);
  if (name === "read_work" && Array.isArray(details.works)) return listResult("works", details.works);
  // Keep the title and visible status. Files, versions and the full work log
  // belong in the panel, even when the model inspected them from chat.
  if (
    typeof name === "string" &&
    ["start_work", "read_work", "message_work", "answer_work", "stop_work"].includes(name) &&
    typeof details.title === "string"
  ) {
    const title = clipLabel(details.title, 160);
    const state = typeof details.state === "string" ? clipLabel(details.state, 40) : undefined;
    const id =
      name === "start_work" && typeof details.id === "string" ? clipLabel(details.id, 80) : undefined;
    const last: unknown =
      name === "read_work" && Array.isArray(details.steps) ? details.steps.at(-1) : undefined;
    const text = isRecord(last) && typeof last.text === "string" ? last.text : "";
    const latest = clipLabel(text, 600);
    // Bind a completion to its own run. A continuation can already have a
    // different latest version by the time someone reopens this tool.
    const versions = name === "read_work" && Array.isArray(details.versions) ? details.versions : [];
    const delivery: unknown = versions.at(-1);
    const version =
      state === "done" && details.runId && isRecord(delivery) && delivery.runId === details.runId
        ? versions.length
        : undefined;
    const progress =
      state !== "done" &&
      isRecord(last) &&
      last.runId === details.runId &&
      typeof last.completed === "number" &&
      typeof last.total === "number"
        ? { completed: last.completed, total: last.total }
        : undefined;
    return {
      details: { title, state, id, latest, version, progress },
      clipped: title !== details.title || text !== latest
    };
  }
  if (name === "search" || name === "web_search") {
    const sources = details.sources ?? details.results;
    if (Array.isArray(sources)) return listResult("sources", sources);
  }
}

function shorten(name: unknown, text: string) {
  if (text.length <= TOOL_CHARS) return text;
  if (name === "bash" || name === "powershell" || name === "exec_command" || name === "run_tests") {
    // A failed command's last lines contain the error and Pi's exit code.
    return "…\n" + text.slice(1 - TOOL_CHARS);
  }
  if (name === "ls" || name === "find") {
    const { notice } = fileListing(name, text);
    const end = text.lastIndexOf("\n", TOOL_CHARS - notice.length);
    return text.slice(0, Math.max(0, end)).trimEnd() + notice;
  }
  if (name === "read") {
    const { body } = readExcerpt(text);
    const notice = text.slice(body.length);
    if (notice) return body.slice(0, TOOL_CHARS - notice.length) + "…" + notice;
  }
  return text.slice(0, TOOL_CHARS) + "…";
}

// Older tool implementations can supply the list only as JSON text. Read it
// while it is intact, before a length limit would make it invalid JSON.
function listDetails(name: unknown, result: unknown) {
  if (name !== "read_jobs" && name !== "read_work" && name !== "search" && name !== "web_search") return;
  if (isRecord(result) && isRecord(result.structuredContent)) return result.structuredContent;
  const text = extractTextContent(result);
  if (!text.trimStart().startsWith("{")) return;
  try {
    const value: unknown = JSON.parse(text);
    if (isRecord(value)) return value;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

/** Count before clipping. One representation of each result goes into the
 * transcript, with no image bytes and no second, stringified copy of the rows. */
export function resultActivity(record: PiRecord) {
  const result = unwrapArchivedOutput(record.result);
  const data = isRecord(result) ? result : {};
  const details = isRecord(data.details) ? data.details : listDetails(record.toolName, result);
  const summary = toolDisplaySummary(
    details && data.details !== details ? { ...record, result: { ...data, details } } : record
  );
  const structured = !record.isError && details ? structuredResult(record.toolName, details) : undefined;
  if (
    !structured &&
    !Array.isArray(data.content) &&
    typeof result !== "string" &&
    typeof data.content !== "string"
  )
    return { result: clip(result), ...summary };
  const text = structured ? "" : extractTextContent(result);
  const content: Record<string, unknown>[] = [];
  if (text) content.push({ type: "text", text: shorten(record.toolName, text) });
  if (Array.isArray(data.content)) {
    for (const part of data.content) {
      if (isRecord(part) && part.type === "image") content.push({ type: "image", mimeType: part.mimeType });
    }
  }
  const clipped = structured?.clipped || text.length > TOOL_CHARS;
  return {
    result: { content, ...(structured ? { details: structured.details } : {}) },
    ...(clipped ? { toolSummary: { ...summary.toolSummary, clipped: true } } : summary)
  };
}
