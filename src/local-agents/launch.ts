import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { fitLevel } from "../kit/model/model-levels.js";
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS } from "../kit/model/model-settings.js";
import type { BuiltinRole, ResolvedLocalModelRole } from "../runtime/role-models.js";
import type { LocalPrograms } from "./programs.js";
import { atomicWrite } from "../storage/atomic-file.js";
import {
  isLocalModelId,
  LOCAL_PROGRAMS,
  LocalSelectionError,
  PROGRAM_LABELS,
  runPermissionSchema,
  type LocalProgram
} from "./selection.js";
import { localEffort } from "./settings.js";

const model = z.string().refine(isLocalModelId);
const program = z.enum(LOCAL_PROGRAMS);
export const mainScope = z.enum(["project", "checkout", "unavailable"]);
const session = z.object({
  program,
  sessionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/),
  model,
  version: z.string().max(100),
  // A new CLI session first saves just its identity. Only a successful Main
  // reply may attach the checkpoint that permits a later Pi turn to resume it.
  main: z
    .object({
      responseId: z.string(),
      taskId: z.string(),
      cwd: z.string(),
      scope: mainScope,
      runPermission: runPermissionSchema,
      inheritUserConfig: z.boolean(),
      windowStart: z.number()
    })
    .optional()
});
export type LocalSession = z.infer<typeof session>;

// Only launch facts cross this boundary. No model accounts or CLI credentials.
export const localLaunch = z.strictObject({
  program,
  model,
  effort: localEffort.optional(),
  runPermission: runPermissionSchema,
  executablePath: z.string().refine(isAbsolute).optional(),
  version: z.string().optional(),
  inheritUserConfig: z.boolean(),
  formicandEntrypoint: z.boolean().optional()
});
export type LocalLaunch = z.infer<typeof localLaunch>;

/** Maestro and delegated roles use the same probe, quota check and effort mapping. */
export async function prepareLocalLaunch(
  selection: ResolvedLocalModelRole<BuiltinRole>,
  checkLocal: LocalPrograms["forDispatch"]
) {
  const { settings, executablePath, version, subscription, offered, modelName } = await checkLocal(selection);
  const requested = selection.thinkingLevel ?? offered?.defaultEffort;
  const effort =
    offered && requested
      ? offered.levels.length
        ? fitLevel(requested, offered.levels)
        : undefined
      : requested;
  const launch: LocalLaunch = {
    program: selection.program,
    model: selection.model,
    effort,
    runPermission: selection.runPermission,
    executablePath,
    version,
    inheritUserConfig: settings.inheritUserConfig,
    formicandEntrypoint: subscription && settings.formicandEntrypoint
  };
  return { launch, modelName };
}

export const mainLocalProvider = (program: LocalProgram) => "formicand-local-" + program;

export function mainLocalEnv(launch: LocalLaunch) {
  return {
    FORMICAND_MAIN_LOCAL: JSON.stringify(launch),
    FORMICAND_MODEL: launch.model,
    FORMICAND_API_BASE: "",
    FORMICAND_API_KEY: "",
    FORMICAND_CONNECTION_ID: "",
    FORMICAND_REASONING_EFFORT: launch.effort ?? "off",
    FORMICAND_SUPPORTS_IMAGES: "1",
    FORMICAND_SUPPORTS_REASONING_EFFORT: launch.effort ? "1" : "0",
    FORMICAND_CONTEXT_WINDOW: String(DEFAULT_CONTEXT_WINDOW),
    FORMICAND_MAIN_MAX_TOKENS: String(DEFAULT_MAX_TOKENS)
  };
}

export async function saveLocalSession(directory: string, value: LocalSession) {
  await atomicWrite(join(directory, "local-session.json"), JSON.stringify(session.parse(value)) + "\n");
}

export const NEW_WORK = "请改派新任务，把原任务的要点写进任务书。";

/** No guessing from a model name or from a stale transcript belonging to another program. */
export async function readLocalSession(directory: string) {
  let original: LocalSession | undefined;
  try {
    const text = await readFile(join(directory, "local-session.json"), "utf8");
    const result = session.safeParse(JSON.parse(text));
    if (!result.success) throw new LocalSelectionError("原本机会话记录无效。" + NEW_WORK);
    original = result.data;
  } catch (error) {
    if (error instanceof SyntaxError) throw new LocalSelectionError("原本机会话记录损坏。" + NEW_WORK);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return original;
}

export async function continuationSession(directory: string, selected?: LocalProgram) {
  const original = await readLocalSession(directory);
  if (original?.program !== selected) {
    const from = original ? PROGRAM_LABELS[original.program] : "Pi 或缺少本机会话记录";
    const to = selected ? PROGRAM_LABELS[selected] : "Pi";
    throw new LocalSelectionError("原会话为 " + from + "，无法用 " + to + " 续接。" + NEW_WORK);
  }
  return original;
}

export const ANTIGRAVITY_MODEL_LIMIT = "antigravity:model:";
export const exhaustedLimit = z.object({
  id: z
    .string()
    .refine((id) =>
      id.startsWith(ANTIGRAVITY_MODEL_LIMIT)
        ? isLocalModelId(id.slice(ANTIGRAVITY_MODEL_LIMIT.length))
        : /^[a-zA-Z0-9_:-]{1,80}$/.test(id)
    ),
  resetsAt: z.iso.datetime().optional()
});
export type ExhaustedLimit = z.infer<typeof exhaustedLimit>;

/** A safe, actionable failure for the Maestro callback. Never pass through CLI stderr. */
export class LocalFailure extends Error {
  constructor(
    message: string,
    readonly exhausted?: ExhaustedLimit
  ) {
    super(message);
  }
}

export function quotaMessage(program: LocalProgram, limit: ExhaustedLimit) {
  const when = limit.resetsAt
    ? "预计 " +
      new Date(limit.resetsAt).toLocaleString("zh-CN", { hour12: false, timeZoneName: "short" }) +
      " 恢复"
    : "程序未报告恢复时间";
  return PROGRAM_LABELS[program] + " 额度已用完，" + when + "。请在设置中重新检测，额度恢复后再派活。";
}
