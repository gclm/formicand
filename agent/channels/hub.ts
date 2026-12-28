import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { RequestInputError } from "../../src/kit/request-input-error.js";
import type { Brain, BrainEvent } from "../brain/brain.js";
import type { KeptEvent } from "../brain/transcript.js";
import { MAX_MESSAGE_CHARS } from "../brain/incoming.js";
import type { Conversations } from "../conversations.js";
import type { Nodes } from "../nodes.js";
import { deliveryFile } from "../work-files.js";
import { questionParts, type QuestionView } from "./presentation.js";
import { chatText, privateParts } from "./private-reply.js";
import type { Attachment } from "./reply-files.js";
import { replyOf } from "../outputs.js";
import type { SecretStore } from "../secrets.js";
import { svgQr, terminalQr } from "../qr.js";
import { slack } from "./slack.js";
import { discord } from "./discord.js";
import { telegram } from "./telegram.js";
import { qqbot } from "./qqbot.js";
import { weixin } from "./weixin.js";
import { feishu } from "./feishu.js";
import { Groups } from "./groups.js";
import { channelCode, lifetime, maxWrongCodes } from "./codes.js";
import type { Binding, ChannelRecords, Outcome } from "./records.js";
import {
  channelProblem,
  Rejected,
  RetryLater,
  LoginExpired,
  unsent,
  network,
  quoteReply,
  type GroupAdapter,
  type Network,
  type PrivateText,
  type Provider,
  type Send
} from "./transport.js";

const providers: Provider[] = [feishu, weixin, qqbot, telegram, discord, slack];
const fingerprint = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
function progressText(title: string, step: { text: string; completed?: number; total?: number }) {
  const count = step.total ? " (" + String(step.completed) + "/" + String(step.total) + ")" : "";
  return chatText(title) + " · 进行中" + count + "\n" + chatText(step.text);
}
function reconnectDelay(previous: number, connectedMs: number) {
  return connectedMs >= 60000 ? 1000 : Math.min(Math.max(previous * 2, 1000), 60000);
}
const keyName = (id: string) => "channel-" + id;
const saved = z.record(z.string(), z.string());
type Source = Extract<KeptEvent, { type: "work-notice" | "external-notice" | "settled" }>;
type SessionKeys = Record<string, string>;
type Link = {
  provider: Provider;
  id: string;
  stop: AbortController;
  qr?: { svg: string; terminal: string };
  pin?: (digits: string) => void;
  code?: string;
  wrongCodes?: Set<string>;
  expires?: number;
  timer?: NodeJS.Timeout;
  binding?: Binding;
  brain?: Brain;
  detach?: () => void;
  account?: string;
  send?: Send;
  keys?: SessionKeys;
  canUpload?: boolean;
  pending?: Map<string, () => void>;
  groupAdapter?: GroupAdapter;
  groups?: Groups;
  problem?: string;
  running?: Promise<void>;
  sending?: Promise<void>;
  again?: boolean;
  bindingNow?: Promise<void>;
};

/** One authenticated owner DM per provider. Group mentions have their own
 * queues and never enter the owner's brain or authorize a local confirmation. */
export class Channels {
  private readonly links = new Map<string, Link>();
  private readonly exhausted = new Set<string>();
  constructor(
    private readonly records: ChannelRecords,
    private readonly store: SecretStore,
    private readonly conversations: Conversations,
    private readonly groupService: { home: string; nodes: Nodes },
    private readonly transport: Network = network
  ) {}

  async open() {
    for (const b of this.records.bindings()) {
      const provider = providers.find((p) => p.id === b.provider);
      if (!provider) continue;
      const link: Link = { provider, id: b.conversation, binding: b, stop: new AbortController() };
      this.links.set(provider.id, link);
      this.conversations.setChannel(b.conversation, provider.id);
      try {
        this.watch(link, (await this.conversations.get(b.conversation)).brain);
        const raw = await this.store.get(keyName(link.id));
        if (!raw) throw new Error("通道凭据缺失");
        link.running = this.run(link, saved.parse(JSON.parse(raw)));
      } catch (error) {
        link.problem = channelProblem(error, "无法恢复通道，请检查本机凭据和对话");
      }
    }
  }

