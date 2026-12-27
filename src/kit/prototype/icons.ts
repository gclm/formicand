import { iconLibraries, type DesignRequest, type IconCatalog, type IconLibrary } from "./schema.js";

const rounded = iconLibraries[0];
// Material's three styles share ligature names. Search each name only once.
const families = [rounded, "lucide", "feather", "phosphor"] as const;

function family(library: IconLibrary) {
  return library === "lucide" || library === "feather" || library === "phosphor" ? library : "material";
}

// Both the streamed draft and the backend resolve the same catalog. A layer
// published before libraries existed never enters this lookup unless edited.
export function prototypeIcons(names: IconCatalog) {
  const indexes = new Map<keyof IconCatalog, Map<string, number>>();
  function index(library: IconLibrary, name: string) {
    const key = family(library);
    let map = indexes.get(key);
    if (!map) {
      map = new Map(names[key].map((value, i) => [value, i]));
      indexes.set(key, map);
    }
    const normalized = key === "material" ? name.replaceAll("-", "_") : name.replaceAll("_", "-");
    return map.get(normalized);
  }
  function resolve(icon: string, preferred?: IconLibrary) {
    for (const library of preferred ? [preferred, ...families] : families) {
      const i = index(library, icon);
      if (i !== undefined) return { library, icon: names[family(library)][i] };
    }
    return { library: preferred ?? rounded, icon: "square" };
  }
  return { index, resolve };
}

export function searchIcons(names: IconCatalog, request: DesignRequest) {
  const { library, query = "", offset = 0, limit = 32 } = request;
  const words = query
    .toLowerCase()
    .trim()
    .split(/[\s_-]+/)
    .filter(Boolean);
  const exact = words.join("-");
  const hits = new Map<string, IconLibrary[]>();
  for (const source of library ? [library] : families) {
    for (const name of names[family(source)]) {
      if (!words.every((word) => name.includes(word))) continue;
      const found = hits.get(name);
      if (found) found.push(source);
      else hits.set(name, [source]);
    }
  }
  const score = (name: string) => {
    const key = name.replaceAll("_", "-");
    return key === exact ? 0 : key.startsWith(exact) ? 1 : 2;
  };
  const keys = [...hits.keys()];
  if (exact) keys.sort((a, b) => score(a) - score(b) || a.length - b.length);
  const icons = keys.slice(offset, offset + limit);
  const next = offset + icons.length;
  return {
    libraries: iconLibraries,
    ...(library
      ? { library }
      : exact
        ? { sources: Object.fromEntries(icons.map((name) => [name, hits.get(name)])) }
        : {}),
    icons,
    total: keys.length,
    ...(next < keys.length ? { nextOffset: next } : {})
  };
}
