import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import {
  DEFAULT_MCP_EXPOSURE,
  isHttpServer,
  mcpFileText,
  parseMcpImport,
  parseMcpServer,
  readMcpFile,
  sameMcpServerName,
  type McpServerConfig,
  type McpServerRecord
} from "../src/kit/mcp/mcp-config.js";
import { mcpSecretLabels } from "../src/kit/mcp/mcp-secrets.js";
import { replaceFile } from "../src/kit/replace-file.js";
import { RequestInputError } from "../src/kit/request-input-error.js";
import { MCP_SECRETS_KEY, mcpFile, parseMcpSecrets, type McpSecrets } from "./brain/installed.js";
import { probeMcp, type McpStatus } from "./mcp-probe.js";
import type { SecretStore } from "./secrets.js";

type Values = Record<string, string>;
type Entry = { name: string; config: McpServerConfig; values: Values };
type Snapshot = { signature: string; revision: string; status?: McpStatus };
type Input = Record<string, unknown>;
const SAVED = "{{saved}}";

function validated(name: string, raw: unknown) {
  const result = parseMcpServer(name, raw);
  if ("error" in result) throw new RequestInputError(result.error);
  return result.config;
}

function recordFor(records: McpServerRecord[], name: string, revision?: unknown, current?: string) {
  const found = records.find((item) => item.name === name);
  if (!found || (revision !== undefined && revision !== current))
    throw new RequestInputError("MCP 服务已变化，请重新打开设置");
  return found;
}

function pairsOf(config: McpServerConfig) {
  return isHttpServer(config) ? config.headers : config.env;
}

const secretFlag = /^--?(?:[\w-]*[-_])?(?:key|token|secret|password|authorization|credential|apiKey)$/i;
function mapArguments(args: string[], transform: (value: string) => string) {
  return args.map((value, i) => {
    const split = value.indexOf("=");
    if (split > 0 && secretFlag.test(value.slice(0, split)))
      return value.slice(0, split + 1) + transform(value.slice(split + 1));
    return (i > 0 && secretFlag.test(args[i - 1])) || mcpSecretLabels(value).length
      ? transform(value)
      : value;
  });
}

function mapQuery(url: string, transform: (value: string) => string) {
  const query = url.indexOf("?");
  return query < 0 ? url : url.slice(0, query + 1) + transform(url.slice(query + 1));
}

// A saved header must not follow a change of origin. Changing a script or its
// working directory can likewise send the old environment to a different program.
function sameTarget(previous: McpServerConfig, next: McpServerConfig) {
  if (isHttpServer(previous))
    return isHttpServer(next) && new URL(previous.url).origin === new URL(next.url).origin;
  return (
    !isHttpServer(next) &&
    previous.command === next.command &&
    previous.cwd === next.cwd &&
    JSON.stringify(previous.args ?? []) === JSON.stringify(next.args ?? [])
  );
}

/** Only the keys leave Queen. A blank edit can keep a value on the same server without reading it. */
function visibleConfig(config: McpServerConfig) {
  const map = pairsOf(config);
  const masked = map ? Object.fromEntries(Object.keys(map).map((key) => [key, SAVED])) : undefined;
  if (isHttpServer(config)) {
    const { oauth: _oauth, ...rest } = config;
    return { ...rest, url: mapQuery(config.url, () => SAVED), headers: masked };
  }
  return { ...config, args: config.args && mapArguments(config.args, () => SAVED), env: masked };
}

/** A masked value may only be kept in its original field, never copied into a different argument. */
function restoreParameters(config: McpServerConfig, previous?: McpServerConfig) {
  if (isHttpServer(config)) {
    if (config.url.includes(SAVED)) {
      if (!previous || !isHttpServer(previous) || mapQuery(previous.url, () => SAVED) !== config.url)
        throw new RequestInputError("地址已改变，请重新填写地址中的参数");
      config.url = previous.url;
    }
  } else if (config.args?.some((arg) => arg.includes(SAVED))) {
    const original = previous && !isHttpServer(previous) ? (previous.args ?? []) : [];
    const masked = mapArguments(original, () => SAVED);
    config.args = config.args.map((arg, index) => {
      if (!arg.includes(SAVED)) return arg;
      if (arg !== masked[index]) throw new RequestInputError("请重新填写命令参数");
      return original[index];
    });
  }
}

function valuesFor(all: McpSecrets, name: string): Values {
  return Object.hasOwn(all, name) ? all[name] : {};
}

