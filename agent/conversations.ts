import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { ComputerUse } from "../src/kit/computer/computer-use.js";
import { AgentTransitionError } from "../src/kit/link/local.js";
import { replaceFile } from "../src/kit/replace-file.js";
import { RequestInputError } from "../src/kit/request-input-error.js";
import { Brain } from "./brain/brain.js";
import type { Inbox } from "./brain/inbox.js";
import type { BrainModel } from "./brain/launch.js";
import { TurnImages } from "./brain/tool-images.js";
import type { KeptEvent } from "./brain/transcript.js";
import { BRAIN_TASK } from "./computer.js";
import { conversationHome, MAIN_CONVERSATION } from "./conversation.js";
import type { Devices } from "./devices.js";
import { JOB_CHECK_MS, NodeJobs } from "./node-jobs.js";
import type { Nodes } from "./nodes.js";
import { Outputs } from "./outputs.js";
import type { Proposal, Proposals } from "./proposals.js";
import { WorkSessions } from "./work-sessions.js";
import type { SecretStore } from "./secrets.js";

const TITLE_LENGTH = 80;
const entry = z.object({
  id: z.union([z.literal(MAIN_CONVERSATION), z.uuid()]),
  title: z.string().max(TITLE_LENGTH),
  archived: z.boolean()
});
const catalog = z.object({ version: z.literal(1), conversations: z.array(entry) });
type Entry = z.infer<typeof entry>;
export type ConversationView = Entry & { busy: boolean; pending: number };
/** Live attention only. A different topic's transcript and proposal stay on its own stream. */
export type TopicNotice = {
  conversationId: string;
  reason: "reply" | "failed" | "approval" | "external";
};

/** Only an owner's final reply matters. Tool commentary, node reports and
 * earlier failed attempts must not announce a result on another topic. */
export function settledNotice(history: KeptEvent[], settled: Extract<KeptEvent, { type: "settled" }>) {
  if (settled.stopped) return;
  let owner = false;
  let failed = false;
  let answered = false;
  for (const item of history) {
    if (item.id !== settled.id || item.seq >= settled.seq) continue;
    if (item.type === "message") owner = item.source.from === "owner";
    if (item.type === "retry") failed = answered = false;
    if (item.type === "error") failed = true;
    if (item.type !== "activity") continue;
    const record = item.record;
    if (record.type === "auto_retry_end" && record.success === true) failed = false;
    if (record.type === "message_end") {
      const message = record.message as { content?: unknown } | undefined;
      answered =
        Array.isArray(message?.content) &&
        message.content.some(
          (part) => part?.type === "text" && typeof part.text === "string" && part.text.trim()
        );
    }
  }
  if (owner) return failed ? "failed" : answered ? "reply" : undefined;
}

export interface Conversation {
  conversationId: string;
  task: string;
  brain: Brain;
  jobs: NodeJobs;
  outputs: Outputs;
}

interface Slot extends Conversation {
  opened?: Promise<void>;
}

function title(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > TITLE_LENGTH)
    throw new RequestInputError(`对话名称须为 1 到 ${String(TITLE_LENGTH)} 个字符`);
  return value.trim();
}

/**
 * Routes by a durable id. Selection belongs to each client. The service shares owner
 * settings and devices, but each conversation owns its queue, work and callbacks.
 */
export class Conversations extends EventEmitter<{ change: []; work: [id: string]; notice: [TopicNotice] }> {
  readonly work: WorkSessions;
  private readonly file: string;
  private entries: Entry[] = [{ id: MAIN_CONVERSATION, title: "", archived: false }];
  private readonly slots = new Map<string, Slot>();
  // One memory budget per Queen. Each brain looks up images through its own transcript.
  private readonly images = new TurnImages();
  private writing = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private closing = false;

