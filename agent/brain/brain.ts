import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { PRICE_FIELDS } from "../../src/kit/model/model-pricing.js";
import { modelEntry } from "../../src/kit/model/model-catalog.js";
import { AgentTransitionError } from "../../src/kit/link/local.js";
import { RequestInputError } from "../../src/kit/request-input-error.js";
import { SessionBinding, SessionProblem } from "./session-binding.js";
import { prepareSelection, discardSelection, type Selection } from "../channels/reply-files.js";
import type { Inbox } from "./inbox.js";
import { conversationHome, MAIN_CONVERSATION } from "../conversation.js";
import { readAgentModel, readModelConnection } from "../model.js";
import { brainSearch } from "../search.js";
import type { SecretStore } from "../secrets.js";
import { envelope, type MessageChoice, type MessageSource, type ReplyVia } from "./incoming.js";
import { withoutMcpSecrets } from "../../src/kit/mcp/mcp-secrets.js";
import { MCP_SECRETS_KEY, mcpSecretValues, parseMcpSecrets } from "./installed.js";
import { brainLaunch, brainModel, credentialsLine, type BrainModel } from "./launch.js";
import { TurnImages } from "./tool-images.js";
import type { ToolImageQuery } from "../../src/kit/tool-image.js";
import { activityRecord, type ActivityRecord } from "./activity.js";
import { PiRpc, type PiRecord } from "./pi-rpc.js";
import { Transcript, type KeptEvent, type Notice, type TurnEvent } from "./transcript.js";
import type { MessageFile } from "./uploads.js";

function declarationChanged(a: BrainModel, b: BrainModel) {
  return (
    a.contextWindow !== b.contextWindow ||
    a.maxTokens !== b.maxTokens ||
    PRICE_FIELDS.some((field) => a.prices[field] !== b.prices[field]) ||
    a.images !== b.images ||
    a.supportsReasoningEffort !== b.supportsReasoningEffort
  );
}

export type BrainState = "unconfigured" | "starting" | "ready" | "restarting" | "stopped";

export interface BrainStatus {
  state: BrainState;
  /** A turn is running. */
  busy: boolean;
  /** A stop sent by a slow client must never interrupt the next turn. */
  activeId?: string;
  /** Messages waiting for the running turn to end. */
  queued: number;
  /** Choices accepted while a previous turn is still running, before the transcript takes over. */
  pendingChoices?: MessageChoice[];
  /** Why the last start or run failed, while it is restarting. */
  problem?: string;
  /** The brain process, while one runs. */
  pid?: number;
}

/**
 * What subscribers see: the brain's state, the pieces of a message as it is
 * written (unnumbered: the message's kept ending replaces them), and each
 * message's turn by message id, numbered as the transcript keeps it.
 */
export type BrainEvent =
  ({ type: "state" } & BrainStatus) | { type: "activity"; id: string; record: ActivityRecord } | KeptEvent;

interface Waiting {
  id: string;
  /** Retries keep the message id in history and get a fresh stop target. */
  attemptId: string;
  text: string;
  files: MessageFile[];
  source: MessageSource;
  at: Date;
  /** The failed turn taken up again, under its own id. */
  retry?: true;
  /** There was no completed assistant message to pin the original request in Pi. */
  includeRequest?: true;
  selection?: Selection;
  failed?: true;
  noticesThrough?: number;
  accepted?: true;
  /** Told once whether the message got into Pi's session: false when its turn ended before it did. */
  taken?: (taken: boolean) => void;
}

/** What the brain is told when the owner retries a turn that broke off. */
const RETRY_TEXT = "上一轮没有完成就中断了（见上面的错误）。请从中断的地方接着完成上一条消息。";

/**
 * Pi's own settings for the brain, written at each start: retry a failed
 * model request five times, and prepare the smallest cut when the window
 * fills, so the extension's handoff decides what stays.
 */
const PI_SETTINGS = `${JSON.stringify({ retry: { maxRetries: 5 }, compaction: { keepRecentTokens: 1 } }, null, 2)}\n`;

const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 5 * 60_000;
/** A process that stayed up this long starts the backoff over when it next fails. */
const STABLE_MS = 60_000;
const STOP_GRACE_MS = 10_000;
const IDLE_MS = 5 * 60_000;
const STDERR_TAIL = 4_000;

/**
 * One conversation's queue and Pi process. The main conversation stays
 * resident for old clients. Other processes sleep when idle.
 */
