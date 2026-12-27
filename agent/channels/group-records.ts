import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { externalSource } from "../brain/incoming.js";
import { GroupCodes } from "./codes.js";
import { destination, projectMenu, selectedProject, type Destination } from "./group-projects.js";
import type { Binding, ChannelRecords, Outcome } from "./records.js";
import type { GroupDetails, GroupReply, Mention } from "./transport.js";

const details = z.object({
  author: z.string().optional(),
  title: z.string().optional(),
  quotation: z.object({ author: z.string(), text: z.string(), forwarded: z.boolean().optional() }).optional(),
  threadRoot: z.boolean().optional(),
  reference: z.string().optional(),
  replyUntil: z.number().optional(),
  workNotice: z.string().optional()
});

export const workTarget = z.object({
  target: z.enum(["queen", "project"]),
  project: z.string().max(256).optional(),
  computer: z.string().max(256).optional()
});
const order = workTarget.extend({
  destination: destination.optional(),
  selection: z.object({ notice: z.string(), items: z.array(destination) }).optional(),
  source: externalSource,
  brief: z.string()
});
export type GroupOrder = z.infer<typeof order>;
const turn = z.object({
  sequence: z.number(),
  id: z.uuid(),
  room: z.uuid(),
  conversation: z.uuid(),
  chat: z.string(),
  topic: z.string(),
  peer: z.string(),
  message: z.string(),
  text: z.string(),
  parent: z.string().nullable(),
  forwarded: z.number(),
  answer: z.string().nullable(),
  reply: z.string().nullable(),
  plan: z.string().nullable(),
  work: z.string().nullable()
});
export type GroupTurn = z.infer<typeof turn>;
const query =
  "SELECT t.*,g.conversation,g.chat FROM channel_group_turn t JOIN channel_group g ON g.id=t.room ";
const publicPrefix = "group-reply/";
const askPrefix = "group-ask/";
const selectionPrefix = "group-select/";

/** A new room id on every activation fences off unfinished turns from an earlier membership.
 * Neither this queue nor its transcript can ever be opened as a personal conversation. */
