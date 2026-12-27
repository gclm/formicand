import { EventEmitter } from "node:events";
import { readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  parseMcpServer,
  readMcpFile,
  sameMcpServerName,
  type McpServerConfig
} from "../src/kit/mcp/mcp-config.js";
import { mcpSecretLabels, mcpSecretValues } from "../src/kit/mcp/mcp-secrets.js";
import { MAIN_CONVERSATION } from "./conversation.js";
import { QueenMcp } from "./mcp-settings.js";
import { RequestInputError } from "../src/kit/request-input-error.js";
import { QueenSkills, folderSkills, type ProposedSkill } from "./skill-settings.js";
import { mcpFile, skillsDirectory } from "./brain/installed.js";

import type { SecretStore } from "./secrets.js";

export type { ProposedSkill } from "./skill-settings.js";

export type ProposalBody =
  | { kind: "install_skill"; folder: string; skills: ProposedSkill[]; staged: string }
  | { kind: "remove_skill"; name: string; description: string }
  | { kind: "add_mcp_server"; name: string; config: McpServerConfig; secrets: string[]; replaces: boolean }
  | { kind: "remove_mcp_server"; name: string; config?: McpServerConfig };

/** Something the brain asked to change, waiting for the owner. */
export type Proposal = ProposalBody & { id: string; createdAt: string; conversationId: string };

export interface ProposalAnswer {
  proposal: Proposal;
  approved: boolean;
  /** Something was installed or removed, so the brain must start again to see it. */
  changed: boolean;
  /** What the brain is told, as the owner's message. */
  message: string;
}

const PENDING_LIMIT = 10;
const LISTED_SKILLS = 40;
const TTL_MS = 60 * 60_000;

function field(body: Record<string, unknown>, name: string): string {
  const value = body[name];
  if (typeof value !== "string" || !value.trim()) throw new RequestInputError(`缺少 ${name}`);
  return value.trim();
}

/**
 * What the brain proposes, and what the owner decides. A proposal changes
 * nothing until the owner approves it in the chat; the brain hears the answer
 * as a message. A skill folder is copied when it is proposed, so what is
 * installed is what the owner was shown, whatever happens to the folder
 * after. Proposals live in memory: a restarted service has none.
 */
