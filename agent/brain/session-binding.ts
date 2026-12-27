import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { replaceFile } from "../../src/kit/replace-file.js";

const binding = z.object({
  sessionId: z.string().regex(/^[a-zA-Z0-9][\w.-]{0,127}$/),
  file: z.string().regex(/^[^/\\:\x00-\x1f]+\.jsonl$/)
});
type Binding = z.infer<typeof binding>;
const state = z.object({
  sessionId: binding.shape.sessionId,
  sessionFile: z.string().min(1),
  messageCount: z.number().int().nonnegative()
});

export class SessionProblem extends Error {
  constructor() {
    super("无法恢复这段对话的 Pi 会话。请恢复原会话文件后重启 Queen，或新建对话。");
  }
}

/**
 * The directory is private to this conversation. Pi checks the exact id and
 * working directory when --session-id is used. Also verify the file it opened:
 * Pi creates an empty session with the same id if discovery fails.
 */
export class SessionBinding {
  private readonly file: string;
  private readonly sessions: string;

  constructor(root: string) {
    this.file = join(root, "session.json");
    this.sessions = join(root, "sessions");
  }

  async expected(hasHistory: boolean, legacy: boolean): Promise<Binding | undefined> {
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (hasHistory && !legacy) throw new SessionProblem();
      return undefined;
    }
    let saved;
    try {
      saved = binding.safeParse(JSON.parse(text));
    } catch (error) {
      if (error instanceof SyntaxError) throw new SessionProblem();
      throw error;
    }
    if (!saved.success) throw new SessionProblem();
    try {
      const file = await lstat(join(this.sessions, saved.data.file));
      if (!file.isFile() || !file.size) throw new SessionProblem();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // Pi only writes a new session after its first exchange.
      if (hasHistory) throw new SessionProblem();
      return undefined;
    }
    return saved.data;
  }

  async verify(raw: unknown, expected: Binding | undefined, hasHistory: boolean) {
    const result = state.safeParse(raw);
    if (!result.success) throw new SessionProblem();
    const { sessionId, sessionFile, messageCount } = result.data;
    const file = basename(sessionFile);
    if (
      (hasHistory && !messageCount) ||
      (expected && (sessionId !== expected.sessionId || file !== expected.file)) ||
      (await realpath(dirname(sessionFile))) !== (await realpath(this.sessions))
    )
      throw new SessionProblem();
    if (!expected) {
      const pin = binding.safeParse({ sessionId, file });
      if (!pin.success) throw new SessionProblem();
      await replaceFile(this.file, JSON.stringify(pin.data) + "\n", { mode: 0o600 });
    }
  }
}