export class GroupRecords {
  readonly codes: GroupCodes;
  constructor(
    private readonly db: DatabaseSync,
    private readonly channels: ChannelRecords
  ) {
    this.codes = new GroupCodes(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS channel_group (
        id TEXT PRIMARY KEY, conversation TEXT NOT NULL, chat TEXT NOT NULL, UNIQUE(conversation,chat)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS channel_group_project (
        room TEXT PRIMARY KEY, computer TEXT NOT NULL, project TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS channel_group_member (
        room TEXT PRIMARY KEY, peer TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS channel_group_turn (
        sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, room TEXT NOT NULL, topic TEXT NOT NULL,
        peer TEXT NOT NULL, message TEXT NOT NULL, text TEXT NOT NULL, parent TEXT, forwarded INTEGER NOT NULL,
        phase TEXT NOT NULL CHECK(phase IN ('queued','asking','approved','working','done')),
        plan TEXT, work TEXT UNIQUE, answer TEXT, reply TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS group_queue ON channel_group_turn(room,phase,sequence);
      CREATE INDEX IF NOT EXISTS group_history ON channel_group_turn(room,topic,sequence);
      CREATE TABLE IF NOT EXISTS channel_group_context (
        conversation TEXT NOT NULL, chat TEXT NOT NULL, message TEXT NOT NULL,
        details TEXT NOT NULL, reference TEXT, reply TEXT, PRIMARY KEY(conversation,chat,message)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS channel_group_passive (
        notice TEXT PRIMARY KEY, conversation TEXT NOT NULL, chat TEXT NOT NULL,
        parent TEXT NOT NULL, slot INTEGER NOT NULL, UNIQUE(conversation,chat,parent,slot)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS channel_group_out (
        notice TEXT PRIMARY KEY, conversation TEXT NOT NULL, chat TEXT NOT NULL,
        topic TEXT NOT NULL, parent TEXT NOT NULL, turn TEXT
      ) STRICT;
      UPDATE channel_group_turn SET phase='done',plan=NULL WHERE phase='asking'
        AND id IN (SELECT o.turn FROM channel_group_out o JOIN channel_delivery d USING(notice)
        WHERE d.state='unknown' AND o.notice LIKE 'group-ask/%');
    `);
  }

  private write(fn: () => void) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  room(conversation: string, chat: string) {
    const row = this.db
      .prepare("SELECT id FROM channel_group WHERE conversation=? AND chat=?")
      .get(conversation, chat);
    return row && String(row.id);
  }

  rooms(conversation: string) {
    return this.db
      .prepare("SELECT id FROM channel_group WHERE conversation=?")
      .all(conversation)
      .map((r) => String(r.id));
  }

  chats(conversation: string) {
    return this.db
      .prepare("SELECT chat FROM channel_group WHERE conversation=?")
      .all(conversation)
      .map((r) => String(r.chat));
  }

  previous(room: string) {
    const row = this.db.prepare("SELECT computer,project FROM channel_group_project WHERE room=?").get(room);
    return row && { computer: String(row.computer), project: String(row.project) };
  }

  private remember(room: string, item: Destination) {
    this.db
      .prepare("INSERT OR REPLACE INTO channel_group_project(room,computer,project) VALUES(?,?,?)")
      .run(room, item.computer, item.project);
  }

  rememberMessage(conversation: string, m: Mention) {
    if (!m.details) return;
    const data = details.parse(m.details);
    this.db
      .prepare(
        "INSERT INTO channel_group_context(conversation,chat,message,details,reference) VALUES(?,?,?,?,?)"
      )
      .run(conversation, m.chat, m.id, JSON.stringify(data), data.reference ?? null);
  }

  details(conversation: string, chat: string, message: string): GroupDetails {
    const row = this.db
      .prepare("SELECT details FROM channel_group_context WHERE conversation=? AND chat=? AND message=?")
      .get(conversation, chat, message);
    return row ? details.parse(JSON.parse(String(row.details))) : {};
  }

  /** Called in the same transaction as the platform receipt. */
  enable(binding: Binding, m: Mention) {
    const room = randomUUID();
    const { changes } = this.db
      .prepare("INSERT OR IGNORE INTO channel_group(id,conversation,chat) VALUES(?,?,?)")
      .run(room, binding.conversation, m.chat);
    if (changes && binding.peer !== m.peer)
      this.db.prepare("INSERT INTO channel_group_member(room,peer) VALUES(?,?)").run(room, m.peer);
    this.reply(binding.conversation, m, "已启用。需要我时请在群里 @ 我。");
  }

  owner(room: string | undefined, bound: string) {
    const row = room
      ? this.db.prepare("SELECT peer FROM channel_group_member WHERE room=?").get(room)
      : undefined;
    return row ? String(row.peer) : bound;
  }

  private revokeReplies(where: string, args: (string | null)[]) {
    const outgoing = "SELECT notice FROM channel_group_out WHERE " + where;
    // Keep delivery sequence numbers and sent private receipt ids. A late callback must
    // never settle a new delivery or approve a new turn after a stop / rebind.
    this.db
      .prepare(
        `DELETE FROM channel_retry WHERE sequence IN
      (SELECT sequence FROM channel_delivery WHERE notice IN (${outgoing}))`
      )
      .run(...args);
    this.db
      .prepare(`UPDATE channel_delivery SET state='revoked',body='' WHERE notice IN (${outgoing})`)
      .run(...args);
    this.db.prepare("DELETE FROM channel_group_out WHERE " + where).run(...args);
  }

  clearTopic(conversation: string, room: string, chat: string, topic: string) {
    const where = "conversation=? AND chat=? AND topic=?";
    const messages =
      "SELECT message FROM channel_group_turn WHERE room=? AND topic=? UNION SELECT parent FROM channel_group_out WHERE " +
      where;
    const args = [conversation, chat, room, topic, conversation, chat, topic];
    this.db
      .prepare(
        `DELETE FROM channel_group_context WHERE conversation=? AND chat=? AND message IN (${messages})`
      )
      .run(...args);
    this.db
      .prepare(
        `DELETE FROM channel_group_passive WHERE conversation=? AND chat=? AND parent IN (${messages})`
      )
      .run(...args);
    this.revokeReplies(where, [conversation, chat, topic]);
    this.db.prepare("DELETE FROM channel_group_turn WHERE room=? AND topic=?").run(room, topic);
  }

  clear(conversation: string, chat?: string) {
    if (chat === undefined) this.codes.clear(conversation);
    const args = [conversation, chat ?? null, chat ?? null];
    const where = "conversation=? AND (? IS NULL OR chat=?)";
    this.revokeReplies(where, args);
    this.db.prepare("DELETE FROM channel_group_context WHERE " + where).run(...args);
    this.db.prepare("DELETE FROM channel_group_passive WHERE " + where).run(...args);
    this.db
      .prepare(`DELETE FROM channel_group_turn WHERE room IN (SELECT id FROM channel_group WHERE ${where})`)
      .run(...args);
    this.db
      .prepare(
        `DELETE FROM channel_group_project WHERE room IN (SELECT id FROM channel_group WHERE ${where})`
      )
      .run(...args);
    this.db
      .prepare(`DELETE FROM channel_group_member WHERE room IN (SELECT id FROM channel_group WHERE ${where})`)
      .run(...args);
    this.db.prepare("DELETE FROM channel_group WHERE " + where).run(...args);
  }

  /** Keep the activation and its pending approvals. Message ids are local to the old
   * chat, so a reused number in the new chat must never resolve to an old quote. */
  migrate(conversation: string, room: string, from: string, to: string) {
    if (from === to) return;
    if (this.room(conversation, to)) {
      // Never combine two separately enabled rooms.
      this.clear(conversation, from);
      return;
    }
    const prefix = from + "/";
    this.db
      .prepare(
        `UPDATE channel_group_turn SET message=?||message,parent=?||parent,reply=?||reply WHERE room=?`
      )
      .run(prefix, prefix, prefix, room);
    this.db
      .prepare(
        "UPDATE channel_group_context SET chat=?,message=?||message,reference=NULL,reply=NULL WHERE conversation=? AND chat=?"
      )
      .run(to, prefix, conversation, from);
    this.db
      .prepare("UPDATE channel_group_out SET chat=?,parent=?||parent WHERE conversation=? AND chat=?")
      .run(to, prefix, conversation, from);
    this.db
      .prepare("UPDATE channel_group_passive SET chat=?,parent=?||parent WHERE conversation=? AND chat=?")
      .run(to, prefix, conversation, from);
    this.db.prepare("UPDATE channel_group SET chat=? WHERE id=?").run(to, room);
  }

  enqueue(binding: Binding, room: string, id: string, m: Mention) {
    const pending = this.db
      .prepare("SELECT COUNT(*) AS n FROM channel_group_turn WHERE room=? AND phase IN ('queued','approved')")
      .get(room);
    if (Number(pending?.n) >= 6) {
      this.reply(binding.conversation, m, "现在问题有点多，请稍后再问。");
      return;
    }
    this.db
      .prepare(
        `INSERT INTO channel_group_turn(id,room,topic,peer,message,text,parent,forwarded,phase)
      VALUES(?,?,?,?,?,?,?,?,'queued')`
      )
      .run(id, room, m.topic, m.peer, m.id, m.text, m.reply ?? null, Number(Boolean(m.forwarded)));
  }

  next(room: string) {
    const row = this.db
      .prepare(query + "WHERE t.room=? AND phase IN ('queued','approved') ORDER BY sequence LIMIT 1")
      .get(room);
    return row && turn.parse(row);
  }

  planned(t: GroupTurn) {
    return t.plan ? order.parse(JSON.parse(t.plan)) : undefined;
  }

  history(t: GroupTurn) {
    return this.db
      .prepare(query + `WHERE t.room=? AND t.topic=? AND sequence<? ORDER BY sequence DESC LIMIT 12`)
      .all(t.room, t.topic, t.sequence)
      .map((r) => turn.parse(r))
      .reverse();
  }

  quoted(t: GroupTurn, threadRoot = false) {
    // An adapter can explicitly identify the one parent message of a thread.
    // Its content is a quotation, never the surrounding channel history.
    if (threadRoot && (!t.topic || t.topic !== t.parent)) return;
    const rows = this.db
      .prepare(
        query +
          `LEFT JOIN channel_group_context c ON c.conversation=g.conversation AND c.chat=g.chat AND c.message=t.message
        WHERE t.room=? AND t.topic=? AND t.sequence<? AND (t.message=? OR t.reply=? OR c.reference=? OR c.reply=?) LIMIT 2`
      )
      .all(t.room, threadRoot ? "" : t.topic, t.sequence, t.parent, t.parent, t.parent, t.parent);
    if (rows.length !== 1) return;
    const item = turn.parse(rows[0]);
    return {
      ...item,
      original:
        item.message === t.parent || this.details(t.conversation, t.chat, item.message).reference === t.parent
    };
  }

  private route(
    conversation: string,
    notice: string,
    chat: string,
    topic: string,
    parent: string,
    turn?: string
  ) {
    this.db
      .prepare(
        "INSERT INTO channel_group_out(notice,conversation,chat,topic,parent,turn) VALUES(?,?,?,?,?,?)"
      )
      .run(notice, conversation, chat, topic, parent, turn ?? null);
  }

  reply(
    conversation: string,
    m: Pick<Mention, "chat" | "id" | "topic">,
    body: string,
    turn?: string,
    work?: string
  ) {
    const notice = publicPrefix + randomUUID();
    this.route(conversation, notice, m.chat, m.topic, m.id, turn);
    // Allocate the sequence in the same transaction as the reply, once even on retries.
    if (this.details(conversation, m.chat, m.id).replyUntil !== undefined) {
      this.db
        .prepare(
          `INSERT INTO channel_group_passive(notice,conversation,chat,parent,slot)
        SELECT ?,?,?,?,COALESCE(MAX(slot),0)+1 FROM channel_group_passive
        WHERE conversation=? AND chat=? AND parent=?`
        )
        .run(notice, conversation, m.chat, m.id, conversation, m.chat, m.id);
    }
    this.channels.enqueue(conversation, notice, body, work);
  }

  address(notice: string): GroupReply | undefined {
    if (!notice.startsWith(publicPrefix)) return;
    const row = this.db
      .prepare(
        "SELECT o.*,p.slot FROM channel_group_out o LEFT JOIN channel_group_passive p USING(notice) WHERE o.notice=?"
      )
      .get(notice);
    if (!row) throw new Error("群回复缺少原消息");
    const { reference, replyUntil } = this.details(
      String(row.conversation),
      String(row.chat),
      String(row.parent)
    );
    return {
      chat: String(row.chat),
      topic: String(row.topic),
      parent: String(row.parent),
      uuid: notice.slice(publicPrefix.length),
      reference,
      replyUntil,
      index: row.slot ? Number(row.slot) : undefined
    };
  }

  /** Runs inside ChannelRecords.finish, after a definitive send result. */
  delivered(notice: string, body: string, result: Outcome, work?: string) {
    if (notice.startsWith("group-code/") && result.state !== "sent" && result.state !== "unknown") {
      this.db.prepare("DELETE FROM channel_group_code WHERE notice=?").run(notice);
      return;
    }
    if (
      !notice.startsWith(publicPrefix) &&
      !notice.startsWith(askPrefix) &&
      !notice.startsWith(selectionPrefix)
    )
      return;
    const row = this.db.prepare("SELECT * FROM channel_group_out WHERE notice=?").get(notice);
    if (!row) return;
    const conversation = String(row.conversation),
      chat = String(row.chat),
      parent = String(row.parent);
    if (notice.startsWith(askPrefix)) {
      const ok = result.state === "sent" && Boolean(result.message);
      if (!ok)
        this.db.prepare("UPDATE channel_group_turn SET phase='done',plan=NULL WHERE id=?").run(row.turn);
      this.reply(
        String(row.conversation),
        { id: String(row.parent), topic: String(row.topic), chat: String(row.chat) },
        ok
          ? "已转告本人。" + (this.details(conversation, chat, parent).workNotice ?? "")
          : "暂时无法联系本人，请稍后再问。",
        String(row.turn)
      );
    } else if (notice.startsWith(publicPrefix) && row.turn && result.state === "sent") {
      this.db
        .prepare("UPDATE channel_group_turn SET answer=?,reply=? WHERE id=?")
        .run(body, result.message ?? null, row.turn);
      this.db
        .prepare("UPDATE channel_group_context SET reply=? WHERE conversation=? AND chat=? AND message=?")
        .run(result.reference ?? null, conversation, chat, parent);
    } else if (result.state === "expired" && work) {
      this.channels.enqueue(
        conversation,
        "group-fallback/" + work,
        "群回复已过期或达到次数上限，结论仅发给本人。\n" + body,
        work
      );
    }
    if (result.state === "sent" || result.state === "expired")
      this.db.prepare("DELETE FROM channel_group_out WHERE notice=?").run(notice);
    if (!row.turn) {
      this.db
        .prepare("DELETE FROM channel_group_context WHERE conversation=? AND chat=? AND message=?")
        .run(conversation, chat, parent);
      this.db
        .prepare("DELETE FROM channel_group_passive WHERE conversation=? AND chat=? AND parent=?")
        .run(conversation, chat, parent);
    }
  }

  answer(t: GroupTurn, text: string) {
    this.write(() => {
      const result = this.db
        .prepare("UPDATE channel_group_turn SET phase='done' WHERE id=? AND phase='queued'")
        .run(t.id);
      if (result.changes)
        this.reply(t.conversation, { chat: t.chat, topic: t.topic, id: t.message }, text, t.id);
    });
  }

  prepare(t: GroupTurn, work: GroupOrder, ask?: string) {
    this.write(() => {
      const { changes } = this.db
        .prepare("UPDATE channel_group_turn SET phase=?,plan=? WHERE id=? AND phase='queued'")
        .run(ask ? "asking" : "approved", JSON.stringify(work), t.id);
      if (!changes) return;
      if (!ask) {
        const notice = this.details(t.conversation, t.chat, t.message).workNotice;
        if (notice) this.reply(t.conversation, { chat: t.chat, topic: t.topic, id: t.message }, notice, t.id);
        return;
      }
      const notice = askPrefix + t.id;
      this.route(t.conversation, notice, t.chat, t.topic, t.message, t.id);
      this.channels.enqueue(t.conversation, notice, ask);
    });
  }

  choose(t: GroupTurn, work: GroupOrder, items: Destination[]) {
    this.write(() => {
      const notice = selectionPrefix + t.id + "/" + randomUUID();
      const plan = { ...work, selection: { notice, items } };
      const { changes } = this.db
        .prepare("UPDATE channel_group_turn SET phase='asking',plan=? WHERE id=? AND phase='approved'")
        .run(JSON.stringify(plan), t.id);
      if (!changes) return;
      this.route(t.conversation, notice, t.chat, t.topic, t.message, t.id);
      this.channels.enqueue(
        t.conversation,
        notice,
        projectMenu(items, work.source.location + " · " + work.source.author + "\n" + t.text.slice(0, 120))
      );
    });
  }

  private latestRequest(conversation: string) {
    const row = this.db
      .prepare(
        `SELECT notice FROM channel_delivery WHERE conversation=? AND state='sent'
      AND notice NOT LIKE 'group-reply/%' ORDER BY sequence DESC LIMIT 1`
      )
      .get(conversation);
    if (!row || !String(row.notice).startsWith(askPrefix)) return false;
    const target = this.db
      .prepare(query + "WHERE g.conversation=? AND t.id=? AND phase='asking'")
      .get(conversation, String(row.notice).slice(askPrefix.length));
    return Boolean(target && !this.planned(turn.parse(target))?.selection);
  }

  /** The hub already authenticated both peer and private chat. No text or model-supplied id
   * is used to find a request. The only lookup key is the private send receipt. */
  approval(conversation: string, receipt: string, text: string, notice?: string, hasQuote = false) {
    const choice = notice?.startsWith(selectionPrefix);
    const quoted = notice?.startsWith(askPrefix)
      ? notice.slice(askPrefix.length)
      : choice
        ? notice?.split("/")[1]
        : undefined;
    const agree = text === "同意";
    if (
      !quoted &&
      (!agree ||
        notice ||
        (!hasQuote && !this.latestRequest(conversation)) ||
        !this.db.prepare(query + "WHERE g.conversation=? AND phase='asking' LIMIT 1").get(conversation))
    )
      return false;
    this.channels.receive(receipt, randomUUID(), () => {
      const target =
        quoted &&
        this.db
          .prepare(query + "WHERE g.conversation=? AND t.id=? AND phase='asking'")
          .get(conversation, quoted);
      const plan = target ? this.planned(turn.parse(target)) : undefined;
      if (target && plan?.selection && plan.selection.notice === notice && text !== "不同意") {
        const selected = selectedProject(plan.selection.items, text);
        if (!selected && text !== "刷新") {
          this.channels.enqueue(
            conversation,
            "group-check/" + receipt,
            "项目名未匹配或同名。请引用原列表回复「电脑名 / 项目名」，或回复「刷新」。"
          );
          return;
        }
        if (selected) this.remember(String(target.room), selected);
        this.db
          .prepare("UPDATE channel_group_turn SET phase='approved',plan=? WHERE id=?")
          .run(JSON.stringify({ ...plan, selection: undefined, destination: selected }), target.id);
        return;
      }
      const stale = plan?.selection ? plan.selection.notice !== notice : choice;
      if (!target || stale || (!agree && text !== "不同意")) {
        this.channels.enqueue(
          conversation,
          "group-check/" + receipt,
          !quoted
            ? "请引用对应的群请求通知，单独回复「同意」。"
            : target && !stale
              ? "请单独回复「同意」或「不同意」。"
              : "该请求已处理或已失效。"
        );
        return;
      }
      this.db
        .prepare("UPDATE channel_group_turn SET phase=?,plan=CASE WHEN ? THEN plan END WHERE id=?")
        .run(agree ? "approved" : "done", Number(agree), target.id);
      if (!agree) this.channels.enqueue(conversation, "group-check/" + receipt, "未派活。");
    });
    return true;
  }

  started(t: GroupTurn, work: string | undefined, privateText: string, chosen?: Destination) {
    this.write(() => {
      const { changes } = this.db
        .prepare("UPDATE channel_group_turn SET phase=?,work=?,plan=NULL WHERE id=? AND phase='approved'")
        .run(work ? "working" : "done", work ?? null, t.id);
      if (!changes) return;
      if (work && chosen) this.remember(t.room, chosen);
      this.channels.enqueue(t.conversation, "group-start/" + t.id, privateText, work);
      if (!work)
        this.reply(
          t.conversation,
          { chat: t.chat, topic: t.topic, id: t.message },
          "这件事未能开始，已私聊本人。",
          t.id
        );
    });
  }

  active(conversation: string, id?: string) {
    return this.db
      .prepare(query + "WHERE g.conversation=? AND phase='working' AND (? IS NULL OR work=?)")
      .all(conversation, id ?? null, id ?? null)
      .map((r) => turn.parse(r));
  }

  conclude(t: GroupTurn, body: string) {
    this.write(() => {
      const { changes } = this.db
        .prepare("UPDATE channel_group_turn SET phase='done' WHERE id=? AND phase='working'")
        .run(t.id);
      if (changes)
        this.reply(
          t.conversation,
          { chat: t.chat, topic: t.topic, id: t.message },
          body,
          t.id,
          t.work ?? undefined
        );
    });
  }
}
