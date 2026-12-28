import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { AgentTransitionError } from "../src/kit/link/local.js";
import { RequestInputError } from "../src/kit/request-input-error.js";
import { Brain, type BrainEvent } from "./brain/brain.js";
import type { BrainModel } from "./brain/launch.js";
import { Transcript, type KeptEvent } from "./brain/transcript.js";
import type { TurnImages } from "./brain/tool-images.js";
import { conversationHome } from "./conversation.js";
import { replyOf } from "./outputs.js";
import type { SecretStore } from "./secrets.js";
import { collectFiles, copyInputs, discardDeliveries, filesInReply, fileList } from "./work-files.js";
import {
  outbox,
  requiredText,
  workCard,
  workStep,
  type Work,
  type WorkNotice,
  type WorkRecords
} from "./work-records.js";

const PARALLEL = 2;
const now = () => new Date().toISOString();
const done = (w: Work) => ["done", "failed", "stopped"].includes(w.state);
const stale = () => new RequestInputError("这次执行已经变化，请查看最新进度");
const answered = () => new RequestInputError("这个问题已经处理，请查看最新进度");
const problem = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface WorkHost {
  home: string;
  store: SecretStore;
  records: WorkRecords;
  images: TurnImages;
  changed(id: string, pendingChanged: boolean): void;
  release(id: string): void;
  deliver(origin: string, notice: WorkNotice, valid: () => boolean): Promise<void>;
}

interface Worker {
  brain: Brain;
  cancel(): void;
}

/**
 * A private Pi session per assignment. Only the durable command at the head of
 * a queue may launch. A waiting question holds no process or execution slot.
 */
export class WorkSessions {
  private readonly active = new Map<string, Worker>();
  private readonly running = new Set<Promise<void>>();
  private readonly sending = new Map<string, Promise<void>>();
  private readonly preparing = new Map<string, Promise<Work>>();
  private started = false;
  private closing = false;

  constructor(private readonly host: WorkHost) {}

  private get(id: string) {
    const work = this.host.records.get(id);
    if (!work) throw new RequestInputError("找不到这件工作");
    return structuredClone(work);
  }
  has(id: string) {
    return Boolean(this.host.records.get(id));
  }
  channelWork(origin: string, id: string) {
    const w = this.host.records.get(id);
    return w?.origin === origin && w.replyVia === "channel" ? workCard(w) : undefined;
  }
  resultSummary(id: string) {
    const work = this.host.records.get(id);
    return work?.versions.find((v) => v.runId === work.runId)?.summary;
  }
  card(id: string) {
    const work = this.host.records.get(id);
    return work && { ...workCard(work), steps: work.steps };
  }
  cards() {
    return [...this.host.records.values()].map(workCard);
  }
  awaitingOwner(origin: string) {
    let count = 0;
    for (const work of this.host.records.values()) if (work.origin === origin) count += work.questions.length;
    return count;
  }
  working(id: string) {
    return this.active.has(id);
  }
  idle() {
    return (
      !this.active.size &&
      !this.preparing.size &&
      !this.sending.size &&
      ![...this.host.records.values()].some((w) => w.state === "queued" || w.state === "working")
    );
  }
  async rethink(model: BrainModel) {
    await Promise.all([...this.active.values()].map(({ brain }) => brain.rethink(model)));
  }

  private save(work: Work) {
    // A question answered elsewhere or an old result overtaken while offline is no longer due.
    for (const d of work.deliveries) {
      if (d.state !== "blocked" && d.state !== "pending") continue;
      if (
        (d.question && !work.questions.some((q) => q.id === d.question)) ||
        (d.version && d.version < work.versions.length) ||
        (!d.question && !d.version && d.runId !== work.runId)
      )
        d.state = "superseded";
    }
    const previous = this.host.records.get(work.id)?.questions.length ?? 0;
    this.host.records.put(work);
    this.host.changed(work.id, previous !== work.questions.length);
    if (this.started && work.deliveries.some((d) => d.state === "pending")) void this.sendPending(work.id);
    return work;
  }

  async recover() {
    // A durable claim is evidence of a possible external effect, never a request to replay it.
    for (const work of this.host.records.values()) {
      if (this.closing) return;
      if (work.active) {
        const history = new Transcript(
          join(conversationHome(this.host.home, work.id), "brain", "transcript.jsonl")
        );
        await history.open();
        await this.finish(work.id, work.active.id, history.list());
      }
    }
  }

  start() {
    if (this.closing) return;
    this.started = true;
    for (const work of this.host.records.values())
      if (work.deliveries.some((d) => d.state === "pending")) void this.sendPending(work.id);
    this.pump();
  }