  list() {
    return providers.map(({ id, name, hint, fields }) => {
      const link = this.links.get(id);
      const conversation = link?.binding?.conversation;
      return {
        id,
        name,
        hint,
        fields,
        session: link?.id,
        conversation,
        status: !link
          ? this.exhausted.has(id)
            ? "口令错误次数过多，请重新绑定"
            : "未绑定"
          : (link.problem ?? (!link.send ? "连接中" : conversation ? "已连接" : "等待私聊验证")),
        qr: link?.qr,
        pin: Boolean(link?.pin),
        code: (id === "weixin" && !link?.send) || link?.qr || link?.pin ? undefined : link?.code,
        expires: link?.expires,
        ...(conversation ? this.records.counts(conversation) : {})
      };
    });
  }

  connect(id: string, body: Record<string, unknown>) {
    const provider = providers.find((p) => p.id === id);
    if (!provider) throw new RequestInputError("没有这个通道");
    const current = this.links.get(id);
    if (
      current?.pin &&
      current.id === body.session &&
      typeof body.pin === "string" &&
      /^\d{1,12}$/.test(body.pin)
    ) {
      current.pin(body.pin);
      current.pin = undefined;
      return this.list();
    }
    if (current) throw new RequestInputError("请先撤销原绑定");
    const keys: Record<string, string> = {};
    for (const { key } of provider.fields) {
      const value = body[key];
      if (
        typeof value !== "string" ||
        !value.trim() ||
        value.length > 4096 ||
        /[\s\x00-\x1f]/u.test(value.trim())
      )
        throw new RequestInputError("通道信息不完整或格式错误");
      keys[key] = value.trim();
    }
    const link: Link = {
      provider,
      id: randomUUID(),
      stop: new AbortController(),
      code: "绑定 " + channelCode(),
      expires: Date.now() + lifetime
    };
    this.exhausted.delete(id);
    this.links.set(id, link);
    link.timer = setTimeout(() => this.expire(link), lifetime);
    link.timer.unref();
    link.running = this.run(link, keys);
    return this.list();
  }

  private expire(link: Link) {
    const id = link.provider.id;
    if (link.binding || this.links.get(id) !== link) return;
    void this.revoke(id, link.id).catch((error: unknown) =>
      console.error(channelProblem(error, "[channels] 无法清理过期绑定"))
    );
  }

