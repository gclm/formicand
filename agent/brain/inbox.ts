import { chmod } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { GitHubRecords } from "../channels/github-records.js";
import { ChannelRecords } from "../channels/records.js";
import { WorkRecords } from "../work-records.js";
import { choiceSchema, MAX_MESSAGE_CHARS } from "./incoming.js";
import { MAX_MESSAGE_FILES } from "./uploads.js";

const message = z.object({
  id: z.uuid(),
  attemptId: z.uuid(),
  text: z.string().max(MAX_MESSAGE_CHARS),
  at: z.iso.datetime().transform((iso) => new Date(iso)),
  source: z.object({
    from: z.literal("owner"),
    via: z.enum(["terminal", "client", "confirmation", "channel"]),
    replyToWork: z.uuid().optional(),
    replyToNotice: z.uuid().optional(),
    replyToAttachment: z.string().optional(),
    choice: choiceSchema.optional()
  }),
  files: z
    .array(
      z.object({
        name: z.string(),
        path: z.string().min(1),
        size: z.number().int().nonnegative(),
        kind: z.string().optional(),
        reference: z.boolean().optional()
      })
    )
    .max(MAX_MESSAGE_FILES),
  retry: z.literal(true).optional(),
  includeRequest: z.literal(true).optional()
});

export type OwnerMessage = z.infer<typeof message>;

/**
 * Only the gap between accepting an owner's message and recording its turn.
 * Node reports have their own durable receipts. One synchronous statement per
 * transition keeps an HTTP acknowledgement behind the write, and Pi behind
 * the claim. A claimed message is never dispatched a second time.
 */
export class Inbox {
  readonly work: WorkRecords;
  readonly channels: ChannelRecords;
  readonly github: GitHubRecords;
  githubReply?: (
    conversation: string,
    text: string,
    source: OwnerMessage["source"],
    approval: string
  ) => Promise<string> | undefined;
  private constructor(private readonly db: DatabaseSync) {
    this.work = new WorkRecords(db);
    this.channels = new ChannelRecords(db);
    this.github = new GitHubRecords(db, this.channels);
  }

  static async open(home: string) {
    const { DatabaseSync } = await import("node:sqlite");
    const file = join(home, "inbox.sqlite");
    const db = new DatabaseSync(file);
    try {
      await chmod(file, 0o600);
      db.exec(`CREATE TABLE IF NOT EXISTS inbox (
        sequence INTEGER PRIMARY KEY,
        conversation TEXT NOT NULL,
        attempt TEXT NOT NULL UNIQUE,
        message TEXT NOT NULL,
        started INTEGER NOT NULL DEFAULT 0 CHECK (started IN (0, 1))
      ) STRICT`);
      return new Inbox(db);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  conversations() {
    return new Set(
      this.db
        .prepare("SELECT DISTINCT conversation FROM inbox")
        .all()
        .map((row) => row.conversation)
    );
  }

  forConversation(id: string) {
    return this.db
      .prepare("SELECT attempt, message, started FROM inbox WHERE conversation=? ORDER BY sequence")
      .all(id)
      .map((row) => {
        if (typeof row.message !== "string") throw new Error("Queen 排队记录损坏");
        const value = message.parse(JSON.parse(row.message));
        if (row.attempt !== value.attemptId) throw new Error("Queen 排队记录标识不一致");
        return { value, started: row.started === 1 };
      });
  }

  accept(id: string, turn: OwnerMessage, receipt?: string) {
    const value = message.safeParse({ ...turn, at: turn.at.toISOString() });
    if (!value.success) throw new Error("消息格式不符合 Queen 排队记录要求");
    const insert = () => {
      this.db
        .prepare("INSERT INTO inbox(conversation, attempt, message) VALUES(?, ?, ?)")
        .run(id, turn.attemptId, JSON.stringify(value.data));
    };
    if (receipt) return this.channels.receive(receipt, turn.id, insert);
    insert();
  }

  start(id: string, attempt: string) {
    const result = this.db
      .prepare("UPDATE inbox SET started=1 WHERE conversation=? AND attempt=? AND started=0")
      .run(id, attempt);
    if (result.changes !== 1) throw new Error("Queen 消息已处理或缺失");
  }

  recorded(id: string, attempt: string) {
    this.db.prepare("DELETE FROM inbox WHERE conversation=? AND attempt=? AND started=1").run(id, attempt);
  }

  close() {
    this.db.close();
  }
}
