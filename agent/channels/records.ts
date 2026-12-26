import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const binding = z.object({
  provider: z.string(),
  conversation: z.uuid(),
  account: z.string(),
  peer: z.string(),
  chat: z.string()
});
export type Binding = z.infer<typeof binding>;
export type Outcome = { state: "sent"; message?: string } | { state: "unknown" | "failed" };

/** Uses the same connection as Inbox. The binding's conversation is never reused. */
export class ChannelRecords {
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
      CREATE INDEX IF NOT EXISTS channel_pending ON channel_delivery(conversation,state,sequence);
      CREATE INDEX IF NOT EXISTS channel_reference ON channel_delivery(conversation,message);
      UPDATE channel_delivery SET state='unknown' WHERE state='sending';
    `);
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
      this.db.prepare("DELETE FROM channel_binding WHERE conversation=?").run(conversation);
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

  claim(conversation: string) {
    return this.db
      .prepare(
        `UPDATE channel_delivery SET state='sending'
      WHERE sequence=(SELECT sequence FROM channel_delivery JOIN channel_binding USING(conversation)
        WHERE conversation=? AND state='pending' ORDER BY sequence LIMIT 1)
      RETURNING sequence,body`
      )
      .get(conversation);
  }

  finish(sequence: number, result: Outcome) {
    this.db
      .prepare(
        `UPDATE channel_delivery SET state=?,message=?,body=CASE WHEN ?='sent' THEN '' ELSE body END
      WHERE sequence=? AND state='sending'`
      )
      .run(result.state, result.state === "sent" ? (result.message ?? null) : null, result.state, sequence);
  }

  reference(conversation: string, message: string) {
    const rows = this.db
      .prepare(
        `SELECT work FROM channel_delivery
      WHERE conversation=? AND message=? AND state='sent' LIMIT 2`
      )
      .all(conversation, message);
    return rows.length === 1 && typeof rows[0].work === "string" ? rows[0].work : undefined;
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