  private async run(link: Link, keys: Record<string, string>) {
    const { provider, stop } = link;
    let backoff = 0;
    const stopped = () => stop.signal.aborted;
    while (!stopped()) {
      let connectedAt: number | undefined;
      const session = new AbortController();
      const signal = AbortSignal.any([session.signal, stop.signal]);
      try {
        await provider.run({
          keys,
          signal,
          network: this.transport,
          qr: (content) => {
            signal.throwIfAborted();
            link.qr = content ? { svg: svgQr(content), terminal: terminalQr(content) } : undefined;
            link.problem = content ? "请用本人微信扫码" : undefined;
          },
          pin: () => {
            signal.throwIfAborted();
            link.problem = "请输入手机上的验证码";
            return new Promise<string>((resolve, reject) => {
              const cancel = () => reject(new Error("已取消验证"));
              signal.addEventListener("abort", cancel, { once: true });
              link.pin = (digits) => {
                signal.removeEventListener("abort", cancel);
                resolve(digits);
              };
            });
          },
          save: async (fields) => {
            signal.throwIfAborted();
            const next = { ...keys, ...fields };
            if (link.binding) await this.store.set(keyName(link.binding.conversation), JSON.stringify(next));
            Object.assign(keys, fields);
          },
          ready: (account, send, groups, canUpload) => {
            signal.throwIfAborted();
            const identity = fingerprint(provider.id, account);
            if (!account || (link.binding && link.binding.account !== identity))
              throw new Error("通道账号已变更");
            connectedAt ??= Date.now();
            link.account = identity;
            link.send = send;
            link.keys = keys;
            link.canUpload = canUpload;
            link.groupAdapter = groups;
            link.problem = undefined;
            this.openGroups(link);
            this.flush(link);
          },
          acceptsGroup: (chat, peer) => {
            const binding = link.binding;
            return Boolean(
              binding &&
              link.groupAdapter &&
              binding.account === link.account &&
              (binding.peer === peer || this.records.groups.room(binding.conversation, chat))
            );
          },
          activeGroups: () =>
            link.binding && link.account === link.binding.account && link.groupAdapter
              ? this.records.groups.chats(link.binding.conversation)
              : [],
          group: (event) => {
            signal.throwIfAborted();
            if (!link.account || !link.binding || link.account !== link.binding.account || !link.groupAdapter)
              return;
            const receipt = fingerprint(link.account, "group", event.chat, event.id ?? randomUUID());
            link.groups?.receive(event, receipt);
          },
          choose: async (click) => {
            signal.throwIfAborted();
            const b = link.binding;
            const [token, index, ...extra] = click.value.split("/");
            if (
              !b ||
              b.account !== link.account ||
              b.chat !== click.chat ||
              b.peer !== click.peer ||
              extra.length ||
              !/^[1-9]\d?$/.test(index)
            )
              return "此操作不可用";
            const view = this.records.question(b.conversation, click.message);
            if (!view || token !== view.token) return "此操作不可用";
            return this.answer(b.conversation, view, Number(index));
          },
          accept: async (message) => {
            signal.throwIfAborted();
            if (!link.account || !link.send) throw new Error("通道尚未连接");
            await this.receive(link, message, keys, link.account);
          }
        });
      } catch (error) {
        if (error instanceof LoginExpired) {
          link.problem = error.message;
          return;
        }
        if (!stopped()) link.problem = channelProblem(error, "连接失败，正在重连，请检查凭据和权限");
      } finally {
        session.abort();
        link.qr = link.pin = undefined;
        link.send = undefined;
        link.keys = undefined;
        link.groups?.disconnect();
        link.groupAdapter = undefined;
      }
      if (stopped()) break;
      backoff = reconnectDelay(backoff, connectedAt === undefined ? 0 : Date.now() - connectedAt);
      try {
        await delay(backoff, undefined, { signal: stop.signal });
      } catch (error) {
        if (!stopped()) throw error;
      }
    }
  }

  presentation(conversation: string) {
    const link = Array.from(this.links.values()).find((l) => l.binding?.conversation === conversation);
    const provider = link?.provider;
    return {
      platform: provider?.name,
      hint: provider?.replyHint,
      media: Boolean(provider?.sendFile) && link?.canUpload !== false
    };
  }

  replyTo(provider?: string) {
    return providers.find((p) => p.id === provider)?.replyTo ?? quoteReply;
  }

  private openGroups(link: Link) {
    if (!link.binding || !link.groupAdapter) return;
    link.groups ??= new Groups(link.binding, {
      ...this.groupService,
      platform: link.provider.name,
      limit: link.provider.limit,
      replyTo: this.replyTo(link.provider.id),
      store: this.store,
      channels: this.records,
      conversations: this.conversations,
      flush: () => this.flush(link)
    });
    link.groups.connect(link.groupAdapter);
  }