  async create(
    origin: string,
    input: Record<string, unknown>,
    reservation?: { id: string; signal: AbortSignal },
    replyVia?: Work["replyVia"]
  ) {
    if (this.closing) throw new AgentTransitionError();
    const title = requiredText(input.title, 100);
    const message = requiredText(input.message);
    const inputs = fileList(input.files);
    const key = input.operationId === undefined ? undefined : requiredText(input.operationId, 512);
    const token = JSON.stringify([origin, key ?? randomUUID()]);
    const prior =
      key && [...this.host.records.values()].find((w) => w.origin === origin && w.startKey === key);
    const make = async () => {
      const id = reservation?.id ?? randomUUID(),
        at = now();
      const files = await copyInputs(this.host.home, origin, id, inputs);
      reservation?.signal.throwIfAborted();
      if (this.closing) throw new AgentTransitionError();
      const work: Work = {
        id,
        origin,
        replyVia,
        title,
        goal: message,
        startKey: key,
        inputs,
        createdAt: at,
        updatedAt: at,
        runId: randomUUID(),
        state: "queued",
        operations: [],
        steps: [],
        queue: [{ id: randomUUID(), text: message, files }],
        questions: [],
        versions: [],
        deliveries: []
      };
      workStep(work, "sent", message);
      this.save(work);
      this.pump();
      return work;
    };
    const pending = this.preparing.get(token);
    const saved = prior || (await (pending ?? this.prepare(token, make)));
    if (
      saved.title !== title ||
      saved.goal !== message ||
      JSON.stringify(saved.inputs) !== JSON.stringify(inputs)
    )
      throw new RequestInputError("这次交办已经处理，内容不一致");
    return workCard(this.get(saved.id));
  }

  private prepare(key: string, make: () => Promise<Work>) {
    const creating = make().finally(() => this.preparing.delete(key));
    this.preparing.set(key, creating);
    return creating;
  }

  async act(id: string, action: string, input: Record<string, unknown>, source?: string) {
    if (this.closing) throw new AgentTransitionError();
    const work = this.get(id);
    if (action === "check") return workCard(work);
    if (action === "redeliver") {
      const notice = work.deliveries.find((d) => d.id === input.receipt);
      if (input.runId !== work.runId || !notice || notice.state !== "blocked")
        throw new RequestInputError("请检查待回报的工作");
      notice.state = "pending";
      this.save(work);
      await this.sendPending(id);
      return workCard(this.get(id));
    }
    const operationId = input.operationId === undefined ? undefined : requiredText(input.operationId, 512);
    const body = createHash("sha256")
      .update(JSON.stringify([action, input.runId, input.question, input.message, input.answers]))
      .digest("hex");
    if (operationId) {
      const old = work.operations.find((item) => item.id === operationId);
      if (old) {
        if (old.body !== body) throw new RequestInputError("这个操作已用于其他内容");
        return workCard(work);
      }
      work.operations.push({ id: operationId, body });
    }
    if (work.runId !== input.runId || work.stopping) throw stale();
    if (action === "stop") {
      if (done(work)) throw stale();
      work.queue = [];
      work.questions = [];
      if (!work.active) {
        this.stopped(work);
        return workCard(this.save(work));
      }
      work.stopping = true;
      this.save(work);
      const worker = this.active.get(id);
      if (worker) {
        try {
          if (!(await worker.brain.stop(work.active.id)).stopped) worker.cancel();
        } catch (error) {
          worker.cancel();
          console.error("[work] 停止请求未确认，将关闭本次执行：", error);
        }
      }
      return workCard(this.get(id));
    }
    let text: string;
    if (action === "answer") {
      const question = work.questions.at(0);
      if (work.state !== "asking" || !question || question.id !== input.question) throw answered();
      if (!Array.isArray(input.answers) || input.answers.length !== 1)
        throw new RequestInputError("请回答这一个问题");
      const answer = requiredText(input.answers[0], 16000);
      text = `问题：${question.parts[0].question}\n主人的答复：${answer}`;
      work.questions = [];
      workStep(work, "answered", answer, source);
    } else if (action === "message") {
      if (work.state === "asking") throw new RequestInputError("请先答复正在等待的问题");
      text = requiredText(input.message);
      if (done(work)) {
        work.runId = randomUUID();
        work.error = undefined;
      }
      workStep(work, "message", text, source);
    } else throw new RequestInputError("不支持这个工作操作");
    const next = { id: randomUUID(), text, files: [] };
    if (action === "answer") work.queue.unshift(next);
    else work.queue.push(next);
    if (!work.active) work.state = "queued";
    this.save(work);
    this.pump();
    return workCard(this.get(id));
  }

