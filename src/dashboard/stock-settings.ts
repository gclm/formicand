import { stockNetworkEnabled } from "../runtime/image-settings.js";
import { RequestInputError } from "../kit/request-input-error.js";
import { stockAvailable, stockLibraries, validStockKey } from "../kit/prototype/stock.js";
import type { HostCredentials } from "../security/host-credentials.js";

export function stockStatus(credentials: HostCredentials) {
  const enabled = stockNetworkEnabled();
  return {
    enabled,
    managedByEnvironment: !enabled,
    services: stockLibraries.map((library) => {
      const { id, label, field, keyUrl } = library;
      return {
        id,
        label,
        keyUrl,
        keyless: !field,
        hasKey: !!field && !!credentials[field],
        enabled: !credentials.disabledStock?.includes(id),
        active: enabled && stockAvailable(credentials, library)
      };
    })
  };
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

// Use the same one-row save protocol as web search. Status always returns
// booleans, never the value, a suffix, or any secret-derived identifier.
export function changeStock(current: HostCredentials, value: Record<string, unknown>): HostCredentials {
  if (Object.keys(value).length !== 1 || !record(value.services) || Object.keys(value.services).length !== 1)
    throw new RequestInputError("每次只能修改一家图库");
  const [[id, change]] = Object.entries(value.services);
  const library = stockLibraries.find((s) => s.id === id);
  if (
    !library ||
    !record(change) ||
    !Object.keys(change).length ||
    Object.keys(change).some((k) => !["enabled", "apiKey", "clearApiKey"].includes(k)) ||
    ("enabled" in change && typeof change.enabled !== "boolean")
  )
    throw new RequestInputError("图库设置无效");
  const next = { ...current };
  const { field } = library;
  if ("clearApiKey" in change) {
    if (!field || change.clearApiKey !== true || Object.keys(change).length !== 1)
      throw new RequestInputError("图库密钥设置无效");
    delete next[field];
  } else if ("apiKey" in change) {
    if (!field || !validStockKey(change.apiKey)) throw new RequestInputError("请填写有效的图库密钥");
    next[field] = change.apiKey;
  }
  const disabled = new Set(current.disabledStock);
  const enable = change.enabled ?? ("apiKey" in change ? true : undefined);
  if (enable === true) {
    if (field && !next[field]) throw new RequestInputError("请先填写图库密钥");
    disabled.delete(library.id);
  } else if (enable === false) disabled.add(library.id);
  if (disabled.size) next.disabledStock = [...disabled];
  else delete next.disabledStock;
  return next;
}
