import { conversationHome, MAIN_CONVERSATION } from "../conversation.js";
import { BRAIN_MARK } from "../environment.js";
import { closeSync, readSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { formicandProviderId } from "../../src/kit/model/connection-profile.js";
import { DEFAULT_LEVELS, fitLevel } from "../../src/kit/model/model-levels.js";
import { DEFAULT_CONTEXT_WINDOW, type PiThinkingLevel } from "../../src/kit/model/model-settings.js";
import { resolveModelMetadata } from "../../src/kit/model/model-metadata.js";
import { outputLimit } from "../../src/kit/model/model-limits.js";
import type { ModelPrices } from "../../src/kit/model/model-pricing.js";
import type { CatalogModel } from "../../src/kit/model/model-catalog.js";
import type { WebToolOptions } from "../../src/kit/web/web-tools.js";
import type { AgentModel } from "../model.js";

/** The connection id that names the brain's provider; it has one connection. */
export const BRAIN_CONNECTION = "personal-agent-brain";
/** The model the extension registers, handed over in the environment. */
export const BRAIN_MODEL_ENV = "FORMICAND_AGENT_BRAIN_MODEL";
/** The data home, which the extension keeps the brain's tools out of. */
export const BRAIN_HOME_ENV = "FORMICAND_AGENT_BRAIN_HOME";
export const BRAIN_CONVERSATION_ENV = "FORMICAND_AGENT_BRAIN_CONVERSATION";
/** The pipe, next to stdin, stdout and stderr, that brings the brain its credentials. */
const CREDENTIALS_FD = 3;

/**
 * What the brain needs to sign in elsewhere. It travels through a pipe only
 * the brain reads: a process's arguments and starting environment stay
 * readable to every command its tools run, even after it deletes them.
 */
export interface BrainCredentials {
  managed?: boolean;
  /** Present only in a private worker process, for this invocation of the work session. */
  assignment?: string;
  /** The model's key. */
  key: string;
  /** The secrets of the installed MCP servers, as stored; empty when there are none. */
  mcpSecrets: string;
  /** The search services and their keys, or null when search is off. */
  search: WebToolOptions | null;
}

/** The line the service writes to that pipe. */
export const credentialsLine = (credentials: BrainCredentials) => `${JSON.stringify(credentials)}\n`;

/** Read the credentials the service sent and close the pipe, before any tool can run. */
export function takeCredentials(): BrainCredentials {
  const chunks: Buffer[] = [];
  const chunk = Buffer.alloc(16_384);
  // Up to the line's end rather than the pipe's: the two systems report a closed pipe differently.
  while (chunks.at(-1)?.at(-1) !== 0x0a) {
    const read = readSync(CREDENTIALS_FD, chunk);
    if (read === 0) throw new Error("没有收到服务交来的模型 Key");
    chunks.push(Buffer.from(chunk.subarray(0, read)));
  }
  closeSync(CREDENTIALS_FD);
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as BrainCredentials;
}

/** What the extension needs to declare the brain's model to Pi. */
export interface BrainModel extends AgentModel {
  prices: ModelPrices;
  contextWindow: number;
  maxTokens: number;
  images: boolean;
  supportsReasoningEffort: boolean;
  thinking: PiThinkingLevel;
  /** Keep auto distinct from an explicit level when metadata changes. */
  preferredThinking?: PiThinkingLevel;
}

const DEFAULT_OUTPUT_TOKENS = 16_384;
const PREFERRED_LEVELS: readonly PiThinkingLevel[] = ["medium", "high", "low"];

/**
 * The thinking levels the brain's model takes (models.dev's, else every
 * level), the one the owner chose, and the one it uses when none was chosen:
 * medium where offered, and off for a model models.dev does not know, whose
 * service may refuse reasoning settings.
 */
export function brainThinking(
  model: AgentModel,
  entry?: CatalogModel
): {
  levels: PiThinkingLevel[];
  chosen: PiThinkingLevel | null;
  fallback: PiThinkingLevel;
  thinking: PiThinkingLevel;
} {
  const metadata = resolveModelMetadata(model.baseUrl, model.model, entry);
  return thinkingFor(model, metadata);
}

function thinkingFor(model: AgentModel, metadata: ReturnType<typeof resolveModelMetadata>) {
  const listed = metadata.source === "manual" ? undefined : metadata.levels;
  const reasoning: PiThinkingLevel[] = listed?.filter((level) => level !== "off") ?? [];
  const fallback = PREFERRED_LEVELS.find((level) => reasoning.includes(level)) ?? reasoning.at(0) ?? "off";
  const levels = listed ? [...listed] : [...DEFAULT_LEVELS];
  return {
    levels,
    chosen: model.thinking ?? null,
    fallback,
    thinking: model.thinking ? fitLevel(model.thinking, levels) : fallback
  };
}

/** Resolve the same endpoint facts and automatic output budget as the work backend. */
export function brainModel(model: AgentModel, entry?: CatalogModel): BrainModel {
  const metadata = resolveModelMetadata(model.baseUrl, model.model, entry);
  const { thinking } = thinkingFor(model, metadata);
  const contextWindow = metadata.limits.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  return {
    ...model,
    contextWindow,
    maxTokens: outputLimit(metadata.limits.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS, contextWindow),
    images: metadata.limits.images ?? false,
    prices: metadata.prices,
    preferredThinking: model.thinking,
    supportsReasoningEffort: thinking !== "off",
    thinking
  };
}

/** Pi's command-line entry, wherever npm laid the package out. */
export function piEntry(): string {
  return fileURLToPath(new URL("./bundle/cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
}

/** Where the brain keeps its Pi state, sessions and working folder. */
export function brainPaths(home: string, conversationId = MAIN_CONVERSATION) {
  const root = join(conversationHome(home, conversationId), "brain");
  return {
    piDirectory: join(root, "pi"),
    sessions: join(root, "sessions"),
    work: join(root, "work")
  };
}

const sourceFile = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/**
 * One brain process: Pi in RPC mode, resuming its own session, with
 * nothing of Pi's own discovery. Its model, prompt, tools and MCP servers come
 * only from the personal Agent's extension and prompt; a file left in its
 * working folder adds nothing, and its Pi directory is in the data home, out
 * of the tools' reach. Commands and relative paths start in the working folder.
 */
export function brainLaunch(
  home: string,
  model: BrainModel,
  conversationId = MAIN_CONVERSATION,
  sessionId?: string
) {
  const paths = brainPaths(home, conversationId);
  const args = [
    piEntry(),
    "--mode",
    "rpc",
    "--no-approve",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--extension",
    sourceFile("./extension.js"),
    // --no-extensions also drops Pi's built-in ones; these connect the approved MCP servers.
    "--extension",
    "builtin:mcp",
    "--extension",
    "builtin:tool-search",
    "--provider",
    formicandProviderId(model.baseUrl, BRAIN_CONNECTION),
    "--model",
    model.model,
    "--thinking",
    model.thinking,
    "--system-prompt",
    // The prompt is shipped as source next to the compiled code's source folder.
    sourceFile("../../../agent/brain/system-prompt.md"),
    "--session-dir",
    paths.sessions,
    // Only the first start with an existing legacy directory needs discovery.
    ...(sessionId ? ["--session-id", sessionId] : conversationId === MAIN_CONVERSATION ? ["--continue"] : [])
  ];
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PI_CODING_AGENT_DIR: paths.piDirectory,
    PI_OFFLINE: "1",
    [BRAIN_MARK]: "1",
    [BRAIN_MODEL_ENV]: JSON.stringify(model),
    [BRAIN_HOME_ENV]: home,
    [BRAIN_CONVERSATION_ENV]: conversationId
  };
  return { args, env, cwd: paths.work, paths };
}