/** Keep the same placeholders as approved chat proposals. Never put header or env values in mcp.json. */
function protectedEntry(
  name: string,
  config: McpServerConfig,
  existing: Values,
  previous?: McpServerConfig
): Entry {
  const values: Values = Object.create(null) as Values;
  restoreParameters(config, previous);
  const reuse = !previous || sameTarget(previous, config);
  const changed = () => new RequestInputError("服务地址或命令已改变，请重新填写密钥");
  const protect = (value: string) => {
    if (!value || mcpSecretLabels(value).length) return value;
    if (value.length > 4096 || /[\r\n\0]/.test(value))
      throw new RequestInputError("密钥需为单行，且不超过 4096 个字符");
    const label = "value_" + randomUUID();
    values[label] = value;
    return "{{secret:" + label + "}}";
  };
  const map = pairsOf(config);
  if (map) {
    const saved = previous && pairsOf(previous);
    for (const [key, value] of Object.entries(map)) {
      if (value === SAVED) {
        if (!reuse) throw changed();
        if (!saved || !Object.hasOwn(saved, key)) throw new RequestInputError("请重新填写密钥");
        map[key] = protect(saved[key]);
      } else map[key] = protect(value);
    }
  }
  if (isHttpServer(config)) {
    const url = new URL(config.url);
    if (url.username || url.password) throw new RequestInputError("请通过请求头填写授权信息");
    config.url = mapQuery(config.url, protect);
    if (previous && reuse && isHttpServer(previous) && previous.oauth) config.oauth = previous.oauth;
    if (typeof config.oauth?.clientSecret === "string")
      config.oauth.clientSecret = protect(config.oauth.clientSecret);
  } else if (config.args) config.args = mapArguments(config.args, protect);
  for (const label of mcpSecretLabels(config)) {
    if (Object.hasOwn(values, label)) continue;
    if (!reuse) throw changed();
    if (!Object.hasOwn(existing, label)) throw new RequestInputError("请重新填写密钥");
    values[label] = existing[label];
  }
  return { name, config, values };
}

/** Shared by approved proposals and the owner's settings. Writes use Proposals.change's queue. */
export class QueenMcp {
  private readonly states = new Map<string, Snapshot>();
  constructor(
    private readonly home: string,
    private readonly store: SecretStore
  ) {}

  private snapshot(record: McpServerRecord): Snapshot {
    const signature = JSON.stringify(record.config ?? record.raw);
    const previous = this.states.get(record.name);
    if (previous?.signature === signature) return previous;
    const next = { signature, revision: randomUUID() };
    this.states.set(record.name, next);
    return next;
  }

  async list() {
    const records = await readMcpFile(mcpFile(this.home));
    return {
      servers: records.map((record) => {
        const snapshot = this.snapshot(record);
        const { name, config } = record;
        const enabled = config && config.enabled !== false;
        const status = !config
          ? { state: "invalid", tools: [], error: record.error }
          : !enabled
            ? { state: "disabled", tools: [] }
            : (snapshot.status ?? { state: "unchecked", tools: [] });
        return {
          name,
          revision: snapshot.revision,
          config: config && visibleConfig(config),
          enabled: Boolean(enabled),
          kind: config && isHttpServer(config) ? "http" : "stdio",
          exposure: config?.exposure ?? DEFAULT_MCP_EXPOSURE,
          status
        };
      })
    };
  }

  private async secrets() {
    return parseMcpSecrets(await this.store.get(MCP_SECRETS_KEY));
  }

  private async write(records: McpServerRecord[], secrets?: McpSecrets) {
    const text = mcpFileText(
      records.map((record) => ({ name: record.name, config: record.config ?? record.raw }))
    );
    await mkdir(this.home, { recursive: true, mode: 0o700 });
    const save = (values?: string) =>
      values ? this.store.set(MCP_SECRETS_KEY, values) : this.store.delete(MCP_SECRETS_KEY);
    const old = secrets && (await this.store.get(MCP_SECRETS_KEY));
    const updated = secrets && Object.keys(secrets).length ? JSON.stringify(secrets) : undefined;
    if (old !== updated) await save(updated);
    try {
      await replaceFile(mcpFile(this.home), text, { mode: 0o600 });
    } catch (error) {
      if (old !== updated) await save(old);
      throw error;
    }
  }

