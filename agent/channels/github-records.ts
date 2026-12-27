import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { externalSource } from "../brain/incoming.js";
import type { ExternalNotice } from "../brain/transcript.js";
import {
  deliveriesForRepo,
  renderNotice,
  RoutingRecords,
  type AwaitingChecks,
  type NoticeText,
  type Reservation,
  type Plan
} from "./github-routing-records.js";
import { githubSource, visible, type Decision } from "./github-triage.js";
import type { ChannelRecords } from "./records.js";
import type { GitHubItem, Repository } from "./github-api.js";
import { HookRecords } from "./github-hook-records.js";

const account = z.object({
  session: z.uuid(),
  client: z.string(),
  user: z.number(),
  login: z.string(),
  conversation: z.uuid(),
  pause: z.number(),
  expired: z.number()
});
export type GitHubAccount = z.infer<typeof account>;
const subscription = z.object({
  id: z.number(),
  full_name: z.string(),
  since: z.number(),
  watermark: z.number(),
  etag: z.string().nullable(),
  computer: z.string().nullable(),
  project: z.string().nullable()
});
export type Subscription = z.infer<typeof subscription>;
export type Target = { computer: string; project: string };
const pending = z.object({
  type: z.literal("external-notice"),
  id: z.uuid(),
  at: z.iso.datetime(),
  source: externalSource,
  text: z.string()
});

