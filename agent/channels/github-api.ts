import { z } from "zod";
import type { Network } from "./transport.js";

const api = "https://api.github.com";
const login = "https://github.com/login";
const positive = z.number().int().positive();
const opaque = z.string().min(1).max(8192);
const seconds = positive.max(366 * 24 * 60 * 60);
const user = z.object({ id: positive, login: z.string().min(1).max(256) });
const repository = z.object({
  id: positive,
  full_name: z
    .string()
    .max(256)
    .regex(/^[\w.-]+\/[\w.-]+$/)
    .refine((value) => value.split("/").every((part) => part !== ".." && part !== "."))
});
export type Repository = z.infer<typeof repository>;
const device = z.object({
  device_code: opaque,
  user_code: z.string().regex(/^[A-Z0-9-]{4,32}$/i),
  verification_uri: z.literal("https://github.com/login/device"),
  expires_in: seconds,
  interval: positive.max(3600).default(5)
});
const grant = z.object({
  access_token: opaque,
  expires_in: seconds.optional(),
  refresh_token: opaque.optional(),
  refresh_token_expires_in: seconds.optional()
});
export const credentials = z.strictObject({
  access: opaque,
  expires: positive.optional(),
  refresh: opaque.optional(),
  refreshExpires: positive.optional()
});
export type GitHubCredentials = z.infer<typeof credentials>;
const issue = z.object({
  number: positive,
  updated_at: z.iso.datetime(),
  created_at: z.iso.datetime(),
  closed_at: z.iso.datetime().nullish(),
  title: z.string(),
  body: z.string().nullish(),
  author_association: z.string().optional(),
  user: user.nullable(),
  state: z.enum(["open", "closed"]),
  comments: z.number().int().nonnegative()
});
const pull = issue.extend({
  base: z.object({ ref: z.string() }).optional(),
  draft: z.boolean().optional(),
  mergeable: z.boolean().nullish(),
  changed_files: z.number().int().nonnegative().optional(),
  commits: z.number().int().nonnegative().optional(),
  merged: z.boolean().optional(),
  merged_at: z.iso.datetime().nullish(),
  head: z.object({ sha: z.string().regex(/^[a-f0-9]{40,64}$/i) })
});
export type GitHubItem = z.infer<typeof issue> &
  Partial<
    Pick<
      z.infer<typeof pull>,
      "head" | "merged" | "merged_at" | "base" | "draft" | "mergeable" | "changed_files" | "commits"
    >
  >;
export const checkResult = z.object({
  state: z.enum(["running", "empty", "unconfigured", "passed", "failed", "incomplete"]),
  since: z.number().optional()
});
export type CheckResult = z.infer<typeof checkResult>;
const change = issue.pick({ number: true, updated_at: true }).extend({
  pull_request: z.object({}).nullish()
});

export class GitHubLimit extends Error {
  constructor(readonly until: number) {
    super("GitHub 暂时限流");
  }
}
export class GitHubSignedOut extends Error {}
export class GitHubUnauthorized extends Error {}
const refreshRejected = z.object({ error: z.enum(["bad_refresh_token", "invalid_grant"]) });
export class GitHubDenied extends Error {
  constructor(readonly status?: number) {
    super("无权访问 GitHub 资源");
  }
}

function received(value: unknown, now: number): GitHubCredentials {
  const token = grant.parse(value);
  return {
    access: token.access_token,
    ...(token.expires_in ? { expires: now + token.expires_in * 1000 } : {}),
    ...(token.refresh_token ? { refresh: token.refresh_token } : {}),
    ...(token.refresh_token_expires_in ? { refreshExpires: now + token.refresh_token_expires_in * 1000 } : {})
  };
}

/** Never follow an API-supplied URL with a credential, or surface a response body in a log. */
export class GitHubApi {
  private limitedUntil = 0;
  constructor(
    private readonly network: Network,
    private readonly now: () => number,
    private readonly pause: (until: number) => void
  ) {}