  private async replace(entries: Entry[], previous?: string, overwrite = false) {
    const records = await readMcpFile(mcpFile(this.home));
    const all = await this.secrets();
    const changed = new Set<string>();
    const forget = (name: string) => {
      for (const key of Object.keys(all)) if (sameMcpServerName(key, name)) delete all[key];
      changed.add(name);
    };
    if (previous) {
      const found = recordFor(records, previous);
      records.splice(records.indexOf(found), 1);
      forget(previous);
    }
    for (const { name, config, values } of entries) {
      const clash = records.findIndex((record) => sameMcpServerName(record.name, name));
      if (clash >= 0) {
        if (!overwrite || changed.has(records[clash].name))
          throw new RequestInputError("已存在同名服务：" + name);
        forget(records[clash].name);
        records.splice(clash, 1);
      }
      records.push({ name, config });
      forget(name);
      if (Object.keys(values).length)
        Object.defineProperty(all, name, { value: values, configurable: true, enumerable: true });
    }
    await this.write(records, all);
    for (const key of changed) this.states.delete(key);
  }

  async approve(name: string, config: McpServerConfig, values: Values) {
    await this.replace([protectedEntry(name, structuredClone(config), values)], undefined, true);
  }

  async remove(name: string, revision?: unknown) {
    const records = await readMcpFile(mcpFile(this.home));
    const found = records.find((item) => sameMcpServerName(item.name, name));
    if (!found) throw new RequestInputError("没有这个 MCP 服务");
    recordFor(records, found.name, revision, this.snapshot(found).revision);
    await this.replace([], found.name);
  }

  private async draft(body: Input) {
    if (typeof body.name !== "string") throw new RequestInputError("请填写名称");
    const name = body.name.trim();
    const config = validated(name, body.config);
    if (body.previousName === undefined) return protectedEntry(name, config, {});
    if (typeof body.previousName !== "string" || typeof body.revision !== "string")
      throw new RequestInputError("请重新打开设置");
    const records = await readMcpFile(mcpFile(this.home));
    const found = recordFor(records, body.previousName);
    if (!found.config || this.snapshot(found).revision !== body.revision)
      throw new RequestInputError("MCP 服务已变化，请重新打开设置");
    return protectedEntry(name, config, valuesFor(await this.secrets(), found.name), found.config);
  }

  async test(body: Input) {
    const { config, values } = await this.draft(body);
    return probeMcp(this.home, config, values);
  }

  async check(names: string[]) {
    const records = await readMcpFile(mcpFile(this.home));
    const all = await this.secrets();
    const targets = records.filter((item) => names.includes(item.name) && item.config?.enabled !== false);
    // Cap simultaneous processes. A late result only belongs to the version actually probed.
    const worker = async () => {
      while (targets.length) {
        const record = targets.shift();
        if (!record?.config) continue;
        const snapshot = this.snapshot(record);
        snapshot.status = await probeMcp(this.home, record.config, valuesFor(all, record.name));
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return this.list();
  }

  async change(action: string, body: Input) {
    if (action === "save") {
      const draft = await this.draft(body);
      return this.replace([draft], typeof body.previousName === "string" ? body.previousName : undefined);
    }
    if (action === "import") {
      if (typeof body.text !== "string" || typeof body.replace !== "boolean")
        throw new RequestInputError("请粘贴 JSON");
      let entries;
      try {
        entries = parseMcpImport(body.text);
      } catch (error) {
        throw new RequestInputError(error instanceof Error ? error.message : "不是有效的 JSON");
      }
      await this.replace(
        entries.map((entry) => protectedEntry(entry.name, entry.config, {})),
        undefined,
        body.replace
      );
      return { imported: entries.map((entry) => entry.name) };
    }
    if (typeof body.name !== "string") throw new RequestInputError("请填写名称");
    if (action === "remove") return this.remove(body.name, body.revision);
    const records = await readMcpFile(mcpFile(this.home));
    const record = recordFor(records, body.name);
    const status = this.snapshot(record).status;
    const { config } = record;
    if (!config) throw new RequestInputError("配置有误");
    if (action === "enabled" && typeof body.enabled === "boolean") {
      config.enabled = body.enabled;
    } else if (action === "exposure") {
      if (body.exposure !== undefined)
        record.config = validated(record.name, { ...config, exposure: body.exposure });
      else if (body.tools && typeof body.tools === "object" && !Array.isArray(body.tools)) {
        const tools: Record<string, unknown> = { ...config.toolExposure };
        for (const [key, value] of Object.entries(body.tools)) {
          if (value === null) delete tools[key];
          else Object.defineProperty(tools, key, { value, enumerable: true, configurable: true });
        }
        record.config = validated(record.name, { ...config, toolExposure: tools });
      } else throw new RequestInputError("请选择工具可见方式");
    } else throw new RequestInputError("MCP 配置不对");
    await this.write(records);
    const snapshot = this.snapshot(record);
    if (action === "exposure") snapshot.status = status;
  }
}
