import { dirname, join } from "node:path";
import { stockLibraries, type StockCredentials } from "../kit/prototype/stock.js";
import { withFileLock } from "../storage/file-lock.js";
import { imageEndpoint } from "../kit/model/image-endpoint.js";
import { RequestInputError } from "../kit/request-input-error.js";
import { assertApiSelection } from "../local-agents/selection.js";
import {
  applyHostCredentials,
  hostCredentialsPath,
  readHostCredentials
} from "../security/host-credentials.js";
import { formicandConfigPath, hostConfigRoot, readFormicandConfig, type FormicandConfig } from "./config.js";
import { providerConnections } from "./model-providers.js";

export interface ImageModelSettings {
  profileId: string;
}

export function parseImageModel(value: unknown): ImageModelSettings {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !Object.hasOwn(value, "profileId")
  )
    throw new RequestInputError("请在图片生成模型中选择供应商提供的模型");
  const { profileId } = value as Record<string, unknown>;
  if (typeof profileId !== "string" || !profileId.trim() || profileId.length > 320)
    throw new RequestInputError("图片生成模型 ID 无效");
  assertApiSelection(profileId, "图片生成模型");
  return { profileId: profileId.trim() };
}

// Image input and generation are independent capabilities. Check the
// provider protocol and the user's explicit selection for generation.
function imageConnection(config: FormicandConfig, profileId: string) {
  const profile = providerConnections(config).find((entry) => entry.id === profileId);
  if (!profile) throw new RequestInputError("图片生成模型不存在或供应商已停用");
  if (profile.api === "anthropic-messages") throw new RequestInputError("请选择兼容 OpenAI Images 的供应商");
  if (!profile.apiKey) throw new RequestInputError("请先在模型供应商中填写密钥");
  imageEndpoint(profile.baseUrl);
  return { baseUrl: profile.baseUrl, model: profile.model, apiKey: profile.apiKey };
}

export function saveImageModel(config: FormicandConfig, value: Record<string, unknown>): FormicandConfig {
  const { imageModel: _old, ...rest } = config;
  if (value.profileId === "" && Object.keys(value).length === 1) return rest;
  const imageModel = parseImageModel(value);
  imageConnection(config, imageModel.profileId);
  return { ...rest, imageModel };
}

// A disabled or unconfigured web search service isn't an offline policy.
// Explicit host network restrictions still apply to every library.
export function stockNetworkEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.FORMICAND_WEB_TOOLS !== "0" && env.FORMICAND_WEB_LOCAL_READ !== "0";
}

export interface DesignImageSettings extends StockCredentials {
  stockOnline?: boolean;
  pixabayCache?: string;
  image?: ReturnType<typeof imageConnection>;
  problem?: string;
}

// A resident process reads the selection for each design call. Never fall
// back to the current chat account or to another paid model.
export async function readDesignImageSettings(
  root = hostConfigRoot(),
  env: NodeJS.ProcessEnv = process.env
): Promise<DesignImageSettings> {
  const result: DesignImageSettings = {
    stockOnline: stockNetworkEnabled(env),
    disabledStock: stockLibraries.map((s) => s.id)
  };
  try {
    const path = formicandConfigPath(root, env);
    // A provider change replaces two private files under this same lock.
    // Read both while held, then release it before any network operation.
    await withFileLock(path, async () => {
      const credentialsPath = hostCredentialsPath(path, env);
      const secrets = readHostCredentials(credentialsPath);
      if (secrets.pixabayApiKey)
        result.pixabayCache = join(dirname(credentialsPath), "cache", "pixabay.json");
      result.disabledStock = secrets.disabledStock;
      for (const { field } of stockLibraries) if (field && secrets[field]) result[field] = secrets[field];
      const config = readFormicandConfig(root, env);
      if (config.imageModel) {
        applyHostCredentials(config, secrets);
        result.image = imageConnection(config, config.imageModel.profileId);
      }
    });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    result.problem = "Image settings unavailable. Check Settings > Models and provider credentials.";
  }
  return result;
}