  private async request(url: string, init: RequestInit, signal: AbortSignal) {
    if (this.limitedUntil > this.now()) throw new GitHubLimit(this.limitedUntil);
    const res = await this.network.fetch(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
    });
    const now = this.now();
    const exhausted = res.headers.get("x-ratelimit-remaining") === "0";
    const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000;
    if (res.ok || res.status === 304) {
      // Use the last successful response, then stop even if the next request would be a detail or page.
      if (exhausted) {
        this.limitedUntil = Number.isSafeInteger(reset) && reset > now ? reset : now + 60_000;
        this.pause(this.limitedUntil);
      }
      return res;
    }
    const retry = res.headers.get("retry-after");
    const secondary = res.status === 403 && !retry && !exhausted;
    const oauthError = url === login + "/oauth/access_token" && res.status >= 400 && res.status < 500;
    const body = secondary || oauthError ? await res.text() : "";
    if (!secondary && !oauthError) await res.body?.cancel();
    if (res.status === 429 || retry || exhausted || /secondary rate limit|abuse detection/i.test(body)) {
      const after = retry && /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry ?? "");
      const until = Math.max(
        Number.isSafeInteger(after) ? after : 0,
        exhausted && Number.isSafeInteger(reset) ? reset : 0
      );
      this.limitedUntil = until > now ? until : now + 60_000;
      throw new GitHubLimit(this.limitedUntil);
    }
    if (oauthError && body && refreshRejected.safeParse(JSON.parse(body)).success)
      throw new GitHubSignedOut();
    if (res.status === 401) throw new GitHubUnauthorized();
    if (res.status === 403 || res.status === 404) throw new GitHubDenied(res.status);
    throw new Error("GitHub 请求失败");
  }

  private async oauth(path: string, values: Record<string, string>, signal: AbortSignal): Promise<unknown> {
    const response = await this.request(
      login + path,
      {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(values).toString()
      },
      signal
    );
    return response.json();
  }

  async device(client: string, signal: AbortSignal) {
    const result = device.parse(await this.oauth("/device/code", { client_id: client }, signal));
    return {
      code: result.user_code,
      device: result.device_code,
      expires: this.now() + result.expires_in * 1000,
      interval: result.interval * 1000
    };
  }

  async authorize(client: string, code: string, signal: AbortSignal) {
    const value = await this.oauth(
      "/oauth/access_token",
      {
        client_id: client,
        device_code: code,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code"
      },
      signal
    );
    const error = z.object({ error: z.string() }).safeParse(value);
    if (error.success) {
      if (error.data.error === "authorization_pending") return "pending" as const;
      if (error.data.error === "slow_down") return "slow" as const;
      throw new GitHubSignedOut(
        error.data.error === "access_denied" ? "已取消 GitHub 授权" : "登录码已失效，请重新登录"
      );
    }
    return received(value, this.now());
  }

  async refresh(client: string, token: GitHubCredentials, signal: AbortSignal) {
    if (!token.refresh || (token.refreshExpires && token.refreshExpires <= this.now()))
      throw new GitHubSignedOut();
    const value = await this.oauth(
      "/oauth/access_token",
      {
        client_id: client,
        refresh_token: token.refresh,
        grant_type: "refresh_token"
      },
      signal
    );
    if (refreshRejected.safeParse(value).success) throw new GitHubSignedOut();
    return received(value, this.now());
  }

  private rest(
    access: string,
    path: string,
    signal: AbortSignal,
    options: {
      method?: "POST" | "DELETE";
      body?: string;
      etag?: string;
    } = {}
  ) {
    return this.request(
      api + path,
      {
        method: options.method,
        body: options.body,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + access,
          "X-GitHub-Api-Version": "2026-03-10",
          "User-Agent": "Formicand-Queen",
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...(options.etag ? { "If-None-Match": options.etag } : {})
        }
      },
      signal
    );
  }

  private get(access: string, path: string, signal: AbortSignal, etag?: string) {
    return this.rest(access, path, signal, { etag });
  }

  async createHook(access: string, repo: Repository, url: string, secret: string, signal: AbortSignal) {
    const response = await this.rest(access, `/repos/${repo.full_name}/hooks`, signal, {
      method: "POST",
      body: JSON.stringify({
        name: "web",
        active: true,
        events: ["issues", "issue_comment", "pull_request"],
        config: { url, content_type: "json", insecure_ssl: "0", secret }
      })
    });
    return z.object({ id: positive }).parse(await response.json()).id;
  }

  async pingHook(access: string, repo: Repository, id: number, signal: AbortSignal) {
    const response = await this.rest(access, `/repos/${repo.full_name}/hooks/${id}/pings`, signal, {
      method: "POST"
    });
    await response.body?.cancel();
  }

  async deleteHook(access: string, repo: Repository, id: number, signal: AbortSignal) {
    try {
      const response = await this.rest(access, `/repos/${repo.full_name}/hooks/${id}`, signal, {
        method: "DELETE"
      });
      await response.body?.cancel();
      return response.status === 204;
    } catch (error) {
      if (error instanceof GitHubDenied && error.status === 404) return true;
      throw error;
    }
  }

  async user(access: string, signal: AbortSignal) {
    return user.parse(await (await this.get(access, "/user", signal)).json());
  }

  async repositories(access: string, signal: AbortSignal) {
    const repos = new Map<number, Repository>();
    for (let page = 1; ; page++) {
      const response = await this.get(access, `/user/installations?per_page=100&page=${page}`, signal);
      const data = z
        .object({
          installations: z.array(z.object({ id: positive, suspended_at: z.string().nullish() })),
          total_count: z.number().optional()
        })
        .parse(await response.json());
      for (const install of data.installations) {
        if (install.suspended_at) continue;
        for (let cursor = 1; ; cursor++) {
          const result = await this.get(
            access,
            `/user/installations/${install.id}/repositories?per_page=100&page=${cursor}`,
            signal
          );
          const list = z
            .object({ repositories: z.array(repository), total_count: z.number().optional() })
            .parse(await result.json());
          for (const repo of list.repositories) repos.set(repo.id, repo);
          if (!more(result, cursor, list.repositories.length, list.total_count)) break;
        }
      }
      if (!more(response, page, data.installations.length, data.total_count)) break;
    }
    return repos;
  }

  async changes(access: string, repo: Repository, page: number, signal: AbortSignal, etag?: string) {
    const response = await this.get(
      access,
      `/repos/${repo.full_name}/issues?state=all&sort=updated&direction=desc&per_page=100&page=${page}`,
      signal,
      etag
    );
    if (response.status === 304) return undefined;
    const entries = change.array().parse(await response.json());
    return { entries, etag: response.headers.get("etag"), more: more(response, page, entries.length) };
  }

  /** Review fixed API paths only. A partial or binary diff cannot qualify for automatic dispatch. */
  async review(
    access: string,
    repo: Repository,
    item: GitHubItem,
    signal: AbortSignal,
    checked?: CheckResult
  ) {
    if (!item.head) throw new Error("缺少 PR 提交号");
    const path = `/repos/${repo.full_name}`;
    const files = [];
    let bytes = 0,
      complete = true;
    for (let page = 1; ; page++) {
      const response = await this.get(
        access,
        `${path}/pulls/${item.number}/files?per_page=100&page=${page}`,
        signal
      );
      const rows = z
        .array(
          z.object({
            filename: z.string().min(1),
            previous_filename: z.string().optional(),
            status: z.string(),
            patch: z.string().nullish(),
            additions: z.number().int().nonnegative(),
            deletions: z.number().int().nonnegative()
          })
        )
        .parse(await response.json());
      for (const file of rows) {
        const patch = file.patch ?? "";
        bytes += Buffer.byteLength(patch) + file.filename.length;
        const lines = patch.split("\n");
        if (
          !patch ||
          lines.filter((l) => l.startsWith("+")).length !== file.additions ||
          lines.filter((l) => l.startsWith("-")).length !== file.deletions
        )
          complete = false;
        if (bytes > 48_000 || files.length >= 100) {
          complete = false;
          break;
        }
        files.push(file);
      }
      if (!more(response, page, rows.length)) break;
      if (!rows.length || bytes > 48_000 || files.length >= 100) {
        complete = false;
        break;
      }
    }
    complete = complete && files.length > 0 && files.length === item.changed_files;
    return { files, complete, checks: checked ?? (await this.checks(access, repo, item, signal)) };
  }

  /** Check runs can change even when the repository's issues endpoint returns 304. */
  async checks(
    access: string,
    repo: Repository,
    item: GitHubItem,
    signal: AbortSignal,
    previous?: CheckResult
  ): Promise<CheckResult> {
    if (!item.head) throw new Error("缺少 PR 提交号");
    const path = `/repos/${repo.full_name}`;
    const result = await this.get(access, `${path}/commits/${item.head.sha}/check-runs?per_page=100`, signal);
    const checks = z
      .object({
        total_count: z.number().int().nonnegative(),
        check_runs: z.array(
          z.object({
            status: z.string(),
            conclusion: z.string().nullish(),
            head_sha: z.string().optional()
          })
        )
      })
      .parse(await result.json());
    const runs = checks.check_runs;
    if (
      checks.total_count !== runs.length ||
      runs.some((run) => run.head_sha && run.head_sha !== item.head?.sha)
    )
      return { state: "incomplete" };
    if (runs.length === 0) {
      // A run that was visible earlier is not evidence of a repository without checks.
      if (previous && previous.state !== "empty" && previous.state !== "unconfigured")
        return { state: "incomplete" };
      const since = previous?.since ?? (await this.commitTime(access, repo, item, signal));
      return { state: this.now() - since >= 5 * 60_000 ? "unconfigured" : "empty", since };
    }
    if (
      runs.some(
        (run) =>
          run.status === "completed" && !["success", "neutral", "skipped"].includes(run.conclusion ?? "")
      )
    )
      return { state: "failed" };
    return { state: runs.every((run) => run.status === "completed") ? "passed" : "running" };
  }

  /** Use the head's timestamp if the PR commit list exposes it. Never use another commit's date. */
  private async commitTime(access: string, repo: Repository, item: GitHubItem, signal: AbortSignal) {
    const observed = Math.min(this.now(), Date.parse(item.updated_at));
    if (!item.commits || item.commits > 250 || this.now() - observed >= 5 * 60_000) return observed;
    const response = await this.get(
      access,
      `/repos/${repo.full_name}/pulls/${item.number}/commits?per_page=1&page=${item.commits}`,
      signal
    );
    const entry = z
      .array(
        z.object({
          sha: z.string(),
          commit: z.object({ committer: z.object({ date: z.iso.datetime() }).nullish() })
        })
      )
      .parse(await response.json())
      .find((commit) => commit.sha === item.head?.sha);
    const date = entry?.commit.committer?.date;
    return date ? Math.min(this.now(), Date.parse(date)) : observed;
  }

  async item(
    access: string,
    repo: Repository,
    number: number,
    isPull: boolean,
    signal: AbortSignal
  ): Promise<GitHubItem> {
    const response = await this.get(
      access,
      `/repos/${repo.full_name}/${isPull ? "pulls" : "issues"}/${number}`,
      signal
    );
    const data: unknown = await response.json();
    const item = isPull ? pull.parse(data) : issue.parse(data);
    if (item.number !== number) throw new Error("GitHub 事项编号不符");
    return item;
  }
}

function more(response: Response, page: number, count: number, total?: number) {
  const link = response.headers.get("link");
  if (link) return /rel="next"/.test(link);
  return count > 0 && (total === undefined ? count === 100 : page * 100 < total);
}