  private async receive(link: Link, m: PrivateText, keys: Record<string, string>, account: string) {
    if (!m.id || !m.peer || !m.chat || (!m.media && !m.text.trim()) || m.text.length > MAX_MESSAGE_CHARS)
      return;
    const text = m.text.trim();
    if (!link.binding) {
      if (m.media || m.reply || !link.code || Date.now() >= (link.expires ?? 0)) return;
      const attempt = /^绑定\s+(\S+)$/.exec(text);
      if (!attempt) return;
      const submission = fingerprint(account, m.peer, m.chat, m.id);
      if (link.wrongCodes?.has(submission)) return;
      if (!/^[a-z0-9]{8}$/i.test(attempt[1]) || "绑定 " + attempt[1].toUpperCase() !== link.code) {
        // One budget per challenge, across senders and reconnects. Retries of
        // the same platform message count once and we never retain guesses.
        link.wrongCodes ??= new Set();
        link.wrongCodes.add(submission);
        if (link.wrongCodes.size >= maxWrongCodes) {
          link.code = undefined;
          this.exhausted.add(link.provider.id);
          // Refuse any further guesses immediately, then let the adapter ACK this event.
          setImmediate(() => this.expire(link));
        }
        return;
      }
      link.bindingNow ??= this.bind(link, m, keys, account).finally(() => {
        link.bindingNow = undefined;
      });
      await link.bindingNow;
      return;
    }
    const { binding, brain } = link;
    if (
      !brain ||
      binding.account !== account ||
      binding.peer !== m.peer ||
      binding.chat !== m.chat ||
      /^绑定\s+(?:[a-z0-9]{8}|[a-f0-9]{20})$/i.test(text)
    )
      return;
    const receipt = fingerprint(account, m.peer, m.chat, m.id);
    if (m.media) {
      this.records.receive(receipt, randomUUID(), () => {
        this.records.offerReply(binding.conversation, m.id, m.replyUntil);
        this.records.enqueue(binding.conversation, "media/" + receipt, "目前只能处理文字");
      });
      this.flush(link);
      return;
    }
    if (m.requestGroupCode && !m.reply && link.groups) {
      this.records.receive(receipt, randomUUID(), () => {
        const notice = "group-code/" + receipt;
        this.records.offerReply(binding.conversation, m.id, m.replyUntil);
        this.records.groups.codes.request(binding.conversation, notice);
        this.records.enqueue(binding.conversation, notice, "");
      });
      this.flush(link);
      return;
    }
    const quoted = m.reply ? this.records.reference(binding.conversation, m.reply) : undefined;
    if (m.reply && quoted && /^[1-9]\d?$/.test(text)) {
      const view = this.records.question(binding.conversation, m.reply);
      if (view) {
        const result = await this.answer(binding.conversation, view, Number(text));
        this.records.receive(receipt, randomUUID(), () => {
          this.records.offerReply(binding.conversation, m.id, m.replyUntil);
          this.records.enqueue(binding.conversation, "answer/" + receipt, result, view.work);
        });
        this.flush(link);
        return;
      }
    }
    if (link.groups?.approval(receipt, text, quoted?.notice, Boolean(m.reply))) {
      this.records.offerReply(binding.conversation, m.id, m.replyUntil);
      return;
    }
    brain.receiveChannel(m.text, receipt, quoted?.work, quoted?.notice);
    this.records.offerReply(binding.conversation, m.id, m.replyUntil);
  }

  private async bind(link: Link, m: PrivateText, keys: Record<string, string>, account: string) {
    const { id } = await this.conversations.createChannel(link.provider.name + "私聊");
    const { brain } = await this.conversations.get(id);
    const binding = { provider: link.provider.id, conversation: id, peer: m.peer, chat: m.chat, account };
    link.stop.signal.throwIfAborted();
    await this.store.set(keyName(id), JSON.stringify(keys));
    try {
      link.stop.signal.throwIfAborted();
      this.records.bind(binding);
    } catch (error) {
      await this.store.delete(keyName(id));
      throw error;
    }
    clearTimeout(link.timer);
    link.binding = binding;
    this.conversations.setChannel(id, binding.provider);
    link.code = link.expires = undefined;
    link.wrongCodes = undefined;
    this.watch(link, brain);
    this.openGroups(link);
    this.records.offerReply(id, m.id, m.replyUntil);
    this.records.enqueue(id, "bound", "已绑定 Queen。你可以在这里直接交办工作。");
    this.flush(link);
  }

  private currentQuestion(conversation: string, view: QuestionView) {
    const work = this.conversations.work.channelWork(conversation, view.work);
    const current = work?.questions[0];
    return (
      work?.runId === view.run &&
      !work.stopping &&
      work.state === "asking" &&
      current?.id === view.question &&
      JSON.stringify(current.parts[0].options) === JSON.stringify(view.options)
    );
  }