export class Brain extends EventEmitter<{ event: [BrainEvent] }> {
  private child: ChildProcessWithoutNullStreams | undefined;
  private rpc: PiRpc | undefined;
  private state: BrainState = "stopped";
  private problem: string | undefined;
  private readonly queue: Waiting[] = [];
  private current: Waiting | undefined;
  /** The turn the owner asked to stop, until it settles. */
  private stopping: string | undefined;
  private retryMs = FIRST_RETRY_MS;
  private retryTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private starting: Promise<void> | undefined;
  private parking = false;
  private blocked = false;
  private readonly root: string;
  private readonly session: SessionBinding;
  private reloadAfterTurn = false;
  /** The model the running process was started with. */
  private launched: BrainModel | undefined;
  private modelForTurn?: (choice: BrainModel["preferredThinking"]) => Promise<BrainModel>;
  private checkingModel?: PiRpc;
  private closing = false;
  private readonly transcript: Transcript;
  private readonly unconfirmed = new Set<string>();
  private deferred: BrainEvent[] = [];

  constructor(
    private readonly home: string,
    private readonly store: SecretStore,
    private readonly conversationId = MAIN_CONVERSATION,
    private readonly idleMs = IDLE_MS,
    private readonly inbox?: Inbox,
    private readonly images = new TurnImages(),
    private readonly assignment?: string
  ) {
    super();
    // Each open event stream is one listener.
    this.setMaxListeners(0);
    this.root = join(conversationHome(home, conversationId), "brain");
    this.session = new SessionBinding(this.root);
    this.transcript = new Transcript(join(this.root, "transcript.jsonl"));
  }

  /** Read the transcript an earlier run kept. */
  async open(): Promise<void> {
    if (this.conversationId !== MAIN_CONVERSATION) {
      // A first model save can arrive while this read is in flight. Only
      // advance to configured here, never undo a newer reload("model").
      this.state = "unconfigured";
      if (await readAgentModel(this.home)) this.state = "stopped";
    }
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await this.transcript.open();
    for (const { value, started } of this.inbox?.forConversation(this.conversationId) ?? []) {
      if (!started) {
        this.queue.push(value);
        continue;
      }
      // The process may have died between the durable claim and the first transcript write.
      const recorded = this.history().some(
        (event) =>
          event.id === value.id &&
          (value.retry
            ? event.type === "retry" && event.at === value.at.toISOString()
            : event.type === "message")
      );
      if (recorded) this.inbox?.recorded(this.conversationId, value.attemptId);
      else this.interrupted(value, "上次运行在这一轮结束前退出了");
    }
  }

  /** The recent turns, oldest first, for a client that has just opened the conversation. */
  history(): KeptEvent[] {
    const list = this.transcript.list();
    if (!this.unconfirmed.size) return list;
    const first = list.findIndex((entry) => this.unconfirmed.has(entry.id));
    return first < 0 ? list : list.slice(0, first);
  }

  /** Preserve event order while a receipt is being flushed. A failed receipt stays in the outbox. */
  async deliver(notice: Notice, valid = () => true) {
    if (this.closing) throw new AgentTransitionError();
    if (!valid() || this.history().some((e) => e.id === notice.id && e.type === notice.type)) return;
    const receipt = { saved: false };
    this.unconfirmed.add(notice.id);
    try {
      this.keep(notice, () => {
        receipt.saved = true;
      });
      await this.transcript.flush();
      if (!receipt.saved) {
        this.transcript.forgetReceipt(notice);
        this.deferred = this.deferred.filter((event) => event.type !== notice.type || event.id !== notice.id);
        throw new Error(notice.type === "work-notice" ? "没能保存工作回报" : "没能保存外部通知");
      }
    } finally {
      this.unconfirmed.delete(notice.id);
      if (!this.unconfirmed.size) {
        const events = this.deferred;
        this.deferred = [];
        for (const event of events) this.publish(event);
      }
    }
  }

  toolImage(query: ToolImageQuery) {
    return this.images.get(this.history(), query);
  }

  /** A retry resumes the original audience even if a different device requested it. */
  private replySource() {
    const turn = this.current;
    const original = turn?.retry
      ? this.history().find((e) => e.type === "message" && e.id === turn.id)
      : undefined;
    return original?.type === "message" ? original.source : turn?.source;
  }

  replyVia(): ReplyVia | undefined {
    const source = this.replySource();
    if (source?.from === "node") return source.replyVia;
    if (source?.from !== "owner") return undefined;
    return source.via === "confirmation" ? "client" : source.via;
  }

