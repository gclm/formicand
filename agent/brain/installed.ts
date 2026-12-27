import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * What the owner let the brain install, in the data home: skills, one folder
 * each, and MCP servers in an `mcpServers` file. Secrets an MCP server needs
 * are not in that file; it holds `{{secret:LABEL}}` placeholders, and the
 * values stay in the secret store under one name, as
 * `{ server: { LABEL: value } }`.
 */
export function skillsDirectory(home: string): string {
  return join(home, "skills");
}

export function disabledSkillsFile(home: string): string {
  return join(home, "disabled-skills.json");
}

/** A disabled skill stays installed but is absent from both the prompt and load_skill. */
export async function disabledSkills(home: string): Promise<Set<string>> {
  try {
    const names: unknown = JSON.parse(await readFile(disabledSkillsFile(home), "utf8"));
    if (!Array.isArray(names) || names.some((name) => typeof name !== "string"))
      throw new Error("Queen 的技能启用设置格式错误");
    return new Set<string>(names);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set<string>();
    throw error;
  }
}

export function mcpFile(home: string): string {
  return join(home, "mcp.json");
}

export const MCP_SECRETS_KEY = "mcp-secrets";

export type McpSecrets = Record<string, Record<string, string>>;

/** The stored secrets; a value that is not the expected shape is treated as none. */
export function parseMcpSecrets(text: string | undefined): McpSecrets {
  if (!text) return {};
  const parsed = JSON.parse(text) as unknown;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  return Object.fromEntries(
    Object.entries(parsed).flatMap(([server, values]) =>
      typeof values === "object" && values !== null && !Array.isArray(values)
        ? [
            [
              server,
              Object.fromEntries(
                Object.entries(values as Record<string, unknown>).filter(
                  (entry): entry is [string, string] => typeof entry[1] === "string"
                )
              )
            ]
          ]
        : []
    )
  );
}

/** Every stored secret value, keyed uniquely, for hiding them in text that may echo one. */
export function mcpSecretValues(secrets: McpSecrets): Record<string, string> {
  return Object.fromEntries(
    Object.entries(secrets).flatMap(([server, values]) =>
      Object.entries(values).map(([label, value]) => [`${server}/${label}`, value])
    )
  );
}