  constructor(
    private readonly home: string,
    private readonly store: SecretStore,
    private readonly nodes: Nodes,
    private readonly computer: ComputerUse,
    private readonly proposals: Proposals,
    private readonly inbox: Inbox
  ) {
    super();
    this.setMaxListeners(0);
    this.file = join(home, "conversations.json");
    this.work = new WorkSessions({
      home,
      store,
      records: inbox.work,
      images: this.images,
      changed: this.workChanged,
      release: (id) => this.computer.finishTask(this.workerTask(id)),
      deliver: async (origin, notice, valid) => (await this.get(origin)).brain.deliver(notice, valid)
    });
  }

  async open() {
    let saved: string | undefined;
    try {
      saved = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (saved !== undefined) {
      const { conversations } = catalog.parse(JSON.parse(saved));
      if (
        conversations[0]?.id !== MAIN_CONVERSATION ||
        conversations[0].archived ||
        new Set(conversations.map(({ id }) => id)).size !== conversations.length
      )
        throw new Error("Queen 对话目录损坏");
      this.entries = conversations;
    }
    // Work may return while no window is open. Only read other histories on first access.
    const queued = this.inbox.conversations();
    for (const { id } of this.entries) {
      const slot = this.make(id);
      this.slots.set(id, slot);
      await slot.jobs.open();
      if (id === MAIN_CONVERSATION || slot.jobs.cards().length || queued.has(id)) await this.get(id);
    }
    await this.work.recover();
    this.proposals.on("proposal", this.proposed);
    this.proposals.on("closed", this.changed);
    return this.get(MAIN_CONVERSATION);
  }

  private readonly changed = () => this.emit("change");

  private readonly proposed = ({ conversationId }: Proposal) => {
    this.changed();
    this.notice(conversationId, "approval");
  };

  private notice(conversationId: string, reason: TopicNotice["reason"]) {
    if (this.entries.some((entry) => entry.id === conversationId && !entry.archived))
      this.emit("notice", { conversationId, reason });
  }

  private readonly workChanged = (id: string, pendingChanged = true) => {
    this.emit("work", id);
    if (pendingChanged) this.changed();
  };

  workerTask(id: string) {
    return BRAIN_TASK + ":work:" + id;
  }

  workCard(id: string) {
    const local = this.work.card(id);
    if (local) return local;
    for (const { jobs, conversationId } of this.slots.values()) {
      const job = jobs.workCards(conversationId, id).at(0);
      if (job) return job;
    }
    return undefined;
  }

  workList() {
    return this.workCards().map(workSummary);
  }

  workCards() {
    return [
      ...this.work.cards(),
      ...Array.from(this.slots.values()).flatMap(({ jobs, conversationId }) => jobs.workCards(conversationId))
    ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  workJob(id: string) {
    for (const { jobs } of this.slots.values()) if (jobs.cards().some((job) => job.id === id)) return jobs;
    throw new RequestInputError("找不到这件工作");
  }

  private make(id: string): Slot {
    const brain = new Brain(this.home, this.store, id, undefined, this.inbox, this.images);
    const outputs = new Outputs(this.home, id);
    const jobs = new NodeJobs(conversationHome(this.home, id), this.nodes, brain, Date.now, this.home);
    const task = id === MAIN_CONVERSATION ? BRAIN_TASK : `${BRAIN_TASK}:${id}`;
    brain.on("event", (event) => {
      if (event.type === "settled" || (event.type === "state" && event.state !== "ready"))
        this.computer.finishTask(task);
      if (event.type === "message" || event.type === "retry") outputs.began(event.id, event.at);
      if (event.type === "external-notice") this.notice(id, "external");
      if (event.type === "settled") {
        const history = brain.history();
        outputs
          .settled(history, event.id, event.at)
          .catch((error: unknown) => console.error("[outputs] 没能记下这一轮的产出：", error));
        const reason = settledNotice(history, event);
        if (reason) this.notice(id, reason);
      }
      if (event.type === "state") this.changed();
      if (event.type === "message" && event.source.from === "owner" && event.source.via !== "confirmation")
        this.suggestTitle(id, event.text || event.files?.[0]?.name);
    });
    jobs.on("job", (job) => this.workChanged(job.id));
    jobs.on("gone", this.workChanged);
    return { conversationId: id, task, brain, jobs, outputs };
  }

  private ensureOpen() {
    if (this.closing) throw new AgentTransitionError();
  }

  async get(id: string): Promise<Conversation> {
    this.ensureOpen();
    const slot = this.slots.get(id);
    if (!slot) throw new RequestInputError("找不到这段对话");
    // Recovery can publish a settled turn. Restore its output list first, and
    // never leave either load running when this promise settles.
    slot.opened ??= slot.outputs
      .open()
      .then(() => slot.brain.open())
      .catch((error: unknown) => {
        slot.opened = undefined;
        throw error;
      });
    await slot.opened;
    this.ensureOpen();
    return slot;
  }

  list(): ConversationView[] {
    const proposals = this.proposals.countsByConversation();
    return this.entries.map((item) => {
      const slot = this.slots.get(item.id);
      if (!slot) throw new Error("对话尚未加载");
      const status = slot.brain.status();
      return {
        ...item,
        busy: status.busy || status.queued > 0,
        pending: (proposals.get(item.id) ?? 0) + slot.jobs.awaitingOwner() + this.work.awaitingOwner(item.id)
      };
    });
  }

  /** Admit writes before they start so shutdown can drain them before releasing the data home. */
  private write<T>(run: () => Promise<T>): Promise<T> {
    this.ensureOpen();
    const result = this.writing.then(run);
    this.writing = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  /** Publish only durable metadata. Competing creates and edits build on the previous write. */
  private change(edit: () => Entry): Promise<Entry> {
    return this.write(async () => {
      const next = edit();
      const fresh = !this.slots.has(next.id);
      const entries = fresh
        ? [...this.entries, next]
        : this.entries.map((item) => (item.id === next.id ? next : item));
      await replaceFile(this.file, JSON.stringify({ version: 1, conversations: entries }, null, 2) + "\n", {
        mode: 0o600
      });
      if (fresh) this.slots.set(next.id, this.make(next.id));
      this.entries = entries;
      this.changed();
      return next;
    });
  }

  create(body: Record<string, unknown>) {
    const name = body.title === undefined ? "" : title(body.title);
    return this.change(() => ({ id: randomUUID(), title: name, archived: false }));
  }

  private find(id: string) {
    const item = this.entries.find((current) => current.id === id);
    if (!item) throw new RequestInputError("找不到这段对话");
    return item;
  }

  update(id: string, body: Record<string, unknown>) {
    if (id === MAIN_CONVERSATION) throw new RequestInputError("主对话固定保留");
    if (body.archived === undefined && body.title === undefined)
      throw new RequestInputError("请提供对话名称或归档状态");
    const archived = body.archived;
    if (archived !== undefined && typeof archived !== "boolean")
      throw new RequestInputError("归档状态须为 true 或 false");
    const name = body.title === undefined ? undefined : title(body.title);
    return this.change(() => {
      const item = this.find(id);
      return { ...item, title: name ?? item.title, archived: archived ?? item.archived };
    });
  }

  private suggestTitle(id: string, text: string | undefined) {
    if (this.closing || id === MAIN_CONVERSATION || !text?.trim() || this.find(id).title) return;
    const name = Array.from(text.trim().replace(/\s+/g, " ")).slice(0, 32).join("");
    this.change(() => {
      const item = this.find(id);
      return item.title ? item : { ...item, title: name };
    }).catch((error: unknown) => console.error("[conversations] 没能保存对话名称：", error));
  }

  start() {
    const main = this.slots.get(MAIN_CONVERSATION);
    if (!main) throw new Error("主对话尚未加载");
    for (const slot of this.slots.values()) {
      const status = slot.brain.status();
      // Private chat can queue before a model is configured. Wait for reload("model")
      // across a restart as well, instead of failing those already accepted turns.
      if (slot === main || (status.queued && status.state !== "unconfigured")) void slot.brain.start();
    }
    this.work.start();
    this.timer = setInterval(() => this.look(), JOB_CHECK_MS);
    this.timer.unref();
    this.look();
  }

  look() {
    if (this.closing) return;
    for (const slot of this.slots.values()) slot.jobs.look();
  }

  /** A delayed device save must not write old job lists over the next service's records. */
  renameDevice(devices: Devices, id: string, name: string | undefined) {
    return this.write(async () => {
      const device = await devices.rename(id, name);
      if (device)
        await Promise.all(Array.from(this.slots.values(), (slot) => slot.jobs.renamed(id, device.name)));
      return device;
    });
  }

  idle() {
    for (const { brain } of this.slots.values()) {
      const status = brain.status();
      if (status.busy || status.queued) return false;
    }
    return this.work.idle();
  }

  reload(change?: "model") {
    if (this.closing) return;
    for (const slot of this.slots.values()) if (slot.opened) slot.brain.reload(change);
  }

  async rethink(model: BrainModel) {
    if (this.closing) return;
    const active = [...this.slots.values()].filter((slot) => slot.opened !== undefined);
    await Promise.all([this.work.rethink(model), ...active.map((slot) => slot.brain.rethink(model))]);
  }

  private async closeBrain(slot: Slot) {
    // The requesting get() reports any load error. Even a failed load may
    // have queued transcript repairs and their inbox receipts.
    if (slot.opened) await Promise.allSettled([slot.opened]);
    try {
      await slot.brain.close();
    } finally {
      await slot.outputs.close();
    }
  }

  async close() {
    this.closing = true;
    clearInterval(this.timer);
    this.proposals.off("proposal", this.proposed);
    this.proposals.off("closed", this.changed);
    await this.writing;
    try {
      await this.work.close();
      // One failing close must not release the database under another topic.
      const work = [...this.slots.values()].flatMap((slot) => [slot.jobs.close(), this.closeBrain(slot)]);
      const results = await Promise.allSettled(work);
      const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason);
      if (errors.length) throw new AggregateError(errors, "关闭 Queen 对话失败");
    } finally {
      this.inbox.close();
    }
  }
}

/** Lists and changes carry one step and the most recent available files.
 * Resolve questions, full history and older versions only when opening the work. */
export function workSummary(w: ReturnType<Conversations["workCards"]>[number]) {
  const node = w.kind === "maestro" ? w : undefined;
  const step = w.steps.at(-1);
  let index = w.versions.length - 1;
  while (index >= 0 && !w.versions[index].files.length) index--;
  const output = index >= 0 ? w.versions[index] : undefined;
  return {
    compact: true,
    id: w.id,
    origin: w.origin,
    kind: w.kind,
    title: w.title,
    runId: w.runId,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
    state: w.state,
    delivery: w.delivery,
    online: node?.online,
    computer: node?.computer,
    computerName: node?.computerName,
    projectName: node?.projectName,
    taskId: node?.taskId,
    since: node?.since,
    position: node?.position,
    collection: node?.collection,
    uncertain: node?.uncertain,
    stopping: w.kind === "queen" ? w.stopping : undefined,
    stepCount: w.kind === "queen" ? w.stepCount : w.steps.length,
    steps: step ? [{ ...step, text: step.text?.slice(0, 512) }] : [],
    questions: w.questions.map((q, i) => ({
      id: q.id,
      ownerOnly: "ownerOnly" in q && q.ownerOnly,
      parts: i ? [] : [{ question: q.parts[0]?.question.slice(0, 240) }]
    })),
    versionCount: w.versions.length,
    versions: output
      ? [
          {
            number: index + 1,
            at: output.at,
            files: output.files.map(({ id, name, size }) => ({ id, name, size }))
          }
        ]
      : []
  };
}
