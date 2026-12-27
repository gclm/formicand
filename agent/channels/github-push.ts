import { randomBytes, randomUUID } from "node:crypto";
import { portFrom } from "../../src/kit/link/listener.js";
import { RequestInputError } from "../../src/kit/request-input-error.js";
import type { SecretStore } from "../secrets.js";
import { GitHubDenied, GitHubLimit, GitHubSignedOut, type GitHubApi, type Repository } from "./github-api.js";
import type { Hook, HookRecords, RetiredHook } from "./github-hook-records.js";
import { channelProblem } from "./transport.js";
import { GitHubWebhookServer, webhookPath, type Receiver, type WebhookEvent } from "./github-webhook.js";

const minute = 60_000;
const testWindow = 30_000;
const heartbeat = 5 * minute;
const permission =
  "请到 GitHub 的应用安装设置中同意 Webhooks 读写权限，确认有权管理此仓库的 Webhooks 后重新测试。";
const storeName = (h: Hook) => "github-webhook-" + h.key;

export function publicAddress(input: string) {
  const value = input.trim();
  if (!value) return "";
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    !/^https:\/\//i.test(value) ||
    /[\s\\?#@]/u.test(value) ||
    url.username ||
    url.password ||
    (url.pathname !== "/" && url.pathname !== webhookPath) ||
    /(^|\.)localhost\.?$|^127\.|^\[::1\]$|^0\.0\.0\.0$/i.test(url.hostname)
  )
    throw new RequestInputError("请填写公网 HTTPS 地址，只填写协议、域名和可选端口。");
  return url.origin;
}

interface Live {
  hook: Hook;
  secret?: string;
  active: boolean;
  deadline?: number;
  next: number;
  problem?: string;
}

interface Options {
  api: GitHubApi;
  records: HookRecords;
  store: SecretStore;
  now(): number;
  request<T>(action: (access: string, signal: AbortSignal) => Promise<T>): Promise<T>;
  onFailure(error: GitHubLimit | GitHubSignedOut): void;
  wake(repo: number): void;
}

/** One loopback listener, independent registration and reachability per subscribed repository.
 * HTTP callbacks commit synchronously, never behind the account's potentially long model/REST queue.
 */
export class GitHubPush {
  private readonly server = new GitHubWebhookServer((id) => this.lookup(id));
  private readonly live = new Map<number, Live>();
  private readonly blocked: Map<number, string>;
  private readonly warnings = new Set<string>();
  private registering?: Live;
  private address: string;
  private readonly port = portFrom(process.env, "FORMICAND_AGENT_GITHUB_WEBHOOK_PORT", 47823);

  constructor(private readonly options: Options) {
    this.address = options.records.address();
    this.blocked = options.records.problems();
    for (const hook of options.records.hooks()) this.live.set(hook.repo, { hook, active: false, next: 0 });
  }

  status() {
    const live = Array.from(this.live.values());
    const active = live.filter((l) => l.active).length;
    const problems = [...this.blocked.values(), ...live.flatMap((l) => (l.problem ? [l.problem] : []))];
    return {
      address: this.address,
      path: webhookPath,
      port: this.server.port ?? this.port,
      active,
      waiting: live.some((l) => !l.active && !l.problem && l.deadline !== undefined),
      problem: problems.join(" "),
      warning: [
        ...this.warnings,
        ...this.options.records
          .retired()
          .map(
            (h) =>
              `未能确认推送已删除，请到 ${h.full_name} → Settings → Webhooks 核对并删除 Queen 的 #${h.id}。`
          )
      ].join(" ")
    };
  }

  active(repo: number) {
    return this.live.get(repo)?.active === true;
  }

  due(repo: number) {
    if (!this.address || this.blocked.has(repo)) return false;
    const live = this.live.get(repo);
    return !live || (live.deadline ?? live.next) <= this.options.now();
  }

  private lookup(id: number): Receiver | undefined {
    const hooks = Array.from(this.live.values());
    const live =
      hooks.find((l) => l.hook.id === id) ?? this.registering ?? hooks.find((l) => l.hook.id === null);
    if (!live?.secret || (live.hook.id !== null && live.hook.id !== id)) return;
    return {
      repo: live.hook.repo,
      secret: live.secret,
      url: live.hook.address + webhookPath,
      receive: (id, delivery, data) => this.receive(live, id, delivery, data)
    };
  }

  private receive(live: Live, id: number, delivery: string, data: WebhookEvent) {
    const { records, wake } = this.options;
    const now = this.options.now();
    const h = live.hook;
    if (!h.verified && (!data.ping || !live.deadline || now > live.deadline)) return false;
    const confirmed = data.ping ? { ...h, id, verified: 1 } : h;
    if (!records.accept(confirmed, delivery, data, now)) return true;
    if (!data.ping) {
      wake(h.repo);
      return true;
    }
    // GitHub can deliver the creation ping before returning the POST response.
    live.hook = confirmed;
    live.deadline = undefined;
    live.next = now + heartbeat;
    live.problem = undefined;
    live.active = true;
    return true;
  }

  private offline(live: Live, reason: string) {
    live.active = false;
    live.deadline = undefined;
    live.next = this.options.now() + minute;
    live.problem = live.hook.full_name + " " + reason + " 已改为每分钟查询。";
  }

  // Reopening Queen must not send more private events to an address that failed the initial test.
  private async block(repo: Repository, reason: string) {
    await this.detach(repo.id);
    const message = repo.full_name + " " + reason + " 已改为每分钟查询。";
    this.blocked.set(repo.id, message);
    this.options.records.block(repo.id, message);
    if (!this.live.size) await this.server.close();
  }

