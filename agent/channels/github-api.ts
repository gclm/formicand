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
  user: user.nullable(),
  state: z.enum(["open", "closed"]),
  comments: z.number().int().nonnegative()
});
const pull = issue.extend({
  merged: z.boolean().optional(),
  merged_at: z.iso.datetime().nullish(),
  head: z.object({ sha: z.string().regex(/^[a-f0-9]{40,64}$/i) })
});
export type GitHubItem = z.infer<typeof issue> &
  Partial<Pick<z.infer<typeof pull>, "head" | "merged" | "merged_at">>;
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
export class GitHubDenied extends Error {}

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
    if (res.status === 403 || res.status === 404) throw new GitHubDenied();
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

  private get(access: string, path: string, signal: AbortSignal, etag?: string) {
    return this.request(
      api + path,
      {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + access,
          "X-GitHub-Api-Version": "2026-03-10",
          "User-Agent": "Formicand-Queen",
          ...(etag ? { "If-None-Match": etag } : {})
        }
      },
      signal
    );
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
