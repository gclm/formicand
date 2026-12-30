import { serifStack } from "../kit/prototype/layout.js";
import type { Layer } from "../kit/prototype/schema.js";
import type { Source } from "./design-document.js";
import type { Preview } from "./prototype-snapshot.js";
import { PrototypeBrowser } from "./prototype-browser.js";
import type { Task } from "./prototype.js";

// A font stack describes the fallback, not the advances of the named face.
// Probe a fixed alphabet once per renderer host. Never send document text or
// enumerate the host's fonts. Each Han ideograph occupies one full em.
const hanFamilies = [
  "PingFang SC",
  "PingFang TC",
  "PingFang HK",
  "Songti SC",
  "STSong",
  "SimSun",
  "Microsoft YaHei",
  "Microsoft JhengHei",
  "Hiragino Sans GB",
  "Noto Sans CJK SC",
  "Noto Serif CJK SC",
  "Noto Sans SC",
  "Noto Serif SC",
  "Source Han Sans SC",
  "Source Han Serif SC"
];
const hanFaces = new Set(hanFamilies.map((name) => name.toLowerCase()));
const families = [...hanFamilies, "Menlo", "serif"];
const requested = new RegExp("\\b(?:" + families.join("|") + ")\\b", "i");
type Metrics = Record<string, Record<string, number>[]>;
let measured: Map<string, Metrics[string]> | undefined;
let measuring: Promise<void> | undefined;

export function systemFontsReady() {
  return measured !== undefined;
}

export function systemFaceAvailable(face: string) {
  return measured?.has(face.trim().toLowerCase()) ?? false;
}

// Latin-only families (including Menlo) and unavailable faces fall back to
// the bundled UI Han glyphs. Only the selected CJK face needs full em widths.
export function usesSystemHan(face?: string) {
  const name = face?.toLowerCase();
  return !!name && hanFaces.has(name) && (!measured || measured.has(name));
}

export function systemAdvances(layer: Layer) {
  const face = layer.face?.toLowerCase();
  const rows =
    (face && measured?.get(face)) || (layer.fontFamily === "serif" ? measured?.get("serif") : undefined);
  const weight = layer.fontWeight ?? (layer.type === "button" ? 550 : 400);
  return rows?.[Math.round(weight / 100) - 1];
}

// Bounds, Get and CheckLayout run synchronously inside the drawing guest.
// Warm the same metrics before those calls as we use for the final layout.
export async function prepareSystemFonts(task: Task, source: Source, code: string[], options: Preview) {
  if (measured) return true;
  // A script can construct a family at runtime, resolve a theme variable or
  // import a component. A literal bundled face needs no browser of its own.
  const dynamic = /\b(?:Import|Link)\b|\bfontFamily\b(?!["']?\s*:\s*["'][^"'$]*["']\s*[,}])/;
  if (
    !code.some((s) => requested.test(s) || dynamic.test(s)) &&
    !source.nodes.some(
      ({ props }) =>
        (typeof props.fontFamily === "string" &&
          (props.fontFamily.startsWith("$") || requested.test(props.fontFamily))) ||
        (props.descendants && requested.test(JSON.stringify(props.descendants)))
    )
  )
    return false;
  options.signal?.throwIfAborted();
  if (!measuring) {
    const renderer = options.browser ?? new PrototypeBrowser(task.workspaceRoot, 0);
    measuring = renderer
      .capture({ width: 64, height: 64 }, options.signal, async (page) => {
        const result = await page.evaluate(
          ({ families, serifStack }) => {
            const ctx = document.createElement("canvas").getContext("2d")!;
            ctx.fontKerning = "none";
            ctx.textRendering = "geometricPrecision";
            const chars = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).concat(
              Array.from("·“”‘’—–…￥¥€°％×【】、，。；！？：（）")
            );
            const metrics: Metrics = {};
            for (const name of families) {
              const stack = name === "serif" ? serifStack : '"' + name + '"';
              // Missing family names silently fall back in canvas. An installed
              // face has identical advances with two different generic fallbacks.
              if (name !== "serif") {
                ctx.font = "128px " + stack + ", monospace";
                const probe = ctx.measureText("iW0 012345").width;
                ctx.font = "128px " + stack + ", sans-serif";
                if (ctx.measureText("iW0 012345").width !== probe) continue;
              }
              metrics[name.toLowerCase()] = Array.from({ length: 9 }, (_, index) => {
                ctx.font = String((index + 1) * 100) + " 128px " + stack;
                return Object.fromEntries(chars.map((c) => [c, ctx.measureText(c).width / 128]));
              });
            }
            return metrics;
          },
          { families, serifStack }
        );
        measured = new Map(Object.entries(result));
        return [];
      })
      .then(() => undefined)
      .finally(() => {
        measuring = undefined;
      });
  }
  try {
    await measuring;
  } catch (error) {
    options.signal?.throwIfAborted();
    if (!(error instanceof Error)) throw error;
    // Local type must remain editable on servers without Chromium.
    console.warn("Design font measurements unavailable, using portable advances:", error.name);
  }
  return true;
}
