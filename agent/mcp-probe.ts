import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { isHttpServer, type McpServerConfig } from "../src/kit/mcp/mcp-config.js";
import { fillMcpSecrets, withoutMcpSecrets } from "../src/kit/mcp/mcp-secrets.js";
import { createHttpTransport } from "../src/kit/model/http-transport.js";
import { brainPaths } from "./brain/launch.js";

export interface McpStatus {
  state: "failed" | "connected" | "unchecked" | "disabled" | "invalid";
  tools: string[];
  error?: string;
  durationMs?: number;
  checkedAt?: string;
}

function expand(path: string) {
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

function variables(map?: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(map ?? {}).map(([key, value]) => [
      key,
      value.replace(/\$\{([A-Za-z_][A-Za-z_0-9]*)\}/g, (_, name: string) => {
        const resolved = process.env[name];
        if (resolved === undefined) throw new Error("未设置环境变量");
        return resolved;
      })
    ])
  );
}

/** Connect and list, without invoking tools, starting a conversation, or writing a credentials file. */
export async function probeMcp(
  home: string,
  entry: McpServerConfig,
  secrets: Record<string, string>
): Promise<McpStatus> {
  const config = fillMcpSecrets(entry, secrets);
  const start = Date.now();
  const timeout = Math.min(30_000, (config.timeout ?? 15) * 1000);
  const signal = AbortSignal.timeout(Math.ceil(timeout));
  const http = createHttpTransport();
  const client = new Client({ name: "formicand-queen", version: "1" });
  let problem = "";
  try {
    const { work } = brainPaths(home);
    if (!isHttpServer(config)) await mkdir(work, { recursive: true, mode: 0o700 });
    const values = variables(isHttpServer(config) ? config.headers : config.env);
    const transport = isHttpServer(config)
      ? new StreamableHTTPClientTransport(new URL(config.url), {
          requestInit: { headers: values },
          fetch: async (input, init) => {
            const response = await http.fetch(input, {
              ...init,
              redirect: "error",
              signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal
            });
            if (response.status === 401 || response.status === 403) problem = "请检查 MCP 服务的授权信息";
            return response;
          }
        })
      : new StdioClientTransport({
          command: expand(config.command),
          args: config.args?.map(expand),
          env: values,
          cwd: resolve(work, expand(config.cwd ?? ".")),
          stderr: "ignore"
        });
    await client.connect(transport, { signal, timeout });
    const tools: string[] = [];
    if (client.getServerCapabilities()?.tools) {
      const seen = new Set<string>();
      const privateValues = { ...secrets, ...values };
      let cursor: string | undefined;
      do {
        const page = await client.listTools({ cursor }, { signal, timeout });
        for (const tool of page.tools) {
          if (tools.length >= 2000) break;
          tools.push(withoutMcpSecrets(tool.name, privateValues));
        }
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) throw new Error("重复的工具分页");
        if (cursor) seen.add(cursor);
      } while (cursor && tools.length < 2000);
    }
    return { state: "connected", tools, durationMs: Date.now() - start, checkedAt: new Date().toISOString() };
  } catch (error) {
    // Neither transport errors nor server stderr are safe to forward; either may echo credentials.
    if (signal.aborted) problem = "连接超时";
    else if ((error as NodeJS.ErrnoException).code === "ENOENT") problem = "请检查 Queen 上的命令和工作目录";
    else if (error instanceof Error && error.message === "未设置环境变量") problem = error.message;
    return {
      state: "failed",
      tools: [],
      error: problem || "检查连接失败",
      checkedAt: new Date().toISOString()
    };
  } finally {
    await client.close();
    await http.close();
  }
}