  private liveProgress(conversation: string, id: string, run: string) {
    const work = this.conversations.work.channelWork(conversation, id);
    return work?.runId === run && work.state === "working" && !work.stopping;
  }

  private async answer(conversation: string, view: QuestionView, index: number) {
    const answer = view.options[index - 1];
    if (!answer) return "请回复列表中的选项编号";
    if (!this.currentQuestion(conversation, view)) return "此问题已处理或已过期";
    try {
      await this.conversations.work.act(
        view.work,
        "answer",
        {
          runId: view.run,
          question: view.question,
          answers: [answer],
          operationId: "choice/" + view.token
        },
        conversation
      );
      return "已选择第 " + String(index) + " 项";
    } catch (error) {
      if (error instanceof RequestInputError) return "此问题已处理或已过期";
      throw error;
    }
  }

  private refresh(link: Link, id?: string) {
    const origin = link.binding?.conversation;
    if (!origin || !link.provider.workCards || link.stop.signal.aborted) return;
    if (id) {
      const work = this.conversations.work.channelWork(origin, id);
      const last = work?.steps.at(-1);
      if (work?.state === "working" && last?.what === "progress" && last.runId === work.runId) {
        this.records.enqueueParts(
          origin,
          "progress/" + work.id + "/" + work.runId,
          [
            {
              text: progressText(work.title, last),
              view: { kind: "progress", work: id, run: work.runId, initial: work.stepCount }
            }
          ],
          id
        );
      }
    }
    for (const { sequence, message, view } of this.records.activeViews(origin, id)) {
      const work = this.conversations.work.channelWork(origin, view.work);
      if (view.kind === "question") {
        if (!this.currentQuestion(origin, view)) {
          const answered =
            work?.runId === view.run && !work.stopping && !["stopped", "failed"].includes(work.state);
          this.records.edit(
            origin,
            sequence,
            message,
            "closed",
            view.title + "\n" + (answered ? "已答复" : "问题已结束"),
            true
          );
        }
        continue;
      }
      const last = work?.steps.at(-1);
      if (!work || work.runId !== view.run || ["done", "stopped", "failed"].includes(work.state)) {
        const label =
          work?.runId !== view.run
            ? "本次执行已结束"
            : work.state === "done"
              ? "已完成"
              : work.state === "stopped"
                ? "已停止"
                : "未完成";
        this.records.edit(
          origin,
          sequence,
          message,
          "closed",
          chatText(work?.title ?? "后台工作") + " · " + label,
          true
        );
      } else if (
        work.stepCount > view.initial &&
        last &&
        ["progress", "asking", "answered"].includes(last.what)
      ) {
        const body =
          last.what === "progress"
            ? progressText(work.title, last)
            : chatText(work.title) + " · " + (last.what === "asking" ? "等待答复" : "继续处理");
        this.records.edit(origin, sequence, message, String(work.stepCount), body, false);
      }
    }
  }

  private watch(link: Link, brain: Brain) {
    link.brain = brain;
    const record = (event: BrainEvent) => {
      if (event.type !== "settled" && event.type !== "work-notice" && event.type !== "external-notice")
        return;
      try {
        this.collect(link, brain.history(), event);
        completed();
        this.flush(link);
      } catch (error) {
        link.problem = channelProblem(error, "回报未能入队，请检查本机存储");
      }
    };
    brain.on("event", record);
    const completed = (id?: string) => {
      try {
        if (id) this.refresh(link, id);
        if (link.pending)
          for (const [key, check] of link.pending) if (!id || key.startsWith(id + "/")) check();
        this.flush(link);
      } catch (error) {
        link.problem = channelProblem(error, "回报未能入队，请检查本机存储");
      }
    };
    this.conversations.on("work", completed);
    link.detach = () => {
      brain.off("event", record);
      this.conversations.off("work", completed);
    };
    const history = brain.history();
    for (const e of history)
      if (e.type === "work-notice" || e.type === "external-notice" || e.type === "settled")
        this.collect(link, history, e);
    this.refresh(link);
    completed();
  }

