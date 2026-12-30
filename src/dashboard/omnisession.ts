import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { findExecutable } from "../kit/executable.js";
import type { LocalProgram } from "../local-agents/selection.js";
import { ProcessHost } from "../runtime/process-host.js";
import { HttpError } from "./http.js";

const binDir = fileURLToPath(new URL("../omnisession-bin/", import.meta.url));
export const sessionReference = z
  .string()
  .regex(/^(codex|claude|antigravity):[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i);
const result = z.object({
  session: sessionReference,
  provider: z.string(),
  title: z.string().nullish(),
  project_path: z.string().nullish(),
  updated_at: z.string().nullish()
});
const search = z.object({
  has_more: z.boolean(),
  results: z.array(z.unknown()),
  warnings: z.array(z.unknown())
});
const source = z.object({ provider: z.string(), id: z.string() });
const bundle = z.object({
  manifest: z.object({ schema_version: z.literal("1.0"), source, event_count: z.number().int() }),
  snapshot: z.object({
    session: source,
    workspace: z.object({ current_dir: z.string().nullish(), root: z.string().nullish() }).nullish(),
    events: z.array(
      z.object({
        kind: z.string(),
        sensitivity: z.string(),
        replay_policy: z.string(),
        timestamp: z.string().nullish(),
        payload: z.unknown()
      })
    )
  })
});
const message = z.object({ text: z.string() });
const invalid = () => new HttpError(422, "无法读取这条会话，请刷新后重试。");

function json(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch (error) {
    if (error instanceof SyntaxError) throw invalid();
    throw error;
  }
}

/** Only ordinary text becomes Pi history. Provider tools, instructions and reasoning never run. */
export function readOmniConversation(input: unknown, reference: string) {
  const parsed = bundle.safeParse(input);
  if (!parsed.success) throw invalid();
  const { manifest, snapshot } = parsed.data;
  for (const origin of [manifest.source, snapshot.session]) {
    if (origin.provider + ":" + origin.id !== reference) throw invalid();
  }
  if (manifest.event_count !== snapshot.events.length) throw invalid();
  const messages: { role: "user" | "assistant"; text: string; timestamp: number }[] = [];
  for (const event of snapshot.events) {
    if (event.sensitivity === "secret" || event.replay_policy !== "contextual") continue;
    if (event.kind !== "message_user" && event.kind !== "message_assistant") continue;
    const payload = message.safeParse(event.payload);
    if (!payload.success || !payload.data.text.trim()) continue;
    const time = Date.parse(event.timestamp ?? "");
    messages.push({
      role: event.kind === "message_user" ? "user" : "assistant",
      text: payload.data.text,
      timestamp: Number.isFinite(time) ? time : Date.now()
    });
  }
  // A trailing, unanswered prompt must never be submitted as new work.
  const incomplete = messages.at(-1)?.role === "user";
  while (messages.at(-1)?.role === "user") messages.pop();
  if (!messages.length) throw new HttpError(422, "没有可导入的完整回复。");
  return { messages, incomplete, directory: snapshot.workspace?.current_dir ?? snapshot.workspace?.root };
}

export function createOmnisession(home: string) {
  const host = new ProcessHost();
  async function run(provider: LocalProgram, args: string[], signal: AbortSignal) {
    const cache = join(home, "cache", "omnisession", provider);
    const binary = await findExecutable("omni", { PATH: binDir });
    if (!binary) throw new HttpError(409, "缺少 OmniSession，请检查安装。");
    await mkdir(cache, { recursive: true, mode: 0o700 });
    signal.throwIfAborted();
    const key = randomUUID();
    const {
      USERPROFILE,
      SystemRoot,
      PATH,
      TEMP,
      TMP,
      TMPDIR,
      CODEX_HOME,
      CLAUDE_CONFIG_DIR,
      ANTIGRAVITY_CLI_HOME
    } = process.env;
    const child = host.start(key, binary, ["--json", ...args], {
      cwd: cache,
      stdio: ["ignore", "pipe", "ignore"],
      env: {
        HOME: homedir(),
        USERPROFILE,
        SystemRoot,
        PATH,
        TEMP,
        TMP,
        TMPDIR,
        CODEX_HOME,
        CLAUDE_CONFIG_DIR,
        ANTIGRAVITY_CLI_HOME,
        OMNISESSION_HOME: cache,
        OMNI_NO_UPDATE_CHECK: "1"
      }
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let failure: HttpError | undefined;
    const stop = (reason: HttpError) => {
      if (failure) return;
      failure = reason;
      void host
        .stopKey(key)
        .catch((error: unknown) =>
          console.error("OmniSession 进程未能正常退出", error instanceof Error ? error.name : "unknown")
        );
    };
    const cancel = () => stop(new HttpError(499, "已取消读取会话。"));
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => stop(new HttpError(504, "读取会话超时，请重试。")), 180_000);
    try {
      await new Promise<void>((done, reject) => {
        child.stdout!.on("data", (data: Buffer) => {
          size += data.length;
          if (size > 32 * 1024 * 1024) stop(new HttpError(413, "会话列表过大。"));
          else chunks.push(data);
        });
        child.once("error", () => {
          failure = new HttpError(503, "无法启动 OmniSession，请检查安装。");
        });
        child.once("close", (code) => {
          if (failure) reject(failure);
          else if (code !== 0) reject(new HttpError(422, "OmniSession 读取失败，源会话可能已变更或过大。"));
          else done();
        });
      });
      return json(Buffer.concat(chunks).toString("utf8"));
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      host.processes.delete(key);
    }
  }
  return {
    stop: () => host.stop(),
    async list(provider: LocalProgram, signal: AbortSignal) {
      // The provider name matches every session of this source. Unlike 'list', search includes redacted titles.
      const found = search.safeParse(
        await run(
          provider,
          [
            "search",
            "--provider",
            provider,
            "--all-projects",
            "--show-text",
            "--limit",
            "100000",
            "--",
            provider
          ],
          signal
        )
      );
      if (!found.success) throw invalid();
      const items = [];
      let partial = found.data.has_more || Boolean(found.data.warnings.length);
      for (const raw of found.data.results) {
        const item = result.safeParse(raw);
        if (
          !item.success ||
          item.data.provider !== provider ||
          !item.data.session.startsWith(provider + ":")
        ) {
          partial = true;
          continue;
        }
        const { session, title, project_path, updated_at } = item.data;
        items.push({
          session,
          provider,
          title:
            title?.trim().replace(/\s+/gu, " ").slice(0, 160) ||
            provider + " · " + session.split(":")[1].slice(0, 8),
          directory: project_path ?? "",
          updatedAt: updated_at ?? ""
        });
      }
      return { items, partial };
    },
    async read(item: { provider: LocalProgram; session: string }, signal: AbortSignal) {
      const cache = join(home, "cache", "omnisession", item.provider);
      await mkdir(cache, { recursive: true, mode: 0o700 });
      const folder = await mkdtemp(join(cache, "export-"));
      try {
        const path = join(folder, "bundle.json");
        await run(item.provider, ["export", item.session, "--output", path], signal);
        if ((await stat(path)).size > 64 * 1024 * 1024) throw new HttpError(413, "会话过大，无法导入。");
        return readOmniConversation(json(await readFile(path, "utf8")), item.session);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    }
  };
}
