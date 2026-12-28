import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { RequestInputError } from "../src/kit/request-input-error.js";
import { MAX_MESSAGE_CHARS, replyVia } from "./brain/incoming.js";
import { MAX_MESSAGE_FILES, MAX_UPLOAD_BYTES } from "./brain/uploads.js";
import { MAIN_CONVERSATION } from "./conversation.js";

const uuid = z.uuid();
const origin = z.union([z.literal(MAIN_CONVERSATION), uuid]);
const time = z.iso.datetime();
const message = z.string().trim().min(1).max(MAX_MESSAGE_CHARS);
const question = z.object({
  id: uuid,
  parts: z
    .array(
      z.object({
        question: z.string().min(1).max(2048),
        options: z.array(z.string().min(1).max(300)).max(12).optional()
      })
    )
    .length(1)
});
export const fileRecord = z.object({
  id: uuid,
  name: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^/\\:\x00-\x1f]+$/),
  size: z.number().int().min(0).max(MAX_UPLOAD_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/)
});
export type WorkFile = z.infer<typeof fileRecord>;
export const versionRecord = z.object({
  runId: uuid,
  at: time,
  summary: message,
  localOnly: z.literal(true).optional(),
  files: z.array(fileRecord).max(MAX_MESSAGE_FILES)
});
export type WorkVersion = z.infer<typeof versionRecord>;

const receipt = z.object({
  id: uuid,
  runId: uuid,
  at: time,
  text: message,
  state: z.enum(["pending", "delivered", "blocked", "superseded"]),
  question: z.string().optional(),
  options: z.array(z.string().min(1).max(300)).max(12).optional(),
  version: z.number().int().positive().optional()
});
export type WorkNotice = {
  type: "work-notice";
  replyVia?: z.infer<typeof replyVia>;
  id: string;
  at: string;
  text: string;
  workId: string;
  runId: string;
  version?: number;
  files?: WorkFile[];
  localOnly?: true;
  question?: string;
  options?: string[];
  request?: string;
  choices?: { id: string; runId: string; question: string; title: string; text: string }[];
};
const status = z.enum(["queued", "working", "asking", "stopped", "failed", "done"]);
const step = z.object({
  at: time,
  source: origin.optional(),
  what: z.enum(["sent", "message", "answered", "progress", "asking", "stopped", "done", "failed"]),
  runId: uuid,
  text: z.string().max(2048),
  completed: z.number().int().nonnegative().optional(),
  total: z.number().int().positive().optional()
});
const command = z.object({
  id: uuid,
  startedAt: time.optional(),
  text: message,
  files: z
    .array(
      z.object({
        path: z.string(),
        name: z.string(),
        size: z.number().int().nonnegative()
      })
    )
    .max(MAX_MESSAGE_FILES)
});
const operation = z.string().min(1).max(512);
const record = z.object({
  id: uuid,
  origin,
  replyVia: replyVia.optional(),
  title: z.string().min(1).max(100),
  goal: message,
  createdAt: time,
  updatedAt: time,
  startKey: operation.optional(),
  inputs: z.array(z.string()).max(MAX_MESSAGE_FILES),
  operations: z.array(z.object({ id: operation, body: z.string() })),
  runId: uuid,
  state: status,
  steps: z.array(step),
  queue: z.array(command),
  active: command.optional(),
  questions: z.array(question),
  draftQuestion: question.optional(),
  draftResult: versionRecord.optional(),
  versions: z.array(versionRecord),
  deliveries: z.array(receipt),
  error: z.string().optional(),
  stopping: z.boolean().optional()
});
export type Work = z.infer<typeof record>;

export function requiredText(value: unknown, limit = MAX_MESSAGE_CHARS) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > limit)
    throw new RequestInputError(`请输入 1 到 ${String(limit)} 个字符`);
  return value.trim();
}

export function workStep(work: Work, what: z.infer<typeof step>["what"], text: string, source?: string) {
  work.updatedAt = new Date().toISOString();
  work.steps.push({
    at: work.updatedAt,
    what,
    ...(source ? { source } : {}),
    text: text.slice(0, 2048),
    runId: work.runId
  });
}

export function outbox(
  work: Work,
  text: string,
  extra: { version?: number; question?: string; options?: string[] } = {}
) {
  work.deliveries.push({
    id: randomUUID(),
    runId: work.runId,
    at: work.updatedAt,
    text: text.slice(0, MAX_MESSAGE_CHARS),
    state: "pending",
    ...extra
  });
}

export function workCard(work: Work) {
  const { id, origin, title, createdAt, updatedAt, state, steps, questions, versions, runId, error } = work;
  const delivery = work.deliveries.at(-1);
  return {
    id,
    kind: "queen" as const,
    origin,
    title,
    createdAt,
    updatedAt,
    runId,
    state,
    questions,
    stepCount: steps.length,
    steps: steps.slice(-40),
    error,
    stopping: work.stopping,
    queued: work.queue.length,
    versions: versions.map(({ at, runId, files, summary }) => ({
      at,
      runId,
      files,
      summary: summary.slice(0, 600)
    })),
    delivery: delivery?.runId === runId && delivery.state !== "superseded" ? delivery.state : undefined,
    blocked: work.deliveries
      .filter((d) => d.state === "blocked")
      .map(({ id, runId, version, at, question }) => ({ id, runId, version, at, question }))
  };
}

/**
 * One durable update per transition. A waiting question and the command that
 * consumes it, or a result and its pending receipt, change in the same row.
 * Only the service holding the control socket writes to this database.
 */
export class WorkRecords {
  private readonly items = new Map<string, Work>();
  constructor(private readonly db: DatabaseSync) {
    db.exec("CREATE TABLE IF NOT EXISTS queen_work (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT");
    for (const { id, data } of db.prepare("SELECT id,data FROM queen_work ORDER BY rowid").all()) {
      // Skipping a row would also lose its claimed operations and could repeat an assignment.
      try {
        if (typeof data !== "string") throw new Error("工作数据类型无效");
        const work = record.parse(JSON.parse(data));
        if (work.id !== id || work.versions.some((v) => work.deliveries.every((r) => r.runId !== v.runId)))
          throw new Error("工作与交付版本不匹配");
        this.items.set(id, work);
      } catch (cause) {
        throw new Error(`Queen 工作记录损坏（${String(id)}）：${db.location() ?? "inbox.sqlite"}`, { cause });
      }
    }
  }
  values() {
    return this.items.values();
  }
  get(id: string) {
    return this.items.get(id);
  }
  put(work: Work) {
    const next = record.parse(work);
    this.db
      .prepare(
        "INSERT INTO queen_work(id,data) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data"
      )
      .run(next.id, JSON.stringify(next));
    this.items.set(next.id, next);
    return next;
  }
}
