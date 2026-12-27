import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { decision, type Decision } from "./github-triage.js";

export type Plan = { decision: Decision; note: string; automaticDay?: string };
const identity = z.object({
  repo: z.number(),
  number: z.number(),
  head: z.string(),
  full_name: z.string(),
  state: z.string(),
  quotedReview: z.string().optional()
});
export type ItemKey = z.infer<typeof identity>;
const reservation = z.object({
  id: z.uuid(),
  notice: z.uuid(),
  repo: z.number(),
  number: z.number(),
  day: z.string().nullable()
});
export type Reservation = z.infer<typeof reservation>;

/** One durable identity links a platform notification, its review, and the node job across restarts. */
export class RoutingRecords {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS github_automatic(repo INTEGER PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS github_review(notice TEXT PRIMARY KEY, decision TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS github_job(
        id TEXT PRIMARY KEY, notice TEXT UNIQUE NOT NULL, repo INTEGER NOT NULL, number INTEGER NOT NULL,
        day TEXT, reserved INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS github_job_item ON github_job(repo,number);
      CREATE INDEX IF NOT EXISTS github_job_day ON github_job(repo,day);
    `);
  }

  forget(id?: number) {
    const notices = "SELECT id FROM github_notice WHERE ? IS NULL OR repo=?";
    for (const table of ["channel_hold", "github_review"])
      this.db.prepare(`DELETE FROM ${table} WHERE notice IN (${notices})`).run(id ?? null, id ?? null);
    this.db.prepare("DELETE FROM github_automatic WHERE ? IS NULL OR repo=?").run(id ?? null, id ?? null);
    // Keep only historical job references for the active-work check and today's cap after re-subscription.
    this.db
      .prepare("DELETE FROM github_job WHERE reserved=1 AND (? IS NULL OR repo=?)")
      .run(id ?? null, id ?? null);
  }

  // Subscriptions created before automatic dispatch existed stay notification-only.
  automatic(repo: number) {
    return Boolean(this.db.prepare("SELECT 1 FROM github_automatic WHERE repo=?").get(repo));
  }

  setAutomatic(repo: number, enabled: boolean) {
    if (enabled) this.db.prepare("INSERT OR IGNORE INTO github_automatic VALUES(?)").run(repo);
    else this.db.prepare("DELETE FROM github_automatic WHERE repo=?").run(repo);
  }

  /** Called inside the receipt transaction. Hold fan-out until the dispatch outcome can be included. */
  save(notice: string, repo: number, number: number, plan: Plan) {
    this.db.prepare("INSERT INTO github_review VALUES(?,?)").run(notice, JSON.stringify(plan.decision));
    if (!plan.automaticDay) return;
    this.db.prepare("INSERT INTO channel_hold VALUES(?)").run(notice);
    return this.reserve(notice, repo, number, plan.automaticDay);
  }

  reserve(notice: string, repo: number, number: number, day: string | null) {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO github_job(id,notice,repo,number,day,reserved) VALUES (?,?,?,?,?,1)")
      .run(id, notice, repo, number, day);
    return { id, notice, repo, number, day };
  }

  reservations() {
    return reservation.array().parse(this.db.prepare("SELECT * FROM github_job WHERE reserved=1").all());
  }

  finish(job: Reservation, sent: boolean) {
    if (sent) this.db.prepare("UPDATE github_job SET reserved=0 WHERE id=?").run(job.id);
    else this.db.prepare("DELETE FROM github_job WHERE id=? AND reserved=1").run(job.id);
    this.db.prepare("DELETE FROM channel_hold WHERE notice=?").run(job.notice);
  }

  capped(repo: number, day: string) {
    return Boolean(
      this.db.prepare("SELECT 1 FROM github_job WHERE repo=? AND day=? LIMIT 1 OFFSET 4").get(repo, day)
    );
  }

  jobs(repo: number, number: number) {
    return reservation
      .array()
      .parse(
        this.db
          .prepare("SELECT * FROM github_job WHERE repo=? AND number=? ORDER BY rowid DESC")
          .all(repo, number)
      );
  }

  /** Quotes identify an exact program notice. A bare number is valid only across a single repository. */
  quoted(notice: string) {
    const row = this.db
      .prepare(
        `SELECT n.repo,n.number,n.head,r.full_name,i.state,
        COALESCE((SELECT earlier.id FROM github_notice earlier JOIN github_review v ON v.notice=earlier.id
          WHERE earlier.repo=n.repo AND earlier.number=n.number AND earlier.rowid<=n.rowid
          ORDER BY earlier.rowid DESC LIMIT 1),'') AS quotedReview FROM github_notice n
      JOIN github_repo r ON r.id=n.repo JOIN github_item i ON i.repo=n.repo AND i.number=n.number WHERE n.id=?`
      )
      .get(notice);
    return row && identity.parse(row);
  }

  numbered(number: number, name?: string) {
    const rows = this.db
      .prepare(
        `SELECT i.repo,i.number,i.head,r.full_name,i.state FROM github_item i
      JOIN github_repo r ON r.id=i.repo WHERE i.number=? AND (? IS NULL OR r.full_name=? COLLATE NOCASE)
      AND EXISTS(SELECT 1 FROM github_notice n WHERE n.repo=i.repo AND n.number=i.number) LIMIT 2`
      )
      .all(number, name ?? null, name ?? null);
    return rows.length === 1 ? identity.parse(rows[0]) : undefined;
  }

  latest(key: ItemKey) {
    const row = this.db
      .prepare(
        `SELECT v.* FROM github_review v JOIN github_notice n ON n.id=v.notice
      WHERE n.repo=? AND n.number=? ORDER BY n.rowid DESC LIMIT 1`
      )
      .get(key.repo, key.number);
    return row && { notice: String(row.notice), decision: decision.parse(JSON.parse(String(row.decision))) };
  }
}
