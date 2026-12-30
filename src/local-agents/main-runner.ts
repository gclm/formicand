import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isRecord } from "../kit/is-record.js";
import { sanitizeRecording } from "../kit/redact.js";
import type { RuntimeTool } from "../kit/tool.js";
import { locateRunProgram } from "../platform/local-program-executable.js";
import { ownLocalProcesses } from "../platform/local-program-owner.js";
import { localControls } from "./controls.js";
import { LocalEvents } from "./events.js";
import { LocalFailure, readLocalSession, saveLocalSession } from "./launch.js";
import { mainTurn, type MainFrame, type MainTurn } from "./main-turn.js";
import { executeLocal } from "./runner.js";
import { LocalSelectionError, PROGRAM_LABELS } from "./selection.js";
import { serveLocalTools } from "./tools.js";

function send(message: MainFrame) {
  if (process.connected)
    process.send?.(message, (error) => {
      if (error && process.connected) process.disconnect();
    });
}

// Pi executes each MCP request as a real model tool call. Its normal validation,
// approvals, events and persisted tool results also apply to native callers.
function mainTools(input: MainTurn, native: Set<string>, signal: AbortSignal) {
  const pending = new Map<string, (result: unknown) => void>();
  process.on("message", (message: unknown) => {
    if (isRecord(message) && typeof message.id === "string") pending.get(message.id)?.(message.result);
  });
  const tools = new Map<string, RuntimeTool>();
  for (const tool of input.tools) {
    if (native.has(tool.name)) continue;
    tools.set(tool.name, {
      ...tool,
      async execute(args, requestSignal = signal) {
        requestSignal.throwIfAborted();
        if (!isRecord(args)) throw new Error("Invalid arguments");
        const id = "fc_" + randomUUID();
        return new Promise<unknown>((resolve, reject) => {
          const cancel = () => reject(new Error("Tool cancelled"));
          requestSignal.addEventListener("abort", cancel, { once: true });
          pending.set(id, (result) => {
            requestSignal.removeEventListener("abort", cancel);
            resolve(result);
          });
          send({ type: "call", id, name: tool.name, args });
        }).finally(() => pending.delete(id));
      }
    });
  }
  return tools;
}

async function run(input: MainTurn, signal: AbortSignal) {
  const { launch, workspaceRoot, taskId, runId, cwd, scope, responseId, windowStart } = input;
  const taskWorkspace = join(workspaceRoot, taskId);
  const directory = join(taskWorkspace, "agents", "main", "local", launch.program);
  const deliverablesDirectory = join(taskWorkspace, "artifacts");
  const controls = localControls(
    { role: "main", agentId: "main", workspaceRoot, taskId, runId, taskWorkspace, workingDirectory: cwd },
    signal
  );
  await ownLocalProcesses();
  const found = await locateRunProgram(launch.program, launch.executablePath, signal);
  if (!found)
    throw new LocalFailure("找不到 " + PROGRAM_LABELS[launch.program] + "，请在设置中检查程序路径。");
  await mkdir(deliverablesDirectory, { recursive: true });
  if (scope === "unavailable") await mkdir(cwd, { recursive: true });
  const saved = await readLocalSession(directory).catch((error: unknown) => {
    if (!(error instanceof LocalSelectionError)) throw error;
    // A damaged CLI checkpoint can be rebuilt from the authoritative Pi transcript.
    console.error("[formicand] 本机会话记录损坏，将从主对话记录重建。");
    return undefined;
  });
  const last = saved?.main;
  // Editing, forking, changing windows or switching programs invalidates the
  // previous native thread. Pi's current branch supplies the replacement history.
  const original =
    last &&
    last.responseId === input.previousId &&
    last.taskId === taskId &&
    last.windowStart === windowStart &&
    last.cwd === cwd &&
    last.inheritUserConfig === launch.inheritUserConfig &&
    last.scope === scope &&
    last.runPermission === launch.runPermission &&
    saved.program === launch.program &&
    saved.model === launch.model
      ? saved
      : undefined;
  if (last) await saveLocalSession(directory, { ...saved, main: undefined });
  // In a managed checkout Pi enforces the active site's write boundary even
  // when the program normally runs with full permissions.
  const nativeWrites = scope === "project" && launch.runPermission === "full";
  const names = scope === "unavailable" ? [] : ["read", "ls", "find", "grep"];
  if (nativeWrites) names.push("write", "edit", "bash", "powershell");
  const native = new Set(input.tools.map((tool) => tool.name).filter((name) => names.includes(name)));
  const tools = mainTools(input, native, signal);
  const service = await serveLocalTools(tools, controls, signal);
  const secrets = [service.headers.Authorization, service.headers.Authorization.slice(7)];
  const events = new LocalEvents(secrets, (event) => {
    if (!isRecord(event) || typeof event.type !== "string") return;
    if (
      event.type.startsWith("tool_execution_") ||
      event.type === "message_update" ||
      event.type === "message_end"
    )
      send({ type: "event", event });
  });
  try {
    const text = await executeLocal({
      ...found,
      main: true,
      launch: nativeWrites ? launch : { ...launch, runPermission: "auto" },
      cwd,
      original,
      sessionDirectory: directory,
      deliverablesDirectory,
      brief: original || !input.history ? input.brief : input.history + "\n\n" + input.brief,
      images: input.images,
      tools: {
        ...service,
        names: [...tools.keys()],
        allowed: [...native],
        prompt: [
          input.prompt,
          "Current working directory: " + cwd,
          scope === "unavailable"
            ? "Recover the active checkout before working with files."
            : nativeWrites
              ? ""
              : "Use the Formicand MCP tools for commands and file changes. Relative paths refer to the current working directory."
        ]
          .filter(Boolean)
          .join("\n"),
        servers: [],
        review: undefined,
        timeout: 65 * 60_000
      },
      controls,
      events,
      signal
    });
    signal.throwIfAborted();
    const session = await readLocalSession(directory);
    if (session)
      await saveLocalSession(directory, {
        ...session,
        main: {
          responseId,
          taskId,
          cwd,
          scope,
          windowStart,
          runPermission: launch.runPermission,
          inheritUserConfig: launch.inheritUserConfig
        }
      });
    return String(sanitizeRecording(text, secrets));
  } finally {
    events.finish();
    await controls.stop();
    await service.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url && process.send) {
  const abort = new AbortController();
  const stop = () => {
    abort.abort();
    setTimeout(() => process.exit(1), 2500).unref();
  };
  process.once("disconnect", stop);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  process.once("message", (message: unknown) => {
    void (async () => {
      try {
        const text = await run(mainTurn.parse(message), abort.signal);
        send({ type: "done", text });
      } catch (error) {
        if (error instanceof LocalFailure)
          send({ type: "error", error: error.message, exhausted: error.exhausted });
        else {
          console.error("[formicand] 主对话本机程序启动失败", error instanceof Error ? error.name : "Error");
          send({ type: "error", error: "本机程序启动失败，请检查程序、工作目录和工具配置。" });
        }
      } finally {
        if (process.connected) process.disconnect();
        process.exitCode = 0;
      }
    })();
  });
}