  private collect(link: Link, history: KeptEvent[], event: Source) {
    const b = link.binding;
    if (!b || link.stop.signal.aborted) return;
    let body: string;
    let work: string | undefined;
    let files: Attachment[] = [];
    let notice = event.id;
    if (event.type === "external-notice") body = event.text;
    else if (event.type === "work-notice") {
      if (event.replyVia && event.replyVia !== "channel") return;
      work = event.workId;
      body = event.text;
      if (event.question && event.replyVia === "channel") {
        const active = this.conversations.work.channelWork(b.conversation, work);
        const current = active?.questions.find((q) => q.id === event.question);
        if (!current || active?.runId !== event.runId || active.stopping) return;
        const options = event.options ?? current.parts[0].options;
        if (options?.length) {
          this.records.enqueueParts(
            b.conversation,
            notice,
            questionParts(link.provider, body, { work, run: event.runId, question: event.question, options }),
            work
          );
          return;
        }
      }
      if (event.replyVia === "channel" && !event.localOnly)
        files = (event.files ?? []).map((file) => ({ archive: event.workId, file, original: false }));
      else if (event.files?.length) body += "\n文件请在桌面「产出」查看。";
    } else {
      if (event.stopped) return;
      const request = history.find((e) => e.id === event.id && e.type === "message");
      if (request?.type !== "message") return;
      const from = request.source;
      if (from.from === "external" || (from.from === "owner" && from.via !== "channel")) return;
      if (from.from === "node" && from.replyVia && from.replyVia !== "channel") return;
      if (from.from === "node") work = from.workId;
      const entries = history.filter((e) => e.id === event.id && e.seq < event.seq);
      let start = 0;
      for (const [i, e] of entries.entries()) if (e.type === "retry") start = i;
      const turn = entries.slice(start);
      const failed = turn.some((e) => e.type === "error");
      body = failed ? "本轮处理失败，请在桌面检查。" : replyOf(turn, event.id).trim();
      if (!failed && from.from === "owner") files = event.selection?.attachments ?? [];
      if (!failed && from.from === "node" && from.replyVia === "channel") {
        for (const d of from.deliveries ?? []) {
          const card = this.conversations.workCard(d.workId);
          const version = card?.versions[d.version - 1];
          if (card?.origin !== b.conversation || !version || version.runId !== d.runId) continue;
          if (!d.files) {
            this.pendingFiles(link, d.workId, d.runId, d.version);
            continue;
          }
          for (const file of version.files)
            if (d.files.some((f) => f.id === file.id))
              files.push({ archive: d.workId, file, original: false });
        }
      }
      if (turn[0]?.type === "retry") notice += "/" + String(turn[0].seq);
    }
    if (event.type !== "external-notice") {
      this.records.enqueueParts(
        b.conversation,
        notice,
        privateParts(link.provider, body, files, link.canUpload),
        work
      );
      return;
    }
    if (!body) return;
    const chars = Array.from(body);
    if (chars.length > link.provider.limit)
      body = chars.slice(0, link.provider.limit - 32).join("") + "…\n全文请在桌面查看。";
    this.records.enqueue(b.conversation, notice, body, work);
  }

  /** Late node files have their own receipt. The report itself has already been queued. */
  private pendingFiles(link: Link, work: string, run: string, version: number) {
    const b = link.binding;
    if (!b || !link.provider.sendFile) return;
    const key = work + "/" + run;
    const pending = (link.pending ??= new Map());
    pending.set(key, () => {
      const card = this.conversations.workCard(work);
      const item = card?.versions[version - 1];
      if (card?.origin !== b.conversation || item?.runId !== run || !("pending" in item && item.pending)) {
        if (card?.origin === b.conversation && item?.runId === run) {
          const files = item.files.map((file) => ({ archive: work, file, original: false }));
          this.records.enqueueParts(
            b.conversation,
            "node-files/" + key,
            privateParts(link.provider, "", files, link.canUpload),
            work
          );
        }
        pending.delete(key);
      }
    });
  }