/** The cursor moves only after a complete scan. A crash in the middle replays individual receipts. */
export class GitHubRecords {
  readonly routing: RoutingRecords;
  readonly hooks: HookRecords;
  constructor(
    private readonly db: DatabaseSync,
    private readonly channels: ChannelRecords
  ) {
    this.routing = new RoutingRecords(db);
    this.hooks = new HookRecords(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS github_account (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), session TEXT NOT NULL, client TEXT NOT NULL,
        user INTEGER NOT NULL, login TEXT NOT NULL, conversation TEXT NOT NULL,
        pause INTEGER NOT NULL DEFAULT 0, expired INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS github_repo (
        id INTEGER PRIMARY KEY, full_name TEXT NOT NULL, since INTEGER NOT NULL,
        watermark INTEGER NOT NULL, etag TEXT, computer TEXT, project TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS github_item (
        repo INTEGER NOT NULL, number INTEGER NOT NULL, updated INTEGER NOT NULL, head TEXT NOT NULL,
        state TEXT NOT NULL, comments INTEGER NOT NULL, PRIMARY KEY(repo,number)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS github_notice (
        id TEXT PRIMARY KEY, repo INTEGER NOT NULL, number INTEGER NOT NULL, updated INTEGER NOT NULL,
        head TEXT NOT NULL, state TEXT NOT NULL, comments INTEGER NOT NULL, pending TEXT,
        UNIQUE(repo,number,updated,head,state,comments)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS github_pending ON github_notice(id) WHERE pending IS NOT NULL;
    `);
  }

  private transaction<T>(work: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = work();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  bound(conversation: string) {
    return this.boundProvider(conversation) !== undefined;
  }

  boundProvider(conversation: string) {
    return this.channels.bindings().find((binding) => binding.conversation === conversation)?.provider;
  }

  account() {
    const row = this.db.prepare("SELECT * FROM github_account").get();
    return row && account.parse(row);
  }

  connect(value: GitHubAccount) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO github_account(singleton,session,client,user,login,conversation)
      VALUES(1,?,?,?,?,?)`
      )
      .run(value.session, value.client, value.user, value.login, value.conversation);
  }

  pause(until: number) {
    this.db.prepare("UPDATE github_account SET pause=?").run(until);
  }

  expire() {
    this.db.prepare("UPDATE github_account SET expired=1").run();
  }

  subscriptions() {
    return subscription.array().parse(this.db.prepare("SELECT * FROM github_repo ORDER BY id").all());
  }

  subscribe(repo: Repository, now: number, target?: Target, automatic = false) {
    this.transaction(() => {
      this.routing.setAutomatic(repo.id, Boolean(target) && automatic);
      this.db
        .prepare(
          `INSERT INTO github_repo(id,full_name,since,watermark,computer,project)
      VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      etag=CASE WHEN full_name=excluded.full_name THEN etag ELSE NULL END,
      full_name=excluded.full_name,computer=excluded.computer,project=excluded.project`
        )
        .run(repo.id, repo.full_name, now, now, target?.computer ?? null, target?.project ?? null);
    });
  }

  unsubscribe(id?: number) {
    this.transaction(() => {
      // A private binding stays connected. Its late send result must not put a canceled notice back in the queue.
      const notices = deliveriesForRepo;
      this.db
        .prepare(
          `DELETE FROM channel_retry WHERE sequence IN
        (SELECT sequence FROM channel_delivery WHERE notice IN (${notices}))`
        )
        .run(id ?? null, id ?? null);
      this.db
        .prepare(
          `UPDATE channel_delivery SET state=CASE state WHEN 'sending' THEN 'unknown' ELSE 'revoked' END, body=''
        WHERE state IN ('pending','sending') AND notice IN (${notices})`
        )
        .run(id ?? null, id ?? null);
      this.routing.forget(id);
      this.hooks.forget(id);
      if (id === undefined) {
        this.db.exec(
          "DELETE FROM github_account; DELETE FROM github_repo; DELETE FROM github_item; DELETE FROM github_notice;"
        );
      } else {
        this.db.prepare("DELETE FROM github_repo WHERE id=?").run(id);
        this.db.prepare("DELETE FROM github_item WHERE repo=?").run(id);
        this.db.prepare("DELETE FROM github_notice WHERE repo=?").run(id);
      }
    });
  }

  scanned(repo: Subscription, newest: number, etag: string | null) {
    this.db
      .prepare("UPDATE github_repo SET watermark=?,etag=?,full_name=? WHERE id=? AND since=?")
      .run(Math.max(newest, repo.watermark), etag, repo.full_name, repo.id, repo.since);
  }

  change(repo: Subscription, item: GitHubItem) {
    const updated = Date.parse(item.updated_at);
    if (updated <= repo.since) return;
    const head = item.head?.sha ?? "";
    const before = this.db
      .prepare("SELECT * FROM github_item WHERE repo=? AND number=?")
      .get(repo.id, item.number);
    if (before && Number(before.updated) > updated) return;
    const state = item.merged ? "merged" : item.state;
    const created = Date.parse(item.created_at) > repo.since;
    const changedState = before
      ? before.state !== state
      : created || Date.parse(item.merged_at ?? item.closed_at ?? "") > repo.since;
    const change =
      changedState && state === "merged"
        ? "已合并"
        : changedState && state === "closed"
          ? "已关闭"
          : before && changedState && state === "open"
            ? "重新打开"
            : before && head && before.head !== head
              ? "有新提交"
              : before && item.comments > Number(before.comments)
                ? "有新评论"
                : !before && created
                  ? "新建"
                  : undefined;
    return { change, updated, state, head };
  }

  /** Queue this version for the GitHub conversation and every private binding present at receipt time. */
  receive(repo: Subscription, item: GitHubItem, now: number, plan?: Plan) {
    const version = this.change(repo, item);
    if (!version) return;
    const { change, updated, state, head } = version;
    const update = () =>
      this.db
        .prepare(
          `INSERT OR REPLACE INTO github_item(repo,number,updated,head,state,comments)
         VALUES(?,?,?,?,?,?)`
        )
        .run(repo.id, item.number, updated, head, state, item.comments);
    if (!change) {
      update();
      return;
    }
    const kind = item.head ? "PR" : "Issue";
    const source = githubSource(repo, item);
    const title = Array.from(visible(item.title).replace(/\s+/gu, " ")).slice(0, 300).join("");
    const headline = `GitHub · ${repo.full_name}#${item.number} · ${kind}${change}\n${title}\n作者 ${source.author}\n${source.location}`;
    const text = (provider?: string) =>
      plan?.note ? headline + "\n" + renderNotice(plan.note, provider) : headline;
    let job: Reservation | undefined;
    const notice: ExternalNotice = {
      type: "external-notice",
      id: randomUUID(),
      at: new Date(now).toISOString(),
      source,
      text: text()
    };
    this.transaction(() => {
      const { changes } = this.db
        .prepare(
          `INSERT INTO github_notice(id,repo,number,updated,head,state,comments,pending)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`
        )
        .run(notice.id, repo.id, item.number, updated, head, state, item.comments, JSON.stringify(notice));
      if (!changes) return;
      update();
      if (change !== "有新评论") this.routing.cancelChecks(repo.id, item.number);
      if (plan) job = this.routing.save(notice.id, repo.id, item.number, plan, now);
      for (const binding of this.channels.bindings())
        this.channels.enqueue(binding.conversation, notice.id, text(binding.provider));
    });
    return job;
  }

  /** The outcome has its own platform message id, but quotes refer to the original reviewed version. */
  checkOutcome(repo: Subscription, wait: AwaitingChecks, now: number, report: NoticeText, day?: string) {
    const text = (provider?: string) =>
      `GitHub · ${repo.full_name}#${wait.number} · PR 检查\n${renderNotice(report, provider)}\n${wait.decision.source.location}`;
    const notice: ExternalNotice = {
      type: "external-notice",
      id: randomUUID(),
      at: new Date(now).toISOString(),
      source: wait.decision.source,
      text: text()
    };
    let job: Reservation | undefined;
    this.transaction(() => {
      const { changes } = this.db
        .prepare("UPDATE github_check SET followup=? WHERE notice=? AND followup IS NULL")
        .run(notice.id, wait.notice);
      if (!changes) return;
      this.routing.saveDecision(wait.notice, wait.decision);
      this.db
        .prepare("UPDATE github_notice SET pending=? WHERE id=?")
        .run(JSON.stringify(notice), wait.notice);
      if (day) {
        this.db.prepare("INSERT INTO channel_hold VALUES(?)").run(notice.id);
        job = this.routing.reserve(wait.notice, repo.id, wait.number, day);
      }
      for (const binding of this.channels.bindings())
        this.channels.enqueue(binding.conversation, notice.id, text(binding.provider));
    });
    return job;
  }

  approve(notice: string, repo: number, number: number, value: Decision, approval: string) {
    return this.transaction(() => {
      this.routing.saveDecision(notice, value);
      this.routing.cancelChecks(repo, number);
      // Preserve the first receipt and daily accounting if the owner starts new work after a finished job.
      const previous = this.db.prepare("SELECT 1 FROM github_job WHERE notice=?").get(notice);
      return this.routing.reserve(previous ? approval : notice, repo, number, null);
    });
  }

  finishJob(job: Reservation, sent: boolean, report: NoticeText) {
    this.transaction(() => {
      this.routing.finish(job, sent);
      if (!job.day) return;
      const row = this.db.prepare("SELECT pending FROM github_notice WHERE id=?").get(job.notice);
      if (!row?.pending) return;
      const notice = pending.parse(JSON.parse(String(row.pending)));
      notice.text += "\n" + renderNotice(report);
      this.db
        .prepare("UPDATE github_notice SET pending=? WHERE id=?")
        .run(JSON.stringify(notice), job.notice);
      const append = this.db.prepare(
        "UPDATE channel_delivery SET body=body||? WHERE notice=? AND conversation=? AND state='pending'"
      );
      for (const binding of this.channels.bindings())
        append.run("\n" + renderNotice(report, binding.provider), notice.id, binding.conversation);
    });
  }

  next() {
    const row = this.db
      .prepare("SELECT pending FROM github_notice WHERE pending IS NOT NULL ORDER BY rowid LIMIT 1")
      .get();
    return row && pending.parse(JSON.parse(String(row.pending)));
  }

  delivered(id: string) {
    this.db
      .prepare(
        `UPDATE github_notice SET pending=NULL WHERE
      id=COALESCE((SELECT notice FROM github_check WHERE followup=?),?)`
      )
      .run(id, id);
  }
}
