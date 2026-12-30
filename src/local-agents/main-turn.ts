import { fork } from "node:child_process";
import { on } from "node:events";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { usesProcessGroups } from "../platform/process-group.js";
import { localRunEnvironment } from "./environment.js";
import { exhaustedLimit, LocalFailure, localLaunch, mainScope } from "./launch.js";

// The resident Pi process keeps custody of the transcript, tools and Dashboard
// credentials. A disposable group leader owns the native session for one turn.
export const mainTurn = z.object({
  taskId: z.string().min(1),
  runId: z.string().min(1),
  workspaceRoot: z.string().refine(isAbsolute),
  cwd: z.string().refine(isAbsolute),
  scope: mainScope,
  launch: localLaunch,
  previousId: z.string().optional(),
  responseId: z.string(),
  windowStart: z.number(),
  prompt: z.string(),
  history: z.string(),
  brief: z.string(),
  images: z.array(
    z.object({
      data: z.string(),
      mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"])
    })
  ),
  tools: z.array(
    z.object({ name: z.string(), description: z.string(), parameters: z.record(z.string(), z.unknown()) })
  )
});
export type MainTurn = z.infer<typeof mainTurn>;

const frame = z.discriminatedUnion("type", [
  z.object({ type: z.literal("event"), event: z.record(z.string(), z.unknown()) }),
  z.object({
    type: z.literal("call"),
    id: z.string(),
    name: z.string(),
    args: z.record(z.string(), z.unknown())
  }),
  z.object({ type: z.literal("done"), text: z.string() }),
  z.object({ type: z.literal("error"), error: z.string(), exhausted: exhaustedLimit.optional() })
]);
export type MainFrame = z.infer<typeof frame>;

export function startLocalTurn(input: MainTurn) {
  const env = localRunEnvironment(process.env, process.env.PATH ?? "");
  const child = fork(new URL("./main-runner.js", import.meta.url), [], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    execArgv: [],
    detached: usesProcessGroups,
    env: {
      ...env,
      ELECTRON_RUN_AS_NODE: "1",
      FORMICAND_HOME: process.env.FORMICAND_HOME,
      FORMICAND_WORKSPACE: input.workspaceRoot,
      FORMICAND_HARNESS_ROOT: process.env.FORMICAND_HARNESS_ROOT,
      FORMICAND_PROTECTED_PATHS: process.env.FORMICAND_PROTECTED_PATHS
    }
  });
  const messages = on(child, "message", { close: ["exit", "close"] });
  // The worker has no stdout/stderr pipes to drain. Wait for the process,
  // including when a CLI opened the inherited log descriptor for a long job.
  const closed = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  let completed = false;
  const send = (message: object) => {
    if (child.connected)
      child.send(message, (error) => {
        if (error && child.connected) child.disconnect();
      });
  };
  send(input);
  return {
    async next() {
      const next = await messages.next();
      if (next.done) throw new LocalFailure("本机程序意外退出，请检查程序和登录状态。");
      const value = frame.parse(next.value[0]);
      completed = value.type === "done" || value.type === "error";
      return value;
    },
    result(id: string, result: unknown) {
      send({ id, result });
    },
    async close() {
      if (!completed && child.connected) child.disconnect();
      const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
      await closed;
      clearTimeout(timer);
      await messages.return?.();
    }
  };
}
