import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { WebhookEvent } from "./github-webhook.js";

const hook = z.object({
  repo: z.number(),
  full_name: z.string(),
  key: z.uuid(),
  id: z.number().nullable(),
  address: z.string(),
  started: z.number(),
  verified: z.number()
});
export type Hook = z.infer<typeof hook>;
const retired = hook.pick({ repo: true, full_name: true }).extend({ id: z.number().int().positive() });
export type RetiredHook = z.infer<typeof retired>;

/** Only ids returned for our own registrations can be pinged or removed. Keys live in SecretStore. */
export class HookRecords {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS github_push (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), address TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS github_hook (
        repo INTEGER PRIMARY KEY, full_name TEXT NOT NULL, key TEXT UNIQUE NOT NULL, id INTEGER UNIQUE,
        address TEXT NOT NULL, started INTEGER NOT NULL, verified INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS github_push_problem (
        repo INTEGER PRIMARY KEY, reason TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS github_hook_cleanup (
        id INTEGER PRIMARY KEY, repo INTEGER NOT NULL, full_name TEXT NOT NULL, user INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS github_delivery (
        repo INTEGER NOT NULL, delivery TEXT NOT NULL, received INTEGER NOT NULL,
        number INTEGER, pull INTEGER NOT NULL, pending INTEGER NOT NULL,
        PRIMARY KEY(repo,delivery)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS github_signal ON github_delivery(repo,number) WHERE pending=1;
      CREATE INDEX IF NOT EXISTS github_processed ON github_delivery(received) WHERE pending=0;
    `);
  }

  address() {
    return String(this.db.prepare("SELECT address FROM github_push").get()?.address ?? "");
  }

  setAddress(address: string) {
    if (address) this.db.prepare("INSERT OR REPLACE INTO github_push VALUES(1,?)").run(address);
    else this.db.exec("DELETE FROM github_push");
  }

  problems() {
    return new Map(
      this.db
        .prepare("SELECT * FROM github_push_problem")
        .all()
        .map((row) => [Number(row.repo), String(row.reason)] as const)
    );
  }

  block(repo: number, reason: string) {
    this.db.prepare("INSERT OR REPLACE INTO github_push_problem VALUES(?,?)").run(repo, reason);
  }

  resetProblems() {
    this.db.exec("DELETE FROM github_push_problem");
  }

  hooks() {
    return hook.array().parse(this.db.prepare("SELECT * FROM github_hook").all());
  }

  save(h: Hook) {
    this.db
      .prepare(
        `INSERT INTO github_hook(repo,full_name,key,id,address,started,verified)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(repo) DO UPDATE SET id=excluded.id,
      verified=excluded.verified,full_name=excluded.full_name WHERE key=excluded.key`
      )
      .run(h.repo, h.full_name, h.key, h.id, h.address, h.started, h.verified);
  }

  // Move the id out of the active set before issuing DELETE. No token or signing key survives here.
  retire(h: Hook) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (h.id !== null)
        this.db
          .prepare(
            `INSERT INTO github_hook_cleanup(id,repo,full_name,user)
        SELECT ?,?,?,user FROM github_account`
          )
          .run(h.id, h.repo, h.full_name);
      this.db.prepare("DELETE FROM github_hook WHERE key=?").run(h.key);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  retired() {
    return retired.array().parse(
      this.db
        .prepare(
          `SELECT * FROM github_hook_cleanup
      WHERE user=coalesce((SELECT user FROM github_account),user) ORDER BY id`
        )
        .all()
    );
  }

  removed(id: number) {
    this.db.prepare("DELETE FROM github_hook_cleanup WHERE id=?").run(id);
  }

  /** Acknowledgement follows this commit. Never keep a webhook body, URL from a payload or title. */
  accept(h: Hook, delivery: string, event: WebhookEvent, now: number) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM github_delivery WHERE pending=0 AND received<?").run(now - 86400000);
      const { changes } = this.db
        .prepare(
          `INSERT INTO github_delivery VALUES(?,?,?,?,?,?)
        ON CONFLICT(repo,delivery) DO NOTHING`
        )
        .run(
          h.repo,
          delivery,
          now,
          event.ping ? null : event.number,
          !event.ping && event.pull ? 1 : 0,
          event.ping ? 0 : 1
        );
      if (event.ping && changes) this.save(h);
      this.db.exec("COMMIT");
      return Boolean(changes);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  pending(repo: number) {
    return this.db
      .prepare(
        `SELECT number,pull,max(rowid) AS through FROM github_delivery
      WHERE repo=? AND pending=1 GROUP BY number,pull ORDER BY through`
      )
      .all(repo)
      .map((row) => ({ number: Number(row.number), pull: Boolean(row.pull), through: Number(row.through) }));
  }

  consumed(repo: number, number: number, through: number) {
    // A delivery arriving while the detail or the classifier was running still needs its own fetch.
    this.db
      .prepare("UPDATE github_delivery SET pending=0 WHERE repo=? AND number=? AND rowid<=?")
      .run(repo, number, through);
  }

  forget(repo?: number) {
    if (repo === undefined) {
      this.resetProblems();
      this.db.exec("DELETE FROM github_push; DELETE FROM github_hook; DELETE FROM github_delivery;");
    } else {
      this.db.prepare("DELETE FROM github_push_problem WHERE repo=?").run(repo);
      this.db.prepare("DELETE FROM github_hook WHERE repo=?").run(repo);
      this.db.prepare("DELETE FROM github_delivery WHERE repo=?").run(repo);
    }
  }
}
