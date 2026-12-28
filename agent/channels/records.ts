import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { attachmentRecord } from "./reply-files.js";
import { presentation, type Part } from "./presentation.js";
import { GroupRecords } from "./group-records.js";

const binding = z.object({
  provider: z.string(),
  conversation: z.uuid(),
  account: z.string(),
  peer: z.string(),
  chat: z.string()
});
export type Binding = z.infer<typeof binding>;
export type Outcome =
  | { state: "sent"; plain?: true; message?: string; reference?: string }
  | { state: "unknown" | "failed" | "expired" }
  | { state: "retry"; after?: number };

const retrySeconds = [1, 3, 10, 30, 60, 120, 180];

/** Uses the same connection as Inbox. The binding's conversation is never reused. */
export class ChannelRecords {
  readonly groups: GroupRecords;
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS channel_binding (
        provider TEXT PRIMARY KEY, conversation TEXT UNIQUE NOT NULL,
        account TEXT NOT NULL, peer TEXT NOT NULL, chat TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS channel_received (
        receipt TEXT PRIMARY KEY, turn TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS channel_delivery (
        sequence INTEGER PRIMARY KEY, conversation TEXT NOT NULL, notice TEXT NOT NULL,
        work TEXT, body TEXT NOT NULL, message TEXT,
        state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','sent','unknown','failed','revoked')),
        UNIQUE(conversation,notice)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS channel_presentation (
        sequence INTEGER PRIMARY KEY, data TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE INDEX IF NOT EXISTS channel_work ON channel_delivery(conversation,work);
      CREATE TABLE IF NOT EXISTS channel_attachment (
        sequence INTEGER PRIMARY KEY, data TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS channel_quote (
        sequence INTEGER PRIMARY KEY, reference TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS channel_passive (
        conversation TEXT NOT NULL, message TEXT NOT NULL, expires INTEGER NOT NULL,
        used INTEGER NOT NULL DEFAULT 0, reserved INTEGER UNIQUE, PRIMARY KEY(conversation,message)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS channel_hold (notice TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS channel_retry (
        sequence INTEGER PRIMARY KEY, attempts INTEGER NOT NULL, due INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS channel_pending ON channel_delivery(conversation,state,sequence);
      CREATE INDEX IF NOT EXISTS channel_reference ON channel_delivery(conversation,message);
      UPDATE channel_delivery SET state='unknown' WHERE state='sending';
    `);
    this.groups = new GroupRecords(db, this);
  }

  bindings() {
    return this.db
      .prepare("SELECT * FROM channel_binding")
      .all()
      .map((row) => binding.parse(row));
  }

  bind(b: Binding) {
    this.db
      .prepare("INSERT INTO channel_binding(provider,conversation,account,peer,chat) VALUES (?,?,?,?,?)")
      .run(b.provider, b.conversation, b.account, b.peer, b.chat);
  }

  revoke(conversation: string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.groups.clear(conversation);
      this.db.prepare("DELETE FROM channel_binding WHERE conversation=?").run(conversation);
      this.db.prepare("DELETE FROM channel_passive WHERE conversation=?").run(conversation);
      this.db
        .prepare(
          "DELETE FROM channel_retry WHERE sequence IN (SELECT sequence FROM channel_delivery WHERE conversation=?)"
        )
        .run(conversation);
      this.db
        .prepare(
          "UPDATE channel_delivery SET state='revoked',body='' WHERE conversation=? AND state='pending'"
        )
        .run(conversation);
      this.db
        .prepare("UPDATE channel_delivery SET state='unknown' WHERE conversation=? AND state='sending'")
        .run(conversation);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** The platform can acknowledge only after this and the owner turn commit together. */
  receive(receipt: string, turn: string, insert: () => void) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const prior = this.db.prepare("SELECT turn FROM channel_received WHERE receipt=?").get(receipt);
      if (!prior) {
        insert();
        this.db.prepare("INSERT INTO channel_received(receipt,turn) VALUES (?,?)").run(receipt, turn);
      }
      this.db.exec("COMMIT");
      return prior ? String(prior.turn) : undefined;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  enqueue(conversation: string, notice: string, body: string, work?: string) {
    this.db
      .prepare(
        `INSERT INTO channel_delivery(conversation,notice,body,work)
      SELECT conversation,?,?,? FROM channel_binding WHERE conversation=?
      ON CONFLICT(conversation,notice) DO NOTHING`
      )
      .run(notice, body, work ?? null, conversation);
  }

  /** An existing text-only receipt also seals the notice against later file replay. */
  enqueueParts(conversation: string, notice: string, parts: Part[], work?: string) {
    if (!parts.length) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const [index, part] of parts.entries()) {
        const key = index === 0 ? notice : notice + "/part/" + String(index);
        const archive = part.attachment?.archive;
        const row = this.db
          .prepare(
            `INSERT INTO channel_delivery(conversation,notice,body,work)
          SELECT conversation,?,?,? FROM channel_binding WHERE conversation=?
          ON CONFLICT(conversation,notice) DO NOTHING RETURNING sequence`
          )
          .get(key, part.text, archive && archive !== conversation ? archive : (work ?? null), conversation);
        if (!row) break;
        if (part.view)
          this.db
            .prepare("INSERT INTO channel_presentation(sequence,data,closed) VALUES (?,?,?)")
            .run(
              row.sequence,
              JSON.stringify(part.view),
              part.view.kind === "progress" || (part.view.kind === "question" && !part.view.continuation)
                ? 0
                : 1
            );
        // Coalesce only after a new revision was inserted, in the same transaction.
        if (part.view?.kind === "update")
          this.db
            .prepare(
              "UPDATE channel_delivery SET state='revoked',body='' WHERE conversation=? AND state='pending' AND notice GLOB ? AND sequence<?"
            )
            .run(conversation, "edit/" + String(part.view.parent) + "/*", row.sequence);
        if (part.attachment)
          this.db
            .prepare("INSERT INTO channel_attachment(sequence,data) VALUES (?,?)")
            .run(row.sequence, JSON.stringify(part.attachment));
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  question(conversation: string, message: string) {
    const rows = this.db
      .prepare(
        `SELECT p.data FROM channel_delivery d JOIN channel_presentation p USING(sequence)
          LEFT JOIN channel_quote USING(sequence)
          WHERE d.conversation=? AND (d.message=? OR reference=?) AND d.state='sent' LIMIT 2`
      )
      .all(conversation, message, message);
    if (rows.length !== 1) return;
    const view = presentation.parse(JSON.parse(String(rows[0].data)));
    return view.kind === "question" ? view : undefined;
  }

  // Reconcile sent cards after any work transition, including a change during a POST.
  activeViews(conversation: string, work?: string) {
    return this.db
      .prepare(
        `SELECT d.sequence,d.message,p.data FROM channel_delivery d
          JOIN channel_presentation p USING(sequence)
          WHERE d.conversation=? AND d.state='sent' AND d.message IS NOT NULL
          AND d.work IS NOT NULL AND p.closed=0 ${work ? "AND d.work=?" : ""}`
      )
      .all(...(work ? [conversation, work] : [conversation]))
      .flatMap((row) => {
        const view = presentation.parse(JSON.parse(String(row.data)));
        return view.kind === "progress" || view.kind === "question"
          ? [{ sequence: Number(row.sequence), message: String(row.message), view }]
          : [];
      });
  }

  edit(
    conversation: string,
    sequence: number,
    message: string,
    revision: string,
    body: string,
    closed: boolean
  ) {
    const prefix = "edit/" + String(sequence) + "/";
    const notice = prefix + revision;
    this.enqueueParts(conversation, notice, [
      { text: body, view: { kind: "update", message, parent: sequence, closed } }
    ]);
  }

  attachment(conversation: string, notice: string) {
    const row = this.db
      .prepare(
        "SELECT data FROM channel_delivery JOIN channel_attachment USING(sequence) WHERE conversation=? AND notice=? AND state='sent'"
      )
      .get(conversation, notice);
    return row ? attachmentRecord.parse(JSON.parse(String(row.data))) : undefined;
  }

  offerReply(conversation: string, message: string, expires?: number) {
    if (expires === undefined) return;
    // Replayed messages cannot extend the deadline, reset usage or displace a later request.
    this.db
      .prepare(
        "INSERT INTO channel_passive(conversation,message,expires) VALUES(?,?,?) ON CONFLICT DO NOTHING"
      )
      .run(conversation, message, expires);
  }

  reserveReply(conversation: string, sequence: number, limit: number) {
    // Reserve before POST. Interrupted and ambiguous sends conservatively consume a slot.
    const row = this.db
      .prepare(
        `UPDATE channel_passive SET used=used+1,reserved=?
      WHERE rowid=(SELECT rowid FROM channel_passive WHERE conversation=? ORDER BY rowid DESC LIMIT 1)
      AND expires>? AND used<? RETURNING message,used`
      )
      .get(sequence, conversation, Date.now(), limit);
    return row ? { id: String(row.message), index: Number(row.used) } : undefined;
  }

  claim(conversation: string) {
    // Don't let a later answer overtake a delayed head of the queue.
    const row = this.db
      .prepare(
        `SELECT d.sequence,d.body,d.notice,r.attempts,r.due,h.notice AS held,a.data,p.data AS view FROM channel_delivery d
        LEFT JOIN channel_presentation p ON p.sequence=d.sequence
        LEFT JOIN channel_attachment a ON a.sequence=d.sequence
        LEFT JOIN channel_hold h ON h.notice=d.notice
        JOIN channel_binding USING(conversation) LEFT JOIN channel_retry r ON r.sequence=d.sequence
        WHERE conversation=? AND state='pending' ORDER BY d.sequence LIMIT 1`
      )
      .get(conversation);
    if (!row || row.held) return;
    const due = Number(row.due) - Date.now();
    if (due > 0) return { wait: due };
    const notice = String(row.notice);
    const group = this.groups.address(notice);
    const body = notice.startsWith("group-code/")
      ? this.groups.codes.issue(conversation, notice)
      : String(row.body);
    this.db.prepare("UPDATE channel_delivery SET state='sending' WHERE sequence=?").run(row.sequence);
    return {
      sequence: Number(row.sequence),
      body,
      attempt: Number(row.attempts) + 1,
      ...(row.view ? { view: presentation.parse(JSON.parse(String(row.view))) } : {}),
      ...(row.data ? { attachment: attachmentRecord.parse(JSON.parse(String(row.data))) } : {}),
      ...(group ? { group } : {})
    };
  }

  finish(sequence: number, attempt: number, result: Outcome) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const retry = result.state === "retry" && attempt <= retrySeconds.length;
      const state =
        result.state === "expired"
          ? "revoked"
          : result.state === "retry"
            ? retry
              ? "pending"
              : "failed"
            : result.state;
      const outbound =
        !retry &&
        this.db
          .prepare(
            "SELECT notice,body,work FROM channel_delivery WHERE sequence=? AND state='sending' AND notice LIKE 'group-%'"
          )
          .get(sequence);
      const { changes } = this.db
        .prepare(
          `UPDATE channel_delivery SET state=?,message=?,body=CASE WHEN ? IN ('sent','revoked') THEN '' ELSE body END
        WHERE sequence=? AND state='sending'`
        )
        .run(state, result.state === "sent" ? (result.message ?? null) : null, state, sequence);
      if (changes && !retry) {
        if (result.state === "sent" && result.plain)
          this.db.prepare("UPDATE channel_presentation SET closed=1 WHERE sequence=?").run(sequence);
        const stored = this.db
          .prepare("SELECT data FROM channel_presentation WHERE sequence=?")
          .get(sequence);
        if (stored) {
          const view = presentation.parse(JSON.parse(String(stored.data)));
          if (view.kind === "update" && (view.closed || state === "failed"))
            this.db.prepare("UPDATE channel_presentation SET closed=1 WHERE sequence=?").run(view.parent);
        }
      }
      if (changes && (result.state === "failed" || result.state === "retry"))
        this.db
          .prepare("UPDATE channel_passive SET used=used-1,reserved=NULL WHERE reserved=?")
          .run(sequence);
      if (changes && result.state === "sent" && result.reference)
        this.db
          .prepare("INSERT INTO channel_quote(sequence,reference) VALUES (?,?)")
          .run(sequence, result.reference);
      if (changes && (state === "failed" || state === "unknown")) {
        const failed = this.db
          .prepare(
            "SELECT conversation,notice,work,body,data FROM channel_delivery JOIN channel_attachment USING(sequence) WHERE sequence=?"
          )
          .get(sequence);
        if (failed) {
          const { file } = attachmentRecord.parse(JSON.parse(String(failed.data)));
          const reason =
            state === "unknown" ? "发送结果待核对，请先检查聊天记录。" : "未能发送，请在桌面 Queen 查看。";
          this.enqueue(
            String(failed.conversation),
            "attachment-status/" + String(failed.notice),
            [state === "failed" ? String(failed.body) : "", file.name + " " + reason]
              .filter(Boolean)
              .join("\n"),
            typeof failed.work === "string" ? failed.work : undefined
          );
        }
      }
      if (changes && outbound)
        this.groups.delivered(
          String(outbound.notice),
          String(outbound.body),
          result,
          outbound.work ? String(outbound.work) : undefined
        );
      if (changes && result.state === "retry" && retry) {
        const wait = Math.max(1000 * retrySeconds[attempt - 1], Math.min(86400000, result.after ?? 0));
        this.db
          .prepare("INSERT OR REPLACE INTO channel_retry(sequence,attempts,due) VALUES (?,?,?)")
          .run(sequence, attempt, Date.now() + wait);
      } else this.db.prepare("DELETE FROM channel_retry WHERE sequence=?").run(sequence);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  reference(conversation: string, message: string) {
    const rows = this.db
      .prepare(
        `SELECT work, notice FROM channel_delivery LEFT JOIN channel_quote USING(sequence)
      WHERE conversation=? AND (message=? OR reference=?) AND state='sent' AND notice NOT LIKE 'group-reply/%' LIMIT 2`
      )
      .all(conversation, message, message);
    if (rows.length !== 1) return;
    const { work, notice } = rows[0];
    return { work: typeof work === "string" ? work : undefined, notice: String(notice) };
  }

  counts(conversation: string) {
    const result = { pending: 0, unknown: 0, failed: 0 };
    for (const row of this.db
      .prepare(
        "SELECT state,count(*) AS n FROM channel_delivery WHERE conversation=? AND state IN ('pending','sending','unknown','failed') GROUP BY state"
      )
      .all(conversation)) {
      const key = row.state === "unknown" || row.state === "failed" ? row.state : "pending";
      result[key] += Number(row.n);
    }
    return result;
  }
}