export class Proposals extends EventEmitter<{
  proposal: [Proposal];
  closed: [{ id: string; approved: boolean; conversationId: string }];
}> {
  private readonly pending = new Map<string, Proposal>();
  /** Skills, MCP configuration and its credentials are shared by all conversations. */
  private applying = Promise.resolve();
  private next = 1;
  private readonly staging: string;
  readonly skills: QueenSkills;
  readonly mcp: QueenMcp;

  constructor(
    private readonly home: string,
    store: SecretStore
  ) {
    super();
    this.setMaxListeners(0);
    this.skills = new QueenSkills(home);
    this.mcp = new QueenMcp(home, store);
    this.staging = join(home, "staging");
  }

  /** Clear folders staged by an earlier run, and skill copies an interrupted install left beside their skill. */
  async open(): Promise<void> {
    await rm(this.staging, { recursive: true, force: true });
    const skills = skillsDirectory(this.home);
    const left = await readdir(skills).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    });
    for (const name of left)
      if (/\.\d+\.tmp$/.test(name)) await rm(join(skills, name), { recursive: true, force: true });
  }

  list(conversationId = MAIN_CONVERSATION): Proposal[] {
    this.prune();
    return [...this.pending.values()].filter((proposal) => proposal.conversationId === conversationId);
  }

  countsByConversation() {
    this.prune();
    const counts = new Map<string, number>();
    for (const { conversationId } of this.pending.values())
      counts.set(conversationId, (counts.get(conversationId) ?? 0) + 1);
    return counts;
  }

  private prune() {
    const now = Date.now();
    for (const proposal of this.pending.values())
      if (now - Date.parse(proposal.createdAt) > TTL_MS) this.close(proposal, false);
  }

  private close(proposal: Proposal, approved: boolean) {
    this.pending.delete(proposal.id);
    if (proposal.kind === "install_skill")
      void rm(dirname(proposal.staged), { recursive: true, force: true }).catch((error: unknown) => {
        console.error(`[proposals] 清理暂存失败：${error instanceof Error ? error.message : String(error)}`);
      });
    this.emit("closed", { id: proposal.id, approved, conversationId: proposal.conversationId });
  }

  async propose(body: Record<string, unknown>, conversationId = MAIN_CONVERSATION): Promise<Proposal> {
    this.prune();
    if (this.pending.size >= PENDING_LIMIT)
      throw new RequestInputError(`已有 ${String(PENDING_LIMIT)} 个申请在等主人答复，等他答复后再提`);
    const id = String(this.next++);
    const made = await this.body(id, body, conversationId);
    const proposal: Proposal = { ...made, id, conversationId, createdAt: new Date().toISOString() };
    this.pending.set(id, proposal);
    this.emit("proposal", proposal);
    return proposal;
  }

  private async body(
    id: string,
    body: Record<string, unknown>,
    conversationId: string
  ): Promise<ProposalBody> {
    const kind = body.kind;
    if (kind === "install_skill") return this.skills.stageSkills(id, field(body, "folder"), conversationId);
    if (kind === "remove_skill") {
      const name = field(body, "name");
      const skill = (await folderSkills(skillsDirectory(this.home))).find((found) => found.name === name);
      if (!skill) throw new RequestInputError(`没有装名为 ${name} 的技能`);
      return { kind, name, description: skill.description };
    }
    if (kind === "add_mcp_server") {
      const name = field(body, "name");
      // The owner can toggle saved entries separately in settings.
      const { enabled: _enabled, ...entry } = (body.config ?? {}) as Record<string, unknown>;
      const parsed = parseMcpServer(name, entry);
      if ("error" in parsed) throw new RequestInputError(`MCP 配置不对：${parsed.error}`);
      const servers = await readMcpFile(mcpFile(this.home));
      return {
        kind,
        name,
        config: parsed.config,
        secrets: mcpSecretLabels(parsed.config),
        replaces: servers.some((server) => sameMcpServerName(server.name, name))
      };
    }
    if (kind === "remove_mcp_server") {
      const name = field(body, "name");
      const server = (await readMcpFile(mcpFile(this.home))).find((found) =>
        sameMcpServerName(found.name, name)
      );
      if (!server) throw new RequestInputError(`没有名为 ${name} 的 MCP 服务`);
      return { kind, name: server.name, ...(server.config ? { config: server.config } : {}) };
    }
    throw new RequestInputError(
      "kind 只能是 install_skill、remove_skill、add_mcp_server 或 remove_mcp_server"
    );
  }

  /**
   * Apply the owner's answer. Approving an MCP server that needs secrets takes
   * them here, beside the answer: they go to the secret store and are never
   * part of what the brain is told. A missing or malformed secret leaves the
   * proposal waiting.
   */
  async answer(
    id: string,
    approved: boolean,
    secrets: unknown,
    conversationId = MAIN_CONVERSATION
  ): Promise<ProposalAnswer> {
    this.prune();
    const proposal = this.pending.get(id);
    if (proposal?.conversationId !== conversationId)
      throw new RequestInputError(`没有等待答复的申请 #${id}（可能已答复或已过期）`);
    if (!approved) {
      if (secrets !== undefined) throw new RequestInputError("拒绝时不用填密钥");
      this.close(proposal, false);
      return {
        proposal,
        approved,
        changed: false,
        message: `I declined proposal #${id} (${describe(proposal)}). Nothing was changed; do not propose it again unless I ask.`
      };
    }
    // Taken out while it is applied, so a second answer cannot apply it again.
    this.pending.delete(id);
    let message: string;
    try {
      message = await this.change(() => this.apply(proposal, secrets));
    } catch (error) {
      this.pending.set(id, proposal);
      throw error;
    }
    this.close(proposal, true);
    return { proposal, approved, changed: true, message };
  }

  /** Paired settings and approved proposals must not overwrite each other's read-modify-write operations. */
  change<T>(run: () => Promise<T>) {
    const applied = this.applying.then(run);
    this.applying = applied.then(
      () => undefined,
      () => undefined
    );
    return applied;
  }

  private async apply(proposal: Proposal, secrets: unknown): Promise<string> {
    const head = `I approved proposal #${proposal.id} (${describe(proposal)}).`;
    if (proposal.kind === "install_skill") {
      if (secrets !== undefined) throw new RequestInputError("安装技能不用填密钥");
      await this.skills.install(
        proposal.staged,
        proposal.skills.map((skill) => skill.name)
      );
      return `${head} It is installed and your skill list has been reloaded; load a skill with load_skill before following it.`;
    }
    if (proposal.kind === "remove_skill") {
      if (secrets !== undefined) throw new RequestInputError("移除技能不用填密钥");
      await this.skills.remove(proposal.name);
      return `${head} It is removed and your skill list has been reloaded.`;
    }
    if (proposal.kind === "add_mcp_server") {
      const typed = mcpSecretValues(proposal.secrets, secrets);
      if ("error" in typed) throw new RequestInputError(typed.error);
      await this.mcp.approve(proposal.name, proposal.config, typed.values);
      return `${head} It is saved and connects whenever you start, from now on. Its tools are found with tool_search; if it fails to connect, tell me what the error says.`;
    }
    if (secrets !== undefined) throw new RequestInputError("移除 MCP 服务不用填密钥");
    await this.mcp.remove(proposal.name);
    return `${head} It is removed and no longer connects.`;
  }
}

/** The proposal in a few words, for the brain. */
function describe(proposal: Proposal): string {
  if (proposal.kind === "install_skill") {
    const names = proposal.skills.slice(0, LISTED_SKILLS).map((skill) => skill.name);
    const other = proposal.skills.length - names.length;
    return `install the skill${proposal.skills.length > 1 ? "s" : ""} ${names.join(", ")}${other ? " and " + String(other) + " more" : ""}`;
  }
  if (proposal.kind === "remove_skill") return `remove the skill ${proposal.name}`;
  if (proposal.kind === "add_mcp_server") return `add the MCP server ${proposal.name}`;
  return `remove the MCP server ${proposal.name}`;
}
