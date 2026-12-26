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
import { BRAIN_TASK } from "./computer.js";
import { conversationHome, MAIN_CONVERSATION } from "./conversation.js";
import type { Devices } from "./devices.js";
import { JOB_CHECK_MS, NodeJobs } from "./node-jobs.js";
import type { Nodes } from "./nodes.js";
import { Outputs } from "./outputs.js";
import type { Proposals } from "./proposals.js";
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
export class Conversations extends EventEmitter<{ change: [] }> {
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
    this.proposals.on("proposal", this.changed);
    this.proposals.on("closed", this.changed);
    return this.get(MAIN_CONVERSATION);
  }

  private readonly changed = () => this.emit("change");

  private make(id: string): Slot {
    const brain = new Brain(this.home, this.store, id, undefined, this.inbox, this.images);
    const outputs = new Outputs(this.home, id);
    const jobs = new NodeJobs(conversationHome(this.home, id), this.nodes, brain);
    const task = id === MAIN_CONVERSATION ? BRAIN_TASK : `${BRAIN_TASK}:${id}`;
    brain.on("event", (event) => {
      if (event.type === "settled" || (event.type === "state" && event.state !== "ready"))
        this.computer.finishTask(task);
      if (event.type === "message" || event.type === "retry") outputs.began(event.id, event.at);
      if (event.type === "settled")
        outputs
          .settled(brain.history(), event.id, event.at)
          .catch((error: unknown) => console.error("[outputs] 没能记下这一轮的产出：", error));
      if (event.type === "state") this.changed();
      if (event.type === "message" && event.source.from === "owner" && event.source.via !== "confirmation")
        this.suggestTitle(id, event.text || event.files?.[0]?.name);
    });
    jobs.on("job", this.changed);
    jobs.on("gone", this.changed);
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
        pending: (proposals.get(item.id) ?? 0) + slot.jobs.awaitingOwner()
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
    for (const slot of this.slots.values())
      if (slot === main || slot.brain.status().queued) void slot.brain.start();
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
    return true;
  }

  reload(change?: "model") {
    if (this.closing) return;
    for (const slot of this.slots.values()) if (slot.opened) slot.brain.reload(change);
  }

  async rethink(model: BrainModel) {
    if (this.closing) return;
    const active = [...this.slots.values()].filter((slot) => slot.opened !== undefined);
    await Promise.all(active.map((slot) => slot.brain.rethink(model)));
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
    this.proposals.off("proposal", this.changed);
    this.proposals.off("closed", this.changed);
    await this.writing;
    try {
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
