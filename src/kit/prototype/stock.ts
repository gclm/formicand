// The order is used only for automatic selection. A named request stays with
// its chosen library even when that library has no matching photo.
export const stockLibraries = [
  { id: "pexels", label: "Pexels", field: "pexelsApiKey", keyUrl: "https://www.pexels.com/api/" },
  {
    id: "unsplash",
    label: "Unsplash",
    field: "unsplashAccessKey",
    keyUrl: "https://unsplash.com/oauth/applications"
  },
  { id: "pixabay", label: "Pixabay", field: "pixabayApiKey", keyUrl: "https://pixabay.com/api/docs/" },
  { id: "wikimedia", label: "Wikimedia Commons", field: undefined, keyUrl: undefined }
] as const;
// The one remote media form allowed in a document. No credentials, port,
// escapes in the host, path traversal, fragments or arbitrary CDN hosts.
export const unsplashImagePattern =
  /^https:\/\/images\.unsplash\.com\/(?:photo|flagged_photo)-[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?(?:\?[A-Za-z0-9_.~%&=+,?-]+)?$/;
export function isUnsplashImage(value: unknown): value is string {
  return typeof value === "string" && value.length <= 2048 && unsplashImagePattern.test(value);
}
export type StockLibrary = (typeof stockLibraries)[number];
export type StockId = StockLibrary["id"];
export type StockCredentials = Partial<Record<NonNullable<StockLibrary["field"]>, string>> & {
  disabledStock?: StockId[];
};

export function isStockId(value: unknown): value is StockId {
  return stockLibraries.some((library) => library.id === value);
}
export function validStockKey(key: unknown): key is string {
  return typeof key === "string" && /^[!-~]{1,1024}$/.test(key);
}

export function stockAvailable(settings: StockCredentials, library: StockLibrary) {
  return (
    !settings.disabledStock?.includes(library.id) && (!library.field || Boolean(settings[library.field]))
  );
}