  /** Caller serializes this with repo settings, login, token refresh and scans. Never wait for a ping here. */
  async maintain(repo: Repository, signal: AbortSignal) {
    if (!this.due(repo.id)) return;
    let live = this.live.get(repo.id);
    if (live?.deadline !== undefined) {
      if (live.hook.verified) {
        this.offline(live, "未收到推送探测，请检查公网地址和隧道。");
      } else {
        const lost =
          live.hook.id === null ? "未取得 Webhook 编号，请到该仓库 Settings → Webhooks 核对创建情况。" : "";
        await this.block(
          repo,
          "30 秒内未收到签名正确的测试请求。" + lost + "请检查公网地址和转发后重新测试。"
        );
      }
      return;
    }
    try {
      await this.server.listen(this.port);
    } catch (error) {
      const reason = channelProblem(error, `无法监听推送端口 ${this.port}，请检查端口占用。`);
      if (live) this.offline(live, reason);
      else this.blocked.set(repo.id, repo.full_name + " " + reason + " 已改为每分钟查询。");
      return;
    }
    signal.throwIfAborted();
    try {
      if (!live) {
        await this.register(repo, signal);
        return;
      }
      const { store, records, request, api } = this.options;
      const h = live.hook;
      if (repo.full_name !== h.full_name) {
        h.full_name = repo.full_name;
        records.save(h);
      }
      live.secret ??= await store.get(storeName(h));
      if (!live.secret) {
        await this.block(repo, "推送密钥不可用，请重新测试。");
        return;
      }
      signal.throwIfAborted();
      const id = h.id;
      live.deadline = h.verified ? this.options.now() + testWindow : h.started + testWindow;
      if (id !== null && live.deadline > this.options.now())
        await request((token, stop) => api.pingHook(token, repo, id, stop));
    } catch (error) {
      if (signal.aborted) throw error;
      live = this.live.get(repo.id);
      if (live?.hook.verified && live.deadline === undefined && live.active) return;
      if (error instanceof GitHubLimit || error instanceof GitHubSignedOut) {
        if (live && live.hook.id === null) await this.detach(repo.id);
        else if (live) this.offline(live, "推送探测暂时不可用。");
        throw error;
      }
      const denied = error instanceof GitHubDenied;
      const reason =
        denied && error.status === 404
          ? "无法访问仓库的 Webhook，请检查权限。若已手动删除，请停用后重新启用推送。"
          : denied
            ? permission
            : "无法测试推送，请检查网络和本机存储。";
      if (live?.hook.verified) this.offline(live, reason);
      // If the create response was lost, the signed creation ping can still prove ownership.
      else if (!live || denied || live.hook.id !== null) await this.block(repo, reason);
    }
  }

  private async register(repo: Repository, signal: AbortSignal) {
    const { api, store, records, now, request } = this.options;
    const secret = randomBytes(32).toString("hex");
    const hook: Hook = {
      repo: repo.id,
      full_name: repo.full_name,
      key: randomUUID(),
      id: null,
      address: this.address,
      started: now(),
      verified: 0
    };
    await store.set(storeName(hook), secret);
    const live: Live = { hook, secret, active: false, next: 0, deadline: hook.started + testWindow };
    this.live.set(repo.id, live);
    records.save(hook);
    this.registering = live;
    try {
      signal.throwIfAborted();
      const id = await request((token, stop) =>
        api.createHook(token, repo, hook.address + webhookPath, secret, stop)
      );
      if (live.hook.id !== null && live.hook.id !== id) throw new Error("GitHub webhook 编号不一致");
      live.hook.id = id;
      records.save(live.hook);
    } finally {
      this.registering = undefined;
    }
  }

  async configure(address: string) {
    if (address !== this.address) {
      await this.close();
      for (const repo of this.live.keys()) await this.remove(repo);
      this.options.records.setAddress(address);
      this.address = address;
    } else {
      for (const live of this.live.values()) {
        if (live.hook.verified) {
          live.deadline = undefined;
          live.next = 0;
        }
      }
    }
    this.options.records.resetProblems();
    this.blocked.clear();
  }

  async remove(repo: number) {
    const hook = this.live.get(repo)?.hook;
    await this.detach(repo);
    if (hook && hook.id === null)
      this.warnings.add(
        `未取得 ${hook.full_name} 的 Webhook 编号，请到该仓库 Settings → Webhooks 核对。仅删除确认由 Queen 创建的条目。`
      );
  }

  async retryCleanup() {
    for (const h of this.options.records.retired()) await this.deleteRetired(h);
  }

  private async deleteRetired(h: RetiredHook) {
    const { records, api, request, onFailure } = this.options;
    try {
      const gone = await request((token, signal) =>
        api.deleteHook(token, { id: h.repo, full_name: h.full_name }, h.id, signal)
      );
      if (gone) records.removed(h.id);
    } catch (error) {
      // The persisted id remains visible until GitHub confirms removal or absence.
      if (error instanceof GitHubLimit || error instanceof GitHubSignedOut) onFailure(error);
    }
  }

  private async detach(repo: number) {
    this.blocked.delete(repo);
    const live = this.live.get(repo);
    if (!live) return;
    const h = live.hook;
    const { records, store } = this.options;
    records.retire(h);
    this.live.delete(repo);
    if (h.id !== null) await this.deleteRetired({ ...h, id: h.id });
    try {
      await store.delete(storeName(h));
    } catch (error) {
      this.warnings.add(
        h.full_name + " " + channelProblem(error, "本机推送密钥未能清除，请检查本机密钥存储。")
      );
    }
    if (!this.live.size) await this.server.close();
  }

  async close() {
    for (const live of this.live.values()) {
      live.secret = undefined;
      live.active = false;
      live.next = 0;
      live.deadline = undefined;
    }
    await this.server.close();
  }
}
