import { randomUUID } from "node:crypto";
import { clarify, GitHubRouting, repairRequest } from "./github-routing.js";
import { GitHubPush, publicAddress } from "./github-push.js";
import type { OwnerMessage } from "../brain/inbox.js";
import { z } from "zod";
import { RequestInputError } from "../../src/kit/request-input-error.js";
import type { Conversations } from "../conversations.js";
import type { Nodes } from "../nodes.js";
import type { SecretStore } from "../secrets.js";
import type { Channels } from "./hub.js";
import { channelProblem, network, type Network } from "./transport.js";
import {
  GitHubApi,
  GitHubDenied,
  GitHubLimit,
  GitHubSignedOut,
  GitHubUnauthorized,
  credentials,
  type GitHubCredentials,
  type GitHubItem,
  type Repository
} from "./github-api.js";
import type { GitHubRecords, GitHubAccount, Subscription } from "./github-records.js";

const secret = "channel-github";
const interval = 60_000;
const pushSettings = z.strictObject({ session: z.uuid(), address: z.string().max(512) });
const newSchedule = () => ({ lastScan: -Infinity, checks: 0, signal: 0, retry: 0 });
type Schedule = ReturnType<typeof newSchedule>;
const mapping = z.strictObject({
  session: z.uuid(),
  repository: z.number().int().positive(),
  enabled: z.boolean(),
  automatic: z.boolean().optional(),
  target: z.strictObject({ computer: z.string().min(1), project: z.string().min(1) }).optional()
});
type Challenge = Awaited<ReturnType<GitHubApi["device"]>> & {
  id: string;
  next: number;
  grant?: GitHubCredentials;
};

interface Options {
  home: string;
  records: GitHubRecords;
  conversations: Conversations;
  channels: Channels;
  store: SecretStore;
  nodes: Nodes;
  network?: Network;
  clientId?: string;
  appSlug?: string;
  now?: () => number;
}

/** A GitHub account is a source of notifications. It never has an owner chat adapter. */
export class GitHub {
  private readonly client: string;
  private readonly now: () => number;
  private readonly api: GitHubApi;
  private readonly routing: GitHubRouting;
  private readonly records: GitHubRecords;
  private account?: GitHubAccount;
  private token?: GitHubCredentials;
  private saveAt?: number;
  private challenge?: Challenge;
  private problem?: string;
  private readonly due = new Map<number, Schedule>();
  private readonly push: GitHubPush;
  private readonly issues = new Map<number, string>();
  private available?: Map<number, Repository>;
  private refreshListAt = 0;
  private pending = false;
  private cleanupOnOpen = false;
  private timer?: NodeJS.Timeout;
  private stop = new AbortController();
  private closed = false;
  private queued = Promise.resolve();
  private ticking = false;

  constructor(private readonly options: Options) {
    this.client = options.clientId?.trim() ?? "";
    this.now = options.now ?? Date.now;
    this.api = new GitHubApi(options.network ?? network, this.now, (until) => this.pause(until));
    this.records = options.records;
    this.push = new GitHubPush({
      api: this.api,
      records: this.records.hooks,
      store: options.store,
      now: this.now,
      request: (action) => this.authenticated((token) => action(token, this.stop.signal)),
      onFailure: (error) => this.failure(error),
      wake: (repo) => {
        const schedule = this.due.get(repo);
        if (schedule) schedule.signal = 0;
      }
    });
    this.routing = new GitHubRouting({ ...options, api: this.api, now: this.now });
  }

  async open() {
    this.account = this.records.account();
    this.routing.recover();
    if (this.account) this.restore();
    if (this.account && !this.account.expired && this.account.client === this.client) {
      try {
        const raw = await this.options.store.get(secret);
        if (raw) this.token = credentials.parse(JSON.parse(raw));
      } catch (error) {
        this.problem = channelProblem(error, "无法读取 GitHub 凭据，请重新登录");
      }
    }
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref();
    this.tick();
  }