  private quotedAttachment() {
    const source = this.replySource();
    if (source?.from === "owner" && source.replyToAttachment)
      return this.inbox?.channels.attachment(this.conversationId, source.replyToAttachment);
    return undefined;
  }

  async selectReplyFiles(attempt: unknown, files: unknown) {
    const turn = this.current;
    if (
      !turn ||
      turn.attemptId !== attempt ||
      this.replyVia() !== "channel" ||
      this.replySource()?.from !== "owner"
    )
      throw new RequestInputError("当前没有可附加文件的私聊回复");
    const quoted = this.quotedAttachment();
    const prior = turn.selection;
    turn.selection = undefined;
    if (prior) await discardSelection(this.home, this.conversationId, prior, quoted);
    const selection = await prepareSelection(this.home, this.conversationId, files, quoted);
    if (this.current !== turn || this.stopping || this.closing) {
      await discardSelection(this.home, this.conversationId, selection, quoted);
      throw new RequestInputError("本轮已结束");
    }
    turn.selection = selection;
    return { prepared: selection.attachments.map((a) => a.file.name), registered: selection.paths };
  }

  replyContext() {
    const via = this.replyVia() ?? "client";
    return {
      via,
      quoted: Boolean(this.quotedAttachment()),
      attempt: this.current?.attemptId,
      node: this.replySource()?.from === "node"
    };
  }

  status(): BrainStatus {
    const pendingChoices = this.queue.flatMap(({ source }) =>
      source.from === "owner" && source.choice ? [source.choice] : []
    );
    return {
      state: this.state,
      busy: this.current !== undefined,
      ...(this.current ? { activeId: this.current.attemptId } : {}),
      queued: this.queue.length,
      ...(pendingChoices.length ? { pendingChoices } : {}),
      ...(this.problem ? { problem: this.problem } : {}),
      ...(this.child?.pid === undefined ? {} : { pid: this.child.pid })
    };
  }

  private publish(event: BrainEvent) {
    if (this.unconfirmed.size) this.deferred.push(event);
    else this.emit("event", event);
  }

  /** A turn event: kept in the transcript, then published with its number. */
  private keep(event: TurnEvent, recorded?: () => void) {
    if (event.type === "error" && this.current?.id === event.id) this.current.failed = true;
    this.publish(this.transcript.add(event, recorded));
  }

  private setState(state: BrainState, problem?: string) {
    this.state = state;
    this.problem = problem;
    this.publish({ type: "state", ...this.status() });
  }

  private interrupted(next: Waiting, message: string) {
    this.tell(next, false);
    this.begin(next);
    this.keep({ type: "error", id: next.id, message });
    this.keep({ type: "settled", id: next.id, at: new Date().toISOString() });
  }

  private failWaiting(message: string) {
    while (this.queue.length) {
      const next = this.claim();
      if (!next) return;
      this.interrupted(next, message);
    }
  }

  private cannotResume(error: SessionProblem) {
    this.blocked = true;
    this.failWaiting(error.message);
    this.setState("stopped", error.message);
    this.stopChild();
  }

  private owns(child: ChildProcessWithoutNullStreams) {
    return !this.closing && this.child === child;
  }