  /** Called only by the extension using the id supplied to this process on its private pipe. */
  async report(id: string, input: Record<string, unknown>) {
    const current = () => {
      if (this.closing) throw new AgentTransitionError();
      const w = this.get(id);
      if (!w.active || w.active.id !== input.assignment || w.stopping || !this.active.has(id)) throw stale();
      if (w.draftQuestion || w.draftResult) throw new RequestInputError("本轮已提交问题或结果，请结束这一轮");
      return w;
    };
    let work = current();
    if (input.kind === "progress") {
      workStep(work, "progress", requiredText(input.text, 512));
      const { completed, total } = input;
      if (completed !== undefined || total !== undefined) {
        if (
          typeof completed !== "number" ||
          typeof total !== "number" ||
          !Number.isSafeInteger(completed) ||
          !Number.isSafeInteger(total) ||
          completed < 0 ||
          completed > total ||
          total <= 0
        )
          throw new RequestInputError("请给出有效的已完成项数和总项数");
        Object.assign(work.steps[work.steps.length - 1], { completed, total });
      }
    } else if (input.kind === "question") {
      const question = requiredText(input.question, 2048);
      const options = input.options;
      if (options !== undefined && (!Array.isArray(options) || options.length > 12))
        throw new RequestInputError("选项最多 12 个");
      work.draftQuestion = {
        id: randomUUID(),
        parts: [{ question, options: options?.map((opt: unknown) => requiredText(opt, 300)) }]
      };
    } else if (input.kind === "result") {
      const summary = requiredText(input.summary);
      const files = await collectFiles(this.host.home, id, input.files);
      try {
        work = current();
      } catch (error) {
        await discardDeliveries(this.host.home, id, files);
        throw error;
      }
      work.draftResult = {
        runId: work.runId,
        at: now(),
        summary,
        files,
        ...(input.localOnly === true ? { localOnly: true } : {})
      };
    } else throw new RequestInputError("不支持这个工作事件");
    this.save(work);
    return { accepted: true };
  }

  private pump() {
    if (!this.started || this.closing) return;
    const queue = [...this.host.records.values()]
      .filter((w) => w.state === "queued" && w.queue.length && !this.active.has(w.id))
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    for (const item of queue) {
      if (this.active.size >= PARALLEL) return;
      const work = this.get(item.id);
      const next = work.queue.shift();
      if (!next) continue;
      work.state = "working";
      work.updatedAt = now();
      next.startedAt = work.updatedAt;
      work.active = next;
      this.save(work);
      const brain = new Brain(
        this.host.home,
        this.host.store,
        work.id,
        undefined,
        undefined,
        this.host.images,
        next.id
      );
      let cancel!: () => void;
      const ended = new Promise<void>((resolve) => {
        cancel = resolve;
      });
      const event = (entry: BrainEvent) => {
        if (entry.type === "settled" && entry.id === next.id) cancel();
        if (entry.type === "state" && entry.state === "restarting" && entry.problem) cancel();
      };
      brain.on("event", event);
      this.active.set(work.id, { brain, cancel });
      const run = async () => {
        try {
          await brain.open();
          if (!this.closing && !this.get(work.id).stopping) {
            brain.send(next.text, { from: "owner", via: "client" }, next.files);
            await ended;
          }
        } finally {
          await brain.close();
          brain.off("event", event);
          this.host.release(work.id);
        }
        await this.finish(work.id, next.id, brain.history());
      };
      const pending = run()
        .catch((error: unknown) => {
          const w = this.get(work.id);
          if (w.active?.id === next.id) this.failed(w, problem(error));
        })
        .catch((error: unknown) => console.error("[work] 没能记录执行结果：", error))
        .finally(() => {
          this.active.delete(work.id);
          this.running.delete(pending);
          this.pump();
        });
      this.running.add(pending);
    }
  }

  private stopped(work: Work) {
    work.queue = [];
    work.questions = [];
    work.state = "stopped";
    work.stopping = undefined;
    work.active = undefined;
    work.draftQuestion = undefined;
    work.draftResult = undefined;
    workStep(work, "stopped", "已停止");
  }

