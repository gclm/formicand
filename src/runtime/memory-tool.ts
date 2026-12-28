import { createProjectLedgerClient } from "./project-ledger-client.js";
import { MEMORY_LIMITS, MEMORY_TYPES } from "../kit/memory/memory-store.js";

export interface MemoryToolOptions {
  dashboardUrl: string;
  taskId: string;
  token?: string;
  readOnly?: boolean;
}

/**
 * Main's `memory` tool and the index it reads each turn.
 *
 * Main names a scope, never a project: the Dashboard resolves the project from
 * this Task. A delegated subprocess has no run credential, so Subagents cannot
 * use it; Main passes on what a collaborator needs.
 */
export function createMemoryTool(options: MemoryToolOptions) {
  let client: ReturnType<typeof createProjectLedgerClient> | undefined;
  const bridge = () => (client ??= createProjectLedgerClient({ ...options, label: "记忆工具" }));
  return {
    name: "memory",
    label: "Memory",
    description: options.readOnly
      ? "Read-only memory for this external job. List the memory index or read by scope and name. Specify scope to distinguish same-name entries. An unscoped read returns the project match first, then falls back to user."
      : "Use for lasting information across sessions. Skip one-off instructions, praise and approval of a draft. The memory index contains summaries. Read a matching entry by scope and name before using or updating it. List when the index is stale or incomplete. " +
        "If a requested scope is disabled, say the change was not saved and stop that operation. Do not look for another store, create a topic or change settings unless asked. " +
        "Write requires scope, name, type, description and body. Scope user applies across projects. Scope project stays here. Choose type user for habits, feedback for corrections or confirmed methods, project for undocumented decisions or deadlines, reference for where to find information. " +
        "Write replaces the whole entry at the same scope and name. To forget part of an entry, read it and write back only what should remain. To forget the entire entry, delete by scope and name and check deleted. Deleting memory leaves conversation history intact.",
    parameters: {
      type: "object",
      properties: options.readOnly
        ? {
            action: { type: "string", enum: ["list", "read"] },
            scope: { type: "string", enum: ["user", "project"] },
            name: { type: "string", maxLength: 64 }
          }
        : {
            action: { type: "string", enum: ["list", "read", "write", "delete"] },
            scope: {
              type: "string",
              enum: ["user", "project"],
              description: "Needed to write and delete. A read without it looks in project, then user."
            },
            name: {
              type: "string",
              maxLength: 64,
              description: "Lowercase letters, digits and hyphens. write replaces a memory of the same name."
            },
            type: { type: "string", enum: [...MEMORY_TYPES] },
            description: {
              type: "string",
              maxLength: MEMORY_LIMITS.description,
              description: "One line for the index."
            },
            body: {
              type: "string",
              maxLength: MEMORY_LIMITS.body,
              description: "The fact; for feedback and project add why it holds and how to apply it."
            }
          },
      required: ["action"],
      additionalProperties: false
    },
    async execute(input: Record<string, unknown>): Promise<Record<string, unknown>> {
      const action = input.action;
      if (options.readOnly && action !== "read" && action !== "list") throw new Error("外部工作只能读取记忆");
      const memory = bridge().memory;
      if (action === "list") return memory({ action });
      if (action === "read" || action === "delete")
        return memory({ action, scope: input.scope, name: input.name });
      if (action === "write")
        return memory({
          action,
          scope: input.scope,
          memory: { name: input.name, type: input.type, description: input.description, body: input.body }
        });
      throw new Error(`未知的记忆操作：${String(action)}`);
    },
    /** The index for this turn's system prompt; empty when nothing is saved. */
    async index(): Promise<string> {
      const result = await bridge().memory(undefined, "GET");
      return typeof result.index === "string" ? result.index : "";
    }
  };
}