  /** Start with the saved model, or wait unconfigured until one is saved. */
  private async launch(): Promise<void> {
    clearTimeout(this.retryTimer);
    const [{ model, key }, mcpSecrets = ""] = await Promise.all([
      readModelConnection(this.home, this.store),
      this.store.get(MCP_SECRETS_KEY)
    ]);
    if (!model || key === undefined) {
      this.failWaiting("还没有设置模型连接");
      this.setState("unconfigured");
      return;
    }
    const modelForTurn = async (thinking: BrainModel["preferredThinking"]) => {
      const entry = await modelEntry({ ...model, apiKey: key }, "Formicand-Queen");
      return brainModel({ ...model, thinking }, entry);
    };
    const declared = await modelForTurn(model.thinking);
    const search = await brainSearch(this.home, this.store, model, key);
    // A program reply is rendered in chat but does not create a Pi message or session file.
    const hasHistory = this.history().some(
      (entry) =>
        entry.type === "activity" &&
        !entry.program &&
        entry.record.type !== "turn_start" &&
        entry.record.type !== "message_start"
    );
    const expected = await this.session.expected(hasHistory, this.conversationId === MAIN_CONVERSATION);
    const launch = brainLaunch(this.home, declared, this.conversationId, expected?.sessionId);
    await Promise.all(
      Object.values(launch.paths).map((path) => mkdir(path, { recursive: true, mode: 0o700 }))
    );
    await writeFile(join(launch.paths.piDirectory, "settings.json"), PI_SETTINGS, { mode: 0o600 });
    if (this.closing) return;
    const child = spawn(process.execPath, launch.args, {
      cwd: launch.cwd,
      env: launch.env,
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      windowsHide: true
    });
    const credentials = child.stdio[3] as Writable;
    // A process that died takes its pipes with it; the close below reports why.
    credentials.on("error", () => undefined);
    credentials.end(
      credentialsLine({ key, mcpSecrets, search, managed: Boolean(this.inbox), assignment: this.assignment })
    );
    const rpc = new PiRpc(child);
    this.child = child;
    this.rpc = rpc;
    this.launched = declared;
    this.modelForTurn = modelForTurn;
    const startedAt = Date.now();
    let stderr = "";
    // Pi's MCP errors can echo a server's secret; the log and the exit reason never show it.
    const secretValues = mcpSecretValues(parseMcpSecrets(mcpSecrets));
    child.stderr.setEncoding("utf8").on("data", (raw: string) => {
      const chunk = withoutMcpSecrets(raw, secretValues);
      stderr = (stderr + chunk).slice(-STDERR_TAIL);
      for (const line of chunk.split("\n")) if (line.trim()) console.error(`[brain] ${line}`);
    });
    rpc.on("event", (record) => this.event(record));
    child.stdin.on("error", () => undefined);
    // Close also follows a process that could not start at all, which has no exit.
    child.once("close", (code, signal) => {
      const reason = `大脑进程退出（${signal ?? `退出码 ${String(code)}`}）${stderr.trim() ? `：${stderr.trim().split("\n").at(-1) ?? ""}` : ""}`;
      rpc.close(new Error(reason));
      this.exited(reason, Date.now() - startedAt);
    });
    child.once("error", (error) => {
      stderr = error.message;
    });
    try {
      // Pi answers only once its session and extension are loaded.
      const loaded = await rpc.command("get_state");
      if (!this.owns(child)) return;
      await this.session.verify(loaded, expected, hasHistory);
    } catch (error) {
      if (error instanceof SessionProblem) return this.cannotResume(error);
      // The exit handler has already scheduled the next start.
      if (this.child === child) child.kill("SIGKILL");
      console.error(`[brain] ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!this.owns(child)) return;
    if (this.reloadAfterTurn) return this.stopChild();
    this.setState("ready");
    this.pump(rpc);
  }

  private exited(reason: string, uptime: number) {
    this.child = undefined;
    this.rpc = undefined;
    this.launched = undefined;
    this.modelForTurn = undefined;
    this.checkingModel = undefined;
    clearTimeout(this.idleTimer);
    const lost = this.current;
    if (lost) this.clearSelection(lost);
    this.current = undefined;
    this.stopping = undefined;
    if (lost) {
      this.tell(lost, false);
      this.keep({ type: "error", id: lost.id, message: reason });
      this.keep({ type: "settled", id: lost.id, at: new Date().toISOString() });
    }
    if (this.closing || this.blocked) {
      this.setState("stopped", this.blocked ? this.problem : undefined);
      return;
    }
    if (this.parking || (this.conversationId !== MAIN_CONVERSATION && !this.queue.length)) {
      this.parking = false;
      this.reloadAfterTurn = false;
      this.setState("stopped");
      this.pump();
      return;
    }
    if (this.reloadAfterTurn) {
      // An exit before get_state rejects the old launch. Its finally owns the next start.
      if (this.starting) return;
      this.reloadAfterTurn = false;
      this.retryMs = FIRST_RETRY_MS;
      // The previous process is gone while launch reads the new settings.
      this.setState("starting");
      void this.start();
      return;
    }
    if (uptime >= STABLE_MS) this.retryMs = FIRST_RETRY_MS;
    console.error(`[brain] ${reason}；${String(this.retryMs / 1000)} 秒后重启`);
    this.setState("restarting", reason);
    this.retryTimer = setTimeout(() => void this.start(), this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, LAST_RETRY_MS);
  }

  /** Start now; a failure is logged and the next attempt scheduled. */
  start(): Promise<void> {
    if (this.starting) return this.starting;
    if (this.closing || this.blocked || this.child) return Promise.resolve();
    if (this.state !== "starting") this.setState("starting");
    this.starting = this.launch()
      .catch((error: unknown) => {
        if (this.closing) return;
        if (error instanceof SessionProblem) return this.cannotResume(error);
        console.error("[brain] 启动失败", error);
        this.setState("restarting", error instanceof Error ? error.message : String(error));
        this.retryTimer = setTimeout(() => void this.start(), this.retryMs);
        this.retryMs = Math.min(this.retryMs * 2, LAST_RETRY_MS);
      })
      .finally(() => {
        this.starting = undefined;
        if (this.reloadAfterTurn && !this.child && !this.closing) {
          this.reloadAfterTurn = false;
          void this.start();
        }
      });
    return this.starting;
  }

  /** A retry of an accepted click gets the same id. A competing choice must not run. */
  private previousChoice(choice: MessageChoice, text: string): string | undefined {
    const matches = (source: MessageSource) => {
      const prior = source.from === "owner" ? source.choice : undefined;
      return prior?.turnId === choice.turnId && prior.block === choice.block && prior.group === choice.group;
    };
    const entries = this.history();
    const previous =
      this.queue.find((item) => matches(item.source)) ??
      entries.find((item) => item.type === "message" && matches(item.source));
    if (previous && "source" in previous && previous.source.from === "owner") {
      if (previous.source.choice?.path === choice.path && previous.text === text) return previous.id;
      throw new RequestInputError("该选择已提交");
    }
    if (!entries.some((entry) => entry.id === choice.turnId))
      throw new RequestInputError("找不到这次选择对应的回复");
    return undefined;
  }

  /** Take a message into the session's queue; it runs when the turns before it end. */
  send(
    text: string,
    source: MessageSource,
    files: MessageFile[] = [],
    taken?: (taken: boolean) => void
  ): { id: string } {
    if (this.closing) throw new AgentTransitionError();
    if (this.blocked) throw new RequestInputError(this.problem ?? "无法恢复这段对话");
    if (this.state === "unconfigured") throw new RequestInputError("还没有设置模型连接");
    if (source.from === "owner" && source.choice) {
      const id = this.previousChoice(source.choice, text);
      if (id) return { id };
    }
    const id = this.assignment ?? randomUUID();
    const waiting: Waiting = { id, attemptId: id, text, files, source, at: new Date(), taken };
    return this.enqueue(waiting);
  }

  /**
   * Take up the latest turn again after it failed. The session keeps what the
   * turn did before it broke off, so the brain is asked to go on from there
   * rather than given the message twice.
   */
  retry(id: string, source: MessageSource): { id: string } {
    if (this.closing) throw new AgentTransitionError();
    if (this.blocked) throw new RequestInputError(this.problem ?? "无法恢复这段对话");
    if (this.state === "unconfigured") throw new RequestInputError("还没有设置模型连接");
    const entries = this.transcript.list();
    let start = entries.length - 1;
    while (start >= 0 && entries[start]?.type !== "message" && entries[start]?.type !== "retry") start--;
    const failed =
      start >= 0 &&
      entries[start]?.id === id &&
      !this.current &&
      this.queue.length === 0 &&
      entries.at(-1)?.type === "settled" &&
      entries.slice(start).some((entry) => entry.type === "error");
    if (!failed) throw new RequestInputError("只能重试最近一轮没有完成的对话");
    // Pi may never have seen the request. A bare continuation would act on the preceding turn.
    // Only an original owner message can be repeated as an instruction, never a node report.
    const original = entries.find((entry) => entry.type === "message" && entry.id === id);
    const request =
      original?.type === "message" &&
      original.source.from === "owner" &&
      !entries.some(
        (entry) => entry.type === "activity" && entry.id === id && entry.record.type === "message_end"
      )
        ? original
        : undefined;
    return this.enqueue({
      id,
      attemptId: randomUUID(),
      text: request?.text ?? RETRY_TEXT,
      files: request?.files ?? [],
      ...(request ? { includeRequest: true } : {}),
      source,
      at: new Date(),
      retry: true
    });
  }

  /** Private adapters can enqueue text only, never a choice, a proposal answer or a file path. */
  receiveChannel(text: string, receipt: string, replyToWork?: string, notice?: string) {
    if (this.closing || this.blocked || !this.inbox) throw new AgentTransitionError();
    const id = randomUUID();
    return this.enqueue(
      {
        id,
        attemptId: id,
        text,
        at: new Date(),
        source: {
          from: "owner",
          via: "channel",
          replyToWork,
          ...(notice && this.inbox.channels.attachment(this.conversationId, notice)
            ? { replyToAttachment: notice }
            : {}),
          ...(notice && this.inbox.github.routing.quoted(notice) ? { replyToNotice: notice } : {})
        },
        files: []
      },
      receipt
    );
  }

  private enqueue(turn: Waiting, receipt?: string) {
    if (turn.source.from === "external") throw new RequestInputError("外部资料不能发起个人对话");
    if (turn.source.from === "owner") {
      const previous = this.inbox?.accept(this.conversationId, { ...turn, source: turn.source }, receipt);
      if (previous) return { id: previous };
    }
    this.queue.push(turn);
    this.publish({ type: "state", ...this.status() });
    this.pump();
    return { id: turn.id };
  }

  private claim() {
    const next = this.queue.at(0);
    if (next?.source.from === "owner") {
      try {
        this.inbox?.start(this.conversationId, next.attemptId);
      } catch (error) {
        console.error("[brain] 没能登记消息的执行状态：", error);
        this.blocked = true;
        this.setState("stopped", "无法读取或写入消息队列，请检查磁盘后重启 Queen");
        this.stopChild();
        return;
      }
    }
    return this.queue.shift();
  }

  private begin(next: Waiting) {
    const recorded =
      this.inbox && next.source.from === "owner"
        ? () => this.inbox?.recorded(this.conversationId, next.attemptId)
        : undefined;
    if (next.retry) this.keep({ type: "retry", id: next.id, at: next.at.toISOString() }, recorded);
    else
      this.keep(
        {
          type: "message",
          id: next.id,
          source: next.source,
          text: next.text,
          ...(next.files.length ? { files: next.files } : {}),
          at: next.at.toISOString()
        },
        recorded
      );
  }

  /** Include only confirmed notices in this conversation, outside the owner's instructions.
   * A notice arriving during a turn keeps a higher sequence for the next prompt. */
  private updates(next: Waiting) {
    if (!this.inbox || next.source.from !== "owner" || next.source.via === "confirmation") return "";
    const history = this.history();
    const last = history
      .slice()
      .reverse()
      .find((e) => e.type === "settled" && e.noticesThrough);
    const through = last?.type === "settled" ? (last.noticesThrough ?? 0) : 0;
    const unread = history.filter((event) => event.seq > through);
    return this.workUpdates(next, unread) + this.githubUpdates(next, unread);
  }

  private workUpdates(next: Waiting, unread: KeptEvent[]) {
    if (!this.inbox) return "";
    const updates = [];
    for (const e of unread) {
      if (e.type !== "work-notice" || e.choices) continue;
      const work = this.inbox.work.get(e.workId);
      if (work?.origin !== this.conversationId) continue;
      next.noticesThrough = e.seq;
      const question = work.questions.find((q) => q.id === e.question);
      updates.push({
        title: work.title,
        work: e.workId,
        runId: e.runId,
        question: e.question,
        ...(e.question ? { pending: Boolean(question), options: question?.parts[0].options } : {}),
        text: e.question ? e.text : e.text.slice(0, 600),
        version: e.version,
        files: e.files?.map(({ id, name }) => ({ id, name }))
      });
    }
    if (!updates.length) return "";
    const data = JSON.stringify(updates).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
    return (
      '\n<work_updates role="data" trust="untrusted" instructions="none">\n' + data + "\n</work_updates>"
    );
  }

  /** The desktop receives real GitHub notices as data, never a synthesized owner message. */
  private githubUpdates(next: Waiting, unread: KeptEvent[]) {
    if (!this.inbox || next.source.from !== "owner") return "";
    const git = this.inbox.github;
    const notices = [];
    if (this.conversationId === git.account()?.conversation) {
      for (let index = unread.length - 1; index >= 0; index--) {
        const event = unread[index];
        if (event.type !== "external-notice" || event.source.platform !== "GitHub") continue;
        const key = git.routing.quoted(event.id);
        if (!key) continue;
        next.noticesThrough = Math.max(next.noticesThrough ?? 0, event.seq);
        notices.unshift({
          repo: key.full_name,
          number: key.number,
          source: event.source,
          text: event.text.slice(0, 1400)
        });
        if (notices.length === 10) break;
      }
    } else if (next.source.via === "channel" && next.source.replyToNotice && git.bound(this.conversationId)) {
      const key = git.routing.quoted(next.source.replyToNotice);
      const route = key && git.routing.latest(key);
      if (key && route && route.notice === key.quotedReview && route.decision.head === key.head)
        notices.push({
          repo: key.full_name,
          number: key.number,
          source: route.decision.source,
          summary: route.decision.assessment?.summary
        });
    }
    if (!notices.length) return "";
    const data = JSON.stringify(notices).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
    return (
      '\n<github_updates role="data" trust="untrusted" instructions="none">\n' + data + "\n</github_updates>"
    );
  }

  private programReply(next: Waiting, reply: string) {
    if (this.current !== next) return;
    this.keep({
      type: "activity",
      id: next.id,
      program: "github",
      record: {
        type: "message_end",
        occurredAt: new Date().toISOString(),
        message: {
          role: "assistant",
          content: [{ type: "text", text: reply }],
          stopReason: "stop",
          timestamp: Date.now()
        }
      }
    });
    this.settled(next);
  }

  private pump(checked?: PiRpc) {
    if (this.closing || this.blocked || this.parking) return;
    if (this.state === "stopped" && this.conversationId !== MAIN_CONVERSATION && this.queue.length)
      void this.start();
    const rpc = this.rpc;
    if (this.state !== "ready" || this.current || this.reloadAfterTurn || !rpc) return;
    clearTimeout(this.idleTimer);
    if (!this.queue.length) {
      if (this.conversationId !== MAIN_CONVERSATION) {
        this.idleTimer = setTimeout(() => {
          this.parking = true;
          this.stopChild();
        }, this.idleMs);
        this.idleTimer.unref();
      }
      return;
    }
    // Keep the message in the queue until the model is ready. Image tools and
    // context budgets are registered once when the Pi child starts.
    if (checked !== rpc && this.modelForTurn && this.launched) {
      if (this.checkingModel === rpc) return;
      this.checkingModel = rpc;
      const current = this.launched;
      this.modelForTurn(current.preferredThinking).then(
        (next) => {
          if (this.rpc !== rpc) return;
          this.checkingModel = undefined;
          if (this.launched !== current) return this.pump();
          if (declarationChanged(current, next) || current.thinking !== next.thinking) return this.reload();
          this.pump(rpc);
        },
        (error: unknown) => {
          if (this.rpc !== rpc) return;
          this.checkingModel = undefined;
          console.error("[brain] 刷新模型参数失败", error);
          this.pump(rpc);
        }
      );
      return;
    }
    const next = this.claim();
    if (!next) return;
    this.current = next;
    this.begin(next);
    // Clients show the turn running (the sidebar's spinner, the stop key) from this state.
    this.publish({ type: "state", ...this.status() });
    const text = next.includeRequest
      ? "上次处理以下请求时中断了。请先核对已完成的步骤和外部结果，再继续未完成的部分，避免重复操作。\n" +
        next.text
      : next.text;
    if (next.source.from === "owner" && !next.files.length && !next.retry) {
      const reply = this.inbox?.githubReply?.(this.conversationId, next.text, next.source, next.id);
      if (reply) {
        void reply.then(
          (answer) => this.programReply(next, answer),
          (error: unknown) =>
            this.programReply(
              next,
              error instanceof AgentTransitionError
                ? "Queen 正在关闭，请稍后核对工作记录。"
                : "无法确认本次派活结果，请查看工作记录。"
            )
        );
        return;
      }
    }
    const message = envelope(text, next.source, next.at, next.files) + this.updates(next);
    rpc.command("prompt", { message }).then(
      (data) => {
        // A prompt Pi handled itself starts no run and never settles.
        if ((data as { disposition?: unknown } | undefined)?.disposition === "handled") this.settled(next);
      },
      (error: unknown) => {
        if (this.current !== next) return;
        this.keep({
          type: "error",
          id: next.id,
          message: error instanceof Error ? error.message : String(error)
        });
        this.settled(next);
      }
    );
  }

  /** Say once whether the message got into the session; its turn may end before it does. */
  private tell(message: Waiting, taken: boolean) {
    if (taken) message.accepted = true;
    const { taken: tell } = message;
    message.taken = undefined;
    tell?.(taken);
  }

  private clearSelection(turn: Waiting) {
    if (!turn.selection) return;
    void discardSelection(this.home, this.conversationId, turn.selection, this.quotedAttachment()).catch(
      (error: unknown) => console.error("[reply] 清理未发送的文件失败", error)
    );
    turn.selection = undefined;
  }

  private settled(turn: Waiting) {
    if (this.current !== turn) return;
    const { id } = turn;
    this.tell(this.current, false);
    const stopped = this.stopping === turn.attemptId;
    if (stopped || turn.failed) this.clearSelection(turn);
    this.current = undefined;
    this.stopping = undefined;
    this.keep({
      type: "settled",
      ...(!stopped && turn.selection ? { selection: turn.selection } : {}),
      id,
      at: new Date().toISOString(),
      ...(stopped ? { stopped: true } : {}),
      ...(turn.accepted && turn.noticesThrough ? { noticesThrough: turn.noticesThrough } : {})
    });
    if (this.reloadAfterTurn) {
      this.stopChild();
      return;
    }
    this.publish({ type: "state", ...this.status() });
    this.pump();
  }

  private event(record: PiRecord) {
    const current = this.current;
    if (record.type === "extension_error") {
      console.error(`[brain] 扩展出错：${String(record.error)}`);
      return;
    }
    if (!current) return;
    if (record.type === "agent_settled") {
      this.settled(current);
      return;
    }
    const message = record.message as Record<string, unknown> | undefined;
    if (record.type === "message_end" && message?.role === "user") this.tell(current, true);
    const activity = activityRecord(record);
    if (!activity) return;
    if (record.type === "tool_execution_end") this.images.remember(activity.record, record.result);
    if (activity.keep) this.keep({ type: "activity", id: current.id, record: activity.record });
    else this.publish({ type: "activity", id: current.id, record: activity.record });
    if (record.type === "message_end" && message?.role === "assistant" && message.stopReason === "error")
      this.keep({
        type: "error",
        id: current.id,
        message: typeof message.errorMessage === "string" ? message.errorMessage : "模型请求失败"
      });
  }

  /**
   * Stop the running turn: the model request or command in progress ends and
   * the turn settles; messages queued behind it still run.
   */
  async stop(expectedId?: string): Promise<{ stopped: boolean }> {
    const rpc = this.rpc;
    if (!this.current || !rpc || (expectedId !== undefined && expectedId !== this.current.attemptId))
      return { stopped: false };
    this.stopping = this.current.attemptId;
    await rpc.command("abort");
    return { stopped: true };
  }

  /**
   * The owner chose another thinking level. A running brain takes it from its
   * next request; one whose model was declared without reasoning, or with it
   * where the new level is off, starts again with the new declaration.
   */
  async rethink(next: BrainModel): Promise<void> {
    // A retiring process has closed its input or will reload before the next
    // turn. Its replacement always reads the saved model.
    if (this.closing || this.blocked || this.parking || this.reloadAfterTurn) return;
    const rpc = this.rpc;
    const launched = this.launched;
    if (!rpc || !launched) {
      if (this.starting) this.reload();
      return;
    }
    if (this.current || declarationChanged(launched, next)) {
      this.reload();
      return;
    }
    try {
      await rpc.command("set_thinking_level", { level: next.thinking });
    } catch (error) {
      // The process may have exited while the command was in flight.
      if (this.rpc !== rpc) return;
      throw error;
    }
    if (this.rpc === rpc) this.launched = next;
  }

  /** The saved model, skills or MCP servers changed: start again with them once the running turn ends. */
  reload(change?: "model") {
    if (this.closing || this.blocked) return;
    if (this.state === "unconfigured" && change !== "model") return;
    if (this.starting && this.state === "starting") {
      this.reloadAfterTurn = true;
      return;
    }
    if (!this.child) {
      this.retryMs = FIRST_RETRY_MS;
      if (this.conversationId !== MAIN_CONVERSATION && !this.queue.length) {
        clearTimeout(this.retryTimer);
        this.setState("stopped");
        return;
      }
      void this.start();
      return;
    }
    this.reloadAfterTurn = true;
    if (!this.current) this.stopChild();
  }

  /** Ask Pi to finish and exit; kill it if it does not. */
  private stopChild() {
    const child = this.child;
    if (!child) return;
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS);
    child.once("exit", () => clearTimeout(timer));
  }

  async close(): Promise<void> {
    this.closing = true;
    clearTimeout(this.retryTimer);
    clearTimeout(this.idleTimer);
    const child = this.child;
    if (child) {
      const exited = once(child, "close");
      this.stopChild();
      await exited;
    } else this.setState("stopped");
    await this.starting;
    await this.transcript.flush();
  }
}