  private failed(work: Work, reason: string) {
    const error = reason.trim().slice(0, 32000) || "这次执行没有完成，请核对进度后继续";
    if (work.stopping) this.stopped(work);
    else {
      work.active = undefined;
      work.state = "failed";
      work.error = error;
      work.draftQuestion = undefined;
      work.draftResult = undefined;
      workStep(work, "failed", error);
      // The claimed turn might have had side effects. Never replay it. Commands
      // still in the queue have not reached Pi and keep their original ids.
      if (work.queue.length) {
        work.runId = randomUUID();
        work.state = "queued";
        work.error = undefined;
      } else outbox(work, error);
    }
    this.save(work);
  }

  private async finish(id: string, turn: string, history: KeptEvent[]) {
    let work = this.get(id);
    if (work.active?.id !== turn) return;
    const entries = history.filter((e) => e.id === turn);
    const settled = entries.find((e) => e.type === "settled");
    const failure = entries.find((e) => e.type === "error");
    const summary = replyOf(entries, turn).trim();
    let files: Awaited<ReturnType<typeof filesInReply>> | undefined;
    if (
      !work.stopping &&
      !work.queue.length &&
      !work.draftResult &&
      !work.draftQuestion &&
      summary &&
      settled &&
      !failure
    ) {
      files = await filesInReply(this.host.home, id, summary, work.active.startedAt ?? work.updatedAt);
      work = this.get(id);
      if (
        work.active?.id !== turn ||
        work.stopping ||
        work.queue.length ||
        work.draftResult ||
        work.draftQuestion
      ) {
        await discardDeliveries(this.host.home, id, files);
        files = undefined;
        work = this.get(id);
        if (work.active?.id !== turn) return;
      }
    }
    work.active = undefined;
    if (work.stopping) this.stopped(work);
    else if (settled?.stopped && !work.draftResult && !work.draftQuestion)
      return this.failed(work, "上次执行中断，请核对进度后继续");
    else if (work.draftQuestion) {
      const q = work.draftQuestion;
      work.questions = [q];
      work.state = "asking";
      workStep(work, "asking", q.parts[0].question);
      outbox(work, q.parts[0].question, { question: q.id, options: q.parts[0].options });
    } else if ((!settled || failure) && !work.draftResult) {
      return this.failed(work, failure?.message ?? "上次执行中断，请核对进度后继续");
    } else if (work.queue.length && !work.draftResult) {
      work.state = "queued";
    } else {
      const result = work.draftResult ?? {
        summary: summary.slice(0, 32000),
        // An inferred link is useful on the desktop but cannot authorize a file upload.
        localOnly: true as const,
        files: files ?? [],
        runId: work.runId,
        at: now()
      };
      if (!result.summary) return this.failed(work, "这次执行没有返回结果");
      work.state = "done";
      work.versions.push(result);
      workStep(work, "done", result.summary);
      outbox(work, result.summary, { version: work.versions.length });
      // A supplement can arrive after deliver_work has pinned its files. Start
      // a new run from that result instead of discarding the accepted version.
      if (work.queue.length) {
        work.state = "queued";
        work.runId = randomUUID();
      }
    }
    work.draftQuestion = undefined;
    work.draftResult = undefined;
    this.save(work);
  }

  private sendPending(id: string) {
    const existing = this.sending.get(id);
    if (existing) return existing;
    const open = () => !this.closing;
    const send = async () => {
      while (open()) {
        const work = this.get(id);
        const notice = work.deliveries.find((d) => d.state === "pending");
        if (!notice) return;
        const version = notice.version ? work.versions[notice.version - 1] : undefined;
        let state: "delivered" | "blocked" = "delivered";
        try {
          await this.host.deliver(
            work.origin,
            {
              type: "work-notice",
              id: notice.id,
              workId: id,
              replyVia: work.replyVia,
              runId: notice.runId,
              at: notice.at,
              text: notice.text,
              question: notice.question,
              options: notice.options,
              version: notice.version,
              files: version?.files,
              localOnly: version?.localOnly
            },
            () =>
              this.host.records
                .get(id)
                ?.deliveries.some((r) => r.id === notice.id && r.state === "pending") === true
          );
        } catch (error) {
          if (this.closing) return;
          state = "blocked";
          console.error("[work] 工作回报暂未送达：", error);
        }
        const latest = this.get(id);
        const receipt = latest.deliveries.find((r) => r.id === notice.id);
        if (receipt?.state === "pending") receipt.state = state;
        this.save(latest);
      }
    };
    const sending = send()
      .catch((error: unknown) => console.error("[work] 没能登记回报：", error))
      .finally(() => this.sending.delete(id));
    this.sending.set(id, sending);
    return sending;
  }

  async close() {
    this.closing = true;
    for (const worker of this.active.values()) worker.cancel();
    await Promise.allSettled([...this.running, ...this.sending.values(), ...this.preparing.values()]);
  }
}
