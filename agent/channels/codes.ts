import { createHash, randomInt } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const lifetime = 10 * 60_000;
export const maxWrongCodes = 5;
const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export function channelCode() {
  return Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("");
}

const proof = (conversation: string, code: string) =>
  createHash("sha256")
    .update(JSON.stringify([conversation, code.toUpperCase()]))
    .digest("hex");

/** A single challenge per private binding. The outbox stores no plaintext code. */
export class GroupCodes {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS channel_group_code (
      conversation TEXT PRIMARY KEY, notice TEXT NOT NULL UNIQUE, proof TEXT, expires INTEGER, wrong INTEGER NOT NULL DEFAULT 0
    ) STRICT;`);
  }

  clear(conversation: string) {
    const prior = this.db
      .prepare("DELETE FROM channel_group_code WHERE conversation=? RETURNING notice")
      .get(conversation);
    if (!prior) return;
    this.db
      .prepare(
        "DELETE FROM channel_retry WHERE sequence IN (SELECT sequence FROM channel_delivery WHERE notice=?)"
      )
      .run(prior.notice);
    this.db
      .prepare(
        "UPDATE channel_delivery SET state='revoked' WHERE notice=? AND state IN ('pending','sending')"
      )
      .run(prior.notice);
  }

  request(conversation: string, notice: string) {
    this.clear(conversation);
    this.db
      .prepare("INSERT INTO channel_group_code(conversation,notice) VALUES(?,?)")
      .run(conversation, notice);
  }

  issue(conversation: string, notice: string) {
    const code = channelCode();
    const { changes } = this.db
      .prepare("UPDATE channel_group_code SET proof=?,expires=? WHERE conversation=? AND notice=?")
      .run(proof(conversation, code), Date.now() + lifetime, conversation, notice);
    if (!changes) throw new Error("群启用口令已失效");
    return `请在目标群 @ 我，发送「启用 ${code}」。口令仅限一次，10 分钟内有效，输错 5 次作废。请勿转发。`;
  }

  /** Called inside the incoming receipt transaction, including unsuccessful guesses. */
  consume(conversation: string, code: string) {
    const row = this.db
      .prepare("SELECT proof,expires,wrong FROM channel_group_code WHERE conversation=?")
      .get(conversation);
    if (!row?.proof) return false;
    const valid = Number(row.expires) > Date.now();
    const ok = valid && /^[a-z0-9]{8}$/i.test(code) && row.proof === proof(conversation, code);
    if (ok || !valid || Number(row.wrong) + 1 >= maxWrongCodes) this.clear(conversation);
    else
      this.db.prepare("UPDATE channel_group_code SET wrong=wrong+1 WHERE conversation=?").run(conversation);
    return ok;
  }
}