  private restore() {
    if (this.account) this.options.conversations.setChannel(this.account.conversation, "github");
    this.cleanupOnOpen = true;
    this.due.clear();
    for (const repo of this.records.subscriptions()) this.due.set(repo.id, newSchedule());
    this.pending = true;
    this.available = undefined;
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    this.stop.abort();
    await this.queued;
    await this.push.close();
    this.token = undefined;
    this.challenge = undefined;
  }

  private serial<T>(action: () => Promise<T>) {
    const run = this.queued.then(async () => {
      if (this.closed) throw new RequestInputError("Queen 正在关闭");
      return action();
    });
    this.queued = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  status() {
    const account = this.account;
    const device = this.challenge;
    const configured = Boolean(this.client);
    const count = this.due.size;
    const push = this.push.status();
    const mode = push.active
      ? push.active === count
        ? "推送中"
        : "部分推送中"
      : push.waiting
        ? "等待测试请求"
        : "定时查询中";
    const paused = account && account.pause > this.now();
    const connected = Boolean(account && this.token && !device);
    const status = !configured
      ? "未配置"
      : device
        ? "等待授权"
        : !account
          ? (this.problem ?? "未登录")
          : !this.token
            ? "请重新登录"
            : paused
              ? "等待限流解除"
              : this.problem || this.issues.size
                ? "需要检查"
                : count
                  ? mode
                  : "已登录";
    const overview = push.active
      ? `${push.active} 个仓库已启用推送，每 15 分钟补查一次。${push.active < count ? "其余仓库每分钟查询。" : ""}`
      : push.waiting
        ? "正在等待 GitHub 的测试请求，期间每分钟查询。"
        : "每分钟检查一次。";
    const hint = !configured
      ? "尚未配置 GitHub App Client ID。"
      : device
        ? "在 GitHub 授权页输入下方登录码，核对应用名称和权限后授权。请勿转发登录码。"
        : paused
          ? `GitHub 限流，将在 ${new Date(account.pause).toLocaleString()} 后重试。`
          : (this.problem ??
            (account && !connected
              ? "登录已失效，请重新登录 GitHub。"
              : (this.issues.values().next().value ??
                (connected
                  ? `${account?.login} · 已选 ${count} 个仓库。${overview}通知发到「GitHub」对话和已绑定的私聊。`
                  : "登录后选择已安装 GitHub App 的仓库，接收 Issue 和 PR 更新。"))));
    return {
      id: "github",
      name: "GitHub",
      status,
      hint: [hint, push.problem, push.warning].filter(Boolean).join(" "),
      push,
      configured,
      connected,
      session: device?.id ?? account?.session,
      conversation: account?.conversation,
      code: device?.code,
      expires: device?.expires,
      account: account?.login,
      selected: count
    };
  }

  private ensureSession(session: unknown) {
    if (!this.account || session !== this.account.session || this.challenge)
      throw new RequestInputError("GitHub 登录状态已变化，请刷新");
    return this.account;
  }

  login(session: unknown) {
    return this.serial(async () => {
      if (!this.client) throw new RequestInputError("尚未配置 GitHub App Client ID");
      if (this.challenge || this.token || session !== this.account?.session)
        throw new RequestInputError("GitHub 登录状态已变化，请刷新");
      this.problem = undefined;
      const code = await this.safe(() => this.api.device(this.client, this.stop.signal));
      this.challenge = { ...code, id: randomUUID(), next: this.now() + code.interval };
    });
  }

  async revoke(session: unknown) {
    if (!session || session !== this.status().session)
      throw new RequestInputError("GitHub 登录状态已变化，请刷新");
    this.stop.abort();
    await this.serial(async () => {
      this.stop = new AbortController();
      if (this.challenge?.id === session) {
        this.challenge = undefined;
        this.problem = undefined;
        return;
      }
      const account = this.ensureSession(session);
      await this.push.configure("");
      try {
        await this.options.store.delete(secret);
        this.records.unsubscribe();
      } catch {
        throw new RequestInputError("未能清除 GitHub 连接，请检查本机存储后重试");
      }
      this.account = undefined;
      this.options.conversations.setChannel(account.conversation, undefined);
      this.token = undefined;
      this.saveAt = undefined;
      this.available = undefined;
      this.issues.clear();
      this.due.clear();
      this.pending = false;
      this.problem = undefined;
    });
  }

  private async safe<T>(operation: () => Promise<T>) {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof RequestInputError) throw error;
      if (!this.stop.signal.aborted) this.failure(error);
      throw new RequestInputError(this.problem ?? "GitHub 请求未完成，请重试");
    }
  }

  private pause(until: number) {
    if (this.account && until > this.account.pause) {
      this.records.pause(until);
      this.account.pause = until;
    }
    if (this.challenge) this.challenge.next = Math.max(this.challenge.next, until);
  }

  private failure(error: unknown) {
    if (error instanceof GitHubLimit) {
      this.pause(error.until);
      this.problem = "GitHub 暂时限流，请稍后重试";
    } else if (error instanceof GitHubSignedOut) {
      if (this.account && !this.challenge) {
        this.records.expire();
        this.saveAt = undefined;
        this.token = undefined;
        void this.push.close();
      }
      this.challenge = undefined;
      this.problem = error.message || "登录已失效，请重新登录 GitHub。";
    } else {
      this.problem =
        error instanceof GitHubDenied
          ? "无法访问 GitHub，请检查应用安装和仓库权限。"
          : "GitHub 连接失败，请检查网络、应用配置和本机存储。";
    }
  }

  private async authorize(device: Challenge) {
    if (this.now() >= device.expires) throw new GitHubSignedOut("登录码已失效，请重新登录");
    device.next = this.now() + device.interval;
    const signal = this.stop.signal;
    const result = device.grant ?? (await this.api.authorize(this.client, device.device, signal));
    if (result === "pending" || result === "slow") {
      if (result === "slow") device.interval += 5000;
      device.next = this.now() + device.interval;
      return;
    }
    device.grant = result;
    const user = await this.api.user(result.access, signal);
    signal.throwIfAborted();
    if (this.account && this.account.user !== user.id)
      throw new GitHubSignedOut("登录账号与原账号不同，请先断开原账号。");
    const conversation =
      this.account?.conversation ?? (await this.options.conversations.createChannel("GitHub")).id;
    signal.throwIfAborted();
    const account = {
      session: randomUUID(),
      client: this.client,
      user: user.id,
      login: user.login,
      conversation,
      expired: 0,
      pause: 0
    };
    await this.options.store.set(secret, JSON.stringify(result));
    try {
      signal.throwIfAborted();
      this.records.connect(account);
    } catch (error) {
      await this.options.store.delete(secret);
      throw error;
    }
    this.account = account;
    this.token = result;
    this.challenge = undefined;
    this.problem = undefined;
    this.restore();
  }

  // GitHub consumes a refresh token once. Keep the new pair in memory until storage catches up.
  private async saveToken() {
    if (!this.token) return;
    this.saveAt = this.now() + interval;
    await this.options.store.set(secret, JSON.stringify(this.token));
    this.saveAt = undefined;
    this.problem = undefined;
  }

  /** Refresh once under the same lock as polling and settings. Rotated tokens must be saved together. */
  private async authenticated<T>(request: (access: string) => Promise<T>) {
    if (!this.token || !this.account) throw new GitHubSignedOut();
    if (this.now() < this.account.pause) throw new GitHubLimit(this.account.pause);
    if (this.saveAt !== undefined) await this.saveToken();
    if (!this.token.expires || this.token.expires > this.now() + interval) {
      try {
        return await request(this.token.access);
      } catch (error) {
        if (!(error instanceof GitHubUnauthorized)) throw error;
      }
    }
    this.token = await this.api.refresh(this.client, this.token, this.stop.signal);
    await this.saveToken();
    return request(this.token.access);
  }

  private async refreshList() {
    const repos = await this.authenticated((token) => this.api.repositories(token, this.stop.signal));
    this.stop.signal.throwIfAborted();
    this.available = repos;
    this.refreshListAt = this.now() + 15 * interval;
    return repos;
  }

  repositories(session: unknown) {
    return this.serial(async () => {
      const account = this.ensureSession(session);
      const repos = await this.safe(() => this.refreshList());
      this.problem = undefined;
      const selected = new Map(this.records.subscriptions().map((r) => [r.id, r]));
      const list = new Map<number, Repository>([...selected, ...repos]);
      const repositories = Array.from(list.values(), (repo) => {
        const sub = selected.get(repo.id);
        return {
          id: repo.id,
          name: repo.full_name,
          enabled: Boolean(sub),
          available: repos.has(repo.id),
          ...(sub?.project ? { automatic: this.records.routing.automatic(repo.id) } : {}),
          ...(sub?.computer && sub.project
            ? { target: { computer: sub.computer, project: sub.project } }
            : {})
        };
      });
      const targets = (await this.options.nodes.list()).flatMap((node) =>
        (node.projects ?? []).map((project) => ({
          computer: node.id,
          project: project.id,
          label: node.name + " · " + project.name
        }))
      );
      const slug = this.options.appSlug?.trim();
      const appSlug = slug && /^[a-z0-9][a-z0-9-]{0,99}$/i.test(slug) ? slug : undefined;
      return { session: account.session, repositories, targets, appSlug };
    });
  }

  configurePush(input: unknown) {
    return this.serial(async () => {
      const parsed = pushSettings.safeParse(input);
      if (!parsed.success) throw new RequestInputError("请填写有效的公网 HTTPS 地址");
      this.ensureSession(parsed.data.session);
      const address = publicAddress(parsed.data.address);
      if (address && !this.token) throw new RequestInputError("请重新登录 GitHub");
      if (this.token) await this.push.retryCleanup();
      await this.push.configure(address);
      for (const schedule of this.due.values()) schedule.retry = 0;
    });
  }

  configure(input: unknown) {
    return this.serial(async () => {
      const parsed = mapping.safeParse(input);
      if (!parsed.success) throw new RequestInputError("请选择有效的 GitHub 仓库和项目");
      const { session, repository, enabled, target } = parsed.data;
      this.ensureSession(session);
      if (!this.token) throw new RequestInputError("请重新登录 GitHub");
      if (!enabled) {
        await this.push.remove(repository);
        this.records.unsubscribe(repository);
        this.due.delete(repository);
        this.issues.delete(repository);
        return;
      }
      const repo = this.available?.get(repository);
      if (!repo) throw new RequestInputError("请刷新列表并选择有权访问的仓库");
      // An existing link can be switched to notifications only even if the computer has gone away.
      const existing = this.records.subscriptions().find((sub) => sub.id === repository);
      if (
        target &&
        !(
          parsed.data.automatic === false &&
          existing?.computer === target.computer &&
          existing.project === target.project
        )
      ) {
        const node = await this.options.nodes.find(target.computer);
        if (!node?.projects?.some((p) => p.id === target.project))
          throw new RequestInputError("目标电脑不在线或项目不可用");
      }
      this.stop.signal.throwIfAborted();
      const automatic =
        parsed.data.automatic ??
        (existing?.project ? this.records.routing.automatic(repository) : Boolean(target));
      this.records.subscribe(repo, this.now(), target, automatic);
      if (!this.due.has(repository)) this.due.set(repository, newSchedule());
    });
  }

  private async scan(repo: Subscription, access: string) {
    const signal = this.stop.signal;
    let newest = repo.watermark;
    let etag: string | null = null;
    const current = this.available?.get(repo.id);
    if (!current) throw new GitHubDenied();
    for (let page = 1; ; page++) {
      const result = await this.api.changes(
        access,
        current,
        page,
        signal,
        page === 1 && current.full_name === repo.full_name ? (repo.etag ?? undefined) : undefined
      );
      if (!result) return;
      if (page === 1) etag = result.etag;
      let older = false;
      for (const change of result.entries) {
        const updated = Date.parse(change.updated_at);
        if (updated < repo.watermark || updated <= repo.since) {
          older = true;
          continue;
        }
        newest = Math.max(newest, updated);
        const item = await this.api.item(
          access,
          current,
          change.number,
          Boolean(change.pull_request),
          signal
        );
        signal.throwIfAborted();
        if (Date.parse(item.updated_at) < updated) throw new Error("GitHub 详情尚未更新");
        this.pending = true;
        await this.routing.receive({ ...repo, full_name: current.full_name }, item, access, signal);
      }
      if (older || !result.more) break;
    }
    this.records.scanned({ ...repo, full_name: current.full_name }, newest, etag);
  }

  /** Invoked only for real owner turns. No model-facing tool or public approval endpoint. */
  reply(conversation: string, text: string, source: OwnerMessage["source"], approval: string) {
    const account = this.account;
    if (!account || source.via === "confirmation" || source.replyToWork) return;
    const channel = source.via === "channel";
    if (!channel && conversation !== account.conversation) return;
    const request = repairRequest(text);
    if (!request) return;
    if (
      channel &&
      !source.replyToNotice &&
      (!request.number || this.records.routing.numbered(request.number, request.name) === undefined)
    )
      return;
    return this.serial(async () => {
      if (this.account?.session !== account.session || this.challenge)
        return "GitHub 登录状态已改变，请确认当前账号。";
      const provider = channel ? this.records.boundProvider(conversation) : undefined;
      if (channel && !provider) return "私聊绑定已撤销，未派活。";
      const key = this.routing.resolve(request, source.replyToNotice);
      if (!key) return clarify(this.options.channels.replyTo(provider));
      const repo = this.records.subscriptions().find((r) => r.id === key.repo);
      if (!repo) return "该仓库已停止订阅。";
      try {
        const visible =
          this.available && this.refreshListAt > this.now() ? this.available : await this.refreshList();
        if (visible.get(repo.id)?.full_name !== repo.full_name)
          return "仓库访问权限或名称发生变化，请刷新仓库列表。";
        return await this.authenticated((token) =>
          this.routing.repair(key, token, repo, this.stop.signal, approval, provider)
        );
      } catch (error) {
        if (!this.stop.signal.aborted) this.failure(error);
        return "未能确认 GitHub 事项。" + (this.problem ?? "请稍后重试。");
      }
    });
  }

  private async drain() {
    this.routing.recover();
    this.options.channels.flushNotices();
    for (let notice = this.records.next(); notice && this.account; notice = this.records.next()) {
      this.stop.signal.throwIfAborted();
      const { brain } = await this.options.conversations.get(this.account.conversation);
      await brain.deliver(notice);
      this.records.delivered(notice.id);
    }
    this.pending = false;
  }

  private scanDue(id: number, schedule: Schedule) {
    return this.now() - schedule.lastScan >= (this.push.active(id) ? 15 : 1) * interval;
  }

  private ready(id: number, schedule: Schedule) {
    const now = this.now();
    return (
      schedule.retry <= now &&
      (schedule.signal <= now || schedule.checks <= now || this.scanDue(id, schedule) || this.push.due(id))
    );
  }

  private async receiveSignals(repo: Subscription, token: string) {
    const { hooks } = this.records;
    const signal = this.stop.signal;
    let failure: unknown;
    for (const hint of hooks.pending(repo.id)) {
      let item: GitHubItem;
      try {
        item = await this.api.item(token, repo, hint.number, hint.pull, signal);
      } catch (error) {
        if (signal.aborted || error instanceof GitHubUnauthorized || error instanceof GitHubLimit)
          throw error;
        // A transferred or removed item must not block all later hints or a pending PR in this repo.
        if (error instanceof GitHubDenied && error.status === 404)
          hooks.consumed(repo.id, hint.number, hint.through);
        else failure = error;
        continue;
      }
      signal.throwIfAborted();
      this.pending = true;
      await this.routing.receive(repo, item, token, signal);
      hooks.consumed(repo.id, hint.number, hint.through);
    }
    if (failure) throw failure;
  }

  private async pollRepository(repo: Subscription, schedule: Schedule) {
    const current = this.available?.get(repo.id);
    if (!current) throw new GitHubDenied();
    const target = { ...repo, full_name: current.full_name };
    await this.push.maintain(current, this.stop.signal);
    await this.authenticated(async (token) => {
      let failure: unknown;
      const remember = (error: unknown) => {
        if (this.stop.signal.aborted || error instanceof GitHubUnauthorized || error instanceof GitHubLimit)
          throw error;
        failure = error;
      };
      if (schedule.signal <= this.now()) {
        // Set this before the first await. A newer receipt can wake this repository again.
        schedule.signal = Infinity;
        try {
          await this.receiveSignals(target, token);
        } catch (error) {
          schedule.signal = 0;
          remember(error);
        }
      }
      if (this.scanDue(repo.id, schedule)) {
        try {
          await this.scan(repo, token);
          schedule.lastScan = this.now();
        } catch (error) {
          remember(error);
        }
      }
      if (schedule.checks <= this.now()) {
        const waiting = this.records.routing.waiting(repo.id);
        if (waiting.length) {
          this.pending = true;
          await this.routing.recheck(target, waiting, token, this.stop.signal);
        }
        schedule.checks = this.now() + interval;
      }
      if (failure) throw failure;
    });
  }

  private async poll() {
    if (!this.account || !this.token || this.challenge || this.account.pause > this.now()) return;
    if (this.account.pause) {
      this.account.pause = 0;
      this.records.pause(0);
      this.problem = undefined;
    }
    const ready = this.records.subscriptions().flatMap((repo) => {
      const schedule = this.due.get(repo.id);
      return schedule && this.ready(repo.id, schedule) ? [{ repo, schedule }] : [];
    });
    if (!ready.length) return;
    if (!this.available || this.refreshListAt <= this.now()) {
      try {
        await this.refreshList();
      } catch (error) {
        if (!(error instanceof GitHubLimit)) {
          for (const { schedule } of ready) schedule.retry = this.now() + interval;
        }
        throw error;
      }
    }
    for (const { repo, schedule } of ready) {
      this.stop.signal.throwIfAborted();
      try {
        await this.pollRepository(repo, schedule);
        this.issues.delete(repo.id);
        this.problem = undefined;
      } catch (error) {
        if (error instanceof GitHubLimit || error instanceof GitHubSignedOut || this.stop.signal.aborted) {
          throw error;
        }
        schedule.retry = this.now() + interval;
        this.issues.set(
          repo.id,
          repo.full_name +
            (error instanceof GitHubDenied ? " 无权访问，请检查应用安装和权限。" : " 查询失败，稍后重试。")
        );
      }
    }
  }

  private tick() {
    if (this.closed || this.ticking || (!this.account && !this.challenge)) return;
    const now = this.now();
    const ready = this.challenge
      ? now >= Math.min(this.challenge.next, this.challenge.expires)
      : this.token &&
        this.account &&
        now >= this.account.pause &&
        (this.cleanupOnOpen ||
          this.account.pause ||
          [...this.due].some(([id, schedule]) => this.ready(id, schedule)));
    if (!ready && !this.pending && (this.saveAt === undefined || now < this.saveAt)) return;
    this.ticking = true;
    void this.serial(async () => {
      try {
        if (this.saveAt !== undefined && this.now() >= this.saveAt) await this.saveToken();
        if (this.challenge) {
          if (this.now() >= Math.min(this.challenge.next, this.challenge.expires))
            await this.authorize(this.challenge);
        } else if (ready) {
          if (this.cleanupOnOpen) {
            this.cleanupOnOpen = false;
            await this.push.retryCleanup();
          }
          await this.poll();
        }
      } catch (error) {
        if (!this.stop.signal.aborted) this.failure(error);
      }
      if (this.pending && this.account && !this.stop.signal.aborted) await this.drain();
    })
      .catch((error: unknown) => {
        if (!this.closed) this.problem = channelProblem(error, "GitHub 通知未能保存，请检查本机存储");
      })
      .finally(() => {
        this.ticking = false;
      });
  }
}
