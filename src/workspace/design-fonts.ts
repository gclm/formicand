import { createHash } from "node:crypto";
import { expandInstances } from "./design-components.js";
import { Variables } from "./design-variables.js";
import { localFile } from "./design-media.js";
import { PrototypeBrowser } from "./prototype-browser.js";
import type { Preview } from "./prototype-snapshot.js";
import type { Task } from "./prototype.js";
import type { Props, Source } from "./design-document.js";

// Decode user-supplied fonts with the same offline Chromium font sanitizer
// and shaping engine as snapshots. Store just the advances used in the file.
export async function prepareFonts(
  task: Task,
  source: Source,
  jobs: { family: string; path: string; weight: number }[],
  options: Preview
) {
  const fonts = (source.fonts ??= []);
  for (const { family, path, weight } of jobs) {
    options.signal?.throwIfAborted();
    const bytes = await localFile(task, path, "font");
    if (bytes.length < 4) throw new Error("Expected a complete WOFF2, TTF or OTF font file.");
    const header = bytes.toString("ascii", 0, 4);
    const format =
      header === "wOF2"
        ? "woff2"
        : header === "OTTO"
          ? "otf"
          : bytes.readUInt32BE(0) === 65536
            ? "ttf"
            : undefined;
    if (!format) throw new Error("Expected WOFF2, TTF or OTF.");
    const data = "data:font/" + format + ";base64," + bytes.toString("base64");
    const face = "FC-" + createHash("sha256").update(bytes).update(String(weight)).digest("hex").slice(0, 32);
    const previous = fonts.findIndex((f) => f.family === family && f.weight === weight);
    if (previous !== -1) fonts.splice(previous, 1);
    fonts.push({ family, face, weight, data, advances: {} });
    if (fonts.length > 8) throw new Error("Use at most eight custom font faces.");
  }
  if (!fonts.length) return false;
  const characters = documentCharacters(source);
  return measureCharacters(task, fonts, characters, options);
}

function documentCharacters(source: Source) {
  const characters = new Set(Array.from({ length: 95 }, (_, i) => String.fromCodePoint(i + 32)));
  function collect(props: Props) {
    for (const text of [props.content, props.text]) {
      if (typeof text === "string")
        for (const char of text) if (char >= " " && characters.size < 8192) characters.add(char);
    }
  }
  const { expanded } = expandInstances(source);
  const resolved = new Variables(source.variables).apply(expanded, new Map());
  for (const { props } of resolved) collect(props);
  return characters;
}

// Geometry calls inside QuickJS are synchronous. Warm the loaded faces for new
// literal characters before entering it, then discard any unused measurements.
export async function prepareFontQueries(task: Task, source: Source, code: string[], options: Preview) {
  const fonts = [...source.fonts!];
  const characters = new Set<string>();
  for (const part of code)
    for (const char of part) {
      if (char > "~" && characters.size < 8192) characters.add(char);
    }
  if (!characters.size) return;
  const prior = fonts.map((f) => f.advances);
  const transient = fonts.map((f) => ({ ...f, advances: { ...f.advances } }));
  if (!(await measureCharacters(task, transient, characters, options))) return;
  for (const [i, font] of fonts.entries()) font.advances = transient[i].advances;
  return (edited: boolean) => {
    const keep = edited ? documentCharacters(source) : new Set<string>();
    for (const [i, font] of fonts.entries()) {
      for (const ch of keep) {
        const id = String(ch.codePointAt(0));
        if (Object.hasOwn(font.advances, id)) prior[i][id] = font.advances[id];
      }
      font.advances = prior[i];
    }
  };
}

async function measureCharacters(
  task: Task,
  fonts: NonNullable<Source["fonts"]>,
  characters: Set<string>,
  options: Preview
) {
  const missing = fonts.map((font) =>
    [...characters]
      .filter((char) => !Object.hasOwn(font.advances, String(char.codePointAt(0))))
      .slice(0, 8192 - Object.keys(font.advances).length)
  );
  if (!missing.some((chars) => chars.length)) return false;
  const renderer = options.browser ?? new PrototypeBrowser(task.workspaceRoot, 0);
  await renderer.capture({ width: 64, height: 64 }, options.signal, async (page) => {
    for (const [index, font] of fonts.entries()) {
      const chars = missing[index];
      if (!chars.length) continue;
      const measures = await page.evaluate(
        async ({ chars, data, face, weight }) => {
          const bytes = Uint8Array.from(atob(data.slice(data.indexOf(",") + 1)), (c) => c.charCodeAt(0));
          const loaded = await new FontFace(face, bytes, { weight: String(weight) }).load();
          document.fonts.add(loaded);
          const ctx = document.createElement("canvas").getContext("2d")!;
          ctx.fontKerning = "none";
          ctx.font = weight + " 128px " + face;
          return chars.map((c) => ctx.measureText(c).width / 128);
        },
        { chars, data: font.data, face: font.face, weight: font.weight }
      );
      for (const [i, char] of chars.entries()) font.advances[String(char.codePointAt(0))] = measures[i];
    }
    return [];
  });
  return true;
}