  /** Program notices may be enqueued directly in the same transaction as their source. */
  flushNotices() {
    for (const link of this.links.values()) this.flush(link);
  }

  private flush(link: Link) {
    if (!link.binding || !link.send || link.stop.signal.aborted) return;
    if (link.sending) {
      link.again = true;
      return;
    }
    const address = link.binding;
    link.sending = (async () => {
      while (link.send && !link.stop.signal.aborted) {
        const row = this.records.claim(address.conversation);
        if (!row) break;
        if (row.wait !== undefined) {
          try {
            await delay(row.wait, undefined, { signal: link.stop.signal });
          } catch (error) {
            if (!(error instanceof Error && error.name === "AbortError")) throw error;
          }
          continue;
        }
        let outcome: Outcome;
        try {
          if (row.view?.kind === "question" && !this.currentQuestion(address.conversation, row.view)) {
            outcome = { state: "expired" };
          } else if (
            row.view?.kind === "progress" &&
            !this.liveProgress(address.conversation, row.view.work, row.view.run)
          ) {
            outcome = { state: "expired" };
          } else if (row.attachment) {
            const send = link.provider.sendFile;
            const keys = link.keys;
            if (!send || !keys || link.canUpload === false) throw new Rejected("无法发送文件");
            const { archive, file, original } = row.attachment;
            const copy = await deliveryFile(this.groupService.home, archive, file);
            link.stop.signal.throwIfAborted();
            outcome = await send({ keys, network: this.transport, signal: link.stop.signal }, address, {
              name: file.name,
              bytes: copy.bytes,
              mimeType: copy.file.mimeType,
              original,
              caption: String(row.body)
            });
          } else if (row.group) {
            if (!link.groups) throw new Rejected("此通道不支持群回复");
            outcome = await link.groups.reply(row.group, String(row.body), link.stop.signal);
          } else
            outcome = await link.send(
              address,
              String(row.body),
              link.stop.signal,
              (limit) => this.records.reserveReply(address.conversation, row.sequence, limit),
              row.view?.kind === "question" && row.view.continuation ? undefined : row.view
            );
        } catch (error) {
          outcome =
            error instanceof RetryLater
              ? unsent(error)
              : {
                  state:
                    error instanceof Rejected || error instanceof RequestInputError ? "failed" : "unknown"
                };
        }
        this.records.finish(row.sequence, row.attempt, outcome);
        if (outcome.state === "sent" && (row.view?.kind === "question" || row.view?.kind === "progress"))
          this.refresh(link, row.view.work);
      }
    })()
      .catch((error: unknown) => {
        link.problem = channelProblem(error, "回报待核对，请检查本机存储");
      })
      .finally(() => {
        link.sending = undefined;
        if (link.again) {
          link.again = false;
          this.flush(link);
        }
      });
  }

  async revoke(id: string, session: unknown) {
    const link = this.links.get(id);
    if (!link || session !== link.id) throw new RequestInputError("绑定状态已变化，请刷新");
    if (link.binding) {
      this.records.revoke(link.binding.conversation);
      this.conversations.setChannel(link.binding.conversation, undefined);
    }
    this.links.delete(id);
    await this.stop(link);
    if (link.binding) {
      try {
        await this.store.delete(keyName(link.binding.conversation));
      } catch {
        throw new RequestInputError("绑定已撤销，本机凭据清理失败");
      }
    }
    return this.list();
  }

  private async stop(link: Link) {
    link.stop.abort();
    clearTimeout(link.timer);
    link.detach?.();
    await Promise.allSettled([link.running, link.sending, link.bindingNow, link.groups?.close()]);
  }

  async close() {
    await Promise.all(Array.from(this.links.values(), (link) => this.stop(link)));
    this.links.clear();
    this.exhausted.clear();
    await this.transport.close?.();
  }
}
